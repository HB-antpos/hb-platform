#!/bin/bash
# 重新截图：在本目录执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 出图高度就是 --window-size 的高度；改了内容先用 --dump-dom 看 <body data-h data-over> 再调。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
shot() { "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size="$1" --virtual-time-budget=8000 --screenshot="$DIR/../$2" "$3" 2>/dev/null; }
shot 1756,2608 group-icon-board.png "$URL"
shot 487,990 group-icon-1-now.png "$URL?only=1"
shot 487,990 group-icon-2-default.png "$URL?only=2"
shot 487,990 group-icon-3-info.png "$URL?only=3"
shot 487,990 group-icon-4-text.png "$URL?only=4"
shot 487,990 group-icon-5-symbol.png "$URL?only=5"
shot 487,990 group-icon-6-list-after.png "$URL?only=6"
shot 487,990 group-icon-7-chat.png "$URL?only=7"
shot 487,990 group-icon-8-photo-optional.png "$URL?only=8"
shot 1756,627 group-icon-9-all-stores.png "$URL?only=9"
