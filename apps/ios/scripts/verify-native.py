#!/usr/bin/env python3
"""Check capabilities and the embedded extension in the actual built application."""
import os
import plistlib
import sys
from pathlib import Path

app = Path(sys.argv[1])
scheme = sys.argv[2] if len(sys.argv) > 2 else 'LakesideOps'
with (app / 'Info.plist').open('rb') as file:
    info = plistlib.load(file)

if scheme == 'Andy':
    assert info.get('CFBundleDisplayName') == 'Andy', 'Andy display name missing'
    expected_bundle = os.environ.get('EXPECTED_BUNDLE_ID', 'net.lakesidegames.andy')
    assert info.get('CFBundleIdentifier') == expected_bundle, 'Andy bundle identifier changed'
    schemes = {
        row
        for item in info.get('CFBundleURLTypes', [])
        for row in item.get('CFBundleURLSchemes', [])
    }
    assert 'andy' in schemes, 'Andy URL scheme missing'
    for key in ['NSMicrophoneUsageDescription', 'NSSpeechRecognitionUsageDescription', 'NSCameraUsageDescription']:
        assert info.get(key), 'Andy is missing ' + key
    assert 'audio' in info.get('UIBackgroundModes', []), 'Andy voice would stop in the background'
    widgets = list((app / 'PlugIns').glob('*.appex'))
    assert [row.name for row in widgets] == ['AndyWidgets.appex'], 'Andy should bundle only his own widget'
    with (widgets[0] / 'Info.plist').open('rb') as file:
        widget = plistlib.load(file)
    assert widget['NSExtension']['NSExtensionPointIdentifier'] == 'com.apple.widgetkit-extension'
    assert widget['CFBundleIdentifier'] == expected_bundle + '.widgets', 'Andy widget identifier changed'
    for key in ['CFBundleVersion', 'CFBundleShortVersionString']:
        assert widget[key] == info[key], 'Andy app and widget versions differ: ' + key
    print('Verified Andy name, identifiers, permissions, deep links and widget.')
    sys.exit(0)

assert info.get('NSSupportsLiveActivities') is True, 'Live Activities capability missing'
assert any('lakesideops' in row.get('CFBundleURLSchemes', []) for row in info.get('CFBundleURLTypes', [])), 'Widget URL scheme missing'
extensions = list((app / 'PlugIns').glob('*.appex'))
assert len(extensions) == 1, 'Keir widget extension missing'
with (extensions[0] / 'Info.plist').open('rb') as file:
    widget = plistlib.load(file)
assert widget['NSExtension']['NSExtensionPointIdentifier'] == 'com.apple.widgetkit-extension'
assert widget['CFBundleIdentifier'] == info['CFBundleIdentifier'] + '.widgets'
for key in ['CFBundleVersion', 'CFBundleShortVersionString']:
    assert widget[key] == info[key], 'App and widget versions differ: ' + key
print('Verified native capabilities, deep links, widget embedding and matching versions.')
