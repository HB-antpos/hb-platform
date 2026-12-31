import {
  resolveDailyCloseAccess,
  type DailyCloseAccess,
} from "@hb/pos-domain/features/daily-close/daily-close-authorization";
import {
  buildDailyCloseArchiveCommit,
  businessDateInTimeZone,
  dailyCloseBusinessDayScope,
  type DailyCloseIdentity,
} from "./daily-close-domain";
import { DAILY_CLOSE_RECENT_LIMIT, mergeArchives } from "./daily-close-history";

import {
  AUD_CASH_DENOMINATIONS_CENTS,
  auditActorPayload,
  normalizeDailyCloseCounts,
  type AuditRepositoryPort,
  type AudCashDenominationCents,
  type DailyCloseArchive,
  type DailyCloseDenominationCount,
  type DailyCloseRepositoryPort,
  type DailyCloseSummary,
} from "@/core/contracts";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import {
  buildDailyCloseReceipt,
  type DailyCloseReceiptDocument,
} from "@hb/pos-receipt-core/features/receipts/daily-close-receipt";
import type {
  ReceiptLocale,
  ReceiptPaper,
} from "@hb/pos-receipt-core/features/receipts/receipt-document";

export type DailyCloseStatusCode =
  | "invalid-business-date"
  | "load-failed"
  | "permission-required"
  | "reprint-cash-slip-failed"
  | "reprint-failed"
  | "reprint-printed"
  | "reprint-printer-connect-failed"
  | "reprint-printer-not-selected"
  | "save-failed"
  | "saved-cash-slip-failed"
  | "saved-print-failed"
  | "saved-printed"
  | "saved-printer-connect-failed"
  | "saved-printer-not-selected"
  | "select-archive-required";

export type DailyCloseState = Readonly<{
  access: DailyCloseAccess;
  /** 主区显示什么：count 是点钞，history 是已保存的结果。打开某一天时按当天有没有归档决定。 */
  activePane: "count" | "history";
  /** 当前打开那一天的全部归档，新的在前。 */
  archives: readonly DailyCloseArchive[];
  businessDate: string;
  busy: boolean;
  coinsSubtotalCents: number;
  countedCashCents: number;
  counts: readonly DailyCloseDenominationCount[];
  kind: "idle" | "loading" | "ready" | "unauthorized" | "failed";
  notesSubtotalCents: number;
  /** 左侧记录：不限日期，最近保存的若干份，新的在前。 */
  recentArchives: readonly DailyCloseArchive[];
  /** 左侧记录单独读取：它慢或失败都不影响当天日结。 */
  recentStatus: "loading" | "ready" | "failed";
  /** 日结收尾后请求页面退回收银页（页面据此跳转，随后终端被锁定）；只会从 false 变 true 一次。 */
  returnToSales?: boolean;
  selectedArchive: DailyCloseArchive | null;
  statusCode: DailyCloseStatusCode | null;
  summary: DailyCloseSummary | null;
  /** 按门店时区算的今天；每次读取时更新。 */
  today: string;
  /** 今天的汇总：正在看别的日期时，左侧「今天」那行仍要显示状态。 */
  todaySummary: DailyCloseSummary | null;
  varianceCents: number;
  /** 当天已有归档、点钞又全是 0：等店员确认是否真要再存一份 $0（见 performSaveAndPrint）。 */
  zeroCountConfirmOpen?: boolean;
}>;

export type DailyClosePrintJob = Readonly<{
  archive: DailyCloseArchive;
  document: DailyCloseReceiptDocument;
  reprint: boolean;
}>;

export interface DailyClosePrinterPort {
  print(job: DailyClosePrintJob): Promise<void>;
}

