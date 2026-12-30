#!/bin/bash
# Picks the newest iPhone simulator and starts it in the background. simulator.sh then uses the same one.
set -euo pipefail
mkdir -p build
xcrun simctl list devices available -j | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next(v["udid"] for k,vs in sorted(d["devices"].items(), reverse=True) if "iOS" in k for v in vs if v["name"].startswith("iPhone")))' > build/simulator-id
nohup xcrun simctl bootstatus "$(cat build/simulator-id)" -b > build/simulator-boot.log 2>&1 &
