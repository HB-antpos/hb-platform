import type { CashDrawerPort } from "@hb/pos-domain/core/contracts/drawer";
import type { PrinterPort } from "@hb/pos-domain/core/contracts/printer";
import type { FulfilmentStore } from "@hb/pos-domain/features/fulfilment/index";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";

/**
 * 履约端口观察层（只做旁路诊断，不改变任何行为）。
 *
 * 背景：共享包 pos-domain 的 FulfilmentService 会把注入端口抛出的异常收敛成固定结果，
 * 原始异常从不上报——
 * - printer.connect 抛错 → errorCodeOf(error, "PRINTER_CONNECT_FAILED")，任务落 Failed；
 * - printer.print 抛错 → "PRINT_EXCEPTION"，任务落 Ambiguous（禁止自动重打）；
 * - drawer.open 抛错 → "DRAWER_EXCEPTION"，事件落 Unknown（需主管确认）；
 * - store.finishPrintJob / finishDrawerEvent 抛错 → finishOrFalse 吞成 false → recovery-required。
 * 共享包不许改，于是在 App 组合根给这几个端口包一层：抛错时先写中心日志，再把同一个异常原样抛回；
 * 正常返回值原样透传。上下文只带任务 / 事件 id 与外设 id，绝不带小票字节。
 */
type FulfilmentHardwarePort = Pick<PrinterPort, "connect" | "print"> &
  Pick<CashDrawerPort, "open">;

type PortFailure = Readonly<{
  action: string;
  errorCode: string;
  level: "Warning" | "Error";
  context: Readonly<Record<string, string>>;
}>;

async function observePortCall<T>(
  failure: PortFailure,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    reportSwallowedError({
      area: "fulfilment",
      action: failure.action,
      errorCode: failure.errorCode,
      error,
      level: failure.level,
      context: failure.context,
    });
    // 原样重新抛出：吞不吞、落什么状态仍由共享包的 FulfilmentService 决定。
    throw error;
  }
}

/** 包装打印机 / 钱箱硬件端口；只覆盖 FulfilmentService 实际调用的三个方法。 */
export function observeFulfilmentHardware(
  port: FulfilmentHardwarePort,
): FulfilmentHardwarePort {
  return {
    connect: (deviceId) =>
      observePortCall(
        {
          action: "printer-connect",
          errorCode: "PRINTER_CONNECT_FAILED",
          level: "Warning",
          context: { printerId: deviceId },
        },
        () => port.connect(deviceId),
      ),
    print: (jobId, bytes) =>
      observePortCall(
        {
          action: "printer-print",
          errorCode: "PRINT_EXCEPTION",
          level: "Error",
          context: { jobId },
        },
        () => port.print(jobId, bytes),
      ),
    open: (eventId) =>
      observePortCall(
        {
          action: "drawer-open",
          errorCode: "DRAWER_EXCEPTION",
          level: "Error",
          context: { eventId },
        },
        () => port.open(eventId),
      ),
  };
}

/**
 * 包装履约仓储：只观察被 finishOrFalse 吞掉的两个终态写入；其余方法原样转发
 * （它们的异常本就会向上抛出，不在这里重复上报）。
 */
export function observeFulfilmentStore(store: FulfilmentStore): FulfilmentStore {
  return {
    listQueuedPrintJobs: () => store.listQueuedPrintJobs(),
    listRequiredDrawerEvents: () => store.listRequiredDrawerEvents(),
    claimQueuedPrintJob: (jobId) => store.claimQueuedPrintJob(jobId),
    beginManualPrintRetry: (jobId) => store.beginManualPrintRetry(jobId),
    finishPrintJob: (jobId, expected, state, errorCode, audit) =>
      observePortCall(
        {
          action: "finish-print-job",
          errorCode: "DURABILITY_CONFLICT",
          level: "Error",
          context: { jobId, state },
        },
        () => store.finishPrintJob(jobId, expected, state, errorCode, audit),
      ),
    claimRequiredDrawerEvent: (eventId) => store.claimRequiredDrawerEvent(eventId),
    beginManualDrawerRetry: (eventId) => store.beginManualDrawerRetry(eventId),
    beginManualDrawerOpen: (input, authorization) =>
      store.beginManualDrawerOpen(input, authorization),
    finishDrawerEvent: (eventId, expected, state, errorCode, audit) =>
      observePortCall(
        {
          action: "finish-drawer-event",
          errorCode: "DURABILITY_CONFLICT",
          level: "Error",
          context: { eventId, state },
        },
        () => store.finishDrawerEvent(eventId, expected, state, errorCode, audit),
      ),
    createLastReceiptReprint: (input, authorization) =>
      store.createLastReceiptReprint(input, authorization),
  };
}
