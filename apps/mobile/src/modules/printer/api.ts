import { Platform } from "react-native";
import type { ProductDetail } from "@/modules/product-maintenance/types";
import { isUnsupportedPrinterTransport, requiresSystemPairing } from "@/modules/printer/device-list";
import {
  buildCashRegisterUserBarcodeLabelCommand,
  buildEmployeeCashierBarcodeLabelCommand,
  buildPackCartonLabelCommand,
  buildPackPalletLabelCommand,
} from "@/modules/printer/cpcl-labels";
import {
  connectPrinter,
  disconnectPrinter,
  drainNativeLinkDiagnostics,
  getPrinterStatus as getNativePrinterStatus,
  isBlePrintingSupported,
  printNativeBigDiscountLabel,
  printNativeClearanceLabel,
  printNativeDiscountLabel,
  printNativeProductLabel,
  printNativeWarehouseLocationLabel,
  printNativeWarehouseProductLabel,
  printRawCommand,
  scanPrinters,
} from "@/modules/printer/native";
import {
  describeLinkError,
  describePrintWriteFailure,
  recordPrinterLink,
  recordPrinterNativeStatus,
  recordPrinterPrintSuccess,
  type PrinterLinkTrigger,
} from "@/modules/printer/link-diagnostics";
import { buildReceiptPrinterTestCommand } from "@/modules/printer/receipt";
import { PrinterStorage } from "@/modules/printer/storage";
import { usePrinterStore, useReceiptPrinterStore } from "@/modules/printer/state";
import type {
  CashRegisterUserBarcodeLabelPrintPayload,
  EmployeeCashierBarcodeLabelPrintPayload,
  PackCartonLabelPrintPayload,
  PackPalletLabelPrintPayload,
  PrinterDevice,
  PrinterStatus,
  ProductLabelPrintPayload,
  SavedPrinter,
  WarehouseLocationLabelPrintPayload,
  WarehouseProductLabelPrintPayload,
} from "@/modules/printer/types";
import { isIosReviewSessionActive } from "@/modules/ios-review/session";

const IOS_REVIEW_LABEL_PRINTER: SavedPrinter = {
  name: "App Review Label Printer",
  address: "IOS-REVIEW-LABEL",
};
const IOS_REVIEW_RECEIPT_PRINTER: SavedPrinter = {
  name: "App Review Receipt Printer",
  address: "IOS-REVIEW-RECEIPT",
};

interface ProductLabelOverrides {
  barcode?: string | null;
  retailPrice?: number | null;
  discountRate?: number | null;
  clearanceBarcode?: string | null;
  clearancePrice?: number | null;
}

let printerOperationTail: Promise<unknown> = Promise.resolve();
let labelConnectionInvalidated = false;
let autoReconnectIntent = 0;
// 标签累计成功发出的次数：调用方在一次打印前后比较，就知道这次打印中途有没有已经打出标签。
let labelsPrinted = 0;
// 打印前「补连接」就失败的错误（数据还一个字节都没发出去），可以安全地重新连接后重试。
const connectFailedBeforeSendErrors = new WeakSet<object>();
// 原生蓝牙状态上一次的指纹：只在变化时才取走原生事件，避免每 5 秒轮询都调一次原生。
let lastNativeDrainKey: string | null = null;

// —— iOS：空闲后先重连再打 ——
// 现象（2026-12-11 中心日志两条样本）：同一条连接上连着打没事，停一分钟以上再打，整张写入卡到超时，
// 而 iOS 这边一直显示「已连接」。超时后重连只要不到 1 秒，新连接又能正常打。
// 做法：标签连接空闲超过阈值时，打印前先断开重连，换一条新连接再写。
// 只对出过写入超时的手机启用（本机记一次，之后一直生效），没出过问题的手机行为完全不变。
/** 成功阶段的打印间隔最长十几秒，两次失败前分别空闲约 64 秒和 121 秒，阈值取两者之间。 */
const IDLE_RECONNECT_THRESHOLD_MS = 30_000;
/** 断开后原生层要等系统的断开回调才允许再连同一台打印机（实测不到 100 毫秒），先等一下再连。 */
const IDLE_RECONNECT_SETTLE_MS = 200;
/** 仍撞上「上一个连接还在断开中」时的重试次数（含第一次）。 */
const IDLE_RECONNECT_MAX_ATTEMPTS = 3;
// 标签连接最近一次有数据往来的时刻：连接成功或标签打印成功。null = 本次进程里还没有过。
let labelLinkLastActiveAtMs: number | null = null;
// 这台手机是否出过标签打印写入超时。null = 还没从本地存储读过。
let idleReconnectArmed: boolean | null = null;

