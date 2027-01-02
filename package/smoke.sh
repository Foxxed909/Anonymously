#!/bin/bash
# Checks an installed copy: the core answers, the window opens and stays, and quit ends both.
# Usage: package/smoke.sh <anonymously> <screenshot.png>
set -euo pipefail
app=$1 shot=$2
export HEDDLE_DATA_DIR
HEDDLE_DATA_DIR=$(mktemp -d)
[[ ${OS:-} == Windows_NT ]] && HEDDLE_DATA_DIR=$(cygpath -w "$HEDDLE_DATA_DIR")
windows() {
  if [[ ${OS:-} == Windows_NT ]]; then tasklist | grep -c '^anonymously-window'; else pgrep -f 'anonymously-windo[w]' | wc -l; fi || true
}

# Fails if the core keeps our end of the pipe: it would then stop before we get here.
url=$("$app" serve | tr -d '\r')
origin=${url%%/#*}
curl -sf "$origin/_heddle/ping" | grep '^heddle '
curl -sf "$origin/" | grep -q '<div id="app">'

"$app" &
sleep 12
case $(uname) in
  Darwin) screencapture -x "$shot" || true ;;
  Linux) import -window root "$shot" || true ;;
  *) powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; \$b=[Windows.Forms.SystemInformation]::VirtualScreen; \$i=New-Object Drawing.Bitmap \$b.Width,\$b.Height; [Drawing.Graphics]::FromImage(\$i).CopyFromScreen(\$b.Location,[Drawing.Point]::Empty,\$b.Size); \$i.Save('$shot')" || true ;;
esac
[ "$(windows)" -ge 1 ] || { echo "The window did not stay open"; exit 1; }
"$app" quit
sleep 5
if curl -sf "$origin/_heddle/ping"; then echo "The core did not stop"; exit 1; fi
[ "$(windows)" -eq 0 ] || { echo "The window did not close"; exit 1; }
echo "Works"
