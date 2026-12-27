#!/bin/bash
# Builds VIQCAD.app in the project root. Re-runnable, cwd-independent.
# Optional: WEB_SRC=/some/dir overrides where index.html/app.js/... are copied from.
# VEX's part models are NOT put in the app: people make their own in the app from VEX's download (Get VEX parts).
# VIQCAD_BUNDLE_PARTS=1 puts this computer's parts/ and assets/ in, for a copy you keep to yourself; never share one.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="${WEB_SRC:-$ROOT}"
OUT="${APP_OUT:-$ROOT}/VIQCAD.app"
NATIVE="$ROOT/native"

rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources/web"

swiftc -O -swift-version 5 -parse-as-library -target arm64-apple-macos13 \
  -framework AppKit -framework WebKit \
  "$NATIVE/App.swift" "$NATIVE/Updater.swift" "$NATIVE/PartStore.swift" -o "$OUT/Contents/MacOS/VIQCAD"

W="$OUT/Contents/Resources/web"
for f in index.html app.js app.css; do
  [ -f "$SRC/$f" ] && cp "$SRC/$f" "$W/$f"
done
mkdir -p "$W/parts" "$W/lib"
cp "$SRC/parts/catalog.js" "$W/parts/catalog.js"
rsync -a --delete "$ROOT/lib/" "$W/lib/"          # the STEP reader that turns VEX's download into parts
if [ "${VIQCAD_BUNDLE_PARTS:-0}" = 1 ]; then
  for d in parts assets; do [ -d "$SRC/$d" ] && rsync -a "$SRC/$d/" "$W/$d/"; done
  echo "note: this copy has VEX's part models in it; keep it to yourself" >&2
fi
[ -f "$W/index.html" ] || echo "warning: no index.html found in $SRC" >&2
# the Codex bridge (Node script) — never the browser-mode bridge-config.js: the app passes the token itself
mkdir -p "$OUT/Contents/Resources/bridge"
cp "$ROOT/bridge/codex-bridge.mjs" "$ROOT/bridge/codex.mjs" "$ROOT/bridge/stdio.mjs" "$ROOT/bridge/tools.mjs" "$OUT/Contents/Resources/bridge/"
rm -f "$W/bridge-config.js"

cp "$NATIVE/Info.plist" "$OUT/Contents/Info.plist"
cp "$NATIVE/AppIcon.icns" "$OUT/Contents/Resources/AppIcon.icns"
codesign --force --deep -s - "$OUT"
echo "Built: $OUT"