// —— iOS：写入超时后，下一张之前先把打印机里的半张标签冲掉 ——
// 现象：超时后的下一张，商品名称印成黑条，其余内容正常。
// 推断（没有在打印机上验证过）：超时那张停在某块位图数据的中间，打印机断开重连后并不丢弃这半条指令，
// 还在等剩下的位图数据，于是把下一张开头的内容当成数据吞掉。
// 做法：超时后的下一次打印，先单独发一段填充，再发正常标签——
//   1. 先发一行标签开头：打印机若其实是空闲的（比如中途被关机重开），后面的填充落在一张不会打印的标签里，
//      不会被当成普通文字印出来；
//   2. 再发一串十六进制 0（位图里是白点），长度不少于上一张的总字节数，足够把没收完的位图数满；
//      多出来的部分是打印机不认识的指令行，会被忽略；
//   3. 随后正常标签自己的开头行重新开一张，之前残留的内容不再出纸。
// 只在 iOS、且出过写入超时之后的那一次打印才发，平时的打印完全不变。
/** 填充行：64 个十六进制 0 加换行。分成短行，避免一整行过长撑爆打印机的行缓冲。 */
const STALE_LABEL_FLUSH_LINE = `${"0".repeat(64)}\r\n`;
/** 旧原生包不带回上一张的字节数时的填充长度：一张商品价签约 17–19KB，取 32KB 留足余量。 */
const STALE_LABEL_FLUSH_DEFAULT_BYTES = 32 * 1024;
const STALE_LABEL_FLUSH_MAX_BYTES = 64 * 1024;
/** 填充前的标签开头行。高度取商品价签的常用值：个别固件若不认第二个开头行，下一张仍按正常页高出纸。 */
const STALE_LABEL_FLUSH_HEADER = "! 0 200 200 320 1\r\n";
// 待冲刷的残留：哪台打印机、填充多少字节。null = 没有。只记在内存里，App 重启后不再补发。
let staleLabelFlush: { address: string | null; bytes: number } | null = null;

/** 已成功发出的标签总数（单调递增）。 */
export function getPrintedLabelCount() {
  return labelsPrinted;
}

/**
 * 这次打印是否在「连接打印机」这一步就失败了（还没有任何数据发给打印机）。
 * 写入途中才失败的错误返回 false：可能已经打出部分标签，调用方不能自动重印。
 */
export function isPrinterConnectFailureBeforeSend(error: unknown) {
  return typeof error === "object" && error !== null && connectFailedBeforeSendErrors.has(error);
}

function runPrinterOperation<T>(operation: () => Promise<T>): Promise<T> {
  // 两类打印机共用一个原生连接；检查、写入、切换设备必须作为完整操作串行执行。
  const result = printerOperationTail.then(operation);
  printerOperationTail = result.catch(() => undefined);
  return result;
}

function isPrinterConnectionError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: string; message?: string };
  return code === "PRINTER_CONNECTION_LOST" || code === "PRINT_TIMEOUT" ||
    /broken pipe|\bEPIPE\b|socket.*(?:closed|reset)|connection.*(?:lost|closed|reset)|printer.*disconnected|no bluetooth printer is connected/i.test(message ?? "");
}

/**
 * 把安卓原生层缓冲的蓝牙事件（ACL 断开/连上、配对、GATT 状态码、每次连接尝试的现场与耗时）并入链路诊断。
 * 必须在记录 connect.ok / connect.fail 之前调用，原生事件按它们真实的发生时间排进事件序列。
 * 旧原生包与 iOS 没有这个接口（返回空）；任何异常都吞掉，不能影响连接与打印。
 */
async function recordNativeLinkEvents() {
  try {
    const events = await drainNativeLinkDiagnostics();
    for (const { ev, atMs, ...fields } of events) {
      recordPrinterLink("native.diag", { ev, ...fields }, atMs);
    }
  } catch {
    // 诊断只是旁路。
  }
}

/**
 * 所有蓝牙连接尝试的统一出口：记录开始、结果与耗时，供蓝牙链路诊断（link-diagnostics）使用。
 * 只做旁路记录，原样返回结果或抛出原错误，不改变任何连接行为。
 */
async function connectPrinterLogged(
  printer: SavedPrinter,
  trigger: PrinterLinkTrigger,
  nativeStatus?: PrinterStatus,
) {
  const role = trigger === "receipt-test" ? "receipt" : "label";
  const startedAtMs = Date.now();
  recordPrinterLink("connect.start", {
    role,
    trigger,
    address: printer.address,
    transport: printer.transport ?? null,
    // 发起连接前原生层的状态：蓝牙是否开着、是否仍占着别的 socket。
    nativeConnected: nativeStatus?.connected,
    nativeAddress: nativeStatus?.address,
    bluetoothEnabled: nativeStatus?.enabled,
  });
  try {
    const connected = await connectPrinter(printer.address, printer.transport);
    // 耗时在连接结束的那一刻取，不能把随后取走原生事件的时间算进去。
    const elapsedMs = Date.now() - startedAtMs;
    // 标签连接刚建立：空闲计时从这里开始。
    if (connected && role === "label") labelLinkLastActiveAtMs = Date.now();
    await recordNativeLinkEvents();
    recordPrinterLink(connected ? "connect.ok" : "connect.fail", {
      role,
      trigger,
      address: printer.address,
      transport: printer.transport ?? null,
      elapsedMs,
      ...(connected ? {} : { code: "NOT_CONNECTED", message: "connect returned false" }),
    });
    return connected;
  } catch (error) {
    const elapsedMs = Date.now() - startedAtMs;
    const { code, message } = describeLinkError(error);
    await recordNativeLinkEvents();
    recordPrinterLink("connect.fail", {
      role,
      trigger,
      address: printer.address,
      transport: printer.transport ?? null,
      elapsedMs,
      code,
      message,
    });
    throw error;
  }
}

async function isIdleReconnectArmed() {
  if (idleReconnectArmed === null) {
    try {
      idleReconnectArmed = (await PrinterStorage.getIdleReconnectArmedAtMs()) !== null;
    } catch {
      // 读不到就当没出过，保持原有行为。
      idleReconnectArmed = false;
    }
  }
  return idleReconnectArmed;
}

/** 这台 iPhone 出了一次标签打印写入超时：记下来，之后空闲后的打印都先重连。 */
function armIdleReconnect() {
  if (Platform.OS !== "ios" || idleReconnectArmed === true) return;
  idleReconnectArmed = true;
  try {
    void PrinterStorage.setIdleReconnectArmedAtMs(Date.now()).catch(() => undefined);
  } catch {
    // 存不下只影响下次启动后是否还记得，本次进程内已生效。
  }
}

