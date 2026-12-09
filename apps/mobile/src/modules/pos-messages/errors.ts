// 收银屏消息接口的错误提示：与收银端设置同一口径（pos-settings/errors.ts）——
// 后端对业务拒绝（越权分店的 403、校验失败的 400、消息不存在的 404）给了可直接展示的 message，优先展示它；
// 网络、超时、5xx 等没有业务文案的错误走通用的本地化提示，兜底文案换成本模块的。
import { resolvePosSettingsErrorMessage } from "../pos-settings/errors";

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

export function resolvePosMessageErrorMessage(
  error: unknown,
  options: { t: TranslateFn; language: string; fallbackKey?: string },
): string {
  return resolvePosSettingsErrorMessage(error, {
    t: options.t,
    language: options.language,
    fallbackKey: options.fallbackKey ?? "posMessages:states.loadFailed",
  });
}
