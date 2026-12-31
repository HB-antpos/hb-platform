#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 出图高度取自页面写进 <body data-h> 的实际内容高度，改了内容不用手动调。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
shot() {
  local width="$1" out="$2" url="$3" h
  h="$("$CHROME" --headless=new --disable-gpu --window-size="$width,1000" --virtual-time-budget=8000 --dump-dom "$url" 2>/dev/null | grep -o 'data-h="[0-9]*"' | grep -o '[0-9]*')"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size="$width,$h" --virtual-time-budget=8000 --screenshot="$DIR/../$out" "$url" 2>/dev/null
}
shot 2179 mail-board.png "$URL"
n=0
for name in workbench inbox switch-mailbox read attachment reply add-attachment sent-bounced add-my-mailbox reconnect push invoice-draft; do
  n=$((n + 1))
  shot 487 "mail-$n-$name.png" "$URL?only=$n"
done
shot 1392 mail-13-web-admin.png "$URL?only=13"