/** 这台 iPhone 的标签写入超时了：打印机里可能留着半张标签，记下来，下一次打印前先冲掉。 */
function markStaleLabelData(error: unknown) {
  if (Platform.OS !== "ios") return;
  const { writeTotalBytes, writeSentBytes } = describePrintWriteFailure(error);
  // 带诊断的新原生包明确说一个字节都没发出去：打印机里没有残留，不用冲。
  if (writeSentBytes === 0) return;
  const total = typeof writeTotalBytes === "number" && writeTotalBytes > 0 ? writeTotalBytes : STALE_LABEL_FLUSH_DEFAULT_BYTES;
  staleLabelFlush = {
    address: usePrinterStore.getState().savedPrinter?.address ?? null,
    bytes: Math.min(STALE_LABEL_FLUSH_MAX_BYTES, Math.max(staleLabelFlush?.bytes ?? 0, total)),
  };
}

function buildStaleLabelFlushCommand(bytes: number) {
  return STALE_LABEL_FLUSH_HEADER + STALE_LABEL_FLUSH_LINE.repeat(Math.ceil(bytes / 64));
}

/** 上一张写入超时后的第一次打印：先发填充把打印机里的半张标签冲掉。发送失败时保留标记，下次再冲。 */
async function flushStaleLabelData() {
  const pending = staleLabelFlush;
  if (!pending) return;
  // 中途换了打印机：残留在原来那台上，对新打印机没有意义。
  if (pending.address !== (usePrinterStore.getState().savedPrinter?.address ?? null)) {
    staleLabelFlush = null;
    return;
  }
  recordPrinterLink("print.flush", { bytes: pending.bytes });
  await printRawCommand(buildStaleLabelFlushCommand(pending.bytes));
  staleLabelFlush = null;
}

function isPreviousConnectionStillDisconnecting(error: unknown) {
  const message = typeof error === "object" && error !== null ? (error as { message?: unknown }).message : null;
  return typeof message === "string" && /still disconnecting/i.test(message);
}

function wait(ms: number) {
  return new Promise<void>((resolve) => { setTimeout(resolve, ms); });
}

/**
 * iOS：标签连接空闲超过阈值时，打印前先断开重连（原因见文件顶部说明）。
 * 只处理界面认为「连着」的热连接；已断开、已暂停、已作废的连接仍走原有的补连流程。
 * 重连失败会照常抛出：此时数据一个字节都没发，调用方可以安全地重新连接后重试。
 */
async function refreshIdleLabelConnection() {
  if (Platform.OS !== "ios" || isIosReviewSessionActive()) return;
  const store = usePrinterStore.getState();
  if (labelConnectionInvalidated || store.autoReconnectPaused || !store.hydrated ||
      store.status !== "connected" || !store.savedPrinter?.address) {
    return;
  }
  // 本次进程里没记录过连接时刻（例如连接是原生层留下的）也按空闲处理。
  if (labelLinkLastActiveAtMs !== null && Date.now() - labelLinkLastActiveAtMs < IDLE_RECONNECT_THRESHOLD_MS) return;
  if (!(await isIdleReconnectArmed())) return;

  // 作废旧连接：即使断开调用失败，后面的补连也会走完整流程，不会把旧连接当热连接直接写。
  labelConnectionInvalidated = true;
  try {
    await disconnectPrinter();
  } catch {
    // 断开失败不拦打印，交给下面的连接去处理。
  }
  for (let attempt = 1; ; attempt += 1) {
    await wait(IDLE_RECONNECT_SETTLE_MS);
    try {
      await ensureConnectedPrinter({ idleRefresh: true });
      return;
    } catch (error) {
      if (attempt >= IDLE_RECONNECT_MAX_ATTEMPTS || !isPreviousConnectionStillDisconnecting(error)) throw error;
    }
  }
}

async function runLabelPrint(print: () => Promise<boolean>) {
  return runPrinterOperation(async () => {
    try {
      await refreshIdleLabelConnection();
      await ensureConnectedPrinter({ preferHotWrite: true });
    } catch (error) {
      // 补连接失败：还没有任何数据发出，标记出来供界面提供「重新连接并重试」。
      if (typeof error === "object" && error !== null) connectFailedBeforeSendErrors.add(error);
      throw error;
    }
    // 从开始下发到失败的耗时：原生层的写入看门狗是 15–120 秒，耗时贴着它就说明是整张卡死而不是立刻报错。
    const printStartedAtMs = Date.now();
    try {
      await flushStaleLabelData();
      const printed = await print();
      if (printed) {
        labelsPrinted += 1;
        labelLinkLastActiveAtMs = Date.now();
        // 累计本次连接会话内的打印次数与最近打印时间（诊断用：判断是不是空闲一段时间后断线）。
        recordPrinterPrintSuccess();
      }
      return printed;
    } catch (error) {
      if (isPrinterConnectionError(error)) {
        const { code, message } = describeLinkError(error);
        // 打印写入时才发现连接已断：蓝牙链路诊断里的一次“断线”。
        // 带诊断的新 iOS 原生包会随错误带回写入现场（卡在等应答还是等发送缓冲、已发多少字节）。
        recordPrinterLink("link.lost", {
          source: "print",
          code,
          message,
          printElapsedMs: Date.now() - printStartedAtMs,
          ...describePrintWriteFailure(error),
        });
        // 写入超时：这台手机之后空闲后的打印都先重连（仅 iOS）。
        if (code === "PRINT_TIMEOUT") {
          armIdleReconnect();
          // 这张可能只发了一半：下一次打印前先把打印机里的残留冲掉（仅 iOS）。
          markStaleLabelData(error);
        }
        // 兼容旧原生包：写失败后主动丢弃仍被标记为 connected 的 socket。
        // 数据可能已部分发送，只恢复连接状态，不重放本次标签。
        labelConnectionInvalidated = true;
        try {
          await disconnectPrinter();
        } catch {
          // 保留实际打印错误，不能用清理失败覆盖它。
        }
        const store = usePrinterStore.getState();
        store.setLastError(error instanceof Error ? error.message : String(error));
        store.setStatus(store.autoReconnectPaused ? "paused" : "disconnected");
      }
      throw error;
    }
  });
}

