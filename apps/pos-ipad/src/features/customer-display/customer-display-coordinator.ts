import type {
  CustomerDisplayFrame,
  CustomerDisplayPublishResult,
} from "./customer-display-publisher";

import type {
  CartSnapshot,
  CustomerDisplaySnapshot,
} from "@/core/contracts";
import {
  clearCustomerDisplayReceiptQr,
  setCustomerDisplayReceiptQr,
} from "@/core/peripherals/customer-display/receipt-qr-store";

/** 小票二维码在客显上最长显示多久；到点自动收起，客显回到原来的状态。 */
export const CUSTOMER_DISPLAY_RECEIPT_QR_TIMEOUT_MS = 60_000;

export type CustomerDisplayReceiptQrRequest = Readonly<{
  /** 二维码内容（小票链接）。等同打开小票的凭据：只进内存侧通道，不写日志。 */
  url: string;
  /** 脚注里的小票短码。 */
  shortCode: string;
  changeCents: number;
  /**
   * 这张订单的应付总额（分）。客显手里保留的「最后一单」金额与它一致才显示，
   * 否则（例如在恢复中心补完成的旧单）二维码旁边会是别的顾客的明细。
   */
  expectedTotalCents: number;
}>;

/** shown = 客显已切到二维码画面；unavailable = 没显示（明细对不上、下一单已开始或发布失败）。 */
export type CustomerDisplayReceiptQrResult = "shown" | "unavailable";

export type CustomerDisplayCoordinatorOptions = Readonly<{
  /** 测试可注入确定性定时器；生产缺省用 setTimeout / clearTimeout。 */
  setTimer?(callback: () => void, delayMs: number): unknown;
  clearTimer?(handle: unknown): void;
}>;

export type CustomerDisplayClearOptions = Readonly<{
  /**
   * true = 只清交易内容，广告照常留在客显上（锁屏 / 收银员票据失效后平板回到登录页）。
   * 缺省 = 连广告一起清（runtime 退出、设备换店）。
   */
  keepAdvert?: boolean;
}>;

export interface CustomerDisplayCartPort {
  getSnapshot(): CartSnapshot;
  subscribe(listener: () => void): () => void;
}

/**
 * 广告位：将要展示的购物车有商品行 = checkout（收银右侧位），否则 idle（空闲全屏位）。
 * 付款/找零/成功沿用最后一个非空购物车，因此仍是 checkout。
 */
export type CustomerDisplayAdvertSlot = "idle" | "checkout";

export type CustomerDisplayAdvertSlotListener = (
  slot: CustomerDisplayAdvertSlot,
) => void;

export interface CustomerDisplayPublisherPort {
  publish(frame: CustomerDisplayFrame): Promise<CustomerDisplayPublishResult>;
}

/**
 * 客显状态仅跟随共享购物车和显式的支付阶段，不持有支付引用或顾客资料。
 * 支付完成清车后仍保留最后一个非空快照，直到主屏明确开始下一笔交易。
 */
export class CustomerDisplayCoordinator {
  private advert: CustomerDisplaySnapshot["advert"] = null;
  private advertSlot: CustomerDisplayAdvertSlot | null = null;
  private advertSlotListener: CustomerDisplayAdvertSlotListener | null = null;
  /**
   * 清屏之后为 true：手动锁屏不清购物车，这期间的广告帧和缩略图刷新都不能再带上它。
   * 主屏明确重新展示（showCart 等）、购物车出现新变化或重新登录（revealCart）后恢复。
   */
  private cartConcealed = false;
  private changeCents = 0;
  private destroyed = false;
  private initialized = false;
  private lastNonEmptyCart: CartSnapshot | null = null;
  private mode: CustomerDisplaySnapshot["mode"] = "idle";
  private unsubscribeCart: (() => void) | null = null;
  // 小票二维码：是否正在显示、自动收起定时器、界面订阅方（付款成功页的按钮状态）。
  private receiptQrShowing = false;
  /** 每次开始 / 结束显示都递增；异步发布回来后用它判断这次显示是否仍是当前这一次。 */
  private receiptQrGeneration = 0;
  private receiptQrTimer: unknown = null;
  private readonly receiptQrListeners = new Set<() => void>();

