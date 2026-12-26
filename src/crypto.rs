use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use rusqlite::{Connection, MAIN_DB};
use zeroize::Zeroizing;

use crate::db;
use crate::error::AppError;

const MAGIC_V1: &[u8; 8] = b"BMKENC01";
const MAGIC_V2: &[u8; 8] = b"BMKENC02";
const MAGIC_V3: &[u8; 8] = b"BMKENC03";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const HEADER_LEN: usize = MAGIC_V3.len() + SALT_LEN + NONCE_LEN;

// Pinned to argon2 0.6's current defaults so future crate upgrades cannot
// silently change KDF parameters and break existing encrypted vaults.
const ARGON2_M_COST_KIB: u32 = 19 * 1024;
const ARGON2_T_COST: u32 = 2;
const ARGON2_P_COST: u32 = 1;
const KEY_LEN: usize = 32;

fn argon2_kdf() -> Result<Argon2<'static>, AppError> {
    let params = Params::new(
        ARGON2_M_COST_KIB,
        ARGON2_T_COST,
        ARGON2_P_COST,
        Some(KEY_LEN),
    )
    .map_err(|e| AppError::InvalidInput(format!("Invalid KDF parameters: {e}")))?;
    Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FormatVersion {
    V1,
    V2,
    V3,
}

pub fn is_encrypted_file(path: &Path) -> Result<bool, AppError> {
    if !path.exists() {
        return Ok(false);
    }
    let mut file = File::open(path)?;
    let mut buf = [0u8; 8];
    let n = file.read(&mut buf)?;
    Ok(n == MAGIC_V3.len() && (&buf == MAGIC_V3 || &buf == MAGIC_V2 || &buf == MAGIC_V1))
}

const AUTO_VACUUM_MIN_FREELIST_PAGES: i64 = 64;

#[derive(Clone)]
pub struct DerivedKey {
    salt: [u8; SALT_LEN],
    key: Zeroizing<[u8; KEY_LEN]>,
}

impl DerivedKey {
    pub fn derive_new(passphrase: &str) -> Result<Self, AppError> {
        if passphrase.is_empty() {
            return Err(AppError::InvalidInput(
                "Passphrase cannot be empty.".to_string(),
            ));
        }
        let mut salt = [0u8; SALT_LEN];
        getrandom::fill(&mut salt)
            .map_err(|e| AppError::InvalidInput(format!("Random generation failed: {e}")))?;
        Self::derive_with_salt(passphrase, salt)
    }

    pub fn derive_with_salt(passphrase: &str, salt: [u8; SALT_LEN]) -> Result<Self, AppError> {
        let mut key = Zeroizing::new([0u8; KEY_LEN]);
        argon2_kdf()?
            .hash_password_into(passphrase.as_bytes(), &salt, key.as_mut())
            .map_err(|e| AppError::InvalidInput(format!("Key derivation failed: {e}")))?;
        Ok(Self { salt, key })
    }

    #[cfg(test)]
    pub fn salt(&self) -> &[u8; SALT_LEN] {
        &self.salt
    }
}

