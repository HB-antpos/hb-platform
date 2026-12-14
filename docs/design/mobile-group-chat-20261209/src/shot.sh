#!/bin/bash
# 重新截图：在本目录（src/）执行 bash shot.sh，PNG 输出到上一级目录。图标字体走 CDN，需要联网。
# 截图高度就是出图高度：总览 4049，单屏 1010（改了内容后先用 --dump-dom 看 <body data-h data-overflow> 再调）。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$DIR/design.html"
shot() { "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size="$1" --virtual-time-budget=8000 --screenshot="$DIR/../$2" "$3" 2>/dev/null; }
shot 2179,4049 group-chat-board.png "$URL"
shot 487,1010 group-chat-1-list.png "$URL?only=1"
shot 487,1010 group-chat-2-chat.png "$URL?only=2"
shot 487,1010 group-chat-3-plus-panel.png "$URL?only=3"
shot 487,1010 group-chat-4-new-group.png "$URL?only=4"
shot 487,1010 group-chat-5-group-info.png "$URL?only=5"
shot 487,1010 group-chat-6-intercom-prompt.png "$URL?only=6"
shot 487,1010 group-chat-7-intercom-idle.png "$URL?only=7"
shot 487,1010 group-chat-8-intercom-me-talking.png "$URL?only=8"
shot 487,1010 group-chat-9-intercom-other-talking.png "$URL?only=9"
shot 487,1010 group-chat-10-intercom-while-typing.png "$URL?only=10"
shot 487,1010 group-chat-11-intercom-lock-ios.png "$URL?only=11"
shot 487,1010 group-chat-12-intercom-lock-android.png "$URL?only=12"
shot 487,1010 group-chat-13-intercom-online.png "$URL?only=13"
shot 487,1010 group-chat-14-intercom-turned-off.png "$URL?only=14"
shot 487,1010 group-chat-15-intercom-off-duty.png "$URL?only=15"
shot 487,1010 group-chat-16-voice-message.png "$URL?only=16"
shot 487,1010 group-chat-17-push.png "$URL?only=17"
