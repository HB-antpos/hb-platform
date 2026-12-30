#!/bin/bash
# 重新出图：bash shot.sh。图标字体走 CDN，需要联网。人物全是手画样例，不是真实员工。
# 先量画板宽高再截图；data-bad 应为空（没有放不下或溢出的内容）。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
TMP="$(mktemp -d)"
shot() {
  local url="file://$DIR/design.html?only=$1" body w h
  local opts=(--headless=new --disable-gpu --hide-scrollbars --user-data-dir="$TMP/$1" --virtual-time-budget=8000)
  body="$("$CHROME" "${opts[@]}" --window-size=1500,1400 --dump-dom "$url" 2>/dev/null | grep -o '<body [^>]*>')"
  w="$(sed -E 's/.*data-w="([0-9]+)".*/\1/' <<<"$body")"; h="$(sed -E 's/.*data-h="([0-9]+)".*/\1/' <<<"$body")"
  "$CHROME" "${opts[@]}" --force-device-scale-factor=2 --window-size="$w,$h" --screenshot="$DIR/../$1-$2.png" "$url" 2>/dev/null
  echo "$1-$2 $body"
}
shot 1 入口和提醒 & shot 2 拍摄引导 & shot 3 拍完检查 & shot 4 审核中和退回 & wait
shot 5 店长审核 & shot 6 群聊里的样子 & shot 7 人员和考勤里的样子 & shot 8 小头像怎么裁 & wait
