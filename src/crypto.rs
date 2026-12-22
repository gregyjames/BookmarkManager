use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;

use argon2::Argon2;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use rusqlite::{Connection, MAIN_DB};

use crate::db;
use crate::error::AppError;

const MAGIC_V1: &[u8; 8] = b"BMKENC01";
const MAGIC_V2: &[u8; 8] = b"BMKENC02";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const HEADER_LEN: usize = MAGIC_V2.len() + SALT_LEN + NONCE_LEN;

pub fn is_encrypted_file(path: &Path) -> Result<bool, AppError> {
    if !path.exists() {
        return Ok(false);
    }
    let mut file = File::open(path)?;
    let mut buf = [0u8; 8];
    let n = file.read(&mut buf)?;
    Ok(n == MAGIC_V2.len() && (&buf == MAGIC_V2 || &buf == MAGIC_V1))
}

fn derive_key(passphrase: &str, salt: &[u8; SALT_LEN]) -> Result<[u8; 32], AppError> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|e| AppError::InvalidInput(format!("Key derivation failed: {e}")))?;
    Ok(key)
}

pub fn encrypt_bytes(plaintext: &[u8], passphrase: &str) -> Result<Vec<u8>, AppError> {
    if passphrase.is_empty() {
        return Err(AppError::InvalidInput(
            "Passphrase cannot be empty.".to_string(),
        ));
    }
    let mut salt = [0u8; SALT_LEN];
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut salt)
        .map_err(|e| AppError::InvalidInput(format!("Random generation failed: {e}")))?;
    getrandom::getrandom(&mut nonce_bytes)
        .map_err(|e| AppError::InvalidInput(format!("Random generation failed: {e}")))?;

    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(plaintext)
        .map_err(|e| AppError::InvalidInput(format!("Compression failed: {e}")))?;
    let compressed = encoder
        .finish()
        .map_err(|e| AppError::InvalidInput(format!("Compression failed: {e}")))?;

    let key = derive_key(passphrase, &salt)?;
    let cipher = XChaCha20Poly1305::new((&key).into());
    let nonce = XNonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, compressed.as_slice())
        .map_err(|_| AppError::InvalidInput("Encryption failed.".to_string()))?;

    let mut out = Vec::with_capacity(HEADER_LEN + ciphertext.len());
    out.extend_from_slice(MAGIC_V2);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn decrypt_bytes(data: &[u8], passphrase: &str) -> Result<Vec<u8>, AppError> {
    if data.len() < HEADER_LEN {
        return Err(AppError::InvalidInput(
            "File is not a valid encrypted bookmarks database.".to_string(),
        ));
    }
    let magic = &data[..MAGIC_V2.len()];
    let is_v2 = magic == MAGIC_V2;
    let is_v1 = magic == MAGIC_V1;
    if !is_v2 && !is_v1 {
        return Err(AppError::InvalidInput(
            "File is not a valid encrypted bookmarks database.".to_string(),
        ));
    }
    let mut salt = [0u8; SALT_LEN];
    salt.copy_from_slice(&data[MAGIC_V2.len()..MAGIC_V2.len() + SALT_LEN]);
    let nonce_start = MAGIC_V2.len() + SALT_LEN;
    let nonce = XNonce::from_slice(&data[nonce_start..HEADER_LEN]);
    let ciphertext = &data[HEADER_LEN..];

    let key = derive_key(passphrase, &salt)?;
    let cipher = XChaCha20Poly1305::new((&key).into());
    let decrypted = cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| AppError::InvalidInput("Incorrect passphrase.".to_string()))?;

    if is_v2 {
        let mut decoder = ZlibDecoder::new(Cursor::new(&decrypted));
        let mut plaintext = Vec::new();
        decoder
            .read_to_end(&mut plaintext)
            .map_err(|e| AppError::InvalidInput(format!("Decompression failed: {e}")))?;
        Ok(plaintext)
    } else {
        Ok(decrypted)
    }
}

pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), AppError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("bookmarks.db");
    let tmp_path = parent.join(format!(".{file_name}.tmp"));

    {
        let mut file = File::create(&tmp_path)?;
        file.write_all(data)?;
        file.sync_all()?;
    }
    fs::rename(&tmp_path, path)?;
    Ok(())
}

pub fn load_sqlite_from_bytes(plaintext: &[u8]) -> Result<Connection, AppError> {
    let mut conn = Connection::open_in_memory()?;
    conn.deserialize_read_exact(MAIN_DB, Cursor::new(plaintext), plaintext.len(), false)?;
    db::init_db(&conn)?;
    Ok(conn)
}

pub fn serialize_sqlite_bytes(conn: &mut Connection) -> Result<Vec<u8>, AppError> {
    let freelist: i64 = conn
        .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
        .unwrap_or(0);
    if freelist > 0 {
        let _ = conn.execute_batch("VACUUM;");
    }
    let data = conn.serialize(MAIN_DB)?;
    Ok(data.to_vec())
}

pub fn open_encrypted_connection(path: &Path, passphrase: &str) -> Result<Connection, AppError> {
    let raw = fs::read(path)?;
    let plaintext = decrypt_bytes(&raw, passphrase)?;
    load_sqlite_from_bytes(&plaintext)
}

pub fn save_encrypted_connection(
    conn: &mut Connection,
    path: &Path,
    passphrase: &str,
) -> Result<(), AppError> {
    let plaintext = serialize_sqlite_bytes(conn)?;
    let encrypted = encrypt_bytes(&plaintext, passphrase)?;
    atomic_write(path, &encrypted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{self, CreateBookmarkInput};

    #[test]
    fn encrypt_and_decrypt_roundtrip() {
        let msg = b"hello bookmarks secret";
        let enc = encrypt_bytes(msg, "correct horse battery staple").unwrap();
        assert_eq!(&enc[..MAGIC_V2.len()], MAGIC_V2);
        assert_ne!(&enc[HEADER_LEN..], msg);
        let dec = decrypt_bytes(&enc, "correct horse battery staple").unwrap();
        assert_eq!(dec, msg);
    }

    #[test]
    fn decrypt_supports_legacy_v1_uncompressed_format() {
        let msg = b"legacy v1 bookmarks payload";
        let passphrase = "legacy-password";
        let salt = [7u8; SALT_LEN];
        let nonce_bytes = [3u8; NONCE_LEN];
        let key = derive_key(passphrase, &salt).unwrap();
        let cipher = XChaCha20Poly1305::new((&key).into());
        let ct = cipher
            .encrypt(XNonce::from_slice(&nonce_bytes), msg.as_ref())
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
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec!["reading".to_string(), "reference".to_string()],
                },
            )
            .unwrap();
            ids.push(id);
        }
        for id in ids.into_iter().take(25) {
            db::delete_bookmark(&conn, id).unwrap();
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
        assert_eq!(decrypted, raw_sqlite);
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
        let tmp = std::env::temp_dir().join(format!(
            "bookmarks_crypto_test_{}.db",
            std::process::id()
        ));
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        db::create_bookmark(
            &mut conn,
            &CreateBookmarkInput {
                title: "Secret Link".to_string(),
                url: "https://example.com/secret".to_string(),
                folder_id: None,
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
        let reopened = load_sqlite_from_bytes(&decrypt_bytes(&enc_new, "new-pass").unwrap()).unwrap();
        let (total, _) = db::count_bookmarks(&reopened).unwrap();
        assert_eq!(total, 1);
    }
}