export type DailyClosePresenterOptions = Readonly<{
  businessTimeZone: string;
  createId(): string;
  /** 日结补打与归档保存解耦：审计故障不得反向改变已发生的硬件结果。 */
  audit: Pick<AuditRepositoryPort, "append">;
  identity: DailyCloseIdentity;
  initialBusinessDate?: string;
  now(): Date;
  printer: DailyClosePrinterPort;
  receiptLocale: ReceiptLocale;
  receiptPaper: ReceiptPaper;
  repository: DailyCloseRepositoryPort;
  brandName?: string;
  storeName: string;
  returnPolicy?: string;
  historyLimit?: number;
  /**
   * 日结归档保存且小票打印成功后：先退回收银页，再自动锁定终端（撤销当前收银员、回登录页）。
   * 未提供则不退回也不锁（例如测试 / 无锁屏能力的组合）。
   */
  autoLock?: Readonly<{
    /** 打印成功后停留多久再退回收银页，让店员看到「已保存并打印」；默认 2000ms。 */
    delayMs?: number;
    /** 退回收银页之后再过多久锁定；默认 800ms。 */
    lockAfterReturnDelayMs?: number;
    lock(): Promise<void>;
  }>;
  /** 可注入的延时调度，便于测试；默认 setTimeout。 */
  schedule?(task: () => void, delayMs: number): void;
}>;

const DEFAULT_AUTO_LOCK_DELAY_MS = 2_000;
const DEFAULT_LOCK_AFTER_RETURN_DELAY_MS = 800;

export class DailyClosePresenter {
  private readonly access: DailyCloseAccess;
  private readonly listeners = new Set<() => void>();
  private readonly historyLimit: number;
  private state: DailyCloseState;
  private destroyed = false;
  private loadGeneration = 0;
  private actionInFlight: Promise<void> | null = null;
  /** 本次会话已保存归档但小票没打成：补打成功后才允许自动锁定。 */
  private pendingAutoLockCloseId: string | null = null;
  private autoLockScheduled = false;
  /** 已决定过主区显示什么的营业日：刷新同一天不得把正在点钞的店员切走。 */
  private paneDecidedFor: string | null = null;
  /** 点到一半去看别的日期时，已输入的张数按营业日留着；离开页面即丢弃。 */
  private readonly drafts = new Map<
    string,
    readonly DailyCloseDenominationCount[]
  >();
  /** 本次会话保存的归档：最近记录的读取若早于保存开始，回来时要补上这几份。 */
  private savedArchives: readonly DailyCloseArchive[] = [];
  private recentRequest: Promise<void> | null = null;

  public constructor(private readonly options: DailyClosePresenterOptions) {
    this.access = resolveDailyCloseAccess(options.identity.permissions);
    this.historyLimit = normalizeHistoryLimit(options.historyLimit ?? 100);
    const businessDate =
      options.initialBusinessDate ??
      businessDateInTimeZone(options.now(), options.businessTimeZone);
    // 构造期先验证日期与可信门店/设备，避免 UI 首刷后才暴露组合错误。
    dailyCloseBusinessDayScope({
      businessDate,
      businessTimeZone: options.businessTimeZone,
      deviceCode: options.identity.deviceCode,
      storeCode: options.identity.storeCode,
    });
    const totals = countTotals(zeroCounts(), 0);
    this.state = Object.freeze({
      access: this.access,
      activePane: "count",
      archives: Object.freeze([]),
      businessDate,
      busy: false,
      ...totals,
      kind: this.access.canView ? "idle" : "unauthorized",
      recentArchives: Object.freeze([]),
      recentStatus: "loading",
      selectedArchive: null,
      statusCode: this.access.canView ? null : "permission-required",
      summary: null,
      today: businessDateInTimeZone(options.now(), options.businessTimeZone),
      todaySummary: null,
    });
  }

  public readonly getState = (): DailyCloseState => this.state;

  public readonly subscribe = (listener: () => void): (() => void) => {
    if (this.destroyed) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.loadGeneration += 1;
    this.listeners.clear();
  }

  /** 进入页面或点「刷新」：先读当天并立刻显示，再读左侧记录。 */
  public async load(): Promise<void> {
    await this.loadDay();
    await this.loadRecent();
  }

