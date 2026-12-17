#!/usr/bin/env bash
# AHDGame release preparation: land development -> staging when checks pass,
# then open one staging -> main PR for Andy to request Developer approval.
# Timer: ahd-auto-promote.timer (every 3 min). One tick does at most one action
# per hop and always exits; it never waits longer than about a minute.
#
# Why: 2026-11-17 ship-latency audit. Median dev-merge -> live was 2.2 h
# (target 25 min), and the biggest share was changes sitting on development
# until someone promoted them (two overnight gaps of 13 and 16 h).
#
# Holds (leaves the PR open, files one kanban card per head SHA and reason):
#   - a required check failed, or the PR has conflicts
#   - the PR is a draft or carries the label "hold"
# Off switch: touch /etc/lakeside-platform/ahd-auto-promote.off
#
# Usage: ahd-auto-promote.sh [--dry-run]
set -uo pipefail
export PATH="/root/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
R=lakesidegamedev/AHDGame
OWNER=${R%%/*}
STATE=/var/lib/ahd-auto-promote
MIRROR=$STATE/AHDGame.git
OFF=/etc/lakeside-platform/ahd-auto-promote.off
DRY=0; [ "${1:-}" = --dry-run ] && DRY=1
mkdir -p "$STATE"

log() { echo "[$(date -u +%H:%M:%SZ)] $*"; }
[ -e "$OFF" ] && { log "off switch present ($OFF); doing nothing"; exit 0; }

exec 9>"$STATE/lock"
flock -n 9 || { log "previous tick still running"; exit 0; }

# Fetch-only mirror for exact diffs (the compare API truncates file lists).
if [ ! -d "$MIRROR" ]; then
  git clone -q --bare --filter=blob:none "https://github.com/$R.git" "$MIRROR" || { log "mirror clone failed"; exit 1; }
fi
timeout 120 git --git-dir="$MIRROR" fetch -q --prune origin \
  '+refs/heads/development:refs/heads/development' \
  '+refs/heads/staging:refs/heads/staging' \
  '+refs/heads/main:refs/heads/main' || { log "fetch failed"; exit 1; }
g() { git --git-dir="$MIRROR" "$@"; }

# Report a hold once per (hop, head sha, reason) as a kanban card.
report() { # HOP SHA REASON DETAIL
  local key; key=$(printf '%s|%s|%s' "$1" "$2" "$3" | sha1sum | cut -c1-16)
  grep -qx "$key" "$STATE/reported" 2>/dev/null && return
  log "HOLD $1 ${2:0:12}: $3"
  [ "$DRY" = 1 ] && return
  local args
  args=$(python3 -c 'import json,sys; print(json.dumps({"actor":"ahd-auto-promote","product":"ahd","area":"releases","class":"issue","kind":"ops","impact":"high","lane":"next","title":sys.argv[1],"detail":sys.argv[2]}))' \
    "Auto-promote held $1 at ${2:0:12}: $3" "$4")
  timeout 60 /root/bin/mcpcall.sh ops-knowledge kanban_add "$args" >/dev/null 2>&1 \
    && echo "$key" >> "$STATE/reported" || log "kanban report failed (will retry next tick)"
}

open_pr() { # BASE HEAD -> "number|draft|labels|headsha" (non-whitespace separator: empty labels must not collapse)
  timeout 30 gh api "repos/$R/pulls?state=open&base=$1&head=$OWNER:$2" \
    --jq '.[0] | select(.) | [.number, .draft, ([.labels[].name]|join(",")), .head.sha] | map(tostring) | join("|")' 2>/dev/null
}

# One hop. Returns 0 when this hop is idle (nothing to ship and no PR open),
# 1 when it is busy, so the next hop waits behind it.
hop() { # BASE HEAD
  local base=$1 head=$2 name="$2->$1" pr n draft labels hsha out rc changed
  pr=$(open_pr "$base" "$head") || { log "could not read $name PR"; return 1; }
  if [ -n "$pr" ]; then
    IFS='|' read -r n draft labels hsha <<< "$pr"
    [[ "$hsha" =~ ^[0-9a-f]{40}$ ]] || { log "$name #$n: could not read the PR head sha ($pr)"; return 1; }
    if [ "$draft" = true ] || [[ ",$labels," == *",hold,"* ]]; then
      log "$name #$n is draft or labelled hold; leaving it"; return 1
    fi
    if [ "$base" = main ]; then
      log "$name #$n waits for Developer approval of the production release"
      return 1
    fi
    out=$(/root/bin/ahd-wait-required.sh "$n" 1 2>&1); rc=$?
    case "$rc" in
      0) ;;
      2) log "$name #$n required checks pending: $(tail -2 <<< "$out" | head -1)"; return 1 ;;
      1) report "$name" "$hsha" "required check failed (PR #$n)" "$(tail -3 <<< "$out")
https://github.com/$R/pull/$n"; return 1 ;;
      3) report "$name" "$hsha" "PR #$n conflicted or closed" "$(tail -2 <<< "$out")
https://github.com/$R/pull/$n"; return 1 ;;
      *) log "$name #$n waiter rc=$rc"; return 1 ;;
    esac
    log "$name #$n green at ${hsha:0:12}; merging"
    [ "$DRY" = 1 ] && return 1
    if out=$(timeout 60 gh api -X PUT "repos/$R/pulls/$n/merge" -f merge_method=merge -f sha="$hsha" --jq .sha 2>&1); then
      log "$name #$n merged as ${out:0:12}"
    else
      log "$name #$n merge failed: $out"
    fi
    return 1
  fi

  # No PR open: is there content to ship? Merge commits alone do not count.
  changed=$(g diff --name-only "$base...$head" | head -1)
  [ -z "$changed" ] && return 0
  local body
  body=$(printf 'Automatic promote by ahd-auto-promote (merge commit, never squash).\n\n'; g log --no-merges --format='- %s' "$base..$head" | head -60)
  log "$name: content to ship, opening PR"
  [ "$DRY" = 1 ] && return 1
  out=$(timeout 60 gh api "repos/$R/pulls" -f base="$base" -f head="$head" \
    -f title="chore(release): promote $head to $base" -f body="$body" --jq .number 2>&1) \
    && log "$name opened #$out" || log "$name open failed: $out"
  return 1
}

# Hold staging steady while a production PR exists or is about to be opened.
# Development stays available for new fixes while that batch awaits approval.
production=$(open_pr main staging) || { log "could not read open production PR"; exit 1; }
if [ -n "$production" ] || ! g diff --quiet "main...staging"; then
  hop main staging
else
  hop staging development
fi
exit 0
