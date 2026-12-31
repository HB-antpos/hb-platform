import type { CurrentCashierSession } from "./current-cashier-session";
import {
  DEFAULT_PAYMENT_METHOD_SETTINGS,
  type PaymentMethodSettings,
} from "@/features/settings/payment-method-settings";
import type { RuntimePrinterAdapter } from "./lazy-printer-adapter";
import {
  ProductionSettingsControl,
} from "./production-settings-control";
import { createProductionSettingsRuntime } from "./production-settings-runtime";

import type { ExternalCustomerDisplayPort } from "@/core/contracts/external-display";
import type { ScanRepeatWindowSetting } from "@/core/peripherals/scanner/scan-repeat-window-setting";
import type {
  ReceiptPrinterSettings,
} from "@/core/db/pos-settings-repository";
import type { CatalogRefreshState } from "@/features/catalog/catalog-refresh-coordinator";
import { allocateProducerSessionRevision } from "@/features/customer-display/customer-display-publisher";
import {
  buildSaleReceiptDocument,
  documentToEscPosBytes,
} from "@hb/pos-receipt-core/features/receipts/receipt-document";
import type { ActivePricingCartSession } from "@/features/sales/runtime";
import {
  buildPosSettingChangeEvent,
  failedSettingChange,
  linklyAssignmentSummary,
  linklyPairSummary,
  paymentMethodsChangeSummary,
  paymentTerminalChangeSummary,
  printerChangeSummary,
  scanRepeatWindowChangeSummary,
  type PosSettingChangeRecord,
} from "@/features/settings/settings-change-audit";
import {
  SETTINGS_PRINTER_TEST_OUTCOME_UNKNOWN,
  type SettingsAppUpdateSnapshot,
  type SettingsCatalogSnapshot,
  type SettingsCashDrawerTestResult,
  type SettingsClearSavedPrinterResult,
  type SettingsControlPort,
  type SettingsPaymentSettingsInput,
  type SettingsPendingDataSnapshot,
  type SettingsPosSettingsPort,
  type SettingsReceiptProfileDraft,
  type SettingsReceiptProfileSyncResult,
  type SettingsLinklyPairingPort,
  type SettingsLinklySetupControlPort,
  type SettingsLinklyTerminalAssignmentInput,
  type PaymentEnvironment,
  type SettingsScannerTestResult,
  type SettingsSquareDirectPort,
  type SettingsSquareSetupControlPort,
  type SettingsSnapshot,
} from "@/features/settings/settings-presenter";
import type { SettingsRuntimeFactory } from "@/features/settings/settings-runtime";
import type { SettingsSystemAuditPort } from "@/features/settings/settings-system-audit";
import type { SettingsSquareSetupPort } from "@hb/pos-domain/features/settings/settings-square-setup";

type TerminalScope = Readonly<{
  storeCode: string;
  deviceCode: string;
}>;

type SettingsDevicePresentation = Readonly<{
  deviceCode: string;
  storeCode: string;
  storeName: string;
  terminalName: string;
}>;

type PaymentAvailability = Readonly<{
  available: boolean;
  blockerCode: string | null;
}>;

type ControlledCashDrawerActionResult = Readonly<{
  state:
    | "Printed"
    | "Failed"
    | "Ambiguous"
    | "Completed"
    | "Unknown"
    | "recovery-required"
    | "not-retryable"
    | "not-found"
    | "denied";
  errorCode: string | null;
}>;

type LeaseAwareClearSavedPrinter = (
  signal: AbortSignal,
  assertActive?: () => void,
) => Promise<SettingsClearSavedPrinterResult>;

/** Square 直连的本机开关和状态。 */
export type ProductionSquareDirectPort = Omit<SettingsSquareDirectPort, "setEnabled"> &
  Readonly<{
    /** 只负责落库和清令牌；封门、未决支付检查和审计由设置组合在外面做。 */
    setEnabled(enabled: boolean): Promise<void>;
    /** 换店检查前补登一次还没登记归属的结账，换了店就登记不上了。 */
    settlePending(): Promise<void>;
  }>;