function toSavedPrinter(device: PrinterDevice | SavedPrinter): SavedPrinter {
  return {
    name: device.name ?? null,
    address: device.address,
    ...(device.transport ? { transport: device.transport } : {}),
  };
}

// 选择前的统一校验：旧安卓包不支持 BLE；经典蓝牙未在系统中配对时不进入连接流程。
function assertPrinterSelectable(device: PrinterDevice) {
  if (isUnsupportedPrinterTransport(device, Platform.OS, isBlePrintingSupported())) {
    throw Object.assign(new Error("This app build does not support BLE printers. Install the updated app or select the classic Bluetooth device with the same name."), {
      code: "PRINTER_BLE_UNSUPPORTED",
    });
  }
  if (requiresSystemPairing(device, Platform.OS)) {
    throw Object.assign(new Error("Pair the classic Bluetooth printer in Android Bluetooth settings first, then connect it in the app."), {
      code: "PRINTER_PAIRING_REQUIRED",
    });
  }
}

function buildPayload(detail: ProductDetail, overrides?: ProductLabelOverrides) {
  return {
    productName: detail.productName,
    itemNumber: detail.itemNumber,
    grade: detail.grade,
    supplierName: detail.localSupplierName,
    barcode: overrides?.barcode ?? detail.barcode,
    retailPrice: overrides?.retailPrice ?? detail.storePrice?.retailPrice ?? null,
    discountRate: overrides?.discountRate ?? detail.storePrice?.discountRate ?? null,
    clearanceBarcode: overrides?.clearanceBarcode ?? detail.clearancePrice?.clearanceBarcode ?? null,
    clearancePrice: overrides?.clearancePrice ?? detail.clearancePrice?.clearancePrice ?? null,
  };
}

function toNullableString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function toNullableNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeWarehouseProductLabelPayload(
  payload: WarehouseProductLabelPrintPayload
): WarehouseProductLabelPrintPayload {
  const data = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  return {
    productCode: String(data.productCode ?? data.ProductCode ?? ""),
    productName: String(data.productName ?? data.ProductName ?? ""),
    itemNumber: toNullableString(data.itemNumber ?? data.ItemNumber),
    barcode: toNullableString(data.barcode ?? data.Barcode),
    supplierName: toNullableString(data.supplierName ?? data.SupplierName),
    middlePackageQuantity: toNullableNumber(data.middlePackageQuantity ?? data.MiddlePackageQuantity),
    purchasePrice: toNullableNumber(data.purchasePrice ?? data.PurchasePrice),
    retailPrice: toNullableNumber(data.retailPrice ?? data.RetailPrice),
    domesticPrice: toNullableNumber(data.domesticPrice ?? data.DomesticPrice),
    oemPrice: toNullableNumber(data.oEMPrice ?? data.OEMPrice ?? data.oemPrice ?? data.OemPrice),
    importPrice: toNullableNumber(data.importPrice ?? data.ImportPrice),
    locationCode: toNullableString(data.locationCode ?? data.LocationCode),
    locationBarcode: toNullableString(data.locationBarcode ?? data.LocationBarcode),
  };
}

function normalizeWarehouseLocationLabelPayload(
  payload: WarehouseLocationLabelPrintPayload
): WarehouseLocationLabelPrintPayload {
  const data = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const middlePackageQuantity = toNullableNumber(data.middlePackageQuantity ?? data.MiddlePackageQuantity);
  return {
    locationGuid: String(data.locationGuid ?? data.LocationGuid ?? ""),
    locationCode: toNullableString(data.locationCode ?? data.LocationCode),
    locationBarcode: toNullableString(data.locationBarcode ?? data.LocationBarcode),
    itemNumber: toNullableString(data.itemNumber ?? data.ItemNumber),
    productName: toNullableString(data.productName ?? data.ProductName),
    middlePackageQuantity: middlePackageQuantity && middlePackageQuantity > 0 ? middlePackageQuantity : 1,
    productCount: toNullableNumber(data.productCount ?? data.ProductCount) ?? 0,
  };
}

