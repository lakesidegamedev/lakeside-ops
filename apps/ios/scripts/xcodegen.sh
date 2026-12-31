#!/bin/bash
# Puts the project generator on the path of a build machine. Taken from its own
# release and checked, because Homebrew on those machines fails too often.
set -euo pipefail
version=2.49.1
sum=85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b
at="${RUNNER_TEMP:-/tmp}/xcodegen-$version"
if [ ! -x "$at/xcodegen/bin/xcodegen" ]; then
  mkdir -p "$at"
  curl -fsSL --retry 5 --retry-all-errors -o "$at/xcodegen.zip" "https://github.com/yonaskolb/XcodeGen/releases/download/$version/xcodegen.zip"
  echo "$sum  $at/xcodegen.zip" | shasum -a 256 -c -
  unzip -q -o "$at/xcodegen.zip" -d "$at"
fi
if [ -n "${GITHUB_PATH:-}" ]; then echo "$at/xcodegen/bin" >> "$GITHUB_PATH"; fi
"$at/xcodegen/bin/xcodegen" --version