export type ProductionSettingsCompositionInput = Readonly<{
  paymentMethods?: Readonly<{
    load(): Promise<PaymentMethodSettings>;
    save(input: PaymentMethodSettings): Promise<unknown>;
  }>;
  /**
   * 总部「收银端设置下发」端口（可选，缺省 = 不支持）。`paymentMethods.save` 的守卫由组合根在传入前包好，
   * 这里只把视图 / 订阅 / 立即同步透传给设置页。
   */
  posSettings?: SettingsPosSettingsPort | undefined;
  /**
   * 设置页系统操作员工审计的写入端（可选，缺省不写）。收银员身份、ID 与当前服务器地址
   * 由本组合补齐；scope 由组合根在写入时冻结。
   */
  systemAudit?:
    | Pick<
        SettingsSystemAuditPort,
        "nowIso" | "append" | "appendAfterDeviceRebind"
      >
    | undefined;
  currentCashier: CurrentCashierSession;
  terminal: TerminalScope;
  activeCart: Pick<
    ActivePricingCartSession,
    "getSnapshot" | "runExclusive"
  >;
  apiBaseUrl: string;
  appVersion: string;
  updateChannel: string;
  createId(): string;
  squareSetup?: SettingsSquareSetupPort | undefined;
  squareDirect?: ProductionSquareDirectPort | undefined;
  linklySetup?:
    | (SettingsLinklySetupControlPort & SettingsLinklyPairingPort)
    | undefined;
  readDevicePresentation(): Promise<SettingsDevicePresentation>;
  /**
   * 设置快照读取失败时上报（中心日志）。页面仍按原逻辑显示 load-failed，
   * 这里只补充“哪一步失败、异常是什么”，便于线上设备排查。
   */
  reportSnapshotFailure?:
    | ((stage: SettingsSnapshotStage, error: unknown) => void)
    | undefined;
  /**
   * 打印机扫描异常上报（中心日志）：原生扫描失败，或个别设备名被清洗、坏 ID 被跳过。
   * 只上报计数，不带设备名与地址。
   */
  reportPrinterScanIssue?: ((issue: PrinterScanIssue) => void) | undefined;
  catalog: Readonly<{
    getActiveMetadata(): Promise<SettingsCatalogSnapshot | null>;
    getRefreshState(): CatalogRefreshState;
    subscribeRefresh(listener: () => void): () => void;
    runExclusive<T>(operation: () => Promise<T>): Promise<T>;
    download(signal: AbortSignal): Promise<SettingsCatalogSnapshot>;
    reset(signal: AbortSignal): Promise<SettingsCatalogSnapshot>;
  }>;
  receiptSettings: Readonly<{
    get(): Promise<ReceiptPrinterSettings>;
    save(input: ReceiptPrinterSettings): Promise<unknown>;
  }>;
  receiptProfile: Readonly<{
    load(signal: AbortSignal): Promise<SettingsReceiptProfileDraft | null>;
    /** 「立即同步」；缺省表示不支持，设置页按同步失败处理。 */
    sync?:
      | ((signal: AbortSignal) => Promise<SettingsReceiptProfileSyncResult>)
      | undefined;
  }>;
  paymentConfiguration: Readonly<{
    current: SettingsPaymentSettingsInput | null;
    availability: Readonly<{
      square: PaymentAvailability;
      linkly: PaymentAvailability;
    }>;
    test(
      provider: "square" | "linkly",
      input: SettingsPaymentSettingsInput,
      signal: AbortSignal,
      terminals?: import("../../features/settings/settings-presenter").SettingsLinklyTerminalSelectionSnapshot | null,
    ): Promise<void>;
    save(input: SettingsPaymentSettingsInput): Promise<void>;
  }>;
  paymentConfigurationTransition: Readonly<{
    run<T>(operation: () => Promise<T>): Promise<T>;
  }>;
  pendingData: Readonly<{
    read(): Promise<Omit<SettingsPendingDataSnapshot, "hasActiveCart">>;
  }>;
  /** 换店检查前立即上传一轮本机待传数据（订单、审计、现金流水、日结）。 */
  pendingUploads?:
    | Readonly<{
        drain(): Promise<unknown>;
      }>
    | undefined;
  apiConfiguration: Readonly<{
    /**
     * 仅允许开发构建在调试 API 时跨过本地待处理门禁。
     */
    allowSwitchWithPendingLocalData?: boolean;
    probe(healthUrl: string, signal: AbortSignal): Promise<boolean>;
    save(apiBaseUrl: string): Promise<void>;
    runSwitchGuarded?<T>(operation: () => Promise<T>): Promise<
      | Readonly<{ blocked: true }>
      | Readonly<{ blocked: false; value: T }>
    >;
  }>;
  runtimeReload: Readonly<{
    reload(signal: AbortSignal): Promise<void>;
  }>;
  device: Readonly<{
    previewActivationCode?:
      | ((
          activationCode: string,
          signal: AbortSignal,
        ) => Promise<import("../../features/settings/settings-presenter").SettingsDeviceActivationPreviewResponse>)
      | undefined;
    reregister(
      input: Readonly<{
        activationCode: string;
        terminalName?: string;
      }>,
      signal: AbortSignal,
      onCredentialsCommitted: () => void,
    ): Promise<void>;
    resetRegistration(
      employeeBarcode: string,
      signal: AbortSignal,
    ): Promise<"completed" | "pending-recovery">;
    hasRegistrationRecoveryRisk?(): Promise<boolean>;
  }>;
  printer: RuntimePrinterAdapter;
  /**
   * 必须注入正式 fulfilment 手动开箱动作；该动作负责 CashDrawer.Open 权限、
   * cashier lease、持久事件和审计，设置组合禁止直接调用 printer.open。
   */
  cashDrawerTest: Readonly<{
    execute(): Promise<ControlledCashDrawerActionResult>;
  }>;
  scanner: Readonly<{
    status: "ready" | "unavailable";
    test(signal: AbortSignal): Promise<SettingsScannerTestResult>;
  }>;
  /**
   * 扫码枪重复读码过滤窗口（可选）。设置页卡片直接调用它保存，本组合只挂保存观察者写收银设置变更审计；
   * 须与本组合同一运行时生命周期（每个运行时只组合一次），否则观察者会重复登记。
   */
  scanRepeatWindow?: Pick<ScanRepeatWindowSetting, "observeSaves"> | undefined;
  externalDisplay?: ExternalCustomerDisplayPort | undefined;
  appUpdate: Readonly<{
    snapshot(): SettingsAppUpdateSnapshot;
    check(signal: AbortSignal): Promise<SettingsAppUpdateSnapshot>;
    restart(signal: AbortSignal): Promise<boolean>;
  }>;
}>;

