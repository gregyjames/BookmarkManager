use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;

use argon2::Argon2;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rusqlite::{Connection, MAIN_DB};

use crate::db;
use crate::error::AppError;

const MAGIC: &[u8; 8] = b"BMKENC01";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const HEADER_LEN: usize = MAGIC.len() + SALT_LEN + NONCE_LEN;

pub fn is_encrypted_file(path: &Path) -> Result<bool, AppError> {
    if !path.exists() {
        return Ok(false);
    }
    let mut file = File::open(path)?;
    let mut buf = [0u8; 8];
    let n = file.read(&mut buf)?;
    Ok(n == MAGIC.len() && &buf == MAGIC)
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

    let key = derive_key(passphrase, &salt)?;
    let cipher = XChaCha20Poly1305::new((&key).into());
    let nonce = XNonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|_| AppError::InvalidInput("Encryption failed.".to_string()))?;

    let mut out = Vec::with_capacity(HEADER_LEN + ciphertext.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn decrypt_bytes(data: &[u8], passphrase: &str) -> Result<Vec<u8>, AppError> {
    if data.len() < HEADER_LEN || &data[..MAGIC.len()] != MAGIC {
        return Err(AppError::InvalidInput(
            "File is not a valid encrypted bookmarks database.".to_string(),
        ));
    }
    let mut salt = [0u8; SALT_LEN];
    salt.copy_from_slice(&data[MAGIC.len()..MAGIC.len() + SALT_LEN]);
    let nonce_start = MAGIC.len() + SALT_LEN;
    let nonce = XNonce::from_slice(&data[nonce_start..HEADER_LEN]);
    let ciphertext = &data[HEADER_LEN..];

    let key = derive_key(passphrase, &salt)?;
    let cipher = XChaCha20Poly1305::new((&key).into());
    cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| AppError::InvalidInput("Incorrect passphrase.".to_string()))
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
        assert_eq!(&enc[..MAGIC.len()], MAGIC);
        assert_ne!(&enc[HEADER_LEN..], msg);
        let dec = decrypt_bytes(&enc, "correct horse battery staple").unwrap();
        assert_eq!(dec, msg);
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
}
