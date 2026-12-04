#!/usr/bin/env bash
# Downloads KaTeX (MIT) into canvasweb/vendor/katex/ for the canvas renderer (iPad bundle and PC viewer).
# Not committed: CI runs this before building; run it once locally before using the PC viewer.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ver="${KATEX_VERSION:-0.19.1}"
out="$here/canvasweb/vendor/katex"
if [[ -f "$out/katex.min.js" && "$(cat "$out/VERSION" 2>/dev/null)" == "$ver" ]]; then echo "katex $ver present"; exit 0; fi
tmp="$(mktemp -d)"
curl -fsSL --retry 3 -o "$tmp/katex.tgz" "https://registry.npmjs.org/katex/-/katex-$ver.tgz"
tar -xzf "$tmp/katex.tgz" -C "$tmp" package/dist
rm -rf "$out" && mkdir -p "$out/fonts"
cp "$tmp/package/dist/katex.min.js" "$tmp/package/dist/katex.min.css" "$out/"
cp "$tmp/package/dist/fonts/"*.woff2 "$out/fonts/"
echo "$ver" > "$out/VERSION"
rm -rf "$tmp"
echo "katex $ver -> $out"
