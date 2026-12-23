#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
APP="$ROOT/dist/Prolink Lights.app"
NODE_BIN="${NODE_BIN:-$(command -v node)}"

if [ ! -x "$NODE_BIN" ]; then echo "node not found" >&2; exit 1; fi
if [ ! -d "$ROOT/node_modules/alphatheta-connect" ]; then echo "run npm install first" >&2; exit 1; fi

echo "Building icon…"
python3 scripts/make-icon.py "$ROOT/build/AppIcon.icns" >/dev/null

echo "Assembling app bundle…"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/app"
cp macapp/Info.plist "$APP/Contents/Info.plist"
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
cp "$NODE_BIN" "$APP/Contents/Resources/node"
chmod +x "$APP/Contents/Resources/node"

mkdir -p "$APP/Contents/Resources/app"
cp "$ROOT/server.js" "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/README.md" "$APP/Contents/Resources/app/"
cp -R "$ROOT/src" "$ROOT/public" "$APP/Contents/Resources/app/"
rsync -a "$ROOT/node_modules/" "$APP/Contents/Resources/app/node_modules/"

echo "Compiling Swift shell…"
swiftc -O -swift-version 5 -framework Cocoa -framework WebKit \
  macapp/main.swift -o "$APP/Contents/MacOS/ProlinkLights"

echo "Signing ad-hoc…"
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true
echo "Built: $APP"
du -sh "$APP"
