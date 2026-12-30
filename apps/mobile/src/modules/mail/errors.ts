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

function mailErrorCode(error: unknown): string | undefined {
  const record = error as { response?: { status?: number; data?: { errorCode?: string; code?: string } } } | null;
  return record?.response?.data?.errorCode ?? record?.response?.data?.code;
}

/** 邮箱登录被拒（后端 409 MAIL_AUTH_FAILED）：页面据此提示「重新输入密码」。 */
export const isMailAuthFailed = (error: unknown): boolean => mailErrorCode(error) === "MAIL_AUTH_FAILED";

/** 接入时填了公司邮箱和 Gmail 以外的地址。 */
export const isMailAddressUnsupported = (error: unknown): boolean => mailErrorCode(error) === "MAIL_ADDRESS_UNSUPPORTED";

/** 翻译没成时写在信里的那句短话。 */
export function mailTranslateErrorKey(error: unknown): string {
  const code = mailErrorCode(error);
  if (code === "MAIL_RATE_LIMITED") return "translate.tooFast";
  return code === "MAIL_TRANSLATE_LIMIT" ? "translate.limit" : "translate.failed";
}

/** 这个邮箱没开放翻译，或者刚被关掉：入口要收起来。 */
export const isMailTranslateClosed = (error: unknown): boolean => mailErrorCode(error) === "MAIL_TRANSLATE_NOT_ALLOWED";
