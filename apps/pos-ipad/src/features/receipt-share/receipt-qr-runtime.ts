import { receiptOrderShortCodeFromGuid } from "@hb/pos-receipt-core/features/receipts/receipt-document";
import type { OrderReceiptShareTokenPort } from "@hb/pos-sync/core/sync/hbpos-sync-adapters";

import { receiptShareUrl } from "./receipt-share-token";

import type {
  CustomerDisplayReceiptQrRequest,
  CustomerDisplayReceiptQrResult,
} from "@/features/customer-display/customer-display-coordinator";

/**
 * 「客显小票二维码」的运行时胶水：把开关、本机令牌、客显协调器接在一起。
 *
 * 一个开关（customerDisplay.receiptQr，默认关）同时决定三件事：
 * 1. 付款成功页出不出现「显示小票二维码」按钮；
 * 2. 订单上传时带不带小票令牌（关闭的门店不登记任何小票链接）；
 * 3. 关掉开关时如果客显正显示着二维码，立刻收起。
 * 开关关闭时这里的一切都不生效，收银与客显行为和原来完全一样。
 */

export type ReceiptQrShowInput = Readonly<{
  orderGuid: string;
  /** 本单找零（分）；没有现金找零传 0。 */
  changeCents: number;
  /** 本单应付总额（分）；用来确认客显手里保留的明细就是这张单。 */
  totalCents: number;
}>;

/** 交给付款成功页的窄业务面：拿不到令牌、链接或本机密钥。 */
export type PosReceiptQrRuntimeService = Readonly<{
  /** 开关当前值（本机值；总部下发时是写穿后的值）。 */
  isEnabled(): boolean;
  subscribeEnabled(listener: () => void): () => void;
  /** 客显此刻是否正在显示小票二维码（60 秒自动收起、下一单开始、锁屏都会让它变回 false）。 */
  isShowing(): boolean;
  subscribeShowing(listener: () => void): () => void;
  show(input: ReceiptQrShowInput): Promise<CustomerDisplayReceiptQrResult>;
  hide(): Promise<void>;
}>;

export type ReceiptQrDisplayPort = Readonly<{
  showReceiptQr(
    request: CustomerDisplayReceiptQrRequest,
  ): Promise<CustomerDisplayReceiptQrResult>;
  hideReceiptQr(): Promise<unknown> | null;
  isReceiptQrShowing(): boolean;
  subscribeReceiptQr(listener: () => void): () => void;
}>;

export type ReceiptQrRuntimeDependencies = Readonly<{
  /** 本机小票令牌（按订单 GUID 派生）。 */
  tokens: Readonly<{ tokenForOrder(orderGuid: string): Promise<string> }>;
  /** 客显协调器；这台设备没有客显适配器时为 null（开关与上传令牌照常，只是无法显示）。 */
  display: ReceiptQrDisplayPort | null;
  /** 开关的本机持久值。 */
  localSwitch: Readonly<{
    load(): Promise<boolean>;
    save(enabled: boolean): Promise<void>;
  }>;
  /** 当前是否有可信收银员；锁屏后不能再把小票推上客显。 */
  hasTrustedCashier(): boolean;
}>;

export type ReceiptQrRuntime = Readonly<{
  service: PosReceiptQrRuntimeService;
  /**
   * 给「收银端设置下发」绑定用的开关存储：save 先落盘再刷新内存值（写穿），
   * 设置页手动改与总部下发改都走这里。
   */
  settingStore: Readonly<{
    load(): Promise<boolean>;
    save(enabled: boolean): Promise<void>;
  }>;
  /** 给订单上传适配器用：开关打开才返回令牌，关闭返回 null（请求体不带该字段）。 */
  orderSyncTokens: OrderReceiptShareTokenPort;
  /** 启动时用本机持久值初始化内存开关；读不到按默认关闭，不阻止收银启动。 */
  initialize(): Promise<void>;
  dispose(): void;
}>;

export function createReceiptQrRuntime(
  dependencies: ReceiptQrRuntimeDependencies,
): ReceiptQrRuntime {
  let enabled = false;
  const enabledListeners = new Set<() => void>();

  const hide = async (): Promise<void> => {
    try {
      await dependencies.display?.hideReceiptQr();
    } catch {
      // 客显发布异常不能传播到付款成功页或设置同步。
    }
  };

  const applyEnabled = (next: boolean): void => {
    if (enabled === next) return;
    enabled = next;
    if (!next) {
      // 开关被关掉（设置页或总部下发）：客显上正显示的二维码立刻收起。
      void hide();
    }
    for (const listener of [...enabledListeners]) {
      try {
        listener();
      } catch {
        // 界面订阅方出错不能影响设置同步。
      }
    }
  };

  const show = async (
    input: ReceiptQrShowInput,
  ): Promise<CustomerDisplayReceiptQrResult> => {
    const display = dependencies.display;
    if (!enabled || !display || !dependencies.hasTrustedCashier()) {
      return "unavailable";
    }
    const shortCode = receiptOrderShortCodeFromGuid(input.orderGuid);
    if (shortCode === null) return "unavailable";
    try {
      const token = await dependencies.tokens.tokenForOrder(input.orderGuid);
      // 派生令牌是异步的：等待期间开关可能被关掉、收银员可能已锁屏，显示前再核对一次。
      if (!enabled || !dependencies.hasTrustedCashier()) return "unavailable";
      return await display.showReceiptQr({
        url: receiptShareUrl(token),
        shortCode,
        changeCents: input.changeCents,
        expectedTotalCents: input.totalCents,
      });
    } catch {
      // 取不到本机密钥或客显状态异常：按没显示处理，绝不把令牌或异常细节带出去。
      return "unavailable";
    }
  };

  return Object.freeze({
    service: Object.freeze({
      isEnabled: () => enabled,
      subscribeEnabled: (listener: () => void) => {
        enabledListeners.add(listener);
        return () => {
          enabledListeners.delete(listener);
        };
      },
      isShowing: () => dependencies.display?.isReceiptQrShowing() ?? false,
      subscribeShowing: (listener: () => void) =>
        dependencies.display?.subscribeReceiptQr(listener) ?? (() => undefined),
      show,
      hide,
    }),
    settingStore: Object.freeze({
      load: () => dependencies.localSwitch.load(),
      save: async (next: boolean) => {
        await dependencies.localSwitch.save(next);
        applyEnabled(next);
      },
    }),
    orderSyncTokens: Object.freeze({
      tokenForOrder: async (orderGuid: string) =>
        enabled ? dependencies.tokens.tokenForOrder(orderGuid) : null,
    }),
    initialize: async () => {
      try {
        applyEnabled(await dependencies.localSwitch.load());
      } catch {
        // 读不到本机键值按默认关闭。
      }
    },
    dispose: () => {
      enabledListeners.clear();
    },
  });
}
