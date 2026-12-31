#!/bin/bash
# Installs the media site: the collector on this host, the page and its address on the web host. Safe to run again.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
reels="$(basename "$(< /etc/andy-studio/reels.url)")"
[[ "$reels" == reels-* ]] || { echo "The reels folder is not known." >&2; exit 1; }
install -d -m 0755 /opt/lakeside-media
install -d -m 0700 /var/lib/lakeside-media
install -m 0644 "$here/../build.py" "$here/refresh.sh" /opt/lakeside-media/
install -m 0644 "$here/lakeside-media.service" "$here/lakeside-media.timer" /etc/systemd/system/
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
sed "s/@REELS@/$reels/" "$here/media.caddy" > "$work/media.caddy"
ssh -o BatchMode=yes lakeside-us 'sudo -n install -d -m 0755 /srv/lakeside-media'
export RSYNC_RSH="ssh -o BatchMode=yes"
rsync -t --no-owner --no-group --chmod=F644 --rsync-path='sudo -n rsync' "$here/../site/index.html" lakeside-us:/srv/lakeside-media/index.html
rsync -t --no-owner --no-group --chmod=F644 --rsync-path='sudo -n rsync' "$work/media.caddy" lakeside-us:/etc/caddy/media.caddy
# The address goes live only when the whole configuration still reads well.
ssh -o BatchMode=yes lakeside-us 'sudo -n bash -s' <<'REMOTE'
set -euo pipefail
cd /etc/caddy
grep -qxF 'import /etc/caddy/media.caddy' Caddyfile || { cp -p Caddyfile "Caddyfile.bak-before-media-$(date -u +%Y%m%dT%H%M%SZ)"; printf 'import /etc/caddy/media.caddy\n' >> Caddyfile; }
if ! caddy validate --config Caddyfile --adapter caddyfile > /tmp/media-caddy.log 2>&1; then
  tail -5 /tmp/media-caddy.log >&2
  sed -i '\#^import /etc/caddy/media.caddy$#d' Caddyfile
  exit 1
fi
systemctl reload caddy
REMOTE
systemctl daemon-reload
systemctl enable -q --now lakeside-media.timer
systemctl start lakeside-media.service
echo "https://media.lakesidegames.net"
