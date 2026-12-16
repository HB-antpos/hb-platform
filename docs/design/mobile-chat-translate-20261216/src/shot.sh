#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 改了内容后先用 --dump-dom 看 <body data-h data-over data-wide data-caps data-cut>：
# data-h 是总览的出图高度，其余几项都应为空。分段和单屏的高度由脚本自己量。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-$DIR/..}"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
height() { "$CHROME" --headless=new --disable-gpu --window-size="$2",900 --virtual-time-budget=8000 --dump-dom "$URL$1" </dev/null 2>/dev/null | sed -n 's/.*<body[^>]*data-h="\([0-9]*\)".*/\1/p'; }
# 参数：宽度 文件名 网址参数 倍数。无界面的 Chrome 偶尔会直接退出，失败就重试，最多 4 次
shot() {
  local h
  for _ in 1 2 3 4; do
    h="$(height "$3" "$1")"
    if [ -n "$h" ] && "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor="$4" --window-size="$1,$h" --virtual-time-budget=8000 --screenshot="$OUT/translate-$2.png" "$URL$3" </dev/null 2>/dev/null; then return 0; fi
    sleep 1
  done
  echo "没截成：$2" >&2
  return 1
}
# 总览用 1.5 倍：2 倍会超过 8000 像素，手机上打不开
shot 2179 board "" 1.5
shot 2179 sec-1-read "?sec=1" 2
shot 2179 sec-2-compose "?sec=2" 2
shot 2179 sec-3-problems-and-sent "?sec=3" 2
shot 2179 sec-4-hide-direct-cases "?sec=4" 2
shot 2179 sec-5-notice-and-english "?sec=5" 2
while read -r n name; do shot 487 "$n-$name" "?only=$n" 2; done <<'LIST'
1 long-press
2 translating
3 en-to-zh
4 zh-to-en
5 failed
6 switch-off
7 switch-on
8 typing
9 live-result
10 edit-result
11 source-changed
12 compose-failed
13 sent-mine
14 sent-theirs
15 small-phone-keyboard
16 hide-and-copy
17 first-use-notice
18 direct
20 group-notice
21 long-press-en
22 live-result-en
23 compose-failed-en
24 source-changed-en
LIST
shot 910 19-special-cases "?only=19" 2