async function ensureConnectedPrinter(options?: {
  status?: "connecting" | "reconnecting";
  force?: boolean;
  preferHotWrite?: boolean;
  /** 打印前因连接空闲而主动重连：只影响诊断里记的连接发起方。 */
  idleRefresh?: boolean;
}) {
  if (isIosReviewSessionActive()) {
    // 审核模式只展示打印成功结果，不能读取蓝牙状态或连接真实设备。
    return;
  }
  const store = usePrinterStore.getState();
  // 连接发起方：打印前补连 / 自动重连 / 启动或恢复自动连接 / 设置页手动重连。
  const trigger: PrinterLinkTrigger = options?.idleRefresh
    ? "idle-refresh"
    : options?.preferHotWrite
      ? "print"
      : options?.status === "reconnecting"
        ? "auto"
        : options?.force
          ? "start"
          : "manual";
  if (store.autoReconnectPaused) {
    recordPrinterLink("connect.skip", { role: "label", trigger, reason: "auto-reconnect-paused" });
    store.setStatus("paused");
    throw new Error("Printer auto-connect is paused. Reconnect it in Settings first.");
  }

  if (options?.preferHotWrite && !options.force && !labelConnectionInvalidated && store.hydrated &&
      store.status === "connected" && store.savedPrinter?.address) {
    // 热连接直接交给原生写入检查 socket，扫码打印只需一次原生调用。
    // 若状态事件漏报断线，写入会失败并清理旧会话；不能自动重印。
    return;
  }

  // 已完成 hydration 时复用内存中的打印机地址，避免每张标签读取一次存储。
  // 冷连接和重连仍读取原生状态，以识别当前 socket 是否属于小票打印机。
  const statusPromise = getNativePrinterStatus();
  const savedPrinterPromise = store.hydrated ? Promise.resolve(store.savedPrinter) : PrinterStorage.getPrinter();
  const [status, savedPrinter] = await Promise.all([statusPromise, savedPrinterPromise]);

  if (!savedPrinter?.address) {
    recordPrinterLink("connect.skip", { role: "label", trigger, reason: "no-saved-printer" });
    store.setStatus("disconnected");
    throw new Error("No label printer has been selected yet.");
  }

  store.setSavedPrinter(savedPrinter);
  if (!options?.force && !labelConnectionInvalidated && store.hydrated &&
      store.status === "connected" && status.connected && status.address === savedPrinter.address &&
      store.savedPrinter?.address === savedPrinter.address) {
    store.setStatus("connected");
    store.setLastError(null);
    return;
  }

  if (status.connected && status.address !== savedPrinter.address) {
    // 小票测试会临时占用原生 socket；标签打印前必须确保当前连接回到标签打印机。
    await disconnectPrinter();
  }

  store.setStatus(options?.status ?? "connecting");
  store.setLastError(null);
  try {
    const connected = await connectPrinterLogged(savedPrinter, trigger, status);
    if (!connected) {
      throw new Error("Unable to connect to the saved label printer.");
    }
    // 用户可在连接等待中暂停；不能让完成回调恢复已取消的自动连接。
    if (usePrinterStore.getState().autoReconnectPaused) {
      await disconnectPrinter();
      store.setStatus("paused");
      throw new Error("Printer auto-connect is paused. Reconnect it in Settings first.");
    }
    labelConnectionInvalidated = false;
    store.setStatus("connected");
  } catch (error) {
    store.setStatus(usePrinterStore.getState().autoReconnectPaused ? "paused" : "error");
    store.setLastError(error instanceof Error ? error.message : String(error));
    throw error;
  }
}

export async function scanPrinterDevices() {
  if (isIosReviewSessionActive()) {
    // 固定演示设备让审核员可完整体验扫描、选择和测试流程。
    return [
      { ...IOS_REVIEW_LABEL_PRINTER, bonded: true, connected: false },
      { ...IOS_REVIEW_RECEIPT_PRINTER, bonded: true, connected: false },
    ];
  }
  return scanPrinters();
}

export async function getPrinterStatus() {
  if (isIosReviewSessionActive()) {
    return {
      supported: true,
      enabled: true,
      connected: true,
      address: IOS_REVIEW_LABEL_PRINTER.address,
    };
  }
  return getNativePrinterStatus();
}

export async function selectPrinter(device: PrinterDevice) {
  // 不可连接的设备必须在恢复自动重连或修改保存/连接状态前拒绝。
  assertPrinterSelectable(device);
  if (isIosReviewSessionActive()) {
    const store = usePrinterStore.getState();
    store.setSavedPrinter(toSavedPrinter(device));
    store.setLastError(null);
    store.setStatus("connected");
    return true;
  }
  resumePrinterAutoReconnect();
  const selectionIntent = autoReconnectIntent;
  return runPrinterOperation(async () => {
    const store = usePrinterStore.getState();
    const previousPrinter = store.hydrated ? store.savedPrinter : await PrinterStorage.getPrinter();
    const selectedPrinter = toSavedPrinter(device);
    store.setStatus("connecting");
    store.setLastError(null);

    try {
      if (autoReconnectIntent !== selectionIntent || usePrinterStore.getState().autoReconnectPaused) {
        throw new Error("Printer connection was cancelled.");
      }

      const currentStatus = await getNativePrinterStatus();
      if (currentStatus.connected && currentStatus.address !== selectedPrinter.address) {
        await disconnectPrinter();
      }
      const connected = currentStatus.connected && currentStatus.address === selectedPrinter.address
        ? true
        : await connectPrinterLogged(selectedPrinter, "select", currentStatus);
      if (!connected) {
        throw new Error("Unable to connect to the selected label printer.");
      }
      if (autoReconnectIntent !== selectionIntent || usePrinterStore.getState().autoReconnectPaused) {
        await disconnectPrinter();
        throw new Error("Printer connection was cancelled.");
      }

      // 连接成功后才保存，避免连不上的地址进入自动重连。
      await PrinterStorage.setPrinter(selectedPrinter);
      store.setSavedPrinter(selectedPrinter);
      labelConnectionInvalidated = false;
      store.setLastError(null);
      store.setStatus("connected");
      return true;
    } catch (error) {
      store.setSavedPrinter(previousPrinter);
      store.setLastError(error instanceof Error ? error.message : String(error));
      if (usePrinterStore.getState().autoReconnectPaused) {
        store.setStatus("paused");
        throw error;
      }
      try {
        const currentStatus = await getNativePrinterStatus();
        store.setStatus(
          currentStatus.connected && currentStatus.address === previousPrinter?.address
            ? "connected"
            : "error"
        );
      } catch {
        store.setStatus("error");
      }
      throw error;
    }
  });
}

