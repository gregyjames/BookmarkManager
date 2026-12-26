# Evermark Browser Extension

A cross-browser Manifest V3 extension (Firefox, Chrome, Chromium, Brave, Edge) that connects to the running Evermark desktop app (including encrypted, unlocked databases) via a loopback-only HTTP bridge (`127.0.0.1:47821`).

## Features
- **Already-bookmarked detection & edit-in-place:** The toolbar icon shows a green `✓` badge on saved pages. Opening the popup lets you edit the title, URL, folder, tags, or notes (Markdown supported)—or move the bookmark to Trash.
- **Quote selected text:** Highlight text on any page and right-click → **Add quote to Evermark** to save or append it immediately, or open the popup and click **+ Quote selection** to append it to Notes as a Markdown blockquote.
- **Omnibox search:** Type `bm <query>` in your browser address bar to search your local vault and jump directly to a saved bookmark.
- **Save all tabs in window:** Capture all open `http(s)` tabs in the current window into a new dated folder with optional shared tags.

## Quick Install
### Firefox (Temporary)
1. Start the Evermark desktop app (`cargo run`).
2. In Firefox, open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `extension/manifest.json`.
4. In the desktop app sidebar footer, click **Token** to copy your local bridge token.
5. Click the extension toolbar icon (or press `Alt+Shift+B`), paste the token, and click **Save & connect**.

### Chrome / Chromium / Brave / Edge
Chrome MV3 requires `background.service_worker` instead of `background.scripts`. Use the pre-built Chrome package:
1. Run `task ext:package` (or download `evermark-chrome-extension.zip` from GitHub Releases) and unzip `evermark-chrome-extension.zip`.
2. Start the Evermark desktop app (`cargo run`).
3. Open `chrome://extensions` and enable **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder.
5. Click **Token** in the desktop app sidebar footer, open the extension popup, paste the token, and click **Save & connect**.

## Packaging
Run `task ext:package` from the repository root to build both archives (or `task ext:firefox` / `task ext:chrome` individually):
- `evermark-firefox-extension.zip` (Firefox MV3)
- `evermark-chrome-extension.zip` (Chrome / Chromium MV3 with `service_worker` manifest)

## Security
- The desktop bridge binds exclusively to `127.0.0.1:47821`.
- Every request requires the `X-Bookmarks-Token` header stored in `~/.config/bookmarks/bridge.token` (`0600` permissions).
- CORS only permits `moz-extension://` and `chrome-extension://` origins.
