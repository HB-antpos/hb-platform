#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 改了内容后先用 --dump-dom 看 <body data-h data-overflow data-wide>：
# data-h 就是出图高度（总览 5120，单屏最高 1014，对比表 970），data-overflow 应为 0，data-wide 应为空。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
shot() { "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size="$1" --virtual-time-budget=8000 --screenshot="$DIR/../$2" "$3" 2>/dev/null; }
# 总览：按人禁言一行、置顶消息两行（第二行带对比表）、排班置顶一行、英文一行
shot 2179,5120 mute-pin-roster-board.png "$URL"
# 多条置顶三种做法的对比表
shot 1333,970 mute-pin-roster-compare.png "$URL?only=cmp"
# 按人禁言
shot 487,1014 mute-pin-roster-1-members.png "$URL?only=1"
shot 487,1014 mute-pin-roster-2-mute-duration.png "$URL?only=2"
shot 487,1014 mute-pin-roster-3-muted-typing.png "$URL?only=3"
shot 487,1014 mute-pin-roster-4-muted-intercom.png "$URL?only=4"
shot 487,1014 mute-pin-roster-5-unmute.png "$URL?only=5"
# 置顶消息
shot 487,1014 mute-pin-roster-6-long-press.png "$URL?only=6"
shot 487,1014 mute-pin-roster-7-pin-one.png "$URL?only=7"
shot 487,1014 mute-pin-roster-8-pin-many-a.png "$URL?only=8"
shot 487,1014 mute-pin-roster-9-pin-list-a.png "$URL?only=9"
shot 487,1014 mute-pin-roster-10-pin-many-b.png "$URL?only=10"
shot 487,1014 mute-pin-roster-11-pin-many-c.png "$URL?only=11"
shot 487,1014 mute-pin-roster-12-jump-to-message.png "$URL?only=12"
# 排班自动进置顶
shot 487,1014 mute-pin-roster-13-roster-row.png "$URL?only=13"
shot 487,1014 mute-pin-roster-14-roster-sheet.png "$URL?only=14"
shot 487,1014 mute-pin-roster-15-roster-updated.png "$URL?only=15"
shot 487,1014 mute-pin-roster-16-roster-changes.png "$URL?only=16"
shot 487,1014 mute-pin-roster-17-roster-unpublished.png "$URL?only=17"
# 英文界面
shot 487,1014 mute-pin-roster-18-chat-en.png "$URL?only=18"
shot 487,1014 mute-pin-roster-19-roster-sheet-en.png "$URL?only=19"
shot 487,1014 mute-pin-roster-20-mute-duration-en.png "$URL?only=20"
