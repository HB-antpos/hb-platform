import {
  derivePendingWorkBlockers,
  type PendingWorkBlocker,
} from "@hb/pos-domain";

import {
  CatalogRefreshCoordinatorError,
  type CatalogRefreshState,
} from "../../features/catalog/catalog-refresh-coordinator";
import {
  type SettingsAppUpdateSnapshot,
  type SettingsCatalogSnapshot,
  type SettingsControlPort,
  type SettingsDangerousActionResult,
  type SettingsDangerousConfirmation,
  type SettingsDeviceActivationPreviewResponse,
  type SettingsDeviceReregistrationPreflightResult,
  type PaymentEnvironment,
  type SettingsPaymentSettingsInput,
  type SettingsPendingDataSnapshot,
  type SettingsPrinterDevice,
  type SettingsReceiptProfileDraft,
  type SettingsReceiptProfileSyncResult,
  type SettingsScannerTestResult,
  type SettingsLinklyPairingPort,
  type SettingsLinklySetupControlPort,
  type SettingsLinklyTerminalSelectionSnapshot,
  type SettingsSnapshot,
} from "../../features/settings/settings-presenter";
import type { ReceiptPrinterSettings } from "../db/pos-settings-repository";
import type { PaymentMethodSettings } from "@/features/settings/payment-method-settings";
import {
  describeSettingsAuditError,
  isSettingsSystemAuditAction,
  settingsAuditErrorCode,
  SettingsSystemAuditRecorder,
  type SettingsRemoteMaintenanceInstallAudit,
  type SettingsSystemAuditPort,
} from "@/features/settings/settings-system-audit";