  /** 选日期或点左侧某一天：立即加载，不用再点刷新。已经打开的那一天不重复加载。 */
  public async openBusinessDate(businessDate: string): Promise<void> {
    if (businessDate === this.state.businessDate && this.state.summary) return;
    if (!this.setBusinessDate(businessDate)) return;
    await this.loadDay();
    if (this.state.recentStatus !== "ready") await this.loadRecent();
  }

  private async loadDay(): Promise<void> {
    if (this.destroyed) return;
    if (!this.access.canView) {
      this.patch({
        kind: "unauthorized",
        statusCode: "permission-required",
      });
      return;
    }
    const generation = ++this.loadGeneration;
    let scope;
    try {
      scope = dailyCloseBusinessDayScope({
        businessDate: this.state.businessDate,
        businessTimeZone: this.options.businessTimeZone,
        deviceCode: this.options.identity.deviceCode,
        storeCode: this.options.identity.storeCode,
      });
    } catch {
      this.patch({
        kind: "failed",
        statusCode: "invalid-business-date",
      });
      return;
    }
    const today = businessDateInTimeZone(
      this.options.now(),
      this.options.businessTimeZone,
    );
    this.patch({ kind: "loading", statusCode: null, today });
    try {
      const [summary, archives] = await Promise.all([
        this.options.repository.summarize(scope),
        this.options.repository.listArchives({
          businessDate: scope.businessDate,
          deviceCode: scope.deviceCode,
          limit: this.historyLimit,
          storeCode: scope.storeCode,
        }),
      ]);
      if (!this.isCurrentLoad(generation)) return;
      const selectedArchive =
        archives.find(
          (archive) =>
            archive.closeId === this.state.selectedArchive?.closeId,
        ) ??
        archives[0] ??
        null;
      // 只在第一次打开这一天时决定：已有归档就显示结果，不再摆一张空白点钞表；
      // 有没点完的草稿则回到点钞。之后刷新保持店员当前所在的一侧。
      const activePane =
        this.paneDecidedFor === scope.businessDate
          ? this.state.activePane
          : archives.length > 0 && !hasCounts(this.state.counts)
            ? "history"
            : "count";
      this.paneDecidedFor = scope.businessDate;
      this.patch({
        activePane,
        archives: Object.freeze([...archives]),
        kind: "ready",
        selectedArchive,
        statusCode: null,
        summary,
        ...(scope.businessDate === today ? { todaySummary: summary } : {}),
        ...countTotals(this.state.counts, summary.expectedCashCents),
      });
    } catch (error) {
      // 中文注释：日结汇总读取失败只显示「载入失败」，原始异常写中心日志（daily-close.diagnostic）。
      reportSwallowedError({
        area: "daily-close",
        action: "load",
        errorCode: "load-failed",
        error,
        context: { businessDate: scope.businessDate },
      });
      if (!this.isCurrentLoad(generation)) return;
      this.patch({ kind: "failed", statusCode: "load-failed" });
    }
  }

  /** 左侧记录：同一时间只读一次；失败只影响左侧，不改动当天日结的状态。 */
  private loadRecent(): Promise<void> {
    if (this.destroyed || !this.access.canView) return Promise.resolve();
    if (this.recentRequest) return this.recentRequest;
    const request = this.performLoadRecent().finally(() => {
      this.recentRequest = null;
    });
    this.recentRequest = request;
    return request;
  }

  private async performLoadRecent(): Promise<void> {
    try {
      const archives = await this.options.repository.listArchives({
        businessDate: null,
        deviceCode: this.options.identity.deviceCode,
        limit: DAILY_CLOSE_RECENT_LIMIT,
        storeCode: this.options.identity.storeCode,
      });
      this.patch({
        recentArchives: mergeArchives(archives, this.savedArchives),
        recentStatus: "ready",
      });
    } catch (error) {
      reportSwallowedError({
        area: "daily-close",
        action: "load-recent",
        errorCode: "load-recent-failed",
        error,
      });
      this.patch({ recentStatus: "failed" });
    }
  }