pub fn encrypt_bytes_with_key(plaintext: &[u8], derived: &DerivedKey) -> Result<Vec<u8>, AppError> {
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce_bytes)
        .map_err(|e| AppError::InvalidInput(format!("Random generation failed: {e}")))?;

    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(plaintext)
        .map_err(|e| AppError::InvalidInput(format!("Compression failed: {e}")))?;
    let compressed = Zeroizing::new(
        encoder
            .finish()
            .map_err(|e| AppError::InvalidInput(format!("Compression failed: {e}")))?,
    );

    let mut header = [0u8; HEADER_LEN];
    let salt_start = MAGIC_V3.len();
    let nonce_start = salt_start + SALT_LEN;
    header[..salt_start].copy_from_slice(MAGIC_V3);
    header[salt_start..nonce_start].copy_from_slice(&derived.salt);
    header[nonce_start..HEADER_LEN].copy_from_slice(&nonce_bytes);

    let cipher = XChaCha20Poly1305::new((&*derived.key).into());
    let nonce = XNonce::from(nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: compressed.as_slice(),
                aad: &header,
            },
        )
        .map_err(|_| AppError::InvalidInput("Encryption failed.".to_string()))?;

    let mut out = Vec::with_capacity(HEADER_LEN + ciphertext.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

#[cfg(test)]
pub fn encrypt_bytes(plaintext: &[u8], passphrase: &str) -> Result<Vec<u8>, AppError> {
    let derived = DerivedKey::derive_new(passphrase)?;
    encrypt_bytes_with_key(plaintext, &derived)
}

pub fn decrypt_bytes_with_key(
    data: &[u8],
    passphrase: &str,
) -> Result<(Zeroizing<Vec<u8>>, DerivedKey), AppError> {
    if data.len() < HEADER_LEN {
        return Err(AppError::InvalidInput(
            "File is not a valid encrypted bookmarks database.".to_string(),
        ));
    }
    let header = &data[..HEADER_LEN];
    let magic = &header[..MAGIC_V3.len()];
    let version = if magic == MAGIC_V3 {
        FormatVersion::V3
    } else if magic == MAGIC_V2 {
        FormatVersion::V2
    } else if magic == MAGIC_V1 {
        FormatVersion::V1
    } else {
        return Err(AppError::InvalidInput(
            "File is not a valid encrypted bookmarks database.".to_string(),
        ));
    };
    let mut salt = [0u8; SALT_LEN];
    let salt_start = MAGIC_V3.len();
    let nonce_start = salt_start + SALT_LEN;
    salt.copy_from_slice(&header[salt_start..nonce_start]);
    let nonce = XNonce::try_from(&header[nonce_start..HEADER_LEN])
        .map_err(|_| AppError::InvalidInput("Invalid nonce length.".to_string()))?;
    let ciphertext = &data[HEADER_LEN..];

    let derived = DerivedKey::derive_with_salt(passphrase, salt)?;
    let cipher = XChaCha20Poly1305::new((&*derived.key).into());
    let decrypted_bytes = match version {
        FormatVersion::V3 => cipher.decrypt(
            &nonce,
            Payload {
                msg: ciphertext,
                aad: header,
            },
        ),
        FormatVersion::V2 | FormatVersion::V1 => cipher.decrypt(&nonce, ciphertext),
    }
    .map_err(|_| AppError::InvalidInput("Incorrect passphrase.".to_string()))?;
    let decrypted = Zeroizing::new(decrypted_bytes);

    match version {
        FormatVersion::V3 | FormatVersion::V2 => {
            let mut decoder = ZlibDecoder::new(Cursor::new(decrypted.as_slice()));
            let mut plaintext = Zeroizing::new(Vec::new());
            decoder
                .read_to_end(&mut plaintext)
                .map_err(|e| AppError::InvalidInput(format!("Decompression failed: {e}")))?;
            Ok((plaintext, derived))
        }
        FormatVersion::V1 => Ok((decrypted, derived)),
    }
}

#[cfg(test)]
pub fn decrypt_bytes(data: &[u8], passphrase: &str) -> Result<Vec<u8>, AppError> {
    let (plaintext, _) = decrypt_bytes_with_key(data, passphrase)?;
    Ok(plaintext.to_vec())
}

pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), AppError> {
    const MAX_ATTEMPTS: usize = 32;
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("bookmarks.db");

    let (tmp_path, mut file) = {
        let mut attempt = 0;
        loop {
            let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let candidate = parent.join(format!(".{file_name}.{}.{}.tmp", std::process::id(), seq));
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            match opts.open(&candidate) {
                Ok(file) => break (candidate, file),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    attempt += 1;
                    if attempt >= MAX_ATTEMPTS {
                        return Err(err.into());
                    }
                }
                Err(err) => return Err(err.into()),
            }
        }
    };

    let write_res = file.write_all(data).and_then(|()| file.sync_all());
    drop(file);
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }
    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }
    Ok(())
}

pub fn load_sqlite_from_bytes(plaintext: &[u8]) -> Result<Connection, AppError> {
    load_sqlite_from_bytes_with_dirty(plaintext).map(|(conn, _)| conn)
}

pub fn load_sqlite_from_bytes_with_dirty(plaintext: &[u8]) -> Result<(Connection, bool), AppError> {
    let mut conn = Connection::open_in_memory()?;
    conn.deserialize_read_exact(MAIN_DB, Cursor::new(plaintext), plaintext.len(), false)?;
    let dirty = db::init_db_with_dirty(&conn)?;
    Ok((conn, dirty))
}

