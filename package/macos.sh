#!/bin/bash
# Makes dist/Anonymously-<version>.dmg, for both Apple and Intel processors.
# Signs with $SIGN_AS if set, or else only for this Mac to accept that the parts belong together.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export MACOSX_DEPLOYMENT_TARGET=11.0
targets=(aarch64-apple-darwin x86_64-apple-darwin)
rustup target add "${targets[@]}"
for t in "${targets[@]}"; do cargo build --release --locked --target "$t"; done

app=$work/disk/Anonymously.app/Contents
mkdir -p "$app/MacOS" "$app/Resources" dist
for program in anonymously anonymously-window; do
  lipo -create -output "$app/MacOS/$program" "target/${targets[0]}/release/$program" "target/${targets[1]}/release/$program"
done

icons=$work/icon.iconset
mkdir "$icons"
for size in 16 32 128 256 512; do
  sips -z $size $size package/icon.png --out "$icons/icon_${size}x$size.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) package/icon.png --out "$icons/icon_${size}x$size@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Resources/icon.icns"

cat > "$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Anonymously</string>
  <key>CFBundleDisplayName</key><string>Anonymously</string>
  <key>CFBundleIdentifier</key><string>io.github.foxxed909.anonymously</string>
  <key>CFBundleExecutable</key><string>anonymously</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>For dictating messages. The sound is turned into text on this Mac.</string>
</dict></plist>
PLIST
plutil -lint "$app/Info.plist"

codesign --force --sign "${SIGN_AS:--}" "$app/MacOS/anonymously-window"
codesign --force --sign "${SIGN_AS:--}" "$work/disk/Anonymously.app"
codesign --verify --deep --strict "$work/disk/Anonymously.app"
ln -s /Applications "$work/disk/Applications"

# Temporary: macOS calls the image corrupt right after making it. Find out which kinds open.
mkdir -p dist/bad "$work/mount"
opens() {
  if hdiutil attach -nobrowse -readonly -mountpoint "$work/mount" "$1" >"$work/said" 2>&1; then
    hdiutil detach "$work/mount" >/dev/null
  else
    tail -1 "$work/said"
    return 1
  fi
}
try() {
  local name=$1 file=$work/$1.dmg
  shift
  hdiutil create -volname Anonymously -srcfolder "$work/disk" "$@" -ov "$file" >/dev/null
  echo "== $name: $(stat -f %z "$file") bytes, $(hdiutil imageinfo "$file" 2>&1 | grep -m1 -i 'sector count' || echo 'no sector count')"
  if opens "$file"; then echo "== $name opens"; return; fi
  cp "$file" dist/bad/
  echo "== $name does not open. Its last 16000 bytes:"
  tail -c 16000 "$file" | base64 | tr -d '\n'
  echo
  sleep 5
  if opens "$file"; then echo "== $name opens after a while"; fi
}
set +e
find "$work/disk" -type f -exec stat -f '%z %N' {} +
try hfs-zlib -fs HFS+ -format UDZO
try hfs-zlib-again -fs HFS+ -format UDZO
try hfs-lzfse -fs HFS+ -format ULFO
try apfs-zlib -fs APFS -format UDZO
head -c 300000 /dev/urandom > "$work/disk/padding"
try hfs-zlib-larger -fs HFS+ -format UDZO
rm "$work/disk/padding"
set -e
hdiutil create -volname Anonymously -srcfolder "$work/disk" -fs APFS -format UDZO -ov "dist/Anonymously-$version.dmg"
