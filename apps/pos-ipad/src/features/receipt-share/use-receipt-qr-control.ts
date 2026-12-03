import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type {
  PosReceiptQrRuntimeService,
  ReceiptQrShowInput,
} from "./receipt-qr-runtime";

import type { DisplayStatus } from "@/core/contracts";
import type { PaymentReceiptQrControl } from "@/features/payments/ui";

/** 客显连接状态的只读口（组合根的 customerDisplay 服务满足它）。 */
export type ReceiptQrDisplayStatusPort = Readonly<{
  getStatus(): Promise<DisplayStatus>;
  subscribe(listener: (status: DisplayStatus) => void): () => void;
}>;

const subscribeNothing = (): (() => void) => () => undefined;
const alwaysFalse = (): boolean => false;

/**
 * 付款成功页「显示小票二维码」按钮的状态与动作。
 *
 * 返回 undefined = 不显示按钮：开关关闭、运行时不支持，或当前不是适用的成功页（order 为 null）。
 * 这时本 hook 不订阅客显状态、不做任何动作，付款页行为与原来完全一致。
 *
 * 收起时机（任一即收起）：再点一次按钮；离开成功页 / 换单 / 页面卸载；客显断开。
 * 另外三种由客显协调器负责并经 showing 订阅反映到按钮上：购物车出现新商品、显示满 60 秒、锁屏清屏。
 */
export function useReceiptQrControl(
  input: Readonly<{
    service: PosReceiptQrRuntimeService | null;
    display: ReceiptQrDisplayStatusPort | null;
    /** 当前成功页的订单；不在成功页或这张单不适用（分期）时为 null。 */
    order: ReceiptQrShowInput | null;
  }>,
): PaymentReceiptQrControl | undefined {
  const { service, display, order } = input;
  const enabled = useSyncExternalStore(
    service?.subscribeEnabled ?? subscribeNothing,
    service?.isEnabled ?? alwaysFalse,
    service?.isEnabled ?? alwaysFalse,
  );
  const showing = useSyncExternalStore(
    service?.subscribeShowing ?? subscribeNothing,
    service?.isShowing ?? alwaysFalse,
    service?.isShowing ?? alwaysFalse,
  );
  // null = 还没读到客显状态（按不可用处理，但不会因此去收起）。
  const [displayStatus, setDisplayStatus] = useState<DisplayStatus | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const orderGuid = order?.orderGuid ?? null;
  const active = service !== null && enabled && orderGuid !== null;
  const orderRef = useRef(order);
  orderRef.current = order;
  const requestInFlight = useRef(false);

  // 只有按钮会出现时才订阅客显状态。
  useEffect(() => {
    if (!active || !display) {
      setDisplayStatus(null);
      return undefined;
    }
    let cancelled = false;
    let eventSeen = false;
    const unsubscribe = display.subscribe((status) => {
      if (cancelled) return;
      eventSeen = true;
      setDisplayStatus(status);
    });
    void display.getStatus().then(
      (status) => {
        // 已经收到过更新的状态事件时，不让这次较早发出的查询结果盖回去。
        if (!cancelled && !eventSeen) setDisplayStatus(status);
      },
      () => {
        if (!cancelled && !eventSeen) setDisplayStatus("failed");
      },
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [active, display]);

  // 离开成功页、成功页换了订单或页面卸载：收起客显上的二维码。
  useEffect(() => {
    if (!service || orderGuid === null) return undefined;
    setFailed(false);
    return () => {
      void service.hide();
    };
  }, [service, orderGuid]);

  // 显示期间客显断开：收起，按钮回到「置灰 + 客显未连接」。
  useEffect(() => {
    if (service && showing && displayStatus !== null && displayStatus !== "ready") {
      void service.hide();
    }
  }, [service, showing, displayStatus]);

  const onToggle = useCallback(() => {
    const current = orderRef.current;
    if (!service || !current || requestInFlight.current) return;
    setFailed(false);
    if (service.isShowing()) {
      void service.hide();
      return;
    }
    requestInFlight.current = true;
    void service
      .show(current)
      .then((result) => {
        // 等待期间成功页已换单 / 离开时，不把这次的结果写到别的订单上。
        if (orderRef.current?.orderGuid === current.orderGuid) {
          setFailed(result !== "shown");
        }
      })
      .finally(() => {
        requestInFlight.current = false;
      });
  }, [service]);

  if (!active) return undefined;
  return {
    displayAvailable: displayStatus === "ready",
    showing,
    failed: failed && !showing,
    onToggle,
  };
}