  public constructor(
    private readonly cart: CustomerDisplayCartPort,
    private readonly publisher: CustomerDisplayPublisherPort,
    private readonly options: CustomerDisplayCoordinatorOptions = {},
  ) {}

  public async initialize(): Promise<void> {
    this.assertAlive();
    if (this.initialized) return;
    this.initialized = true;
    this.unsubscribeCart = this.cart.subscribe(() => {
      this.onCartChanged();
    });
    const current = this.readCart();
    this.mode = current.lines.length > 0 ? "cart" : "idle";
    await this.publish(current);
  }

  public showCart(): Promise<CustomerDisplayPublishResult> {
    this.assertReady();
    this.endReceiptQr();
    this.cartConcealed = false;
    const current = this.readCart();
    this.changeCents = 0;
    this.mode = current.lines.length > 0 ? "cart" : "idle";
    return this.publish(current);
  }

  public showPayment(): Promise<CustomerDisplayPublishResult> {
    this.assertReady();
    this.endReceiptQr();
    this.cartConcealed = false;
    this.changeCents = 0;
    this.mode = "payment";
    return this.publish(this.transactionCart());
  }

  public showChange(changeCents: number): Promise<CustomerDisplayPublishResult> {
    this.assertReady();
    this.endReceiptQr();
    this.cartConcealed = false;
    this.changeCents = changeCents;
    this.mode = "change";
    return this.publish(this.transactionCart());
  }

  public showSuccess(
    changeCents: number,
  ): Promise<CustomerDisplayPublishResult> {
    this.assertReady();
    this.endReceiptQr();
    this.cartConcealed = false;
    this.changeCents = changeCents;
    this.mode = "success";
    return this.publish(this.transactionCart());
  }

  /**
   * 收银员在付款成功页点「显示小票二维码」：客显切到「付款完成 + 二维码」画面。
   *
   * 画面仍是现有的 success 模式（左侧保留本单明细），二维码链接经 JS 侧通道交给客显 surface。
   * 收起条件：再点一次（hideReceiptQr）、离开成功页、购物车出现新商品、显示满 60 秒、
   * 以及锁屏 / 退出触发的清屏。
   */
  public async showReceiptQr(
    request: CustomerDisplayReceiptQrRequest,
  ): Promise<CustomerDisplayReceiptQrResult> {
    this.assertReady();
    // 购物车里已经有商品 = 下一单开始了，不能再把上一单的二维码推上客显。
    if (this.readCart().lines.length > 0) return "unavailable";
    const cart = this.lastNonEmptyCart;
    if (
      cart === null ||
      cart.actualAmount.cents !== request.expectedTotalCents
    ) {
      return "unavailable";
    }

    // 先写侧通道再发布：surface 收到 success 快照时链接必须已经就位。
    setCustomerDisplayReceiptQr({
      url: request.url,
      shortCode: request.shortCode,
    });
    this.cartConcealed = false;
    this.changeCents = request.changeCents;
    this.mode = "success";
    this.beginReceiptQr();
    const generation = this.receiptQrGeneration;

    let published = false;
    try {
      published = (await this.publish(cart)).status !== "failed";
    } catch {
      published = false;
    }
    // 等待发布期间已被收起（或被新的一次显示取代）时，以后来的状态为准。
    const stillCurrent =
      this.receiptQrShowing && this.receiptQrGeneration === generation;
    if (!published) {
      // 客显没收到这一帧：不能让按钮停在「正在显示」，客显回到跟随购物车的状态。
      if (stillCurrent) this.restoreCartAfterReceiptQr();
      return "unavailable";
    }
    return stillCurrent ? "shown" : "unavailable";
  }

  /** 收起小票二维码，客显回到跟随购物车的状态；当前没有显示时什么都不做。 */
  public hideReceiptQr(): Promise<CustomerDisplayPublishResult> | null {
    if (!this.receiptQrShowing) return null;
    this.endReceiptQr();
    if (this.destroyed || !this.initialized) return null;
    return this.showCart();
  }

