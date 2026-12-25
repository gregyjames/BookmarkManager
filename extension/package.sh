#!/usr/bin/env bash
set -euo pipefail

EXT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$EXT_DIR/.." && pwd)"
OUT_DIR="${1:-$ROOT_DIR}"

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

FIREFOX_ZIP="$OUT_DIR/evermark-firefox-extension.zip"
CHROME_ZIP="$OUT_DIR/evermark-chrome-extension.zip"

rm -f "$FIREFOX_ZIP" "$CHROME_ZIP"

# Package Firefox MV3 zip
(
  cd "$EXT_DIR"
  zip -r "$FIREFOX_ZIP" manifest.json background.js popup.html popup.css popup.js icons \
    -x "*.DS_Store"
)

# Package Chrome MV3 zip (service_worker background, no browser_specific_settings)
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cp -R "$EXT_DIR/icons" "$TMP_DIR/icons"
cp "$EXT_DIR/background.js" "$EXT_DIR/popup.html" "$EXT_DIR/popup.css" "$EXT_DIR/popup.js" "$TMP_DIR/"

python3 - "$EXT_DIR/manifest.json" "$TMP_DIR/manifest.json" <<'PY'
import json
import sys

src, dst = sys.argv[1], sys.argv[2]
with open(src, "r", encoding="utf-8") as f:
    manifest = json.load(f)

manifest["background"] = {"service_worker": "background.js"}
manifest.pop("browser_specific_settings", None)

with open(dst, "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
PY

(
  cd "$TMP_DIR"
  zip -r "$CHROME_ZIP" manifest.json background.js popup.html popup.css popup.js icons \
    -x "*.DS_Store"
)

echo "Built:"
echo "  $FIREFOX_ZIP"
echo "  $CHROME_ZIP"
