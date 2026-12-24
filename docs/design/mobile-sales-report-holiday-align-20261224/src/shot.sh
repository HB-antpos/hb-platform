#!/bin/bash
# 重新截图：bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
shot() {
  local h p; p="$(mktemp -d)"
  h="$("$CHROME" --headless=new --user-data-dir="$p" --disable-gpu --window-size="$1,1000" --virtual-time-budget=8000 --dump-dom "$3" 2>/dev/null | grep -o 'data-h="[0-9]*"' | grep -o '[0-9]*')"
  "$CHROME" --headless=new --user-data-dir="$p" --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size="$1,$h" --virtual-time-budget=8000 --screenshot="$DIR/../$2" "$3" 2>/dev/null
}
# 各图互不依赖，并行出图
shot 1772 holiday-align-board.png "$URL" &
n=0
for name in day-off day-on-near day-on-far week month product daily-detail; do
  n=$((n + 1))
  shot 441 "holiday-align-$n-$name.png" "$URL?only=$n" &
done
wait
