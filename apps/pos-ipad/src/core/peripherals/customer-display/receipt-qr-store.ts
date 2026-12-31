/**
 * 客显「小票二维码」的 JS 侧通道。
 *
 * 为什么不放进客显快照：快照要经原生层按字段白名单解析后再回传给客显 surface，
 * 白名单以外的字段会被原生丢掉；而加字段要改原生层，就不能走 OTA。
 * 客显 surface 与主界面跑在同一个 JS 运行时里，所以用模块级的小 store 直接传：
 * 主界面（客显协调器）写，客显 surface 订阅读。
 *
 * 安全约定：
 * - 链接里带的令牌等同「打开这张小票的凭据」，只存在内存里，绝不写日志、审计或持久化。
 * - 锁屏 / 退出 / 客显清屏时必须清空（协调器与敏感内容守卫都会调 clear）。
 */
export type CustomerDisplayReceiptQr = Readonly<{
  /** 二维码内容：小票链接。 */
  url: string;
  /** 脚注里的小票短码（订单 GUID 去横杠后末 8 位大写）。 */
  shortCode: string;
}>;

let current: CustomerDisplayReceiptQr | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // 订阅方（客显渲染）出错不能影响主收银流程。
    }
  }
}

export function getCustomerDisplayReceiptQr(): CustomerDisplayReceiptQr | null {
  return current;
}

export function setCustomerDisplayReceiptQr(
  value: CustomerDisplayReceiptQr,
): void {
  if (
    current !== null &&
    current.url === value.url &&
    current.shortCode === value.shortCode
  ) {
    return;
  }
  current = Object.freeze({ url: value.url, shortCode: value.shortCode });
  notify();
}

export function clearCustomerDisplayReceiptQr(): void {
  if (current === null) return;
  current = null;
  notify();
}

export function subscribeCustomerDisplayReceiptQr(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