/**
 * 把设置页的公开参数、硬件测试和危险动作门禁接入真实 POS 组合根。页面只能拿到
 * 零参数 presenter factory；活动购物车、SQLCipher 风险计数和可信 cashier lease
 * 均保留在闭包中。
 */
export function createProductionSettingsComposition(
  input: ProductionSettingsCompositionInput,
): SettingsRuntimeFactory {
  const terminal = normalizeTerminal(input.terminal);
  const squareSetup = input.squareSetup;
  let externalDisplayEnabled = input.externalDisplay !== undefined;

  const systemAudit = input.systemAudit;
  // 收银设置变更（POS_SETTING_CHANGE）员工审计：保存成功记 Succeeded、抛错记 Failed 后原样抛出。
  // 旁路尽力写，任何异常吞掉；付款终端保存后会整应用重载，审计必须在返回前写完。
  const recordSettingChange = async (
    record: PosSettingChangeRecord,
    requestUpload: boolean,
  ): Promise<void> => {
    if (!systemAudit) return;
    try {
      let actor: Parameters<typeof buildPosSettingChangeEvent>[0]["actor"] = null;
      try {
        const session = input.currentCashier.require();
        actor = {
          cashierId: session.cashierId,
          cashierName: session.cashierName,
          userGuid: session.userGuid,
        };
      } catch {
        actor = null;
      }
      await systemAudit.append(
        [
          buildPosSettingChangeEvent({
            createId: input.createId,
            nowIso: systemAudit.nowIso,
            actor,
            record,
          }),
        ],
        { requestUpload },
      );
    } catch {
      // 员工审计是旁路：写入失败不能改变设置保存结果。
    }
  };
  const auditedSettingChange = async <T,>(
    base: Omit<PosSettingChangeRecord, "outcome" | "result">,
    operation: () => Promise<T>,
    succeeded: (value: T) => Pick<PosSettingChangeRecord, "outcome" | "result">,
    requestUpload: boolean,
  ): Promise<T> => {
    // 钱箱测试 / 测试打印会先把未改动的草稿原样保存一次：没有任何变化时不记，避免刷出空记录。
    if (base.summary === "unchanged") return operation();
    let value: T;
    try {
      value = await operation();
    } catch (error: unknown) {
      await recordSettingChange(failedSettingChange(base, error), requestUpload);
      throw error;
    }
    await recordSettingChange({ ...base, ...succeeded(value) }, requestUpload);
    return value;
  };
  const savedSettingChange = () =>
    Object.freeze({ outcome: "Succeeded" as const, result: "saved" });
  // 扫码枪重复读码过滤：设置页卡片不经过 presenter，直接保存到 ScanRepeatWindowSetting；
  // 这里挂保存观察者，与打印机等设置写同一类 POS_SETTING_CHANGE（分区 SCANNER，摘要 repeatWindowMs=旧->新）。
  // 观察者只在值真的变化时被调用；成功记 Succeeded，落库失败记 Failed（摘要追加异常类型）。
  input.scanRepeatWindow?.observeSaves(async (event) => {
    const base = {
      section: "SCANNER",
      action: "save-scan-repeat-window",
      summary: scanRepeatWindowChangeSummary(event.previousMs, event.nextMs),
    } as const;
    await recordSettingChange(
      event.outcome === "Succeeded"
        ? { ...base, ...savedSettingChange() }
        : failedSettingChange(base, event.error),
      true,
    );
  });
  const readBefore = async <T,>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch {
      return null;
    }
  };
  const productionControl = new ProductionSettingsControl({
    ...(systemAudit
      ? {
          systemAudit: {
            createId: input.createId,
            nowIso: systemAudit.nowIso,
            // 动作开始时读一次可信收银员；没有可信身份时不写 actor 字段。
            readActor: () => {
              const session = input.currentCashier.require();
              return {
                cashierId: session.cashierId,
                cashierName: session.cashierName,
                userGuid: session.userGuid,
              };
            },
            currentApiBaseUrl: input.apiBaseUrl,
            append: systemAudit.append,
            ...(systemAudit.appendAfterDeviceRebind
              ? { appendAfterDeviceRebind: systemAudit.appendAfterDeviceRebind }
              : {}),
          } satisfies SettingsSystemAuditPort,
        }
      : {}),
    readSnapshot: async (signal) => {
      throwIfAborted(signal);
      const readStage = <T,>(
        stage: SettingsSnapshotStage,
        operation: () => Promise<T>,
      ): Promise<T> => readSnapshotStage(input, stage, operation);
      const [device, catalog, printer, printerStatus, displayStatus, paymentMethods] =
        await Promise.all([
          readStage("device", () => input.readDevicePresentation()),
          readStage("catalog", () => input.catalog.getActiveMetadata()),
          readStage("receipt-settings", () => input.receiptSettings.get()),
          readStage("printer-status", () => input.printer.getStatus()),
          readStage("external-display", () =>
            input.externalDisplay?.getStatus() ??
              Promise.resolve("disconnected" as const),
          ),
          readStage("payment-methods", () =>
            input.paymentMethods?.load() ??
              Promise.resolve(DEFAULT_PAYMENT_METHOD_SETTINGS),
          ),
        ]);
      throwIfAborted(signal);
      try {
        assertDeviceScope(device, terminal);
      } catch (error) {
        reportSnapshotFailure(input, "device-scope", error);
        throw error;
      }
      return Object.freeze({
        apiBaseUrl: input.apiBaseUrl,
        appUpdate: input.appUpdate.snapshot(),
        catalog: catalog ?? emptyCatalog(),
        device,
        externalDisplay: {
          available: input.externalDisplay !== undefined,
          enabled: externalDisplayEnabled,
          status: displayStatus === "ready"
            ? "connected"
            : input.externalDisplay
              ? "disconnected"
              : "unavailable",
        },
        hardware: {
          printerStatus: printerStatus === "ready"
            ? "connected"
            : printerStatus === "unavailable"
              ? "unavailable"
              : "disconnected",
          scannerStatus: input.scanner.status,
          externalDisplayStatus: displayStatus === "ready"
            ? "connected"
            : input.externalDisplay
              ? "disconnected"
              : "unavailable",
          lastScannerValue: null,
        },
        linkly: {
          ...input.paymentConfiguration.availability.linkly,
          environment:
            input.paymentConfiguration.current?.linkly?.environment ??
            "Production",
        },
        paymentProvider:
          input.paymentConfiguration.current?.provider ?? null,
        paymentMethods,
        printer,
        square: {
          ...input.paymentConfiguration.availability.square,
          environment:
            input.paymentConfiguration.current?.square?.environment ??
            "Production",
          deviceId:
            input.paymentConfiguration.current?.square?.deviceId ?? "",
          locationId:
            input.paymentConfiguration.current?.square?.locationId ?? "",
        },
      } satisfies SettingsSnapshot);
    },
    catalog: {
      getRefreshState: input.catalog.getRefreshState,
      subscribeRefresh: input.catalog.subscribeRefresh,
      runExclusive: input.catalog.runExclusive,
      download: async (signal) => {
        throwIfAborted(signal);
        const result = await input.catalog.download(signal);
        throwIfAborted(signal);
        return result;
      },
      reset: async (signal) => {
        throwIfAborted(signal);
        const result = await input.catalog.reset(signal);
        throwIfAborted(signal);
        return result;
      },
    },
    payments: {
      test: (provider, configuration, signal, terminals) =>
        input.paymentConfiguration.test(
          provider,
          configuration,
          signal,
          terminals,
        ),
    },
    paymentConfiguration: {
      // 付款终端保存后控制层会立即重载：不唤醒上传，重载后的启动上传会带走这条记录。
      save: (configuration) =>
        auditedSettingChange(
          {
            section: "PAYMENT_TERMINAL",
            action: "save-payment-terminal",
            mode: configuration.provider,
            summary: paymentTerminalChangeSummary(
              input.paymentConfiguration.current,
              configuration,
            ),
          },
          () => input.paymentConfiguration.save(configuration),
          savedSettingChange,
          false,
        ),
    },
    paymentConfigurationTransition: input.paymentConfigurationTransition,
    ...(input.paymentMethods ? { paymentMethods: {
      save: async (settings: PaymentMethodSettings) => {
        const before = await readBefore(() => input.paymentMethods!.load());
        await auditedSettingChange(
          {
            section: "PAYMENT_METHODS",
            action: "save-payment-methods",
            summary: paymentMethodsChangeSummary(before, settings),
          },
          async () => { await input.paymentMethods!.save(settings); },
          savedSettingChange,
          false,
        );
      },
    } } : {}),
    ...(input.squareDirect ? { squareDirectSwitch: {
      save: (enabled: boolean) =>
        auditedSettingChange(
          {
            section: "PAYMENT_TERMINAL",
            action: "save-square-direct",
            mode: "square",
            summary: `squareDirect=${String(!enabled)}->${String(enabled)}`,
          },
          () => input.squareDirect!.setEnabled(enabled),
          savedSettingChange,
          false,
        ),
    } } : {}),
    ...(input.linklySetup
      ? {
          linklySetup: {
            // PairCode 是一次性凭据：只交给配对端口，审计只记环境与终端号。
            pair: (environment, terminalId, pairCode, signal) =>
              auditedSettingChange(
                {
                  section: "PAYMENT_TERMINAL",
                  action: "pair-linkly",
                  mode: "linkly",
                  summary: linklyPairSummary(environment, terminalId),
                },
                () => input.linklySetup!.pair(environment, terminalId, pairCode, signal),
                (result) => Object.freeze({
                  // unknown = 配对请求已发出但结果不明，不能记成成功。
                  outcome: result.status === "completed" ? "Succeeded" as const : "Failed" as const,
                  result: result.status,
                }),
                false,
              ),
            ...(input.linklySetup.assignTerminal
              ? {
                  assignTerminal: (
                    environment: PaymentEnvironment,
                    assignment: SettingsLinklyTerminalAssignmentInput,
                    signal: AbortSignal,
                  ) =>
                    auditedSettingChange(
                      {
                        section: "PAYMENT_TERMINAL",
                        action: "assign-linkly-terminal",
                        mode: "linkly",
                        summary: linklyAssignmentSummary(environment, assignment),
                      },
                      () => input.linklySetup!.assignTerminal!(environment, assignment, signal),
                      savedSettingChange,
                      false,
                    ),
                }
              : {}),
            ...(input.linklySetup.selectTerminal
              ? {
                  selectTerminal: (
                    environment: PaymentEnvironment,
                    terminalId: string,
                    expectedRevision: number,
                    signal: AbortSignal,
                  ) =>
                    auditedSettingChange(
                      {
                        section: "PAYMENT_TERMINAL",
                        action: "select-linkly-terminal",
                        mode: "linkly",
                        summary: linklyPairSummary(environment, terminalId),
                      },
                      () => input.linklySetup!.selectTerminal!(
                        environment,
                        terminalId,
                        expectedRevision,
                        signal,
                      ),
                      savedSettingChange,
                      false,
                    ),
                }
              : {}),
          },
        }
      : {}),
    runtimeReload: input.runtimeReload,
    printer: {
      saveSettings: async (settings, signal) => {
        throwIfAborted(signal);
        const before = await readBefore(() => input.receiptSettings.get());
        await auditedSettingChange(
          {
            section: "PRINTER",
            action: "save-printer",
            summary: printerChangeSummary(before, settings),
          },
          async () => { await input.receiptSettings.save(settings); },
          savedSettingChange,
          true,
        );
        throwIfAborted(signal);
      },
      scan: async (signal) => {
        throwIfAborted(signal);
        let devices: Awaited<ReturnType<typeof input.printer.scan>>;
        try {
          devices = await input.printer.scan(8_000);
        } catch (error) {
          reportPrinterScanIssue(input, { kind: "failed", error });
          throw error;
        }
        throwIfAborted(signal);
        // 设置页列出附近全部 BLE 设备；单个设备的异常广播名/ID 不能让整次扫描失败。
        const scanned = sanitizeScannedPrinters(devices);
        if (scanned.sanitizedCount > 0 || scanned.skippedCount > 0) {
          reportPrinterScanIssue(input, {
            kind: "sanitized",
            sanitizedCount: scanned.sanitizedCount,
            skippedCount: scanned.skippedCount,
            totalCount: devices.length,
          });
        }
        return Object.freeze(
          scanned.devices.map((device) => {
            // 安卓原生层用标识前缀区分通道：usb:<VID>-<PID> 是已插入的 USB 打印机，spp:<地址> 是经典蓝牙，
            // 其余是低功耗蓝牙。双模打印机会同名出现两条，推荐标只给低功耗那条。
            const classic = isClassicPrinterId(device.id);
            return Object.freeze({
              id: device.id,
              name: device.name,
              transport: isUsbPrinterId(device.id)
                ? "usb"
                : classic
                  ? "bluetooth-classic"
                  : "bluetooth-le",
              preferred: !classic && device.name.toLowerCase() === "printer001",
              ...(classic && device.paired !== undefined ? { paired: device.paired } : {}),
            });
          }),
        );
      },
      connect: async (peripheralId, signal) => {
        throwIfAborted(signal);
        await input.printer.connect(peripheralId);
        throwIfAborted(signal);
      },
      test: async (signal) => {
        throwIfAborted(signal);
        const settings = await input.receiptSettings.get();
        if (!settings.peripheralId) {
          throw new Error("SETTINGS_PRINTER_NOT_CONFIGURED");
        }
        await input.printer.connect(settings.peripheralId);
        throwIfAborted(signal);
        const result = await input.printer.print(
          `settings-test:${requiredId(input.createId())}`,
          buildPrinterTestDocument(
            settings,
            terminal.deviceCode,
            terminal.storeCode,
          ),
        );
        throwIfAborted(signal);
        if (result.status === "ambiguous") {
          throw Object.assign(
            new Error(SETTINGS_PRINTER_TEST_OUTCOME_UNKNOWN),
            { code: SETTINGS_PRINTER_TEST_OUTCOME_UNKNOWN },
          );
        }
        if (result.status !== "printed") {
          throw Object.assign(
            new Error("SETTINGS_PRINTER_TEST_NOT_CONFIRMED"),
            {
              code:
                result.errorCode ??
                "SETTINGS_PRINTER_TEST_NOT_CONFIRMED",
            },
          );
        }
      },
    },
    scanner: input.scanner,
    display: {
      setEnabled: async (enabled, signal) => {
        throwIfAborted(signal);
        if (!input.externalDisplay) {
          throw new Error("SETTINGS_EXTERNAL_DISPLAY_UNAVAILABLE");
        }
        await input.externalDisplay.setEnabled(enabled);
        throwIfAborted(signal);
        externalDisplayEnabled = enabled;
      },
      test: async (signal) => {
        throwIfAborted(signal);
        if (!input.externalDisplay) {
          throw new Error("SETTINGS_EXTERNAL_DISPLAY_UNAVAILABLE");
        }
        // 与收银客显 publisher 共用同一条 revision 序列；自带计数器会落后于
        // 已发布的收银画面，被原生按 stale-revision 拒绝（真机上测试必失败）。
        await input.externalDisplay.publish({
          revision: allocateProducerSessionRevision(),
          mode: "idle",
          items: [],
          gst: { currency: "AUD", cents: 0 },
          discount: { currency: "AUD", cents: 0 },
          total: { currency: "AUD", cents: 0 },
          change: { currency: "AUD", cents: 0 },
          advert: null,
        });
        throwIfAborted(signal);
      },
    },
    appUpdate: input.appUpdate,
    pendingData: {
      read: async (signal) => {
        throwIfAborted(signal);
        const durable = await input.pendingData.read();
        throwIfAborted(signal);
        return Object.freeze({
          ...durable,
          hasActiveCart:
            input.activeCart.getSnapshot().lines.length > 0,
        });
      },
    },
    pendingUploads: input.pendingUploads,
    apiConfiguration: input.apiConfiguration,
    device: input.device,
    receiptProfile: input.receiptProfile,
  });
  const control: SettingsControlPort = Object.assign(productionControl, {
    ...(input.posSettings ? { posSettings: input.posSettings } : {}),
    ...(input.squareDirect ? { squareDirect: input.squareDirect } : {}),
    ...(squareSetup
      ? {
          squareSetup: Object.freeze({
            getSquareTokenStatus:
              squareSetup.getSquareTokenStatus.bind(squareSetup),
            listSquareLocations:
              squareSetup.listSquareLocations.bind(squareSetup),
            listSquareDevices:
              squareSetup.listSquareDevices.bind(squareSetup),
            listSquareDeviceCodes:
              squareSetup.listSquareDeviceCodes.bind(squareSetup),
            createSquareDeviceCode: async (
              environment,
              locationId,
              name,
              signal,
            ) => {
              throwIfAborted(signal);
              const idempotencyKey = requiredId(input.createId());
              return squareSetup.createSquareDeviceCode(
                {
                  environment,
                  idempotencyKey,
                  locationId,
                  name,
                },
                signal,
              );
            },
            getSquareDeviceCode:
              squareSetup.getSquareDeviceCode.bind(squareSetup),
          } satisfies SettingsSquareSetupControlPort),
        }
      : {}),
    ...(input.linklySetup
      ? {
          linklySetup: Object.freeze({
            supportsTerminalAssignment:
              input.linklySetup.supportsTerminalAssignment === true,
            readState: input.linklySetup.readState.bind(input.linklySetup),
            ...(input.linklySetup.readTerminals
              ? {
                  readTerminals:
                    input.linklySetup.readTerminals.bind(input.linklySetup),
                }
              : {}),
            ...(input.linklySetup.testTerminalConnection
              ? {
                  testTerminalConnection:
                    input.linklySetup.testTerminalConnection.bind(input.linklySetup),
                }
              : {}),
            ...(input.linklySetup.selectTerminal
              ? {
                  selectTerminal:
                    productionControl.selectLinklyTerminalGuarded.bind(
                      productionControl,
                    ),
                }
              : {}),
          }),
        }
      : {}),
    testCashDrawer: async (
      signal: AbortSignal,
    ): Promise<SettingsCashDrawerTestResult> => {
      throwIfAborted(signal);
      // 正式动作自行连接持久设置中的 peripheralId，并负责权限、lease 与审计。
      const result = await input.cashDrawerTest.execute();
      // 硬件动作可能已完成；此处不因随后 abort 改写终态或诱导用户重试。
      return mapCashDrawerTestResult(result);
    },
    clearSavedPrinter: (async (
      signal: AbortSignal,
      assertActive?: () => void,
    ): Promise<SettingsClearSavedPrinterResult> => {
      throwIfAborted(signal);
      const settings = await input.receiptSettings.get();
      throwIfAborted(signal);
      assertActive?.();
      await input.receiptSettings.save({
        ...settings,
        peripheralId: null,
        // 钱箱接在小票打印机上：没有打印机就不能开着钱箱，本机存储也拒收这种组合；
        // 只置空 peripheralId 会让清除在钱箱开着时必然失败（连接打印机后钱箱默认就是开的）。
        drawerEnabled: false,
      });
      // 只清除后续连接目标；现有连接由 fulfilment hardware tail 串行管理。
      return { status: "completed", errorCode: null };
    }) satisfies LeaseAwareClearSavedPrinter,
  });

  return createProductionSettingsRuntime({
    createSessionLease: () => input.currentCashier.createLease(),
    control,
    runDangerousExclusive: (operation) =>
      input.activeCart.runExclusive(async () => operation()),
    // 复用支付配置已注入的全局 transition，确保重置先封门、等待在途业务，
    // 再由组合根 barrier 按目录→购物车锁序读取最终 pending 快照。
    runDeviceRegistrationResetTransition: (operation) =>
      input.paymentConfigurationTransition.run(operation),
  });
}