pub fn serialize_sqlite_bytes(conn: &mut Connection) -> Result<Zeroizing<Vec<u8>>, AppError> {
    let freelist: i64 = conn
        .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
        .unwrap_or(0);
    if freelist >= AUTO_VACUUM_MIN_FREELIST_PAGES {
        let page_count: i64 = conn
            .query_row("PRAGMA page_count;", [], |r| r.get(0))
            .unwrap_or(0);
        if page_count > 0 && freelist * 4 >= page_count {
            let _ = conn.execute_batch("VACUUM;");
        }
    }
    let data = conn.serialize(MAIN_DB)?;
    Ok(Zeroizing::new(data.to_vec()))
}

pub fn open_encrypted_connection_with_key(
    path: &Path,
    passphrase: &str,
) -> Result<(Connection, DerivedKey, bool), AppError> {
    let raw = fs::read(path)?;
    let (plaintext, derived) = decrypt_bytes_with_key(&raw, passphrase)?;
    let (conn, dirty) = load_sqlite_from_bytes_with_dirty(plaintext.as_slice())?;
    Ok((conn, derived, dirty))
}

#[cfg(test)]
pub fn open_encrypted_connection(path: &Path, passphrase: &str) -> Result<Connection, AppError> {
    let (conn, _, _) = open_encrypted_connection_with_key(path, passphrase)?;
    Ok(conn)
}

#[cfg(test)]
pub fn save_encrypted_connection_with_key(
    conn: &mut Connection,
    path: &Path,
    derived: &DerivedKey,
) -> Result<(), AppError> {
    let plaintext = serialize_sqlite_bytes(conn)?;
    let encrypted = encrypt_bytes_with_key(plaintext.as_slice(), derived)?;
    atomic_write(path, &encrypted)
}

