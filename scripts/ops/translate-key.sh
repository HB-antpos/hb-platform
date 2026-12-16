#!/usr/bin/env bash
# 翻译专用的 Claude 密钥：只输一次，先用编的内容试翻，再写进两台服务器的 .env。
# 在自己的终端里跑。密钥不显示、不存本机文件、不进命令历史，也不出现在进程列表里。
# 只写密钥，不打开翻译，也不重启服务；下次部署或改开关时才生效。
#   scripts/ops/translate-key.sh [--skip-trial]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
chat_key="$HOME/.ssh/hb_chat_server"
main_key="$HOME/Library/CloudStorage/OneDrive-个人/SynologyDrive/Key/hotbargain.vip.pem"

# 在服务器上跑的部分：密钥从标准输入读。先备份，再只改这一行；原来没有就加在最后，别的内容原样留着。
# 用覆盖内容的方式写回，文件的所有者和权限不变。
remote='
set -eu
file=$1; name=$2
IFS= read -r value
[ -n "$value" ] || { echo "没收到密钥" >&2; exit 1; }
test -f "$file" || { echo "找不到 $file" >&2; exit 1; }
backup="$file.bak-translate-$(date +%Y%m%d%H%M%S)"
cp -p "$file" "$backup"
next=$(mktemp); chmod 600 "$next"; trap "rm -f \"$next\"" EXIT
grep -v "^$name=" "$file" > "$next" || true
[ -z "$(tail -c1 "$next")" ] || echo >> "$next"
printf "%s=%s\n" "$name" "$value" >> "$next"
cat "$next" > "$file"
[ "$(grep -c "^$name=" "$file")" = 1 ] || { cat "$backup" > "$file"; echo "没写对，已还原" >&2; exit 1; }
echo "  写好了。原文件备份在 $backup"
'

write_key() { # 说明 私钥 登录名 文件 变量名
  echo "$1"
  printf '%s\n' "$key" | ssh -i "$2" -o IdentitiesOnly=yes -o ConnectTimeout=15 "$3" \
    "sudo bash -c $(printf '%q' "$remote") _ $(printf '%q' "$4") $(printf '%q' "$5")"
}

read -rsp "翻译专用的 Claude 密钥（输入时不显示）：" key
echo
[[ "$key" =~ ^sk-ant-[A-Za-z0-9_-]+$ ]] || { echo "这不像 Claude 的密钥，应该以 sk-ant- 开头，中间没有空格" >&2; exit 1; }

if [[ "${1:-}" != "--skip-trial" ]]; then
  echo "先试翻，大约几分钟，用的都是编的内容。"
  printf '%s\n' "$key" | "$root/scripts/ops/chat/translate-trial.sh"
  printf '%s\n' "$key" | "$root/scripts/ops/mail/translate-trial.sh"
fi

read -rp "把密钥写进两台服务器吗？翻译仍然关着。输入 y 继续：" answer
[[ "$answer" == y || "$answer" == Y ]] || { echo "没有写。"; exit 0; }

write_key "聊天翻译（群聊服务器）" "$chat_key" ubuntu@129.226.199.20 /srv/hb-chat/.env HBCHAT_TRANSLATE_API_KEY
write_key "邮件翻译（主后台）" "$main_key" ubuntu@hotbargain.vip /www/HBWeb/BackEnd/master-Vite/.env MAIL_TRANSLATE_API_KEY
echo "两台都写好了。"
