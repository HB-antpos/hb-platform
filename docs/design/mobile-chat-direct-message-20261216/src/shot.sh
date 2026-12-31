#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 改了内容后先用 --dump-dom 看 <body data-h data-over data-wide data-caps data-cut>：
# data-h 是出图高度（总览 4074，分段 1043 / 1043 / 1039 / 1023，单屏最高 994，文字表 970），其余几项都应为空。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
# 无界面的 Chrome 偶尔会直接退出，失败就重试，最多 4 次
shot() {
  for _ in 1 2 3 4; do
    if "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor="$4" --window-size="$1" --virtual-time-budget=8000 --screenshot="$DIR/../direct-$2.png" "$URL$3" </dev/null 2>/dev/null; then return 0; fi
    sleep 1
  done
  echo "没截成：$2" >&2
  return 1
}
# 总览用 1.5 倍：2 倍会超过 8000 像素，手机上打不开
shot 2179,4074 board "" 1.5
# 分段，一段一行
shot 2179,1043 sec-1-find-people "?sec=1" 2
shot 2179,1043 sec-2-chat "?sec=2" 2
shot 2179,1039 sec-3-info-and-blocked "?sec=3" 2
shot 2179,1023 sec-4-english "?sec=4" 2
# 单屏
while read -r n name; do shot 487,994 "$n-$name" "?only=$n" 2; done <<'LIST'
1 list
2 avatar-card
3 members
4 choose-person
5 head-office-menu
6 choose-person-manager
7 empty
8 chat
9 long-press
10 push
11 info
12 delete
13 account-disabled
15 list-en
16 avatar-card-en
17 choose-person-en
18 chat-en
19 info-en
LIST
shot 910,970 14-texts "?only=14" 2