export type ProductionSettingsControlDependencies = Readonly<{
  /**
   * 设置页系统操作的员工审计（可选，缺省不写）。只覆盖重置目录、换绑 / 清除注册、
   * 改服务器地址与重启；写入失败一律吞掉，不改变动作结果。
   */
  systemAudit?: SettingsSystemAuditPort | undefined;
  paymentMethods?: Readonly<{ save(input: PaymentMethodSettings): Promise<void> }>;
  /** Square 直连的本机开关；缺省表示没有接直连。 */
  squareDirectSwitch?: Readonly<{ save(enabled: boolean): Promise<void> }>;
  readSnapshot(signal: AbortSignal): Promise<SettingsSnapshot>;
  catalog: Readonly<{
    getRefreshState(): CatalogRefreshState;
    subscribeRefresh(listener: () => void): () => void;
    runExclusive<T>(operation: () => Promise<T>): Promise<T>;
    download(signal: AbortSignal): Promise<SettingsCatalogSnapshot>;
    reset(signal: AbortSignal): Promise<SettingsCatalogSnapshot>;
  }>;
  payments: Readonly<{
    test(
      provider: "square" | "linkly",
      input: SettingsPaymentSettingsInput,
      signal: AbortSignal,
      terminals?: SettingsLinklyTerminalSelectionSnapshot | null,
    ): Promise<void>;
  }>;
  paymentConfiguration: Readonly<{
    save(input: SettingsPaymentSettingsInput): Promise<void>;
  }>;
  paymentConfigurationTransition: Readonly<{
    run<T>(operation: () => Promise<T>): Promise<T>;
  }>;
  linklySetup?:
    | (SettingsLinklyPairingPort &
        Readonly<{
          selectTerminal?:
            | ((
                environment: PaymentEnvironment,
                terminalId: string,
                expectedRevision: number,
                signal: AbortSignal,
              ) => Promise<SettingsLinklyTerminalSelectionSnapshot>)
            | undefined;
          assignTerminal?: SettingsLinklySetupControlPort["assignTerminal"];
        }>)
    | undefined;
  runtimeReload: Readonly<{
    reload(signal: AbortSignal): Promise<void>;
  }>;
  printer: Readonly<{
    saveSettings(
      settings: ReceiptPrinterSettings,
      signal: AbortSignal,
    ): Promise<void>;
    scan(signal: AbortSignal): Promise<readonly SettingsPrinterDevice[]>;
    connect(peripheralId: string, signal: AbortSignal): Promise<void>;
    test(signal: AbortSignal): Promise<void>;
  }>;
  receiptProfile: Readonly<{
    load(signal: AbortSignal): Promise<SettingsReceiptProfileDraft | null>;
    sync?:
      | ((signal: AbortSignal) => Promise<SettingsReceiptProfileSyncResult>)
      | undefined;
  }>;
  scanner: Readonly<{
    test(signal: AbortSignal): Promise<SettingsScannerTestResult>;
  }>;
  display: Readonly<{
    setEnabled(enabled: boolean, signal: AbortSignal): Promise<void>;
    test(signal: AbortSignal): Promise<void>;
  }>;
  appUpdate: Readonly<{
    check(signal: AbortSignal): Promise<SettingsAppUpdateSnapshot>;
    restart(signal: AbortSignal): Promise<boolean>;
  }>;
  /**
   * 调用者已持有与所有交易写路径共享的独占门闩；read 必须在该门闩内读取
   * 活动购物车、销售/退款队列、未决支付和耐久写入的一致快照。
   */
  pendingData: Readonly<{
    read(signal: AbortSignal): Promise<SettingsPendingDataSnapshot>;
  }>;
  /**
   * 换店预检前先把本机待上传数据（订单、审计、现金进出、日结）立即传一轮，不等后台定时。
   * 尽力而为：失败、超时都不报错，随后照常读取快照，没传上去的照样如实阻断。
   * 必须在任何独占门闩之外调用：上传本身要走同步协调器自己的租约。
   */
  pendingUploads?:
    | Readonly<{
        drain(): Promise<unknown>;
        /** 最长等待毫秒数，缺省 15 秒；超时后 drain 继续在后台跑，快照会显示「同步进行中」。 */
        timeoutMs?: number | undefined;
      }>
    | undefined;
  apiConfiguration: Readonly<{
    /**
     * 仅供本机开发构建切换调试后端；生产组合根必须保持 false/undefined。
     */
    allowSwitchWithPendingLocalData?: boolean;
    probe(healthUrl: string, signal: AbortSignal): Promise<boolean>;
    save(apiBaseUrl: string): Promise<void>;
    runSwitchGuarded?<T>(operation: () => Promise<T>): Promise<
      | Readonly<{ blocked: true }>
      | Readonly<{ blocked: false; value: T }>
    >;
  }>;
  device: Readonly<{
    previewActivationCode?:
      | ((
          activationCode: string,
          signal: AbortSignal,
        ) => Promise<SettingsDeviceActivationPreviewResponse>)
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
}>;

/**
 * Settings 的真实控制面。危险动作的安全顺序固定为：
 * 中止检查 → 一致待处理快照 → 候选探测（如有）→ 状态变更 → 中止检查。
 * 组合根必须在外层独占锁释放前完成整个调用。
 */
export class ProductionSettingsControl implements SettingsControlPort {
  private deviceReregistrationCommitted = false;
  private readonly deviceReregistrationCommittedListeners = new Set<
    () => void
  >();

  public constructor(
    private readonly input: ProductionSettingsControlDependencies,
  ) {}

  public loadSnapshot(signal: AbortSignal): Promise<SettingsSnapshot> {
    return abortChecked(signal, () => this.input.readSnapshot(signal));
  }

  public async savePaymentMethods(
    settings: PaymentMethodSettings,
    signal: AbortSignal,
    assertActive: () => void = () => undefined,
  ): Promise<void> {
    const { paymentMethods } = this.input;
    if (!paymentMethods) throw new Error("PAYMENT_METHOD_SETTINGS_UNAVAILABLE");
    await this.runPaymentMethodChange(signal, assertActive, () => paymentMethods.save(settings));
  }

  /** 打开、关闭 Square 直连用同一套检查：有付款没结果时不能改，关闭会立即删掉令牌。 */
  public async setSquareDirectEnabled(
    enabled: boolean,
    signal: AbortSignal,
    assertActive: () => void = () => undefined,
  ): Promise<void> {
    const { squareDirectSwitch } = this.input;
    if (!squareDirectSwitch) throw new Error("PAYMENT_METHOD_SETTINGS_UNAVAILABLE");
    await this.runPaymentMethodChange(signal, assertActive, () => squareDirectSwitch.save(enabled));
  }

  private async runPaymentMethodChange(
    signal: AbortSignal,
    assertActive: () => void,
    save: () => Promise<void>,
  ): Promise<void> {
    // 与既有支付配置共享全局封门；等待期间换班或开始付款均不得穿过保存检查。
    await this.input.paymentConfigurationTransition.run(async () => {
      throwIfAborted(signal);
      assertActive();
      if (this.catalogRefreshBlocks()) throw new Error("PAYMENT_METHOD_SETTINGS_BLOCKED");
      const pending = await abortChecked(signal, () => this.input.pendingData.read(signal));
      const blockers = derivePendingWorkBlockers(pending).filter((blocker) =>
        blocker.code === "active-cart" || blocker.code === "fulfilment-in-flight" ||
        blocker.code === "sync-or-audit-in-flight" ||
        blocker.code === "payment-configuration-sensitive-orders" ||
        blocker.code === "unresolved-payments",
      );
      throwIfAborted(signal);
      assertActive();
      if (blockers.length || this.catalogRefreshBlocks()) throw new Error("PAYMENT_METHOD_SETTINGS_BLOCKED");
      await save();
      // 保存端口在提交成功时同步发布内存快照；提交后不因页面取消而伪报失败。
    });
  }

  public getCatalogRefreshState(): CatalogRefreshState {
    return this.input.catalog.getRefreshState();
  }

  public subscribeCatalogRefresh(listener: () => void): () => void {
    return this.input.catalog.subscribeRefresh(listener);
  }

  public subscribeDeviceReregistrationCommitted(
    listener: () => void,
  ): () => void {
    this.deviceReregistrationCommittedListeners.add(listener);
    return () => {
      this.deviceReregistrationCommittedListeners.delete(listener);
    };
  }

  public downloadCatalog(
    signal: AbortSignal,
  ): Promise<SettingsCatalogSnapshot> {
    return abortChecked(signal, () => this.input.catalog.download(signal));
  }

  public testApiAddress(
    apiBaseUrl: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    return abortChecked(signal, () =>
      this.input.apiConfiguration.probe(
        `${apiBaseUrl}/api/v1/health`,
        signal,
      ),
    );
  }

  public previewDeviceActivationCode(
    activationCode: string,
    signal: AbortSignal,
  ): Promise<SettingsDeviceActivationPreviewResponse> {
    const previewActivationCode = this.input.device.previewActivationCode;
    if (!previewActivationCode) {
      return Promise.reject(
        new Error("Device activation preview is unavailable."),
      );
    }
    return abortChecked(signal, () =>
      previewActivationCode(activationCode, signal),
    );
  }

  public async preflightDeviceReregistration(
    signal: AbortSignal,
  ): Promise<SettingsDeviceReregistrationPreflightResult> {
    throwIfAborted(signal);
    if (this.catalogRefreshBlocks()) return safetyBlocked();
    // 先立即上传一轮：未上传的审计、订单不必等后台定时，传完再检查（门店 12-07 要求）。
    await this.drainPendingUploads(signal);
    if (this.catalogRefreshBlocks()) return safetyBlocked();
    try {
      const pending = await abortChecked(signal, () =>
        this.input.pendingData.read(signal),
      );
      const blockers = derivePendingWorkBlockers(pending);
      if (blockers.length > 0) {
        return Object.freeze({
          status: "blocked" as const,
          reason: "pending-local-data" as const,
          blockers,
        });
      }
      if (this.catalogRefreshBlocks()) return safetyBlocked();
      return Object.freeze({ status: "ready" as const });
    } catch (error) {
      if (signal.aborted) throw error;
      return safetyBlocked();
    }
  }

  /**
   * 立即上传一轮本机待传数据，最多等 timeoutMs。上传失败只吞掉不报错（之后的快照会如实反映），
   * 页面取消时立刻停止等待并抛出取消；上传本身不随页面取消，由同步协调器自己收尾。
   */
  private async drainPendingUploads(signal: AbortSignal): Promise<void> {
    const uploads = this.input.pendingUploads;
    if (!uploads) return;
    const timeoutMs = uploads.timeoutMs ?? DEFAULT_PENDING_UPLOAD_DRAIN_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      await Promise.race([
        Promise.resolve()
          .then(() => uploads.drain())
          .then(
            () => undefined,
            () => undefined,
          ),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
        new Promise<void>((resolve) => {
          onAbort = resolve;
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
    throwIfAborted(signal);
  }

  public testPaymentProvider(
    provider: "square" | "linkly",
    input: SettingsPaymentSettingsInput,
    signal: AbortSignal,
    terminals?: SettingsLinklyTerminalSelectionSnapshot | null,
  ): Promise<void> {
    return abortChecked(signal, () =>
      this.input.payments.test(provider, input, signal, terminals),
    );
  }

  public async selectLinklyTerminalGuarded(
    environment: PaymentEnvironment,
    terminalId: string,
    expectedRevision: number,
    signal: AbortSignal,
    assertActive: () => void = () => undefined,
  ): Promise<SettingsLinklyTerminalSelectionSnapshot> {
    const selectTerminal = this.input.linklySetup?.selectTerminal;
    if (!selectTerminal) {
      throw linklyTerminalSelectionBlocked();
    }
    throwIfAborted(signal);
    return this.input.paymentConfigurationTransition.run(async () => {
      throwIfAborted(signal);
      assertActive();
      if (this.catalogRefreshBlocks()) {
        throw linklyTerminalSelectionBlocked();
      }
      let pending: SettingsPendingDataSnapshot;
      try {
        pending = await abortChecked(signal, () =>
          this.input.pendingData.read(signal),
        );
      } catch (error) {
        if (signal.aborted) throw error;
        throw linklyTerminalSelectionBlocked();
      }
      const blockers = derivePendingWorkBlockers(pending).filter(
        ({ code }) =>
          code === "active-cart" ||
          code === "fulfilment-in-flight" ||
          code === "sync-or-audit-in-flight" ||
          code === "payment-configuration-sensitive-orders" ||
          code === "unresolved-payments",
      );
      if (blockers.length > 0 || this.catalogRefreshBlocks()) {
        throw linklyTerminalSelectionBlocked();
      }
      // PUT 是持久切换；只在提交前复核 lease，提交后不因换班诱导重放。
      assertActive();
      throwIfAborted(signal);
      return selectTerminal(
        environment,
        terminalId,
        expectedRevision,
        signal,
      );
    });
  }

  public savePrinterSettings(
    settings: ReceiptPrinterSettings,
    signal: AbortSignal,
  ): Promise<void> {
    return abortChecked(signal, () =>
      this.input.printer.saveSettings(settings, signal),
    );
  }

  public loadReceiptProfile(
    signal: AbortSignal,
  ): Promise<SettingsReceiptProfileDraft | null> {
    return abortChecked(signal, () => this.input.receiptProfile.load(signal));
  }

  public syncReceiptProfile(
    signal: AbortSignal,
  ): Promise<SettingsReceiptProfileSyncResult> {
    const sync = this.input.receiptProfile.sync;
    // 运行时未提供同步能力时按失败返回，设置页不会误以为已是最新。
    if (!sync) {
      return Promise.resolve({ status: "failed", reason: "failed" });
    }
    return abortChecked(signal, () => sync(signal));
  }

  public scanPrinters(
    signal: AbortSignal,
  ): Promise<readonly SettingsPrinterDevice[]> {
    return abortChecked(signal, () => this.input.printer.scan(signal));
  }

  public connectPrinter(
    peripheralId: string,
    signal: AbortSignal,
  ): Promise<void> {
    return abortChecked(signal, () =>
      this.input.printer.connect(peripheralId, signal),
    );
  }

  public testPrinter(signal: AbortSignal): Promise<void> {
    return abortChecked(signal, () => this.input.printer.test(signal));
  }

  public testScanner(
    signal: AbortSignal,
  ): Promise<SettingsScannerTestResult> {
    return abortChecked(signal, () => this.input.scanner.test(signal));
  }

  public setExternalDisplayEnabled(
    enabled: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    return abortChecked(signal, () =>
      this.input.display.setEnabled(enabled, signal),
    );
  }

  public testExternalDisplay(signal: AbortSignal): Promise<void> {
    return abortChecked(signal, () => this.input.display.test(signal));
  }

  public checkForAppUpdate(
    signal: AbortSignal,
  ): Promise<SettingsAppUpdateSnapshot> {
    return abortChecked(signal, () => this.input.appUpdate.check(signal));
  }

  /**
   * 远程协助安装（会在本机开放远程控制）按结果留痕，与 WPF 同口径 reasonCode SETTINGS。
   * 已调起系统安装器即记 Succeeded（最后一步由店员在系统安装器里点），失败记 Failed。
   */
  public async recordRemoteMaintenanceInstall(
    input: SettingsRemoteMaintenanceInstallAudit,
  ): Promise<void> {
    const port = this.input.systemAudit;
    if (!port) return;
    let recorder: SettingsSystemAuditRecorder;
    try {
      recorder = new SettingsSystemAuditRecorder(
        port,
        "remote-maintenance-install",
      );
    } catch {
      return;
    }
    await recorder.record({
      outcome: input.outcome,
      reasonCode:
        input.outcome === "Failed"
          ? settingsAuditErrorCode(input.error) ?? "SETTINGS"
          : "SETTINGS",
      result: input.result,
      safeMessage:
        input.outcome === "Failed"
          ? describeSettingsAuditError(input.error)
          : input.result,
      requestUpload: true,
    });
  }

  public async executeDangerousAction(
    action: SettingsDangerousConfirmation,
    signal: AbortSignal,
    employeeBarcodeOrAssertActive?: string | (() => void),
    explicitAssertActive?: () => void,
  ): Promise<SettingsDangerousActionResult> {
    if (
      action.kind === "reregister-device" &&
      this.deviceReregistrationCommitted
    ) {
      return deviceReregistrationCommitted();
    }
    const employeeBarcode =
      typeof employeeBarcodeOrAssertActive === "string"
        ? employeeBarcodeOrAssertActive
        : undefined;
    const assertActive =
      typeof employeeBarcodeOrAssertActive === "function"
        ? employeeBarcodeOrAssertActive
        : explicitAssertActive ?? (() => undefined);
    const audit = this.beginSystemAudit(action);
    if (!audit) {
      return this.executeDangerousActionUnaudited(
        action,
        signal,
        employeeBarcode,
        assertActive,
        null,
      );
    }
    let result: SettingsDangerousActionResult;
    try {
      result = await this.executeDangerousActionUnaudited(
        action,
        signal,
        employeeBarcode,
        assertActive,
        audit,
      );
    } catch (error: unknown) {
      // 旁路审计：记录器内部吞掉一切写入异常，原始错误原样抛出。
      await audit.fail(error, signal.aborted);
      throw error;
    }
    await audit.settle(result);
    return result;
  }

  /** 动作开始时冻结收银员（换绑提交后会话即失效）；未注入审计端口或非系统操作时不记录。 */
  private beginSystemAudit(
    action: SettingsDangerousConfirmation,
  ): SettingsSystemAuditRecorder | null {
    const port = this.input.systemAudit;
    if (!port || !isSettingsSystemAuditAction(action.kind)) return null;
    try {
      return new SettingsSystemAuditRecorder(port, action.kind);
    } catch {
      // 记录器构造异常只放弃审计，不能阻止设置动作。
      return null;
    }
  }

  private async executeDangerousActionUnaudited(
    action: SettingsDangerousConfirmation,
    signal: AbortSignal,
    employeeBarcode: string | undefined,
    assertActive: () => void,
    audit: SettingsSystemAuditRecorder | null,
  ): Promise<SettingsDangerousActionResult> {
    throwIfAborted(signal);
    if (
      action.kind === "change-payment-settings" ||
      action.kind === "pair-linkly" ||
      action.kind === "assign-linkly-terminal"
    ) {
      // transition 已按目录→购物车固定锁序封住新业务并等待在途 operation；
      // 这里直接进入 guarded，不能再次申请同一目录门造成自锁。
      return this.input.paymentConfigurationTransition.run(() =>
        this.executeDangerousActionGuarded(
          action,
          signal,
          employeeBarcode,
          assertActive,
          audit,
        ),
      );
    }
    if (action.kind === "reset-catalog" || action.kind === "restart-app") {
      // App 更新会自行取得 transition 的目录独占门；此处预拿普通门会与其等待
      // operation 清零形成自锁。目录重置则由共享后台 coordinator 自己互斥。
      return this.executeDangerousActionGuarded(
        action,
        signal,
        employeeBarcode,
        undefined,
        audit,
      );
    }
    if (
      action.kind === "reset-device-registration" ||
      action.kind === "reregister-device"
    ) {
      // 已由全局 transition 取得目录→购物车 barrier；必须在 barrier 内直接
      // 重读 pending，且不得重复申请目录门造成 operation 等待自身的死锁。
      return this.executeDangerousActionGuarded(
        action,
        signal,
        employeeBarcode,
        assertActive,
        audit,
      );
    }
    if (action.kind === "change-api-address") {
      // 旧组合或测试替身若未提供分区门闩，绝不能退回到可切换路径。
      if (!this.input.apiConfiguration.runSwitchGuarded) {
        return safetyBlocked();
      }
      const guarded = await this.input.apiConfiguration.runSwitchGuarded(
        async () => {
          try {
            return await this.input.catalog.runExclusive(() =>
              this.executeDangerousActionGuarded(
                action,
                signal,
                employeeBarcode,
                undefined,
                audit,
              ),
            );
          } catch (error) {
            if (
              error instanceof CatalogRefreshCoordinatorError &&
              (error.code === "CATALOG_REFRESH_OPERATION_CONFLICT" ||
                error.code === "CATALOG_REFRESH_COORDINATOR_SHUTDOWN")
            ) {
              return safetyBlocked();
            }
            throw error;
          }
        },
      );
      return guarded.blocked ? safetyBlocked() : guarded.value;
    }
    try {
      return await this.input.catalog.runExclusive(() =>
        this.executeDangerousActionGuarded(
          action,
          signal,
          employeeBarcode,
          undefined,
          audit,
        ),
      );
    } catch (error) {
      if (
        error instanceof CatalogRefreshCoordinatorError &&
        (error.code === "CATALOG_REFRESH_OPERATION_CONFLICT" ||
          error.code === "CATALOG_REFRESH_COORDINATOR_SHUTDOWN")
      ) {
        return safetyBlocked();
      }
      throw error;
    }
  }

  private async executeDangerousActionGuarded(
    action: SettingsDangerousConfirmation,
    signal: AbortSignal,
    employeeBarcode?: string,
    assertActive: () => void = () => undefined,
    audit: SettingsSystemAuditRecorder | null = null,
  ): Promise<SettingsDangerousActionResult> {
    if (
      action.kind === "reregister-device" &&
      this.deviceReregistrationCommitted
    ) {
      return deviceReregistrationCommitted();
    }
    throwIfAborted(signal);
    assertActive();
    if (
      action.kind === "change-api-address" &&
      await this.registrationRecoveryBlocks(signal)
    ) {
      return safetyBlocked();
    }
    if (this.catalogRefreshBlocks()) {
      return safetyBlocked();
    }
    let pending: SettingsPendingDataSnapshot;
    let blockers: readonly PendingWorkBlocker[];
    try {
      pending = await abortChecked(signal, () =>
        this.input.pendingData.read(signal),
      );
      blockers = pendingDataBlockersForAction(action, pending);
    } catch (error) {
      if (signal.aborted) throw error;
      return safetyBlocked();
    }
    // 强行换店：收银员在二次确认里已看到将被跳过的本地业务并确认，本地阻断不再拦截。
    // 被跳过的数据原样留在本机（不删除），按各自入库时冻结的旧门店身份处理；跳过明细写进换店审计。
    const forcedReregistration =
      action.kind === "reregister-device" && action.force !== undefined;
    const mayBypassPendingData =
      forcedReregistration ||
      (action.kind === "change-api-address" &&
        this.input.apiConfiguration.allowSwitchWithPendingLocalData === true);
    if (blockers.length > 0 && !mayBypassPendingData) {
      return Object.freeze({
        status: "blocked",
        reason: "pending-local-data",
        blockers,
      });
    }
    if (this.catalogRefreshBlocks()) {
      return safetyBlocked();
    }
    // 安全快照可能跨越异步数据库与恢复读取；任何持久化提交前必须重验会话。
    assertActive();

    switch (action.kind) {
      case "change-api-address": {
        const healthUrl = `${action.apiBaseUrl}/api/v1/health`;
        const reachable = await abortChecked(signal, () =>
          this.input.apiConfiguration.probe(healthUrl, signal),
        );
        if (!reachable) {
          return Object.freeze({
            status: "blocked",
            reason: "candidate-unreachable",
          });
        }
        if (this.catalogRefreshBlocks()) {
          return safetyBlocked();
        }
        if (
          await this.registrationRecoveryBlocks(signal)
        ) {
          return safetyBlocked();
        }
        // 与 abortChecked 等价，只是把审计插在保存成功与中止复核之间：
        // 地址已落盘就是事实，随后的取消不能把它记成失败。
        throwIfAborted(signal);
        await this.input.apiConfiguration.save(action.apiBaseUrl);
        // 运行时重载会销毁当前 JS 环境，必须先写本地审计；scope 不变，
        // 重载后由新服务器上的同一终端身份上传。
        await audit?.record({
          outcome: "Succeeded",
          reasonCode: "RUNTIME_SWITCH",
          result: "saved",
          safeMessage: audit.apiServerChangeMessage(action.apiBaseUrl),
          requestUpload: false,
        });
        throwIfAborted(signal);
        await abortChecked(signal, () =>
          this.input.runtimeReload.reload(signal),
        );
        return completed(action.kind);
      }
      case "change-payment-settings":
        await abortChecked(signal, () =>
          this.input.paymentConfiguration.save(action.input),
        );
        await abortChecked(signal, () =>
          this.input.runtimeReload.reload(signal),
        );
        return completed(action.kind);
      case "pair-linkly": {
        if (!this.input.linklySetup) {
          throw new Error("Linkly setup adapter is unavailable.");
        }
        // 这是不可逆外部提交：只在提交前检查 abort/lease，POST 返回后保留
        // completed/unknown 终态，避免 signal 或 cashier lease 变化诱导重放 PairCode。
        throwIfAborted(signal);
        assertActive();
        const result = await this.input.linklySetup.pair(
          action.environment,
          action.terminalId,
          action.pairCode,
          signal,
        );
        return result.status === "unknown"
          ? Object.freeze({ status: "unknown", kind: action.kind })
          : completed(action.kind);
      }
      case "assign-linkly-terminal": {
        const assignTerminal = this.input.linklySetup?.assignTerminal;
        if (!assignTerminal) throw linklyTerminalSelectionBlocked();
        // 分配会同时替换目标设备旧线路；所有本地门禁通过后只提交一次 PUT。
        throwIfAborted(signal);
        assertActive();
        const terminals = await assignTerminal(
          action.environment,
          action.input,
          signal,
        );
        return Object.freeze({
          status: "completed" as const,
          kind: action.kind,
          terminals,
        });
      }
      case "reset-catalog": {
        if (this.catalogRefreshBlocks()) {
          return safetyBlocked();
        }
        const catalog = await abortChecked(signal, () =>
          this.input.catalog.reset(signal),
        );
        return Object.freeze({
          status: "completed",
          kind: action.kind,
          catalog,
        });
      }
      case "reregister-device": {
        // 重新绑定会提交新设备凭据并广播 scope 变化；只允许在提交前响应取消。
        // 提交成功后必须进入 terminal reload，绝不能把旧 signal/identity 复核
        // 造成的失败误报成可重试，从而重复消费激活码。
        throwIfAborted(signal);
        assertActive();
        try {
          await this.input.device.reregister(
            {
              activationCode: action.activationCode,
              ...(action.terminalName
                ? { terminalName: action.terminalName }
                : {}),
            },
            signal,
            () => {
              // 凭据一旦提交，旧终端 scope 即失效：之后绝不能再按旧 scope 写审计。
              audit?.markScopeLeft();
              this.markDeviceReregistrationCommitted();
            },
          );
        } catch (error: unknown) {
          if (!this.deviceReregistrationCommitted) throw error;
        }
        if (!this.deviceReregistrationCommitted) {
          throw new Error("SETTINGS_DEVICE_REREGISTRATION_COMMIT_UNCONFIRMED");
        }
        // 重载前按「新终端身份」写入：新运行时只上传本身份的事件，旧身份的事件
        // 既永远选不中又会一直计入待处理数据、阻断之后的危险动作。
        // 强行换店另记原因码与被跳过的阻断（类别:数量），总部据此追查留在平板上的数据。
        await audit?.recordAfterDeviceRebind({
          reasonCode: forcedReregistration
            ? "ACTIVATION_REBIND_FORCED"
            : "ACTIVATION_REBIND",
          result: "committed",
          ...(forcedReregistration
            ? { detail: forcedBlockerSummary(blockers) }
            : {}),
        });
        try {
          await this.input.runtimeReload.reload(
            new AbortController().signal,
          );
        } catch {
          // 凭据和 scope 已不可逆提交；reload 失败时不能 resolve 外层全局
          // transition，否则旧 runtime 的后台写入会在新 scope 下恢复。
          return holdCommittedDeviceReregistrationFence();
        }
        return completed(action.kind);
      }
      case "reset-device-registration": {
        const barcode = employeeBarcode?.trim() ?? "";
        if (!barcode) {
          throw new Error("SETTINGS_DEVICE_RESET_EMPLOYEE_BARCODE_REQUIRED");
        }
        // 服务端提交后动作不可逆；协调器负责 response-loss marker 与本机 fail-close。
        throwIfAborted(signal);
        assertActive();
        const result = await this.input.device.resetRegistration(
          barcode,
          signal,
        );
        // 返回即表示服务端已提交或结果不明：本机注册已（或将被）清除，旧 scope 的事件
        // 再也传不上去且会永久阻断危险动作，因此成功 / 待恢复都不在本地记审计
        // （服务端重置记录自带操作员工）；只有抛错（确认未提交）时才记 Failed。
        audit?.markScopeLeft();
        if (result === "pending-recovery") {
          return Object.freeze({
            status: "pending-recovery" as const,
            kind: action.kind,
          });
        }
        await this.input.runtimeReload.reload(signal);
        return completed(action.kind);
      }
      case "restart-app": {
        // 与 abortChecked 等价；重启会销毁当前 JS 环境，所以先写审计再触发重启。
        // 写入不唤醒上传（上传中会被重启安全检查判为在途而拦下），重启后再上传。
        throwIfAborted(signal);
        await audit?.record({
          outcome: "Succeeded",
          reasonCode: "INITIATED",
          result: "initiated",
          requestUpload: false,
        });
        let restarted: boolean;
        try {
          restarted = await this.input.appUpdate.restart(signal);
        } catch (error: unknown) {
          await audit?.record({
            outcome: "Failed",
            reasonCode: "COMMAND_FAILED",
            result: "failed",
            safeMessage: describeSettingsAuditError(error),
            requestUpload: true,
          });
          throw error;
        }
        if (!restarted) {
          // 发起后被重启自身的安全检查拦下：同一 correlationId 追加一条 Skipped。
          await audit?.record({
            outcome: "Skipped",
            reasonCode: "SAFETY_CHECK_FAILED",
            result: "blocked",
            requestUpload: true,
          });
        }
        throwIfAborted(signal);
        return restarted
          ? completed(action.kind)
          : Object.freeze({
              status: "blocked" as const,
              reason: "safety-check-failed" as const,
            });
      }
    }
  }

  private markDeviceReregistrationCommitted(): void {
    if (this.deviceReregistrationCommitted) return;
    this.deviceReregistrationCommitted = true;
    for (const listener of [...this.deviceReregistrationCommittedListeners]) {
      try {
        listener();
      } catch {
        // UI side-channel 只能观察不可逆事实；监听器失败不得改变提交或封门结果。
      }
    }
  }

  private catalogRefreshBlocks(): boolean {
    return this.input.catalog.getRefreshState().kind === "running";
  }

  private async registrationRecoveryBlocks(
    signal: AbortSignal,
  ): Promise<boolean> {
    const hasRecoveryRisk = this.input.device.hasRegistrationRecoveryRisk;
    if (!hasRecoveryRisk) return true;
    try {
      return await abortChecked(signal, () =>
        hasRecoveryRisk.call(this.input.device),
      );
    } catch (error) {
      if (signal.aborted) throw error;
      return true;
    }
  }
}

function pendingDataBlockersForAction(
  action: SettingsDangerousConfirmation,
  pending: SettingsPendingDataSnapshot,
): readonly PendingWorkBlocker[] {
  const blockers = derivePendingWorkBlockers(pending);
  if (action.kind === "assign-linkly-terminal") {
    // 线路选择只影响后续支付，不清空购物车、不改写订单或旧支付会话。
    // 旧支付按已持久的环境和 SessionId 恢复；本地积压不作为线路选择门禁。
    return Object.freeze([]);
  }
  if (
    action.kind !== "change-payment-settings" &&
    action.kind !== "pair-linkly"
  ) {
    return blockers;
  }
  // 普通已耐久队列可在 reload 后继续处理；内存购物车、进行中的外部动作，
  // 以及仍依赖旧 provider/environment 的订单或恢复必须保持失败关闭。
  return Object.freeze(
    blockers.filter((blocker) =>
      blocker.code === "active-cart" ||
      blocker.code === "fulfilment-in-flight" ||
      blocker.code === "sync-or-audit-in-flight" ||
      blocker.code === "payment-configuration-sensitive-orders" ||
      blocker.code === "unresolved-payments",
    ),
  );
}

function completed(
  kind: Exclude<
    SettingsDangerousConfirmation["kind"],
    "reset-catalog" | "assign-linkly-terminal"
  >,
): SettingsDangerousActionResult {
  return Object.freeze({ status: "completed", kind });
}

function linklyTerminalSelectionBlocked(): Error {
  return Object.assign(
    new Error("Linkly terminal selection is blocked by pending work."),
    { code: "LINKLY_TERMINAL_SELECTION_BLOCKED" },
  );
}

function deviceReregistrationCommitted(): SettingsDangerousActionResult {
  return Object.freeze({
    status: "committed-reload-required" as const,
    kind: "reregister-device" as const,
  });
}

function holdCommittedDeviceReregistrationFence(): Promise<never> {
  return new Promise<never>(() => {
    // 进程重启会丢弃旧 runtime；此前始终持有 transition，禁止任何旧写入恢复。
  });
}

const DEFAULT_PENDING_UPLOAD_DRAIN_TIMEOUT_MS = 15_000;

/** 强行换店审计里的跳过明细：只写脱敏类别与数量，如 `skipped=pending-sales:2,sync-or-audit-in-flight`。 */
function forcedBlockerSummary(blockers: readonly PendingWorkBlocker[]): string {
  if (blockers.length === 0) return "skipped=none";
  return `skipped=${blockers
    .map((blocker) =>
      blocker.kind === "count" ? `${blocker.code}:${blocker.count}` : blocker.code,
    )
    .join(",")}`;
}

function safetyBlocked(): Readonly<{
  status: "blocked";
  reason: "safety-check-failed";
}> {
  return Object.freeze({
    status: "blocked",
    reason: "safety-check-failed",
  });
}

async function abortChecked<T>(
  signal: AbortSignal,
  operation: () => Promise<T>,
): Promise<T> {
  throwIfAborted(signal);
  const result = await operation();
  throwIfAborted(signal);
  return result;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error("Settings operation aborted.");
  }
}
