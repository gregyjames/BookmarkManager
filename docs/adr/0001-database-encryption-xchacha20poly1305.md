# 0001: Pure-Rust Database Encryption with XChaCha20-Poly1305 and BMKENC03

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

Evermark stores bookmark libraries in local SQLite files with optional passphrase encryption. While a vault is unlocked, the derived encryption key is cached in memory so routine edits do not re-run key derivation on every save. Each save serializes the in-memory SQLite database, compresses it, encrypts it with a fresh random nonce, and atomically replaces the file on disk.

We needed an encryption design that:
- Compiles cleanly cross-platform (macOS and Windows) without native C/OpenSSL dependencies.
- Tolerates frequent random-nonce encryption under a reused derived key.
- Detects wrong passphrases, corruption, and header tampering/downgrades.
- Remains immune to silent parameter changes in future KDF crate upgrades.

## Decision

1. **Pure-Rust whole-file AEAD (`XChaCha20Poly1305`):** Use `rusqlite`'s `serialize` feature to dump the in-memory SQLite database, compress with zlib (`flate2`), and encrypt the payload with `chacha20poly1305::XChaCha20Poly1305` using a 24-byte (192-bit) random nonce from `getrandom`.
2. **Pinned Argon2id parameters:** Explicitly construct `Argon2id` `v0x13` with `m_cost = 19 * 1024` KiB, `t_cost = 2`, `p_cost = 1`, and `output_len = 32` bytes (matching `argon2 0.6` defaults) instead of calling `Argon2::default()`.
3. **Versioned header with AAD (`BMKENC03`):**
   ```text
   [ 8 bytes: "BMKENC03" ] [ 16 bytes: Argon2 salt ] [ 24 bytes: XChaCha20 nonce ] [ ciphertext + 16-byte Poly1305 tag ]
   ```
   Pass the 48-byte `magic || salt || nonce` header as Associated Data (`Payload { msg, aad }`) so version downgrades or header byte mutations fail AEAD verification.

## Alternatives Considered

- **SQLCipher / `sqlite3mc`:** Page-level encryption only pays off for very large databases (hundreds of MBs). For typical bookmark vaults, the C/OpenSSL build complexity outweighs the benefit.
- **AES-256-GCM:** Its 96-bit nonce is less forgiving with random nonces under a cached key, and it relies on AES-NI for fast constant-time performance.
- **AES-256-GCM-SIV:** Provides nonce-misuse resistance, but `XChaCha20Poly1305`'s 192-bit random nonce already makes collisions negligible while staying simpler and faster in software.

## Consequences

- **Positive:** Pure-Rust cross-platform builds, constant-time software performance, negligible nonce-collision risk across repeated saves, cryptographic binding of format version/salt/nonce to ciphertext, and protection against future `argon2` default changes.
- **Compatibility:** `decrypt_bytes_with_key` continues to accept `BMKENC01` (uncompressed, no AAD) and `BMKENC02` (zlib-compressed, no AAD). Existing vaults transparently upgrade to `BMKENC03` on the next write (or via Compact Database / Change Passphrase).
- **Trade-off:** Older builds (v1.3.0 and earlier) do not recognize `BMKENC03` once a vault has been upgraded.
