import { useCallback, useEffect, useState } from "react";

import { usePosShellStore } from "./pos-shell-store";

import type { ScannerCaptureStatus } from "@/core/peripherals/scanner";

/**
 * 顶栏「扫码」指示的汇总器。
 *
 * 收银、付款、登录、设置等页面各自挂一个扫码捕获（HidScannerCapture）。页面切换时，
 * 新页面启用与旧页面清理的先后并不固定：要是大家直接覆盖同一个顶栏状态，旧页面晚一步上报的
 * 「未启用」就会盖掉新页面的「HID 就绪」。所以每个捕获按自己的身份登记，顶栏取所有登记里
 * 最活跃的一个（相机 > HID 就绪 > 未聚焦）。
 *
 * 只登记非 inactive 的状态：inactive 对汇总没有贡献，上报 inactive 就等于注销。
 * 这样组件卸载后子组件清理里迟到的 inactive 也不会留下永远注销不掉的登记。
 */
const activeCaptureByOwner = new Map<symbol, Exclude<ScannerCaptureStatus, "inactive">>();

const STATUS_RANK: Readonly<Record<ScannerCaptureStatus, number>> = {
  inactive: 0,
  capturing: 1,
  camera: 2,
};

export function summarizeScannerCaptureStatus(
  statuses: Iterable<ScannerCaptureStatus>,
): ScannerCaptureStatus {
  let summary: ScannerCaptureStatus = "inactive";
  for (const status of statuses) {
    if (STATUS_RANK[status] > STATUS_RANK[summary]) summary = status;
  }
  return summary;
}

/** 登记某个扫码捕获的当前状态（inactive 即注销），并把汇总结果写进顶栏。 */
export function reportScannerCaptureStatus(
  owner: symbol,
  status: ScannerCaptureStatus,
): void {
  if (status === "inactive") {
    activeCaptureByOwner.delete(owner);
  } else {
    activeCaptureByOwner.set(owner, status);
  }
  usePosShellStore
    .getState()
    .setScanner(summarizeScannerCaptureStatus(activeCaptureByOwner.values()));
}

/**
 * 给一个扫码捕获用的上报回调，直接传给 HidScannerCapture 的 onCaptureStatusChange。
 * 身份随组件生命周期固定；卸载时自动注销，不依赖子组件清理有没有报 inactive。
 */
export function useScannerCaptureStatusReporter(): (
  status: ScannerCaptureStatus,
) => void {
  const [owner] = useState(() => Symbol("scanner-capture"));
  useEffect(
    () => () => {
      reportScannerCaptureStatus(owner, "inactive");
    },
    [owner],
  );
  return useCallback(
    (status: ScannerCaptureStatus) => reportScannerCaptureStatus(owner, status),
    [owner],
  );
}
