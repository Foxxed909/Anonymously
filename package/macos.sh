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

# For empty stretches hdiutil notes a position that means nothing. Now and then it lies past the
# end of the file, and then macOS calls the whole image corrupt. That depends on the contents and
# on the compression, so use the first one that gives an image macOS accepts.
image=dist/Anonymously-$version.dmg
for format in UDZO ULFO ULMO; do
  hdiutil create -volname Anonymously -srcfolder "$work/disk" -fs HFS+ -format $format -ov "$image"
  if hdiutil verify "$image"; then exit; fi
done
rm "$image"
echo "macOS accepts none of its own disk images" >&2
exit 1
