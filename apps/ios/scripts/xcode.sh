#!/bin/bash
# Older Mac images carry the needed Xcode but do not select it.
set -euo pipefail
sdk() { xcrun --sdk iphoneos --show-sdk-version | cut -d. -f1; }
if [ "$(sdk)" -lt 26 ]; then
  newest=$(find /Applications -maxdepth 1 -name 'Xcode_26*.app' | sort -V | tail -1)
  if [ -z "$newest" ]; then echo '::error::This Mac has no Xcode with the iOS 26 SDK.' >&2; exit 1; fi
  sudo xcode-select --switch "$newest"
fi
xcodebuild -version
if [ "$(sdk)" -lt 26 ]; then echo '::error::The iOS 26 SDK is missing.' >&2; exit 1; fi
