# Bookmarks Manager Firefox Extension

A Manifest V3 Firefox extension that saves the active tab straight into the running Bookmarks Manager desktop app (including encrypted, unlocked databases) via a loopback-only HTTP bridge (`127.0.0.1:47821`).

## Quick Install (Temporary)
1. Start the Bookmarks Manager desktop app (`cargo run`).
2. In Firefox, open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `extension/manifest.json`.
4. In the desktop app sidebar footer, click **Extension token** to copy your local bridge token.
5. Click the extension toolbar icon (or press `Alt+Shift+B`), paste the token, and click **Save & connect**.

## Security
- The desktop bridge binds exclusively to `127.0.0.1:47821`.
- Every request requires the `X-Bookmarks-Token` header stored in `~/.config/bookmarks/bridge.token` (`0600` permissions).
- CORS only permits `moz-extension://` and `chrome-extension://` origins.