export async function getSavedPrinter() {
  if (isIosReviewSessionActive()) {
    return IOS_REVIEW_LABEL_PRINTER;
  }
  const store = usePrinterStore.getState();
  return store.hydrated ? store.savedPrinter : PrinterStorage.getPrinter();
}

export async function getSavedReceiptPrinter() {
  if (isIosReviewSessionActive()) {
    return IOS_REVIEW_RECEIPT_PRINTER;
  }
  return PrinterStorage.getReceiptPrinter();
}

export async function clearSavedPrinter() {
  if (isIosReviewSessionActive()) {
    const store = usePrinterStore.getState();
    store.setSavedPrinter(null);
    store.setLastError(null);
    store.setStatus("idle");
    return;
  }
  stopPrinterAutoReconnect();
  return runPrinterOperation(async () => {
    await disconnectPrinter();
    await PrinterStorage.clearPrinter();
    const store = usePrinterStore.getState();
    store.setSavedPrinter(null);
    labelConnectionInvalidated = false;
    store.setAutoReconnectPaused(false);
    store.setLastError(null);
    store.setStatus("idle");
  });
}

export async function hydrateSavedPrinter() {
  if (isIosReviewSessionActive()) {
    const store = usePrinterStore.getState();
    store.setSavedPrinter(IOS_REVIEW_LABEL_PRINTER);
    store.setStatus("connected");
    store.setHydrated(true);
    return IOS_REVIEW_LABEL_PRINTER;
  }
  const savedPrinter = await PrinterStorage.getPrinter();
  const store = usePrinterStore.getState();
  store.setSavedPrinter(savedPrinter);
  store.setHydrated(true);
  return savedPrinter;
}

export async function hydrateSavedReceiptPrinter() {
  if (isIosReviewSessionActive()) {
    const store = useReceiptPrinterStore.getState();
    store.setSavedPrinter(IOS_REVIEW_RECEIPT_PRINTER);
    store.setStatus("idle");
    store.setHydrated(true);
    return IOS_REVIEW_RECEIPT_PRINTER;
  }
  const savedPrinter = await PrinterStorage.getReceiptPrinter();
  const store = useReceiptPrinterStore.getState();
  store.setSavedPrinter(savedPrinter);
  store.setHydrated(true);
  return savedPrinter;
}

export async function connectSavedPrinter(options?: { status?: "connecting" | "reconnecting"; force?: boolean }) {
  if (isIosReviewSessionActive()) {
    const store = usePrinterStore.getState();
    store.setSavedPrinter(IOS_REVIEW_LABEL_PRINTER);
    store.setLastError(null);
    store.setStatus("connected");
    return true;
  }
  return runPrinterOperation(async () => {
    // 入队后再次读取暂停状态，避免旧的自动重连任务覆盖用户手动断开。
    if (usePrinterStore.getState().autoReconnectPaused) return false;
    await ensureConnectedPrinter(options);
    return true;
  });
}

export async function startPrinterAutoConnect() {
  resumePrinterAutoReconnect();
  return connectSavedPrinter({ status: "connecting", force: true });
}

export async function disconnectCurrentPrinter(options?: { pauseAutoReconnect?: boolean }) {
  if (isIosReviewSessionActive()) {
    const pause = options?.pauseAutoReconnect ?? false;
    const store = usePrinterStore.getState();
    store.setLastError(null);
    store.setStatus(pause ? "paused" : "disconnected");
    return true;
  }
  const pause = options?.pauseAutoReconnect ?? false;
  // 先暂停，再等待正在写入的操作结束，排队中的重连也能看到最新意图。
  autoReconnectIntent += 1;
  usePrinterStore.getState().setAutoReconnectPaused(pause);
  return runPrinterOperation(async () => {
    await disconnectPrinter();
    const store = usePrinterStore.getState();
    store.setLastError(null);
    store.setStatus(store.autoReconnectPaused ? "paused" : "disconnected");
    return true;
  });
}

/**
 * 用户主动点「重新连接」：必要时先恢复被暂停的自动重连，再立即连一次（诊断里记为 manual）。
 * 无论成败，结束后都通知自动重连清零失败计数、重新开始一轮：用户已经亲自试过了，
 * 之前累积的退避 / 探测间隔不该继续拖慢后面的自动重试。连接失败会照常抛出，由调用方提示。
 */
export async function requestPrinterReconnect() {
  if (usePrinterStore.getState().autoReconnectPaused) resumePrinterAutoReconnect();
  try {
    return await connectSavedPrinter({ status: "connecting" });
  } finally {
    usePrinterStore.getState().bumpRetryNonce();
  }
}

export function resumePrinterAutoReconnect() {
  autoReconnectIntent += 1;
  const store = usePrinterStore.getState();
  store.setAutoReconnectPaused(false);
  if (store.savedPrinter) {
    store.setStatus("disconnected");
  }
}

export function stopPrinterAutoReconnect() {
  autoReconnectIntent += 1;
  usePrinterStore.getState().setAutoReconnectPaused(true);
}