  public setBusinessDate(businessDate: string): boolean {
    if (this.destroyed || this.state.busy) return false;
    let normalizedBusinessDate: string;
    try {
      normalizedBusinessDate = dailyCloseBusinessDayScope({
        businessDate,
        businessTimeZone: this.options.businessTimeZone,
        deviceCode: this.options.identity.deviceCode,
        storeCode: this.options.identity.storeCode,
      }).businessDate;
    } catch {
      this.patch({ statusCode: "invalid-business-date" });
      return false;
    }
    if (normalizedBusinessDate === this.state.businessDate) {
      this.patch({ statusCode: null });
      return true;
    }
    this.loadGeneration += 1;
    if (this.state.activePane === "count" && hasCounts(this.state.counts)) {
      this.drafts.set(this.state.businessDate, this.state.counts);
    } else {
      this.drafts.delete(this.state.businessDate);
    }
    const totals = countTotals(
      this.drafts.get(normalizedBusinessDate) ?? zeroCounts(),
      0,
    );
    this.paneDecidedFor = null;
    this.patch({
      activePane: "count",
      archives: Object.freeze([]),
      businessDate: normalizedBusinessDate,
      ...totals,
      kind: "idle",
      selectedArchive: null,
      statusCode: null,
      summary: null,
    });
    return true;
  }

  public setCount(
    denominationCents: number,
    quantity: number,
  ): boolean {
    if (
      this.destroyed ||
      this.state.busy ||
      !this.access.canSave ||
      !AUD_CASH_DENOMINATIONS_CENTS.includes(
        denominationCents as AudCashDenominationCents,
      ) ||
      !Number.isSafeInteger(quantity) ||
      quantity < 0
    ) {
      if (!this.access.canSave) {
        this.patch({ statusCode: "permission-required" });
      }
      return false;
    }
    const counts = normalizeDailyCloseCounts(
      this.state.counts.map((entry) => ({
        denominationCents: entry.denominationCents,
        quantity:
          entry.denominationCents === denominationCents
            ? quantity
            : entry.quantity,
      })),
    );
    this.patch({
      statusCode: null,
      ...countTotals(
        counts,
        this.state.summary?.expectedCashCents ?? 0,
      ),
    });
    return true;
  }

  public saveAndPrint(): Promise<void> {
    return this.startSaveAndPrint(false);
  }

  /** 店员在确认框里选择「仍按 $0 保存」。确认框没打开时不做任何事，不能拿它绕过检查。 */
  public confirmZeroCountSave(): Promise<void> {
    if (!this.state.zeroCountConfirmOpen) return Promise.resolve();
    this.patch({ zeroCountConfirmOpen: false });
    return this.startSaveAndPrint(true);
  }

  public cancelZeroCountSave(): void {
    if (this.state.zeroCountConfirmOpen) {
      this.patch({ zeroCountConfirmOpen: false });
    }
  }

  /** 已日结的日期重新点钞：从 0 开始，保存时另存一份，原来的保留。 */
  public startRecount(): void {
    if (this.destroyed || this.state.busy) return;
    if (!this.access.canSave) {
      this.patch({ statusCode: "permission-required" });
      return;
    }
    if (this.state.activePane === "count") return;
    this.patch({
      activePane: "count",
      statusCode: null,
      ...this.emptyCountTotals(),
    });
  }

  /** 放弃这次重新点钞，回到已保存的结果；当天还没有归档时没有结果可回。 */
  public cancelRecount(): void {
    if (
      this.destroyed ||
      this.state.busy ||
      this.state.archives.length === 0
    ) {
      return;
    }
    this.drafts.delete(this.state.businessDate);
    this.patch({
      activePane: "history",
      statusCode: null,
      ...this.emptyCountTotals(),
    });
  }

  public selectArchive(closeId: string): void {
    if (this.destroyed) return;
    const selectedArchive =
      this.state.archives.find(
        (archive) => archive.closeId === closeId,
      ) ?? null;
    if (!selectedArchive) return;
    this.patch({ activePane: "history", selectedArchive, statusCode: null });
  }