  public isReceiptQrShowing(): boolean {
    return this.receiptQrShowing;
  }

  /** 订阅「是否正在显示小票二维码」的变化（含 60 秒自动收起、下一单开始、清屏）。 */
  public subscribeReceiptQr(listener: () => void): () => void {
    this.receiptQrListeners.add(listener);
    return () => {
      this.receiptQrListeners.delete(listener);
    };
  }

  public setAdvert(
    advert: CustomerDisplaySnapshot["advert"],
  ): Promise<CustomerDisplayPublishResult> {
    this.assertReady();
    this.advert = advert;
    return this.publish(this.currentFrameCart());
  }

  /**
   * 注册广告位变化监听（用 setter 而不是构造参数，避免与播放层互相依赖的构造顺序问题）。
   * 首次发布与之后每次位置变化都会通知；传 null 取消。
   */
  public setAdvertSlotListener(
    listener: CustomerDisplayAdvertSlotListener | null,
  ): void {
    this.advertSlotListener = listener;
    // 新监听器还没收到过任何位置，下次发布时需要重新通知一次当前位置。
    this.advertSlot = null;
  }

  /**
   * 按当前状态重发一次画面。商品缩略图等异步素材就绪后用它刷新，不改变 mode。
   * 协调器已销毁或尚未初始化时静默忽略，避免晚到的回调打断退出流程。
   */
  public refresh(): Promise<CustomerDisplayPublishResult> | null {
    if (this.destroyed || !this.initialized) return null;
    return this.publish(this.currentFrameCart());
  }

  /**
   * 收银员重新登录后，把清屏期间藏起来的购物车放回客显（手动锁屏不清购物车）。
   * 不在「清屏后只播广告」状态、已销毁或尚未初始化时什么都不做。
   */
  public revealCart(): Promise<CustomerDisplayPublishResult> | null {
    if (this.destroyed || !this.initialized || !this.cartConcealed) return null;
    this.cartConcealed = false;
    const current = this.readCart();
    this.mode = current.lines.length > 0 ? "cart" : "idle";
    return this.publish(current);
  }

  /**
   * 锁屏、设备拒绝与 runtime 退出都必须主动覆盖公共外屏；
   * 不能依赖下一笔购物车变更来清除上一位顾客的交易。
   *
   * 广告不是交易内容：keepAdvert 为 true 时保留当前广告，客显直接进入空闲全屏广告位，
   * 平板停在收银员登录页时继续轮播；缺省仍连广告一起清。
   */
  public clearSensitiveContent(
    options: CustomerDisplayClearOptions = {},
  ): Promise<CustomerDisplayPublishResult> {
    // 放在 assertReady 之前：协调器状态异常时也必须先清掉二维码侧通道。
    this.endReceiptQr();
    this.assertReady();
    this.lastNonEmptyCart = null;
    this.changeCents = 0;
    if (!options.keepAdvert) this.advert = null;
    this.mode = "idle";
    // 之后的广告帧 / 缩略图刷新一律不带购物车，直到主屏重新展示。
    this.cartConcealed = true;
    return this.publish(null);
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.endReceiptQr();
    this.receiptQrListeners.clear();
    this.unsubscribeCart?.();
    this.unsubscribeCart = null;
  }

  private onCartChanged(): void {
    if (this.destroyed) return;
    const current = this.readCart();
    if (this.receiptQrShowing) {
      // 二维码显示期间购物车仍为空（清车通知等）时保持不动；
      // 一旦出现商品就是下一单开始：收起二维码，客显回到购物车。
      if (current.lines.length === 0) return;
      this.endReceiptQr();
      this.changeCents = 0;
    } else if (this.mode !== "idle" && this.mode !== "cart") {
      return;
    }
    // 购物车有新变化（沿用原有行为，照常跟随购物车），清屏后的隐藏状态到此结束。
    this.cartConcealed = false;
    this.mode = current.lines.length > 0 ? "cart" : "idle";
    void this.publish(current).catch(() => {
      // 客显验证或桥接异常不能传播到共享购物车的主交易通知。
    });
  }