#[cfg(test)]
pub fn save_encrypted_connection(
    conn: &mut Connection,
    path: &Path,
    passphrase: &str,
) -> Result<(), AppError> {
    let derived = DerivedKey::derive_new(passphrase)?;
    save_encrypted_connection_with_key(conn, path, &derived)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{self, CreateBookmarkInput};

    #[test]
    fn encrypt_and_decrypt_roundtrip() {
        let msg = b"hello bookmarks secret";
        let enc = encrypt_bytes(msg, "correct horse battery staple").unwrap();
        assert_eq!(&enc[..MAGIC_V3.len()], MAGIC_V3);
        assert_ne!(&enc[HEADER_LEN..], msg);
        let dec = decrypt_bytes(&enc, "correct horse battery staple").unwrap();
        assert_eq!(dec, msg);
    }

    #[test]
    fn decrypt_supports_legacy_v2_compressed_without_aad() {
        let msg = b"legacy v2 compressed bookmarks payload";
        let passphrase = "legacy-v2-password";
        let salt = [9u8; SALT_LEN];
        let nonce_bytes = [5u8; NONCE_LEN];
        let derived = DerivedKey::derive_with_salt(passphrase, salt).unwrap();

        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(msg).unwrap();
        let compressed = encoder.finish().unwrap();

        let cipher = XChaCha20Poly1305::new((&*derived.key).into());
        let ct = cipher
            .encrypt(&XNonce::from(nonce_bytes), compressed.as_slice())
            .unwrap();
        let mut legacy = Vec::with_capacity(HEADER_LEN + ct.len());
        legacy.extend_from_slice(MAGIC_V2);
        legacy.extend_from_slice(&salt);
        legacy.extend_from_slice(&nonce_bytes);
        legacy.extend_from_slice(&ct);

        let dec = decrypt_bytes(&legacy, passphrase).unwrap();
        assert_eq!(dec, msg);
    }

    #[test]
    fn decrypt_v3_rejects_header_downgrade_or_tampering() {
        let passphrase = "header-aad-password";
        let enc = encrypt_bytes(b"secret payload", passphrase).unwrap();

        // Downgrading the magic header from BMKENC03 to BMKENC02 must fail.
        let mut downgraded = enc.clone();
        downgraded[..MAGIC_V2.len()].copy_from_slice(MAGIC_V2);
        assert!(decrypt_bytes(&downgraded, passphrase).is_err());

        // Flipping a salt byte in the header must fail AEAD verification.
        let mut tampered_salt = enc;
        tampered_salt[MAGIC_V3.len()] ^= 0x01;
        assert!(decrypt_bytes(&tampered_salt, passphrase).is_err());
    }

    #[test]
    fn pinned_argon2_matches_current_default() {
        let passphrase = "compat-check-passphrase";
        let salt = [42u8; SALT_LEN];
        let pinned = DerivedKey::derive_with_salt(passphrase, salt).unwrap();
        let mut default_key = [0u8; KEY_LEN];
        Argon2::default()
            .hash_password_into(passphrase.as_bytes(), &salt, &mut default_key)
            .unwrap();
        assert_eq!(*pinned.key, default_key);
    }

    #[test]
    fn decrypt_supports_legacy_v1_uncompressed_format() {
        let msg = b"legacy v1 bookmarks payload";
        let passphrase = "legacy-password";
        let salt = [7u8; SALT_LEN];
        let nonce_bytes = [3u8; NONCE_LEN];
        let derived = DerivedKey::derive_with_salt(passphrase, salt).unwrap();
        let cipher = XChaCha20Poly1305::new((&*derived.key).into());
        let ct = cipher
            .encrypt(&XNonce::from(nonce_bytes), msg.as_ref())
            .unwrap();
        let mut legacy = Vec::with_capacity(HEADER_LEN + ct.len());
        legacy.extend_from_slice(MAGIC_V1);
        legacy.extend_from_slice(&salt);
        legacy.extend_from_slice(&nonce_bytes);
        legacy.extend_from_slice(&ct);

        let dec = decrypt_bytes(&legacy, passphrase).unwrap();
        assert_eq!(dec, msg);
    }

    #[test]
    fn encrypted_sqlite_is_compressed_and_vacuums_freelist() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        let mut ids = Vec::new();
        for i in 0..50 {
            let id = db::create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: format!("Bookmark Entry Number {i} with repeated descriptive text"),
                    url: format!("https://example.com/articles/page-{i}"),
                    folder_id: None,
                    notes: None,
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec!["reading".to_string(), "reference".to_string()],
                },
            )
            .unwrap();
            ids.push(id);
        }
        for id in ids.into_iter().take(25) {
            db::permanently_delete_bookmark(&conn, id).unwrap();
        }
        let raw_sqlite = serialize_sqlite_bytes(&mut conn).unwrap();
        let encrypted = encrypt_bytes(&raw_sqlite, "compress-pass").unwrap();
        assert!(
            encrypted.len() < raw_sqlite.len(),
            "expected compressed encrypted size ({}) < raw SQLite ({})",
            encrypted.len(),
            raw_sqlite.len()
        );
        let decrypted = decrypt_bytes(&encrypted, "compress-pass").unwrap();
        assert_eq!(decrypted.as_slice(), raw_sqlite.as_slice());
    }

    #[test]
    fn decrypt_rejects_wrong_passphrase_and_tampered_bytes() {
        let mut enc = encrypt_bytes(b"secret", "pass123").unwrap();
        assert!(decrypt_bytes(&enc, "wrong").is_err());
        let last = enc.len() - 1;
        enc[last] ^= 0x01;
        assert!(decrypt_bytes(&enc, "pass123").is_err());
    }

    #[test]
    fn encrypted_sqlite_connection_roundtrip() {
        let tmp =
            std::env::temp_dir().join(format!("bookmarks_crypto_test_{}.db", std::process::id()));
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Secret Link".to_string(),
                url: "https://example.com/secret".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec!["private".to_string()],
            },
        )
        .unwrap();

        save_encrypted_connection(&mut conn, &tmp, "vault-pass").unwrap();
        assert!(is_encrypted_file(&tmp).unwrap());
        assert!(open_encrypted_connection(&tmp, "bad-pass").is_err());

        let reopened = open_encrypted_connection(&tmp, "vault-pass").unwrap();
        let (total, _) = db::count_bookmarks(&reopened).unwrap();
        assert_eq!(total, 1);

        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn reencrypt_with_new_passphrase_invalidates_old_passphrase() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Rotated".to_string(),
                url: "https://example.com/rotated".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        let plaintext = serialize_sqlite_bytes(&mut conn).unwrap();
        let enc_old = encrypt_bytes(&plaintext, "old-pass").unwrap();
        let dec = decrypt_bytes(&enc_old, "old-pass").unwrap();
        let enc_new = encrypt_bytes(&dec, "new-pass").unwrap();

        assert!(decrypt_bytes(&enc_new, "old-pass").is_err());
        let reopened =
            load_sqlite_from_bytes(&decrypt_bytes(&enc_new, "new-pass").unwrap()).unwrap();
        let (total, _) = db::count_bookmarks(&reopened).unwrap();
        assert_eq!(total, 1);
    }

    #[test]
    fn cached_derived_key_reuses_salt_rotates_nonce_and_roundtrips() {
        let tmp = std::env::temp_dir().join(format!(
            "bookmarks_cached_key_test_{}.db",
            std::process::id()
        ));
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "First".to_string(),
                url: "https://example.com/first".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        let derived = DerivedKey::derive_new("cached-pass").unwrap();
        save_encrypted_connection_with_key(&mut conn, &tmp, &derived).unwrap();
        let first_bytes = fs::read(&tmp).unwrap();

        db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Second".to_string(),
                url: "https://example.com/second".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();
        save_encrypted_connection_with_key(&mut conn, &tmp, &derived).unwrap();
        let second_bytes = fs::read(&tmp).unwrap();

        let salt_start = MAGIC_V2.len();
        let nonce_start = salt_start + SALT_LEN;
        assert_eq!(
            &first_bytes[salt_start..nonce_start],
            &second_bytes[salt_start..nonce_start],
            "cached key should reuse salt across saves"
        );
        assert_eq!(&first_bytes[salt_start..nonce_start], derived.salt());
        assert_ne!(
            &first_bytes[nonce_start..HEADER_LEN],
            &second_bytes[nonce_start..HEADER_LEN],
            "each save must use a fresh random nonce"
        );

        let reopened = open_encrypted_connection(&tmp, "cached-pass").unwrap();
        let (total, _) = db::count_bookmarks(&reopened).unwrap();
        assert_eq!(total, 2);

        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn serialize_sqlite_bytes_skips_vacuum_for_small_freelist() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        let padding = "x".repeat(500);
        let mut ids = Vec::new();
        for i in 0..40 {
            let id = db::create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: format!("Item {i} {padding}"),
                    url: format!("https://example.com/small-freelist/{i}"),
                    folder_id: None,
                    notes: None,
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec!["tag".to_string()],
                },
            )
            .unwrap();
            ids.push(id);
        }
        // Delete rows directly so incremental_vacuum does not clear the freelist before our check.
        for id in ids.into_iter().take(30) {
            conn.execute("DELETE FROM bookmarks WHERE id = ?1", [id])
                .unwrap();
        }
        let freelist_before: i64 = conn
            .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
            .unwrap();
        assert!(
            freelist_before > 0 && freelist_before < AUTO_VACUUM_MIN_FREELIST_PAGES,
            "expected small non-zero freelist, got {freelist_before}"
        );

        let _ = serialize_sqlite_bytes(&mut conn).unwrap();
        let freelist_after: i64 = conn
            .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
            .unwrap();
        assert!(
            freelist_after > 0,
            "routine serialize_sqlite_bytes should skip VACUUM for small freelist"
        );

        db::compact_db(&conn).unwrap();
        let freelist_compacted: i64 = conn
            .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(freelist_compacted, 0);
    }

    #[test]
    fn atomic_write_replaces_file_with_0o600_and_cleans_up_on_error() {
        let dir = std::env::temp_dir().join(format!(
            "bookmarks_atomic_write_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let target = dir.join("vault.db");
        atomic_write(&target, b"first").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");
        atomic_write(&target, b"second").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Rename fails when target is an existing directory; no .tmp should remain.
        let bad_target = dir.join("dir_target");
        fs::create_dir_all(&bad_target).unwrap();
        assert!(atomic_write(&bad_target, b"data").is_err());

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "leftover tmp files: {leftovers:?}");

        let _ = fs::remove_dir_all(&dir);
    }
}
