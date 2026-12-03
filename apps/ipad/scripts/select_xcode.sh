#!/usr/bin/env bash
# Select the newest stable (non-beta, non-RC) Xcode installed on the runner.
# Override with XCODE_VERSION=16.4 (etc.) to pin.
set -euo pipefail
if [[ -n "${XCODE_VERSION:-}" ]]; then
  path="/Applications/Xcode_${XCODE_VERSION}.app"
else
  path=$(ls -d /Applications/Xcode_*.app | grep -viE 'beta|release_candidate|_rc' \
         | sed -E 's#.*/Xcode_(.*)\.app#\1 &#' | sort -V | tail -1 | cut -d' ' -f2)
fi
echo "Installed Xcodes:"; ls -d /Applications/Xcode*.app
echo "Selecting $path"
sudo xcode-select -s "$path/Contents/Developer"
xcodebuild -version