  private beginReceiptQr(): void {
    this.clearReceiptQrTimer();
    this.receiptQrGeneration += 1;
    const setTimer =
      this.options.setTimer ??
      ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
    this.receiptQrTimer = setTimer(() => {
      // 显示满 60 秒自动收起；发布失败不向外抛。
      void this.hideReceiptQr()?.catch(() => undefined);
    }, CUSTOMER_DISPLAY_RECEIPT_QR_TIMEOUT_MS);
    if (this.receiptQrShowing) return;
    this.receiptQrShowing = true;
    this.notifyReceiptQr();
  }

  /**
   * 结束小票二维码显示：停定时器、清空 JS 侧通道、通知界面。
   * 侧通道无条件清空（即使本对象认为没在显示），保证清屏路径不会留下上一单的链接。
   */
  private endReceiptQr(): void {
    this.clearReceiptQrTimer();
    clearCustomerDisplayReceiptQr();
    if (!this.receiptQrShowing) return;
    this.receiptQrGeneration += 1;
    this.receiptQrShowing = false;
    this.notifyReceiptQr();
  }

  private clearReceiptQrTimer(): void {
    if (this.receiptQrTimer === null) return;
    const clearTimer =
      this.options.clearTimer ??
      ((handle: unknown) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>));
    clearTimer(this.receiptQrTimer);
    this.receiptQrTimer = null;
  }

  private restoreCartAfterReceiptQr(): void {
    this.endReceiptQr();
    const current = this.readCart();
    this.changeCents = 0;
    this.mode = current.lines.length > 0 ? "cart" : "idle";
    void this.publish(current).catch(() => {
      // 客显发布异常不能传播到付款成功页。
    });
  }

  private notifyReceiptQr(): void {
    for (const listener of [...this.receiptQrListeners]) {
      try {
        listener();
      } catch {
        // 界面订阅方出错不能影响客显状态。
      }
    }
  }

  private readCart(): CartSnapshot {
    const current = this.cart.getSnapshot();
    if (current.lines.length > 0) {
      this.lastNonEmptyCart = current;
    }
    return current;
  }

  /**
   * 不改变 mode 的重发（换广告、缩略图就绪）该带哪份购物车。
   * 清屏后一律不带：锁屏保留下来的购物车不能跟着广告帧回到客显。
   */
  private currentFrameCart(): CartSnapshot | null {
    if (this.cartConcealed) return null;
    return this.mode === "idle" || this.mode === "cart"
      ? this.readCart()
      : this.transactionCart();
  }

  private transactionCart(): CartSnapshot | null {
    const current = this.readCart();
    return current.lines.length > 0 ? current : this.lastNonEmptyCart;
  }

  private publish(
    cart: CartSnapshot | null,
  ): Promise<CustomerDisplayPublishResult> {
    const result = this.publisher.publish({
      mode: this.mode,
      cart,
      changeCents: this.changeCents,
      advert: this.advert,
    });
    // 先发起发布再通知广告位，且不等待播放层，避免位置切换产生的广告帧抢在本帧之前。
    this.notifyAdvertSlot(cart);
    return result;
  }

  private notifyAdvertSlot(cart: CartSnapshot | null): void {
    const slot: CustomerDisplayAdvertSlot =
      cart !== null && cart.lines.length > 0 ? "checkout" : "idle";
    if (slot === this.advertSlot) return;
    this.advertSlot = slot;
    try {
      this.advertSlotListener?.(slot);
    } catch {
      // 播放层异常不能传播到客显发布或共享购物车的主交易通知。
    }
  }

  private assertAlive(): void {
    if (this.destroyed) {
      throw new Error("Customer display coordinator is destroyed.");
    }
  }

  private assertReady(): void {
    this.assertAlive();
    if (!this.initialized) {
      throw new Error("Customer display coordinator is not initialized.");
    }
  }
}
