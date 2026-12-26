#!/bin/bash
# 重新出图：bash shot.sh。图标字体走 CDN，需要联网。五张同时出，各用自己的临时 Chrome 目录，约十几秒。
# 先量画板宽高再截图；data-bad 应为空（卡片里没有文字溢出）。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
TMP="$(mktemp -d)"
shot() {
  local url="file://$DIR/design.html?only=$1" body w h
  local opts=(--headless=new --disable-gpu --hide-scrollbars --user-data-dir="$TMP/$1" --virtual-time-budget=8000)
  body="$("$CHROME" "${opts[@]}" --window-size=1500,1400 --dump-dom "$url" 2>/dev/null | grep -o '<body [^>]*>')"
  w="$(sed -E 's/.*data-w="([0-9]+)".*/\1/' <<<"$body")"; h="$(sed -E 's/.*data-h="([0-9]+)".*/\1/' <<<"$body")"
  "$CHROME" "${opts[@]}" --force-device-scale-factor=2 --window-size="$w,$h" --screenshot="$DIR/../punch-day-$1-$2.png" "$url" 2>/dev/null
  echo "$1-$2 $body"
}
shot 1 before-after & shot 2 daily & shot 3 special & shot 4 move & shot 5 english-sizes &
wait
