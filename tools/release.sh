#!/bin/bash
# Makes a VIQCAD release for GitHub: sets the version, builds app.js and VIQCAD.app, and zips the app as
# dist/VIQCAD-<version>.zip, the file a GitHub release must carry for "Check for Updates…" to install it.
#
#   bash tools/release.sh 1.1.0 [owner/repo]
#
# The repository defaults to this checkout's GitHub "origin" remote. Afterwards: commit, tag v<version>, push, and
# create the GitHub release v<version> with the zip attached (the script prints the exact steps, and does them itself
# if the GitHub CLI "gh" is installed and signed in, after asking).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
VERSION="${1:-}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || { echo "usage: bash tools/release.sh <version like 1.1.0> [owner/repo]" >&2; exit 1; }

REPO="${2:-}"
if [ -z "$REPO" ]; then
  url="$(git remote get-url origin 2>/dev/null || true)"
  REPO="$(printf '%s' "$url" | sed -E -n 's#^(https://github\.com/|git@github\.com:)([^/]+/[^/]+)$#\2#p' | sed -E 's#\.git$##')"
fi
[[ "$REPO" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]] || { echo "Which GitHub repository? Pass owner/repo, or add the GitHub remote as origin first." >&2; exit 1; }

PL="$ROOT/native/Info.plist"
PB=/usr/libexec/PlistBuddy
OLD="$($PB -c 'Print :CFBundleShortVersionString' "$PL")"
newer="$(printf '%s\n%s\n' "$OLD" "$VERSION" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)"
if [ "$VERSION" = "$OLD" ] || [ "$newer" != "$VERSION" ]; then
  echo "Version $VERSION must be newer than the current $OLD (apps only update to a higher number)." >&2; exit 1
fi
BUILD="$($PB -c 'Print :CFBundleVersion' "$PL")"
$PB -c "Set :CFBundleShortVersionString $VERSION" "$PL"
$PB -c "Set :CFBundleVersion $((BUILD + 1))" "$PL"
$PB -c "Set :VIQCADUpdateRepo $REPO" "$PL"
sed -i '' -E "s/^  \"version\": \"[^\"]*\"/  \"version\": \"$VERSION\"/" package.json

echo "== building app.js"
node tools/build.mjs
OUTDIR="$ROOT/dist/VIQCAD-$VERSION"
rm -rf "$OUTDIR" "$ROOT/dist/VIQCAD-$VERSION.zip"
mkdir -p "$OUTDIR"
echo "== building VIQCAD.app"
VIQCAD_BUNDLE_PARTS=0 APP_OUT="$OUTDIR" bash tools/make-app.sh
APP="$OUTDIR/VIQCAD.app"

# checks: the version and repository are baked in, the signature holds, and no private Claude key went in
[ "$($PB -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")" = "$VERSION" ]
[ "$($PB -c 'Print :VIQCADUpdateRepo' "$APP/Contents/Info.plist")" = "$REPO" ]
codesign --verify --deep --strict "$APP"
[ ! -e "$APP/Contents/Resources/web/bridge-config.js" ]
# VEX's part models are VEX's to share, not ours: the release must hold none of them (people make their own in the app)
[ "$(ls "$APP/Contents/Resources/web/parts")" = "catalog.js" ] || { echo "error: part files in the app" >&2; exit 1; }
[ ! -e "$APP/Contents/Resources/web/assets" ] || { echo "error: assets (made from VEX models) in the app" >&2; exit 1; }
! grep -rlq 'CAD_PART("' "$APP/Contents/Resources" || { echo "error: a part model in the app" >&2; exit 1; }
[ -f "$APP/Contents/Resources/web/lib/occt/occt-wasm.js" ]

ZIP="$ROOT/dist/VIQCAD-$VERSION.zip"
ditto -c -k --norsrc --noextattr --noacl --keepParent "$APP" "$ZIP"
echo
echo "Release file: $ZIP ($(du -h "$ZIP" | cut -f1), sha256 $(shasum -a 256 "$ZIP" | cut -d' ' -f1))"
echo
echo "Next:"
echo "  git add -A && git commit -m \"VIQCAD $VERSION\""
echo "  git tag v$VERSION && git push origin HEAD --tags"
echo "  On https://github.com/$REPO/releases/new choose tag v$VERSION, title \"VIQCAD $VERSION\","
echo "  write what's new, attach dist/VIQCAD-$VERSION.zip (keep that exact name) and publish."
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  read -r -p "gh is signed in: commit, tag, push and publish the release now? [y/N] " yn
  if [ "$yn" = "y" ] || [ "$yn" = "Y" ]; then
    git add -A && git commit -m "VIQCAD $VERSION" && git tag "v$VERSION" && git push origin HEAD --tags
    gh release create "v$VERSION" "$ZIP" --repo "$REPO" --title "VIQCAD $VERSION" --generate-notes
  fi
fi
