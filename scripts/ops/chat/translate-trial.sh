#!/usr/bin/env bash
# 聊天翻译的试翻：50 句编的门店对话，Haiku 和 Sonnet 各翻一遍，出一份并排的报告。
# 在自己的终端里跑。密钥现场输入，不显示、不存文件、不进命令历史。
#   scripts/ops/chat/translate-trial.sh [报告放哪里]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
report="${1:-$HOME/Desktop/chat-translate-trial.md}"

read -rsp "翻译专用的 Claude 密钥（输入时不显示）：" key
echo
[[ "$key" == sk-ant-* ]] || { echo "这不像 Claude 的密钥，应该以 sk-ant- 开头" >&2; exit 1; }

HBCHAT_TRANSLATE_TRIAL_KEY="$key" HBCHAT_TRANSLATE_TRIAL_REPORT="$report" \
  dotnet test "$root/services/backend/BlazorApp.Chat.Tests" --filter "FullyQualifiedName~TranslationTrialTests"
echo "报告在 $report"
