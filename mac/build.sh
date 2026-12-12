#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
python=/opt/homebrew/bin/python3
if [[ ! -x "$python" ]]; then python=/usr/local/bin/python3; fi
"$python" -c 'import sys; assert sys.version_info >= (3,10), "Python >= 3.10 required"'
mkdir -p build
stage=$(mktemp -d "$PWD/build/assemble.XXXXXXXX")
app="$stage/ClipLoom.app"
r="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$r/vendor"
cp mac/Info.plist "$app/Contents/"
cp mac/{launch,bili}.py "$r/"
cp -R extension "$r/"
if [[ -n "${CLIPLOOM_SITE:-}" ]]; then
  cp -R "$CLIPLOOM_SITE"/{yt_dlp,imageio_ffmpeg} "$CLIPLOOM_SITE"/{yt_dlp,imageio_ffmpeg}-*.dist-info "$r/vendor/"
  find "$r/vendor" -type d -name __pycache__ -prune -exec rm -r {} +
else
  "$python" -m pip install --disable-pip-version-check --no-compile --only-binary=:all: --target "$r/vendor" -r mac/requirements.txt
fi
"$python" -I -B "$r/launch.py" --check
swiftc -parse-as-library -O -module-cache-path "$PWD/build/cache" mac/ClipLoom.swift -o "$app/Contents/MacOS/ClipLoom"
"$app/Contents/MacOS/ClipLoom" --check
codesign --force --sign - "$app"
codesign --verify --strict "$app"
if [[ -e build/ClipLoom.app ]]; then mv build/ClipLoom.app "$stage/previous.app"; fi
mv "$app" build/
echo "Built $PWD/build/ClipLoom.app"
