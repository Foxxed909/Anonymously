#!/bin/bash
# Makes dist/anonymously_<version>_<arch>.deb and dist/anonymously-<version>-linux-<machine>.tar.gz
# from target/release. Needs dpkg-deb.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
arch=$(dpkg --print-architecture)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p dist

# Both use the same tree: the programs sit together, because one starts the other.
root=$work/deb
install -Dm755 -t "$root/usr/lib/anonymously" target/release/anonymously target/release/anonymously-window
install -Dm644 package/anonymously.desktop -t "$root/usr/share/applications"
install -Dm644 package/icon-256.png "$root/usr/share/icons/hicolor/256x256/apps/anonymously.png"
install -Dm644 ui/public/icon.svg "$root/usr/share/icons/hicolor/scalable/apps/anonymously.svg"
mkdir -p "$root/usr/bin"
ln -s ../lib/anonymously/anonymously "$root/usr/bin/anonymously"

folder=anonymously-$version-linux-$(uname -m)
mkdir -p "$work/$folder"
cp -a "$root/usr" "$work/$folder/files"
install -m755 package/install.sh "$work/$folder/install.sh"
cp LICENSE "$work/$folder/"
tar -C "$work" --owner=0 --group=0 -czf "dist/$folder.tar.gz" "$folder"

install -Dm644 LICENSE "$root/usr/share/doc/anonymously/copyright"
mkdir "$root/DEBIAN"
cat > "$root/DEBIAN/control" <<CONTROL
Package: anonymously
Version: $version
Architecture: $arch
Maintainer: The Anonymously project <noreply@github.com>
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: libc6 (>= ${GLIBC:-$(ldd --version | sed -n '1s/.* //p')}), libwebkit2gtk-4.1-0, libgtk-3-0t64 | libgtk-3-0, git
Recommends: xdg-utils
Suggests: gh, alsa-utils
Section: devel
Priority: optional
Homepage: https://github.com/Foxxed909/Anonymously
Description: Run coding agents side by side, each in its own Git worktree
 Anonymously is an agentic development environment. Claude Code, Codex,
 Gemini, OpenCode or a plain shell work next to each other, keep working when
 the window is closed, and are merged when you like the result.
CONTROL
dpkg-deb --root-owner-group --build "$root" "dist/anonymously_${version}_$arch.deb"