export async function syncPrinterStatus() {
  if (isIosReviewSessionActive()) {
    const status = {
      supported: true,
      enabled: true,
      connected: true,
      address: IOS_REVIEW_LABEL_PRINTER.address,
    };
    const store = usePrinterStore.getState();
    store.setSavedPrinter(IOS_REVIEW_LABEL_PRINTER);
    store.setLastError(null);
    store.setStatus("connected");
    return status;
  }
  const reportedStatus = await getPrinterStatus();
  // 清理失败时仍不能把已确认不可写的旧连接重新显示为“已连接”。
  const nativeStatus = labelConnectionInvalidated
    ? { ...reportedStatus, connected: false }
    : reportedStatus;
  const store = usePrinterStore.getState();
  // 原生状态一变化（连上 / 断开 / 蓝牙开关 / 换设备）就立刻取走原生缓冲的蓝牙事件，
  // 不等下一次连接尝试结束：这样断线前的 ACL / GATT / 蓝牙开关事件先入账，断线原因才推断得出来，
  // 也不会因 App 长时间不连接而被原生缓冲（上限 120 条）挤掉。必须在记录状态变化之前取。
  const drainKey = `${nativeStatus.supported}|${nativeStatus.enabled}|${nativeStatus.connected}|${nativeStatus.address ?? ""}`;
  if (drainKey !== lastNativeDrainKey) {
    lastNativeDrainKey = drainKey;
    await recordNativeLinkEvents();
  }
  // 原生状态变化（蓝牙开关、标签打印机连上/断开）才记一条，每 5 秒的轮询不会产生噪音。
  recordPrinterNativeStatus(nativeStatus, store.savedPrinter?.address ?? null);

  if (!store.savedPrinter) {
    store.setStatus(nativeStatus.connected ? "connected" : "idle");
    return nativeStatus;
  }

  if (nativeStatus.connected && nativeStatus.address === store.savedPrinter.address) {
    store.setStatus("connected");
    store.setLastError(null);
  } else if (store.autoReconnectPaused) {
    store.setStatus("paused");
  } else if (store.status !== "connecting" && store.status !== "reconnecting") {
    store.setStatus("disconnected");
  }

  return nativeStatus;
}

export async function testPrinterConnection() {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runLabelPrint(() => printRawCommand("! 0 200 200 160 1\r\nPAGE-WIDTH 570\r\nTEXT 7 0 20 30 HB LABEL PRINTER\r\nTEXT 4 0 20 78 Connection OK\r\nTEXT 4 0 20 118 TEST\r\nPRINT\r\n"));
}

export async function selectReceiptPrinter(device: PrinterDevice) {
  // 必须在读取状态、断开连接或写入存储前拒绝不可连接的设备。
  assertPrinterSelectable(device);
  if (isIosReviewSessionActive()) {
    const store = useReceiptPrinterStore.getState();
    store.setSavedPrinter(toSavedPrinter(device));
    store.setLastError(null);
    store.setStatus("idle");
    return true;
  }
  const nextPrinter = toSavedPrinter(device);

  // 选择只写入小票机配置，不连接原生 socket；BLE 设备在测试打印时按保存的类型直连。
  await PrinterStorage.setReceiptPrinter(nextPrinter);
  const store = useReceiptPrinterStore.getState();
  store.setSavedPrinter(nextPrinter);
  store.setAutoReconnectPaused(false);
  store.setLastError(null);
  store.setStatus("idle");
  return true;
}

export async function clearSavedReceiptPrinter() {
  if (isIosReviewSessionActive()) {
    const store = useReceiptPrinterStore.getState();
    store.setSavedPrinter(null);
    store.setLastError(null);
    store.setStatus("idle");
    return;
  }
  return runPrinterOperation(async () => {
    const savedPrinter = await PrinterStorage.getReceiptPrinter();
    const nativeStatus = await getPrinterStatus();
    if (savedPrinter?.address && nativeStatus.connected && nativeStatus.address === savedPrinter.address) {
      await disconnectPrinter();
    }

    await PrinterStorage.clearReceiptPrinter();
    const store = useReceiptPrinterStore.getState();
    store.setSavedPrinter(null);
    store.setAutoReconnectPaused(false);
    store.setLastError(null);
    store.setStatus("idle");
  });
}

export async function testReceiptPrinterConnection() {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runPrinterOperation(async () => {
    const savedPrinter = await PrinterStorage.getReceiptPrinter();
    const receiptStore = useReceiptPrinterStore.getState();
    if (!savedPrinter?.address) {
      receiptStore.setStatus("disconnected");
      throw new Error("No receipt printer has been selected yet.");
    }

    receiptStore.setSavedPrinter(savedPrinter);
    receiptStore.setStatus("connecting");
    receiptStore.setLastError(null);

    const labelStoreBeforeTest = usePrinterStore.getState();
    const previousLabelAutoReconnectPaused = labelStoreBeforeTest.autoReconnectPaused;
    const intentBeforeTest = autoReconnectIntent;
    labelStoreBeforeTest.setAutoReconnectPaused(true);
    if (labelStoreBeforeTest.savedPrinter) {
      labelStoreBeforeTest.setStatus("paused");
    }

    let testSucceeded = false;
    let testError: unknown = null;
    let cleanupError: unknown = null;

    try {
      const connected = await connectPrinterLogged(savedPrinter, "receipt-test");
      if (!connected) {
        receiptStore.setStatus("error");
        throw new Error("Unable to connect to the saved receipt printer.");
      }

      receiptStore.setStatus("connected");
      await printRawCommand(buildReceiptPrinterTestCommand());
      testSucceeded = true;
    } catch (error) {
      testError = error;
      receiptStore.setStatus("error");
      receiptStore.setLastError(error instanceof Error ? error.message : String(error));
    } finally {
      try {
        await disconnectPrinter();
      } catch (error) {
        cleanupError = error;
      }

      const labelStoreAfterTest = usePrinterStore.getState();
      const paused = autoReconnectIntent === intentBeforeTest
        ? previousLabelAutoReconnectPaused
        : labelStoreAfterTest.autoReconnectPaused;
      labelStoreAfterTest.setAutoReconnectPaused(paused);
      // 原生蓝牙模块只有一个 socket，小票测试结束后恢复标签打印机原自动重连策略。
      labelStoreAfterTest.setStatus(
        labelStoreAfterTest.savedPrinter
          ? paused
            ? "paused"
            : "disconnected"
          : "idle"
      );
    }

    if (cleanupError) {
      const cleanupMessage = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      receiptStore.setStatus("error");
      if (testError) {
        const testMessage = testError instanceof Error ? testError.message : String(testError);
        receiptStore.setLastError(`${testMessage}; disconnect failed: ${cleanupMessage}`);
      } else {
        receiptStore.setLastError(cleanupMessage);
      }
      if (testSucceeded) {
        throw new Error(`Receipt test print was sent, but disconnect failed: ${cleanupMessage}`);
      }
    }

    if (testError) {
      throw testError;
    }

    receiptStore.setStatus("disconnected");
    return true;
  });
}

