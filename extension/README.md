# Bookmarks Manager Browser Extension

A cross-browser Manifest V3 extension (Firefox, Chrome, Chromium, Brave, Edge) that connects to the running Bookmarks Manager desktop app (including encrypted, unlocked databases) via a loopback-only HTTP bridge (`127.0.0.1:47821`).

## Features
- **Already-bookmarked detection & edit-in-place:** The toolbar icon shows a green `✓` badge on saved pages. Opening the popup lets you edit the title, URL, folder, or tags—or remove the bookmark.
- **Omnibox search:** Type `bm <query>` in your browser address bar to search your local vault and jump directly to a saved bookmark.
- **Save all tabs in window:** Capture all open `http(s)` tabs in the current window into a new dated folder with optional shared tags.

## Quick Install
### Firefox (Temporary)
1. Start the Bookmarks Manager desktop app (`cargo run`).
2. In Firefox, open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `extension/manifest.json`.
4. In the desktop app sidebar footer, click **Token** to copy your local bridge token.
5. Click the extension toolbar icon (or press `Alt+Shift+B`), paste the token, and click **Save & connect**.

### Chrome / Chromium / Brave / Edge
1. Start the Bookmarks Manager desktop app (`cargo run`).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.
4. Click **Token** in the desktop app sidebar footer, open the extension popup, paste the token, and click **Save & connect**.

## Security
- The desktop bridge binds exclusively to `127.0.0.1:47821`.
- Every request requires the `X-Bookmarks-Token` header stored in `~/.config/bookmarks/bridge.token` (`0600` permissions).
- CORS only permits `moz-extension://` and `chrome-extension://` origins.
