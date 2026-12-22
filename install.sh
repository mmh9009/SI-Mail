#!/bin/bash
# SI-Mail for Mac in one line, without the "unidentified developer" warning:
#   curl -fsSL https://raw.githubusercontent.com/mmh9009/SI-Mail/main/install.sh | bash
set -euo pipefail
[ "$(uname)" = Darwin ] || { echo "This script is for macOS. Downloads: https://github.com/mmh9009/SI-Mail/releases/latest"; exit 1; }
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
echo "Downloading SI-Mail…"
curl -fL --progress-bar -o "$dir/SI-Mail-Mac.pkg" https://github.com/mmh9009/SI-Mail/releases/latest/download/SI-Mail-Mac.pkg
installer -pkg "$dir/SI-Mail-Mac.pkg" -target CurrentUserHomeDirectory
"$HOME/Library/Application Support/SI-Mail/runtime/node" "$HOME/Library/Application Support/SI-Mail/register.mjs" --open