export async function printProductLabel(detail: ProductDetail, overrides?: ProductLabelOverrides, printType?: string | null) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runLabelPrint(() => printNativeProductLabel(buildPayload(detail, overrides), printType));
}

export async function printProductLabelPayload(payload: ProductLabelPrintPayload, printType?: string | null) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runLabelPrint(() => printNativeProductLabel(payload, printType));
}

/** overrides 与 printProductLabel 一致：自动补打折扣标签时，多码 / 套码要带上扫到的条码与价格。 */
export async function printDiscountLabel(detail: ProductDetail, printType?: string | null, overrides?: ProductLabelOverrides) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runLabelPrint(() => printNativeDiscountLabel(buildPayload(detail, overrides), printType));
}

export async function printDiscountLabelPayload(payload: ProductLabelPrintPayload, printType?: string | null) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  // 价签更新的折扣标签也必须共用连接队列和断线恢复逻辑。
  return runLabelPrint(() => printNativeDiscountLabel(payload, printType));
}

export async function printClearanceLabel(detail: ProductDetail) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runLabelPrint(() => printNativeClearanceLabel(buildPayload(detail)));
}

/** overrides 与 printProductLabel 一致：大标签也印条码，扫到多码时要换成多码条码。 */
export async function printBigDiscountLabel(
  detail: ProductDetail,
  printType?: string | null,
  overrides?: ProductLabelOverrides,
) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runLabelPrint(() => printNativeBigDiscountLabel(buildPayload(detail, overrides), printType));
}

export async function printWarehouseProductLabel(payload: WarehouseProductLabelPrintPayload) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runLabelPrint(() => printNativeWarehouseProductLabel(normalizeWarehouseProductLabelPayload(payload)));
}

export async function printWarehouseLocationLabel(payload: WarehouseLocationLabelPrintPayload) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  return runLabelPrint(() => printNativeWarehouseLocationLabel(normalizeWarehouseLocationLabelPayload(payload)));
}

export async function printEmployeeCashierBarcodeLabel(
  payload: EmployeeCashierBarcodeLabelPrintPayload
) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  const status = await getPrinterStatus();
  if (status.supported && !status.enabled) {
    throw new Error("Bluetooth is disabled.");
  }
  // 员工条码复用标签打印机、蓝牙权限、GB18030 编码和现有单连接链路。
  return runLabelPrint(() => printRawCommand(buildEmployeeCashierBarcodeLabelCommand(payload)));
}

export async function printCashRegisterUserBarcodeLabel(
  payload: CashRegisterUserBarcodeLabelPrintPayload
) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  const status = await getPrinterStatus();
  if (status.supported && !status.enabled) {
    throw new Error("Bluetooth is disabled.");
  }
  // 老收银系统员工条码与个人码共用标签打印机链路；CPCL 在 JS 生成，走已有原生 print，无需重建原生包。
  return runLabelPrint(() => printRawCommand(buildCashRegisterUserBarcodeLabelCommand(payload)));
}

/** 打包箱标签：CPCL 在 JS 生成，走已有原生 print，无需重建原生包；多份逐张发送。 */
export async function printPackCartonLabel(
  payload: PackCartonLabelPrintPayload,
  options?: { printType?: string | null; copies?: number }
) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  const copies = Math.max(1, Math.min(10, Math.trunc(options?.copies ?? 1)));
  const rawCommand = buildPackCartonLabelCommand(payload, options?.printType);
  for (let index = 0; index < copies; index++) {
    await runLabelPrint(() => printRawCommand(rawCommand));
  }
  return true;
}

/** 打包托盘标签：每张带 1/N 张数，逐张生成并发送。 */
export async function printPackPalletLabel(
  payload: PackPalletLabelPrintPayload,
  options?: { printType?: string | null; copies?: number }
) {
  if (isIosReviewSessionActive()) {
    return true;
  }
  const copies = Math.max(1, Math.min(10, Math.trunc(options?.copies ?? 1)));
  for (let index = 1; index <= copies; index++) {
    const rawCommand = buildPackPalletLabelCommand(
      { ...payload, sheetIndex: index, sheetTotal: copies },
      options?.printType
    );
    await runLabelPrint(() => printRawCommand(rawCommand));
  }
  return true;
}
