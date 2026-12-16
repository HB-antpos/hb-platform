#!/usr/bin/env bash
# 邮件翻译的试翻：14 封编的邮件，Sonnet 和 Haiku 各翻一遍，出一份并排的报告。
# 在自己的终端里跑。密钥现场输入，不显示、不存文件、不进命令历史。
#   scripts/ops/mail/translate-trial.sh [报告放哪里]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
report="${1:-$HOME/Desktop/mail-translate-trial.md}"

read -rsp "翻译专用的 Claude 密钥（输入时不显示）：" key
echo
[[ "$key" == sk-ant-* ]] || { echo "这不像 Claude 的密钥，应该以 sk-ant- 开头" >&2; exit 1; }

MAIL_TRANSLATE_TRIAL_KEY="$key" MAIL_TRANSLATE_TRIAL_REPORT="$report" \
  dotnet test "$root/services/backend/BlazorApp.Api.Tests" --filter "FullyQualifiedName~MailTranslationServiceTests.十四封信"
echo "报告在 $report"