  public reprintSelected(): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    if (this.actionInFlight) return this.actionInFlight;
    const operation = this.performReprint().finally(() => {
      if (this.actionInFlight === operation) this.actionInFlight = null;
    });
    this.actionInFlight = operation;
    return operation;
  }

  private startSaveAndPrint(zeroCountConfirmed: boolean): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    if (this.actionInFlight) return this.actionInFlight;
    const operation = this.performSaveAndPrint(zeroCountConfirmed).finally(() => {
      if (this.actionInFlight === operation) this.actionInFlight = null;
    });
    this.actionInFlight = operation;
    return operation;
  }

  private async performSaveAndPrint(zeroCountConfirmed: boolean): Promise<void> {
    if (!this.access.canSave) {
      this.patch({ statusCode: "permission-required" });
      return;
    }
    if (!this.state.summary || this.state.kind !== "ready") {
      this.patch({ statusCode: "load-failed" });
      return;
    }
    // 保存成功后点钞会清零。打印失败时店员常以为没存上又点一次保存，于是多出一份实点 $0 的归档，
    // 而现金管理默认取当天最新一份，应存现金就少算了（2026-12-13 Kotara）。
    // 当天第一份允许是 $0；已有归档时先问清楚，想要纸质小票应该去补打。
    if (
      !zeroCountConfirmed &&
      this.state.countedCashCents === 0 &&
      this.state.archives.length > 0
    ) {
      this.patch({ zeroCountConfirmOpen: true });
      return;
    }
    this.patch({ busy: true, statusCode: null });
    const summary = this.state.summary;
    const savedAtIso = this.options.now().toISOString();
    const closeId = this.options.createId();
    const auditEventId = this.options.createId();
    const commit = buildDailyCloseArchiveCommit({
      auditEventId,
      closeId,
      counts: this.state.counts,
      savedAtIso,
      savedCashierId: this.options.identity.cashierId,
      savedCashierName: this.options.identity.cashierName,
      savedUserGuid: this.options.identity.userGuid,
      summary,
    });
    let archive: DailyCloseArchive;
    try {
      const saved = await this.options.repository.saveArchive(commit);
      archive = saved.archive;
    } catch (error) {
      // 中文注释：归档没保存下来，日结做不完，按 Error 上报。
      reportSwallowedError({
        area: "daily-close",
        action: "save-archive",
        errorCode: "save-failed",
        error,
        level: "Error",
        context: { closeId, businessDate: summary.businessDate },
      });
      if (!this.destroyed) {
        this.patch({ busy: false, statusCode: "save-failed" });
      }
      return;
    }

    if (!this.destroyed) {
      const archives = Object.freeze([
        archive,
        ...this.state.archives.filter(
          (candidate) => candidate.closeId !== archive.closeId,
        ),
      ].slice(0, this.historyLimit));
      this.drafts.delete(archive.businessDate);
      this.savedArchives = [archive, ...this.savedArchives];
      this.patch({
        activePane: "history",
        archives,
        recentArchives: mergeArchives(this.state.recentArchives, [archive]),
        selectedArchive: archive,
        ...countTotals(zeroCounts(), summary.expectedCashCents),
      });
    }

    const job = this.createPrintJob(archive, false);
    try {
      await this.options.printer.print(job);
      if (!this.destroyed) {
        this.patch({ busy: false, statusCode: "saved-printed" });
      }
      // 归档已落库且小票已出：日结收尾，自动锁定终端。
      this.scheduleAutoLock();
    } catch (error) {
      reportSwallowedError({
        area: "daily-close",
        action: "print-after-save",
        errorCode: printFailureStatus("saved", error),
        error,
        context: { closeId: archive.closeId },
      });
      // 中文注释：归档和审计已经提交；打印失败只改变安全状态码，绝不补偿删除。
      // 日结单已打印、仅现金单失败时如实告知（对齐 WPF #478），避免店员以为整张都没出。
      // 打印没成功时不自动锁：店员必须看得到失败提示并补打；补打成功后再锁。
      this.pendingAutoLockCloseId = archive.closeId;
      if (!this.destroyed) {
        this.patch({
          busy: false,
          statusCode: printFailureStatus("saved", error),
        });
      }
    }
  }

  private async performReprint(): Promise<void> {
    if (!this.access.canReprint) {
      this.patch({ statusCode: "permission-required" });
      return;
    }
    const archive = this.state.selectedArchive;
    if (!archive) {
      this.patch({ statusCode: "select-archive-required" });
      return;
    }
    this.patch({ busy: true, statusCode: null });
    const job = this.createPrintJob(archive, true);
    try {
      await this.options.printer.print(job);
      await this.appendReprintAudit(archive, "Succeeded");
      if (!this.destroyed) {
        this.patch({ busy: false, statusCode: "reprint-printed" });
      }
      // 只有「本次刚保存、此前打印失败」的那份归档补打成功才触发；翻历史补打旧归档不锁屏。
      if (this.pendingAutoLockCloseId === archive.closeId) {
        this.pendingAutoLockCloseId = null;
        this.scheduleAutoLock();
      }
    } catch (error) {
      reportSwallowedError({
        area: "daily-close",
        action: "reprint",
        errorCode: printFailureStatus("reprint", error),
        error,
        context: { closeId: archive.closeId },
      });
      await this.appendReprintAudit(archive, "Failed");
      if (!this.destroyed) {
        this.patch({
          busy: false,
          statusCode: printFailureStatus("reprint", error),
        });
      }
    }
  }

  /**
   * 日结收尾：先停留一会儿让店员看到「已保存并打印」，再请求页面退回收银页，最后锁定终端。
   * 锁定刻意不随 destroy() 取消：店员在延时内切走页面，日结收尾后的锁定仍应生效；
   * 锁定失败只吞掉，不影响已完成的日结。
   */
  private scheduleAutoLock(): void {
    const autoLock = this.options.autoLock;
    if (!autoLock || this.autoLockScheduled) return;
    this.autoLockScheduled = true;
    const lock = () => {
      void autoLock.lock().catch((error: unknown) => {
        // 中文注释：日结后自动锁屏失败只吞掉（不影响已完成的日结），但要留痕：终端可能仍处于解锁状态。
        reportSwallowedError({ area: "daily-close", action: "auto-lock", error });
      });
    };
    const returnThenLock = () => {
      if (this.destroyed) {
        // 店员已自己离开日结页：不用再退回，直接锁定。
        lock();
        return;
      }
      // 页面据此退回收银页；稍等片刻再锁，锁屏发生在收银页上而不是日结页上。
      this.patch({ returnToSales: true });
      this.run(lock, autoLock.lockAfterReturnDelayMs ?? DEFAULT_LOCK_AFTER_RETURN_DELAY_MS);
    };
    this.run(returnThenLock, autoLock.delayMs ?? DEFAULT_AUTO_LOCK_DELAY_MS);
  }

  private run(task: () => void, delayMs: number): void {
    if (this.options.schedule) {
      this.options.schedule(task, delayMs);
    } else {
      setTimeout(task, delayMs);
    }
  }

  private createPrintJob(
    archive: DailyCloseArchive,
    reprint: boolean,
  ): DailyClosePrintJob {
    return Object.freeze({
      archive,
      document: buildDailyCloseReceipt({
        archive,
        locale: this.options.receiptLocale,
        paper: this.options.receiptPaper,
        reprint,
        brandName: this.options.brandName,
        storeName: this.options.storeName,
        returnPolicy: this.options.returnPolicy,
      }),
      reprint,
    });
  }

  private async appendReprintAudit(
    archive: DailyCloseArchive,
    outcome: "Succeeded" | "Failed",
  ): Promise<void> {
    try {
      await this.options.audit.append([
        {
          eventId: this.options.createId(),
          eventType: "DAILY_CLOSE_REPRINT",
          occurredAtIso: this.options.now().toISOString(),
          orderGuid: null,
          correlationId: archive.closeId,
          payload: {
            action: "daily-close-reprint",
            status: outcome === "Succeeded" ? "Printed" : "Failed",
            reason: "daily-close-reprint",
            source: "ipad-pos",
            outcome,
            ...auditActorPayload({
              cashierId: this.options.identity.cashierId,
              cashierName: this.options.identity.cashierName,
              userGuid: this.options.identity.userGuid,
            }),
          },
        },
      ]);
    } catch {
      // 中文注释：硬件已完成或失败是不可逆事实；旁路员工审计只能尽力追加，不能覆盖打印结果。
    }
  }

  private emptyCountTotals() {
    return countTotals(
      zeroCounts(),
      this.state.summary?.expectedCashCents ?? 0,
    );
  }

  private isCurrentLoad(generation: number): boolean {
    return !this.destroyed && generation === this.loadGeneration;
  }

  private patch(patch: Partial<DailyCloseState>): void {
    if (this.destroyed) return;
    this.state = Object.freeze({ ...this.state, ...patch });
    for (const listener of this.listeners) listener();
  }
}