function normalizeTerminal(input: TerminalScope): TerminalScope {
  return Object.freeze({
    storeCode: requiredText(input.storeCode, "store code"),
    deviceCode: requiredText(input.deviceCode, "device code"),
  });
}

export type SettingsSnapshotStage =
  | "device"
  | "catalog"
  | "receipt-settings"
  | "printer-status"
  | "external-display"
  | "payment-methods"
  | "device-scope";

async function readSnapshotStage<T>(
  input: Pick<ProductionSettingsCompositionInput, "reportSnapshotFailure">,
  stage: SettingsSnapshotStage,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    reportSnapshotFailure(input, stage, error);
    throw error;
  }
}

function reportSnapshotFailure(
  input: Pick<ProductionSettingsCompositionInput, "reportSnapshotFailure">,
  stage: SettingsSnapshotStage,
  error: unknown,
): void {
  try {
    input.reportSnapshotFailure?.(stage, error);
  } catch {
    // 日志旁路失败不能改变设置页原有的失败语义。
  }
}

export type PrinterScanIssue =
  | Readonly<{ kind: "failed"; error: unknown }>
  | Readonly<{
      kind: "sanitized";
      sanitizedCount: number;
      skippedCount: number;
      totalCount: number;
    }>;

function reportPrinterScanIssue(
  input: Pick<ProductionSettingsCompositionInput, "reportPrinterScanIssue">,
  issue: PrinterScanIssue,
): void {
  try {
    input.reportPrinterScanIssue?.(issue);
  } catch {
    // 日志旁路失败不能改变扫描结果或失败语义。
  }
}

