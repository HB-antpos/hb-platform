#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 改了内容后先用 --dump-dom 看 <body data-h data-over data-wide data-wrap data-caps data-scrolls>：
# data-h 是总览的出图高度；data-scrolls 列出超过一屏要滚的画面；其余几项都应为空。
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
    if [ -n "$h" ] && "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor="$4" --window-size="$1,$h" --virtual-time-budget=8000 --screenshot="$OUT/mail-translate-$2.png" "$URL$3" </dev/null 2>/dev/null; then return 0; fi
    sleep 1
  done
  echo "没截成：$2" >&2
  return 1
}
# 总览用 1.5 倍：再大手机上可能打不开
shot 2179 board "" 1.5
shot 2179 sec-1-read "?sec=1" 2
shot 2179 sec-2-compose "?sec=2" 2
shot 2179 sec-3-reply-format "?sec=3" 2
shot 2179 sec-4-problems-and-sent "?sec=4" 2
shot 2179 sec-5-english-and-cases "?sec=5" 2
while read -r n name; do shot 487 "$n-$name" "?only=$n" 2; done <<'LIST'
1 open
2 translating
3 done
4 original
5 failed
6 switch-off
7 switch-on
8 full-letter
9 new-mail-subject
10 keyboard
11 formal
12 no-name
13 chinese-original
15 source-changed
16 compose-failed
17 number-missing
18 first-use-notice
19 sent
20 back-to-chinese
21 read-en
22 compose-en
LIST
shot 910 14-format-rules "?only=14" 2
shot 910 23-special-cases "?only=23" 2