function zeroCounts(): readonly DailyCloseDenominationCount[] {
  return normalizeDailyCloseCounts([]);
}

function hasCounts(counts: readonly DailyCloseDenominationCount[]): boolean {
  return counts.some((entry) => entry.quantity > 0);
}

function countTotals(
  counts: readonly DailyCloseDenominationCount[],
  expectedCashCents: number,
): Pick<
  DailyCloseState,
  | "coinsSubtotalCents"
  | "countedCashCents"
  | "counts"
  | "notesSubtotalCents"
  | "varianceCents"
> {
  const notesSubtotalCents = counts
    .filter((entry) => entry.denominationCents >= 500)
    .reduce((sum, entry) => safeAdd(sum, entry.subtotalCents), 0);
  const coinsSubtotalCents = counts
    .filter((entry) => entry.denominationCents < 500)
    .reduce((sum, entry) => safeAdd(sum, entry.subtotalCents), 0);
  const countedCashCents = safeAdd(
    notesSubtotalCents,
    coinsSubtotalCents,
  );
  return {
    coinsSubtotalCents,
    countedCashCents,
    counts: Object.freeze([...counts]),
    notesSubtotalCents,
    varianceCents: safeAdd(countedCashCents, -expectedCashCents),
  };
}

function safeAdd(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(result)) {
    throw new TypeError("Daily close cash total is invalid.");
  }
  return result;
}

function normalizeHistoryLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 500) {
    throw new TypeError("Daily close history limit is invalid.");
  }
  return value;
}

/** 日结单已打印、随后的现金单没有确认打印成功（打印层以此错误码区分）。 */
export const DAILY_CLOSE_CASH_SLIP_FAILED_CODE =
  "DAILY_CLOSE_CASH_SLIP_NOT_CONFIRMED";

/** 设置里没有选过小票打印机（打印层以此错误码区分）。 */
export const DAILY_CLOSE_PRINTER_NOT_SELECTED_CODE =
  "DAILY_CLOSE_PRINTER_NOT_SELECTED";

/** 选了打印机但连不上，什么都还没打（打印层以此错误码区分）。 */
export const DAILY_CLOSE_PRINTER_CONNECT_FAILED_CODE =
  "DAILY_CLOSE_PRINTER_CONNECT_FAILED";

/** 打印失败显示哪条提示：认得出的原因单独说明，其余用笼统提示，不猜。 */
function printFailureStatus(
  action: "saved" | "reprint",
  error: unknown,
): DailyCloseStatusCode {
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  switch (code) {
    case DAILY_CLOSE_CASH_SLIP_FAILED_CODE:
      return `${action}-cash-slip-failed`;
    case DAILY_CLOSE_PRINTER_NOT_SELECTED_CODE:
      return `${action}-printer-not-selected`;
    case DAILY_CLOSE_PRINTER_CONNECT_FAILED_CODE:
      return `${action}-printer-connect-failed`;
    default:
      return action === "saved" ? "saved-print-failed" : "reprint-failed";
  }
}
