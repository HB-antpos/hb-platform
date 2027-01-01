#!/bin/bash
# 重新出图：bash shot.sh            （全部）
#           bash shot.sh app-2      （只出一张；页面名见下面的 ALL）
# 图标字体走 CDN，需要联网。先量画板宽高，再按 2 倍截图到上一级目录。
# 输出里的 bad、err 应为空：bad 是放不下的内容，err 是页面脚本报错。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
TMP="$(mktemp -d)"
shot() {
  local url="file://$DIR/$1.html" body w h
  local opts=(--headless=new --disable-gpu --hide-scrollbars --user-data-dir="$TMP/$1" --virtual-time-budget=8000)
  body="$("$CHROME" "${opts[@]}" --window-size=1900,1400 --dump-dom "$url" 2>/dev/null | grep -o '<body [^>]*>' || true)"
  w="$(sed -E 's/.*data-w="([0-9]+)".*/\1/' <<<"$body")"; h="$(sed -E 's/.*data-h="([0-9]+)".*/\1/' <<<"$body")"
  "$CHROME" "${opts[@]}" --force-device-scale-factor=2 --window-size="$w,$h" --screenshot="$DIR/../$2.png" "$url" 2>/dev/null
  echo "$2.png ${w}x${h} $(grep -o 'data-bad="[^"]*"' <<<"$body" || true) $(grep -o 'data-err="[^"]*"' <<<"$body" || true)"
}
ALL=(
  "rule:01-库存怎么算"
  "app-1:App-1-库存首页和商品库存"
  "app-2:App-2-不停业盘点"
  "app-3:App-3-入库撤销和自用损耗"
  "app-4:App-4-供应商订货推荐"
  "web-1:后台-1-分店库存"
  "web-2:后台-2-盘点和预测校验"
  "web-3:后台-3-入库单据"
  "web-4:后台-4-供应商订货推荐"
  "web-5:后台-5-仓库配货"
  "pos-1:收银-套装子项"
)
for item in "${ALL[@]}"; do
  src="${item%%:*}"; out="${item#*:}"
  if [ $# -eq 0 ] || [ "$1" = "$src" ]; then
    if [ -f "$DIR/$src.html" ]; then shot "$src" "$out"; else echo "跳过 $src（还没有 $src.html）"; fi
  fi
done
