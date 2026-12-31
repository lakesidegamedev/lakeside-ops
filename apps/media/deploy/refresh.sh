#!/bin/bash
# Collects the numbers here and hands them to the web host.
set -euo pipefail
state=/var/lib/lakeside-media
/usr/bin/python3 -B /opt/lakeside-media/build.py "$state" "$state/data.json"
export RSYNC_RSH="ssh -o BatchMode=yes -o ConnectTimeout=8"
timeout 60 rsync -t --no-owner --no-group --chmod=F644 --rsync-path='sudo -n rsync' "$state/data.json" lakeside-us:/srv/lakeside-media/data.json
