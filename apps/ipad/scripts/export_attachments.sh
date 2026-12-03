#!/usr/bin/env bash
# Export XCTAttachments (screenshots) from an .xcresult into a flat folder,
# renamed to their human-readable attachment names.
# Usage: export_attachments.sh RESULT.xcresult OUT_DIR
set -euo pipefail
result="$1"; out="$2"
mkdir -p "$out"
[[ -d "$result" ]] || { echo "no xcresult at $result"; exit 0; }
raw="$out/.raw"; mkdir -p "$raw"
# Xcode 16+ syntax. (Pre-16 needed `get --legacy` + per-id `export`.)
xcrun xcresulttool export attachments --path "$result" --output-path "$raw"
# manifest.json: [{testIdentifier, attachments:[{exportedFileName, suggestedHumanReadableName, ...}]}]
python3 -I - "$raw" "$out" <<'PY'
import json, os, shutil, sys
raw, out = sys.argv[1], sys.argv[2]
manifest = json.load(open(os.path.join(raw, "manifest.json")))
for test in manifest:
    for a in test.get("attachments", []):
        src = os.path.join(raw, a["exportedFileName"])
        name = a.get("suggestedHumanReadableName") or a["exportedFileName"]
        dst = os.path.join(out, name.replace("/", "_"))
        shutil.copy(src, dst)
        print(f"{test.get('testIdentifier')}: {os.path.basename(dst)}")
PY
cp "$raw/manifest.json" "$out/manifest.json"
rm -rf "$raw"
