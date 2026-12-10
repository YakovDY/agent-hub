#!/bin/sh
# Builds HubShell.app next to this script with the preinstalled swiftc (Command Line Tools only;
# no Xcode, no Rust). Output is git-ignored.
set -e
cd "$(dirname "$0")"
mkdir -p HubShell.app/Contents/MacOS
cat > HubShell.app/Contents/Info.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>local.agenthub.fb44probe</string>
  <key>CFBundleName</key><string>HubShell</string>
  <key>CFBundleExecutable</key><string>HubShell</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
swiftc -O main.swift -o HubShell.app/Contents/MacOS/HubShell -framework Cocoa -framework WebKit
codesign --force --sign - HubShell.app
echo "built $(pwd)/HubShell.app"