// 与设置 presenter 的公开文本/标识校验保持一致：名称 ≤120、标识 ≤128，均不含控制字符。
const SCANNED_PRINTER_NAME_MAX_LENGTH = 120;
const SCANNED_PRINTER_ID_MAX_LENGTH = 128;
const SCANNED_PRINTER_FALLBACK_NAME = "Bluetooth Printer";
// 判定用不带 g 的正则，避免 test() 受 lastIndex 状态影响；替换用全局版本。
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/u;
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/gu;

/**
 * 逐条清洗原生扫描结果：名称去控制字符、按代码点截断到上限，清洗后为空用原生同款兜底名；
 * ID 不合规（非字符串、超长、含控制字符）的设备直接跳过，因为连接时无法安全回传。
 */
export function sanitizeScannedPrinters(
  devices: readonly Readonly<{ id: unknown; name: unknown; bonded?: unknown }>[],
): Readonly<{
  devices: readonly Readonly<{ id: string; name: string; paired?: boolean }>[];
  sanitizedCount: number;
  skippedCount: number;
}> {
  let sanitizedCount = 0;
  let skippedCount = 0;
  const usable: Readonly<{ id: string; name: string; paired?: boolean }>[] = [];
  for (const device of devices) {
    const id = typeof device.id === "string" ? device.id.trim() : "";
    if (
      !id ||
      id.length > SCANNED_PRINTER_ID_MAX_LENGTH ||
      CONTROL_CHARACTER.test(id)
    ) {
      skippedCount += 1;
      continue;
    }
    const rawName = typeof device.name === "string" ? device.name : "";
    const cleaned = truncateByCodePoint(
      rawName.replace(CONTROL_CHARACTERS, "").trim(),
      SCANNED_PRINTER_NAME_MAX_LENGTH,
    ).trim();
    const name = cleaned || SCANNED_PRINTER_FALLBACK_NAME;
    if (name !== rawName.trim()) sanitizedCount += 1;
    // 只有经典蓝牙带配对状态；旧原生包与其它通道没有这个布尔值。
    usable.push(
      Object.freeze({
        id,
        name,
        ...(typeof device.bonded === "boolean" ? { paired: device.bonded } : {}),
      }),
    );
  }
  return Object.freeze({
    devices: Object.freeze(usable),
    sanitizedCount,
    skippedCount,
  });
}

