#!/bin/bash
# 用法: shot.sh 名称 宽 高 [en]
cd "$(dirname "$0")"
C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
U="file://$PWD/design.html?s=$1&l=${4:-zh}"
O="out/$1${4:+-$4}.png"
"$C" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --force-device-scale-factor=2 --window-size=$2,$3 --virtual-time-budget=4000 --screenshot="$O" "$U" >/dev/null 2>&1
"$C" --headless=new --disable-gpu --allow-file-access-from-files --window-size=$2,$3 --virtual-time-budget=4000 --dump-dom "$U" 2>/dev/null | grep -o '<pre id="rep"[^>]*>[^<]*' | sed -E 's/<pre[^>]*>/'"$1 ${4:-zh}"' /'
