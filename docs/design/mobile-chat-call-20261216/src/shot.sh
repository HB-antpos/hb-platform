#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 改了内容后先用 --dump-dom 看 <body data-h data-over data-wide data-caps>：
# data-h 是出图高度（总览 5093，分段 1043，单屏 994，文字表 970），data-over、data-wide、data-caps 都应为空。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
shot() { "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor="$4" --window-size="$1" --virtual-time-budget=8000 --screenshot="$DIR/../chat-call-$2.png" "$URL$3" 2>/dev/null; }
# 总览用 1.5 倍：2 倍会超过 8000 像素，手机上打不开
shot 2179,5093 board "" 1.5
# 分段，一段一行五屏
shot 2179,1043 sec-1-call "?sec=1" 2
shot 2179,1043 sec-2-answer "?sec=2" 2
shot 2179,1043 sec-3-in-call "?sec=3" 2
shot 2179,1043 sec-4-mini-log-settings "?sec=4" 2
shot 2179,1043 sec-5-english-texts "?sec=5" 2
# 单屏
while read -r n name; do shot 487,994 "$n-$name" "?only=$n" 2; done <<'LIST'
1 avatar-card
2 members
3 choose-people
4 waiting
5 no-answer
6 iphone-lock
7 iphone-in-use
8 android-lock
9 android-in-use
10 pda
11 video
12 voice
13 four-people
14 six-people
15 add-people
16 mini-window
17 poor-network
18 call-log
19 missed-push
20 ring-check
21 incoming-en
22 group-call-en
23 choose-people-en
LIST
shot 910,970 24-texts "?only=24" 2
