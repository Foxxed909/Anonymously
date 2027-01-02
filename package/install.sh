#!/bin/sh
# Installs Anonymously for you alone, in ~/.local. Run with --remove to take it away again;
# your threads and settings stay in ~/.local/share/anonymously.
set -eu
to=$HOME/.local
if [ -x "$to/lib/anonymously/anonymously" ]; then
  "$to/lib/anonymously/anonymously" quit || true
fi
rm -rf "$to/lib/anonymously"
rm -f "$to/bin/anonymously" "$to/share/applications/anonymously.desktop" \
  "$to/share/icons/hicolor/256x256/apps/anonymously.png" "$to/share/icons/hicolor/scalable/apps/anonymously.svg"
if [ "${1:-}" = --remove ]; then
  echo "Removed Anonymously"
  exit
fi
cd "$(dirname "$0")"
mkdir -p "$to"
cp -R files/. "$to/"
# Menus do not always look in ~/.local/bin, so the entry gets the full path.
sed -i "s|^Exec=.*|Exec=\"$to/bin/anonymously\"|" "$to/share/applications/anonymously.desktop"
if command -v ldd >/dev/null && ldd "$to/lib/anonymously/anonymously-window" | grep -q 'not found'; then
  echo "The window needs WebKitGTK 4.1 (webkit2gtk4.1 on Fedora, webkit2gtk-4.1 on Arch). Until you install it, use: anonymously serve"
fi
echo "Installed. Find Anonymously in your menu, or run $to/bin/anonymously"
