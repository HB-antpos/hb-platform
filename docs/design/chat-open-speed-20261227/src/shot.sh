#!/bin/bash
# 重新出图：在本目录执行 bash shot.sh，PNG 输出到上一级目录。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size=1240,1330 --screenshot="$DIR/../chat-open-speed.png" "file://$DIR/design.html" 2>/dev/null