export function isUsbPrinterId(id: string): boolean {
  return id.trim().toLowerCase().startsWith("usb:");
}

/** 经典蓝牙（串口）打印机标识，只有安卓原生层会返回。 */
export function isClassicPrinterId(id: string): boolean {
  return id.trim().toLowerCase().startsWith("spp:");
}

/** 按 UTF-16 长度截断但不拆开代理对，避免留下半个 emoji。 */
function truncateByCodePoint(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  let result = "";
  for (const codePoint of value) {
    if (result.length + codePoint.length > maxLength) break;
    result += codePoint;
  }
  return result;
}

function assertDeviceScope(
  device: SettingsDevicePresentation,
  terminal: TerminalScope,
): void {
  if (
    requiredText(device.storeCode, "device store code") !==
      terminal.storeCode ||
    requiredText(device.deviceCode, "device code") !== terminal.deviceCode
  ) {
    throw new Error("SETTINGS_DEVICE_SCOPE_MISMATCH");
  }
}

function emptyCatalog(): SettingsCatalogSnapshot {
  return Object.freeze({
    snapshotId: null,
    itemCount: 0,
    activatedAt: null,
  });
}

function buildPrinterTestDocument(
  settings: ReceiptPrinterSettings,
  deviceCode: string,
  storeCode: string,
): Uint8Array {
  const soldAtIso = new Date().toISOString();
  const totalCents = 100;
  return documentToEscPosBytes(
    buildSaleReceiptDocument({
      locale: settings.locale,
      paper: settings.paper,
      store: {
        brandName: settings.brandName,
        storeName: settings.storeName,
        address: settings.address,
        phone: settings.phone,
        abn: settings.abn,
        returnPolicy: settings.returnPolicy,
      },
      orderNumber: "TEST",
      soldAtIso,
      cashierName: "SYSTEM TEST",
      deviceCode,
      storeCode: settings.profileStoreCode || storeCode,
      lines: [
        {
          name: "Printer test item",
          lookupCode: "TEST-001",
          quantity: "1",
          discountCents: 0,
          totalCents,
        },
      ],
      subtotalCents: totalCents,
      discountCents: 0,
      totalCents,
      tenders: [{ method: "cash", amountCents: totalCents, reference: null }],
      cashChangeCents: 0,
      // 测试页也把「现金实收 / 找零」两行印出来，店员能直接看到正式小票的版式。
      cashTenderedCents: totalCents,
      title: "===== TEST =====",
      statusText: "*** NOT A SALE ***",
    }),
  );
}

function mapCashDrawerTestResult(
  result: ControlledCashDrawerActionResult,
): SettingsCashDrawerTestResult {
  switch (result.state) {
    case "Completed":
      return { status: "completed", errorCode: result.errorCode };
    case "Unknown":
    case "Ambiguous":
    case "recovery-required":
      // 脉冲可能已经发出或终态未能耐久化，禁止把它降级成可重试失败。
      return { status: "unknown", errorCode: result.errorCode };
    case "Printed":
    case "Failed":
    case "not-retryable":
    case "not-found":
    case "denied":
      return { status: "failed", errorCode: result.errorCode };
  }
}

function requiredText(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`Settings ${label} is required.`);
  return normalized;
}

function requiredId(value: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 160) {
    throw new Error("SETTINGS_OPERATION_ID_INVALID");
  }
  return normalized;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw Object.assign(
      new Error("Settings operation aborted."),
      { name: "AbortError" },
    );
  }
}
