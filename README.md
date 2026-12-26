[![CI](https://github.com/gregyjames/Evermark/actions/workflows/ci.yml/badge.svg)](https://github.com/gregyjames/Evermark/actions/workflows/ci.yml)
![GitHub Release](https://img.shields.io/github/v/release/gregyjames/Evermark)
![SolidJS](https://img.shields.io/badge/SolidJS-%232c4f7c.svg?logo=solid&logoColor=c8c9cb)
![Three.js](https://img.shields.io/badge/threedotjs-%23000000.svg?logo=threedotjs&logoColor=white)
![Rust](https://img.shields.io/badge/rust-%23000000.svg?logo=rust&logoColor=white)

# <img src="icons/128x128.png" width="40" height="40" align="top" alt="" /> Evermark

A local-first, private bookmark manager built with Rust, Tauri, and SQLite.

Do you use multiple browsers and want a central store for all your bookmarks that you can self-host? Well, this is the tool for you!

![Welcome screen](assets/welcome.jpg)

![Library view with inspector](assets/library.jpg)

## Features

- Local SQLite libraries with optional encryption (Argon2 + ChaCha20-Poly1305)
- Folders, tags, inspector with cover previews, and fast filtering (`#tag`, `site:domain`)
- Import from Firefox JSON or Netscape HTML; export to Netscape HTML
- Companion Manifest V3 browser extension for Firefox and Chromium browsers

## Installation

Download the latest macOS or Windows installer from [GitHub Releases](https://github.com/gregyjames/Evermark/releases). Builds are currently unsigned, so your OS may show a warning on first launch:

- **macOS:** Run `xattr -cr /Applications/Evermark.app` in Terminal, or go to **System Settings → Privacy & Security → Open Anyway**.
- **Windows:** Click **More info → Run anyway** on the SmartScreen prompt.

## Usage

```bash
# Launch the desktop app
cargo run
cargo run -- --db path/to/bookmarks.db

# Import Firefox JSON or Netscape HTML
cargo run -- import <file> [--db <path>]

# Export to Netscape HTML
cargo run -- export <file.html> [--db <path>]

# Run tests
cargo test
```

## Browser Extension

See [`extension/README.md`](extension/README.md) for installation and local bridge details.

## License

Copyright (C) 2026 Greg James

This program is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.

See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for third-party attributions (including [ThreeUI](https://github.com/MengTo/threeui)).
