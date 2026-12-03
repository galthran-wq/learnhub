#!/usr/bin/env python3
"""Print the UDID of an available iPad simulator on the newest iOS runtime.

Reads `xcrun simctl list devices available -j` from stdin. Prefers models in
PREFERRED order, otherwise the first iPad. Diagnostics go to stderr.
"""
import json, re, sys

PREFERRED = ["iPad Pro 13-inch (M5)", "iPad Pro 13-inch (M4)", "iPad Pro 11-inch (M5)",
             "iPad Pro 11-inch (M4)", "iPad Air 13-inch (M3)", "iPad Air 13-inch (M2)",
             "iPad (A16)", "iPad (10th generation)"]

def runtime_version(key: str):
    m = re.search(r"iOS-(\d+)-(\d+)(?:-(\d+))?$", key)
    return tuple(int(x or 0) for x in m.groups()) if m else None

data = json.load(sys.stdin)["devices"]
runtimes = sorted(((runtime_version(k), k) for k in data if runtime_version(k)), reverse=True)
for ver, key in runtimes:
    ipads = [d for d in data[key] if d.get("isAvailable") and d["name"].startswith("iPad")]
    if not ipads:
        continue
    ipads.sort(key=lambda d: PREFERRED.index(d["name"]) if d["name"] in PREFERRED else len(PREFERRED))
    d = ipads[0]
    print(f"Selected {d['name']} on {key} ({d['udid']})", file=sys.stderr)
    print(d["udid"])
    sys.exit(0)
print("No available iPad simulator found", file=sys.stderr)
sys.exit(1)
