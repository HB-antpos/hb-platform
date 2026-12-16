// 邮件接口的错误提示：与收银端设置同一口径（pos-settings/errors.ts）——
// 后端对业务拒绝（登录失败 409、校验失败 400、无权 / 不存在 404、限额 429）给了可直接展示的 message，优先展示它；
// 网络、超时、5xx 等没有业务文案的错误走通用的本地化提示。
import { resolvePosSettingsErrorMessage } from "../pos-settings/errors";

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

export function resolveMailErrorMessage(
  error: unknown,
  options: { t: TranslateFn; language: string; fallbackKey?: string },
): string {
  return resolvePosSettingsErrorMessage(error, {
    t: options.t,
    language: options.language,
    fallbackKey: options.fallbackKey ?? "mail:states.loadFailed",
  });
}

/** 邮箱登录被拒（后端 409 MAIL_AUTH_FAILED）：页面据此提示「重新输入密码」。 */
export function isMailAuthFailed(error: unknown): boolean {
  const record = error as { response?: { status?: number; data?: { errorCode?: string; code?: string } } } | null;
  const code = record?.response?.data?.errorCode ?? record?.response?.data?.code;
  return code === "MAIL_AUTH_FAILED";
}
