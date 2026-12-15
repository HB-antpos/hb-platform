#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 改了内容后先用 --dump-dom 看 <body data-h data-overflow data-wide>：
# data-h 就是出图高度，data-overflow 每屏应为 0，data-wide 应为空（卡片文字没有超宽）。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
shot() { "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size="$1" --virtual-time-budget=8000 --screenshot="$DIR/../$2" "$3" 2>/dev/null; }
# 颜色对照表（中英卡片并排）
shot 1280,989 punch-card-color-rules.png "$URL?only=rule"
# 总览：中文一行、英文一行
shot 2179,2334 punch-card-board.png "$URL"
# 单屏：1–5 中文，6–10 英文（顺序一一对应）
shot 487,1107 punch-card-1-morning.png "$URL?only=1"
shot 487,1107 punch-card-2-lunch.png "$URL?only=2"
shot 487,1107 punch-card-3-clock-out.png "$URL?only=3"
shot 487,1107 punch-card-4-chat-list.png "$URL?only=4"
shot 487,1107 punch-card-5-push.png "$URL?only=5"
shot 487,1107 punch-card-6-morning-en.png "$URL?only=6"
shot 487,1107 punch-card-7-lunch-en.png "$URL?only=7"
shot 487,1107 punch-card-8-clock-out-en.png "$URL?only=8"
shot 487,1107 punch-card-9-chat-list-en.png "$URL?only=9"
shot 487,1107 punch-card-10-push-en.png "$URL?only=10"
