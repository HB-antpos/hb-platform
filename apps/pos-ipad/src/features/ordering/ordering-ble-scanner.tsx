import { useIsFocused } from "@react-navigation/native";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Keyboard } from "react-native";

import { resolveOrderingLocale } from "./ordering-copy";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import { BleScannerLoginPanel } from "@/features/settings/ble-scanner-settings";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";

export type OrderingBleScanner = Readonly<{
  /** 配对面板是否打开：打开期间页面要让出 BLE 扫码租约，码交给面板的测试 / 配对流程。 */
  open: boolean;
  /** 打开配对面板；原生包没有 BLE 服务（旧包）时为 undefined，页面不显示入口。 */
  openPanel: (() => void) | undefined;
  /** 面板本身（铺满整个路由的遮罩层），路由把它放在页面后面渲染。 */
  panel: ReactNode;
}>;

/**
 * 订货登录页 / 订货工作台的蓝牙扫码枪入口。
 *
 * 中文注释：
 * 1. 订货不要求设备注册、也没有收银员登录，进不了设置页；这里复用收银登录页的 BleScannerLoginPanel，
 *    配对只写本机扫码枪配置，不涉及订单、支付或员工数据。
 * 2. 顶部状态条「蓝牙枪 未配对」也登记为打开同一个面板的入口（和设备注册页一致）。
 *    只在本页获得焦点时登记；离开时只清掉自己登记的那个，
 *    免得 replace 跳页时旧页晚一步卸载，把新页刚登记的入口清掉。
 */
export function useOrderingBleScanner(language: string): OrderingBleScanner {
  const runtime = usePosRuntime();
  const service = runtime.services?.scanner?.ble ?? null;
  const router = runtime.services?.scanner?.router;
  const [open, setOpen] = useState(false);
  const openPanel = useCallback(() => {
    // 先收起软键盘，免得盖住面板。
    Keyboard.dismiss();
    setOpen(true);
  }, []);
  const closePanel = useCallback(() => setOpen(false), []);

  const isFocused = useIsFocused();
  const setOpenPairing = usePosShellStore((state) => state.setBleScannerOpenPairing);
  useEffect(() => {
    if (!service || !isFocused) return undefined;
    setOpenPairing(openPanel);
    return () => {
      if (usePosShellStore.getState().bleScannerOpenPairing === openPanel) setOpenPairing(null);
    };
  }, [isFocused, openPanel, service, setOpenPairing]);

  return {
    open: open && service !== null,
    openPanel: service ? openPanel : undefined,
    panel:
      open && service ? (
        <BleScannerLoginPanel
          locale={resolveOrderingLocale(language)}
          onClose={closePanel}
          router={router}
          service={service}
        />
      ) : null,
  };
}
