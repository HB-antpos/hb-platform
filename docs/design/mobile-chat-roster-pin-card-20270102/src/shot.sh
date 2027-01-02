#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 改了内容后先用 --dump-dom 看 <body data-h data-overflow data-wide>：
# data-h 就是出图高度（总览 2148，单屏 1014），data-overflow 应为 0，data-wide 应为空。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
shot() { "$CHROME" --headless=new --hide-scrollbars --force-device-scale-factor=2 --window-size="$1" --virtual-time-budget=8000 --screenshot="$DIR/../$2" "$3" 2>/dev/null; }
shot 2179,2148 roster-pin-card-board.png "$URL"
shot 487,1014 roster-pin-card-1-now.png "$URL?only=1"
shot 487,1014 roster-pin-card-2-published.png "$URL?only=2"
shot 487,1014 roster-pin-card-3-normal.png "$URL?only=3"
shot 487,1014 roster-pin-card-4-updated.png "$URL?only=4"
shot 487,1014 roster-pin-card-5-sheet.png "$URL?only=5"
shot 487,1014 roster-pin-card-6-typing.png "$URL?only=6"
shot 487,1014 roster-pin-card-7-no-shift.png "$URL?only=7"
shot 487,1014 roster-pin-card-8-unpublished.png "$URL?only=8"
shot 487,1014 roster-pin-card-9-push.png "$URL?only=9"
shot 487,1014 roster-pin-card-10-english.png "$URL?only=10"
