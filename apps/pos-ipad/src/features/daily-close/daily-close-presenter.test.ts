import assert from "node:assert/strict";
import test from "node:test";

import {
  DAILY_CLOSE_REPRINT_PERMISSION,
  DAILY_CLOSE_SAVE_PERMISSION,
  DAILY_CLOSE_VIEW_PERMISSION,
} from "@hb/pos-domain/features/daily-close/daily-close-authorization";
import {
  DAILY_CLOSE_PRINTER_CONNECT_FAILED_CODE,
  DAILY_CLOSE_PRINTER_NOT_SELECTED_CODE,
  DailyClosePresenter,
  type DailyClosePrintJob,
} from "./daily-close-presenter";

import type {
  AuditEventDraft,
  DailyCloseArchive,
  DailyCloseArchiveCommit,
  DailyCloseRepositoryPort,
  DailyCloseScope,
  DailyCloseSummary,
} from "@/core/contracts";
import type { ApplicationLogDraft } from "@/core/logging/application-log";
import { installSwallowedErrorSink } from "@/core/logging/swallowed-error-log";

test("仅 View 权限可读取同店同设备本地日结，但不能点钞、保存或补打", async () => {
  const harness = createHarness({
    permissions: [DAILY_CLOSE_VIEW_PERMISSION],
  });

  await harness.presenter.load();

  assert.deepEqual(harness.repository.summaryScopes, [
    {
      businessDate: "2026-07-28",
      periodFromIso: "2026-07-27T14:00:00.000Z",
      periodToIso: "2026-07-28T14:00:00.000Z",
      storeCode: "S1",
      deviceCode: "IPAD-1",
    },
  ]);
  assert.equal(harness.presenter.setCount(10_000, 2), false);
  await harness.presenter.saveAndPrint();
  await harness.presenter.reprintSelected();
  assert.equal(harness.repository.commits.length, 0);
  assert.equal(harness.printer.jobs.length, 0);
  assert.equal(harness.presenter.getState().statusCode, "permission-required");
});

test("保存先原子写归档和审计，再打印；打印失败不回滚且清空点钞并展示历史", async () => {
  const harness = createHarness({ printFails: true });
  await harness.presenter.load();
  assert.equal(harness.presenter.setCount(10_000, 1), true);
  assert.equal(harness.presenter.setCount(500, 2), true);

  await harness.presenter.saveAndPrint();

  assert.deepEqual(harness.events, ["save:close-1", "print:close-1"]);
  assert.equal(harness.repository.commits.length, 1);
  assert.equal(
    harness.repository.commits[0]?.audit.eventType,
    "DAILY_CLOSE_SAVE",
  );
  const state = harness.presenter.getState();
  assert.equal(state.statusCode, "saved-print-failed");
  assert.equal(state.activePane, "history");
  assert.equal(state.selectedArchive?.closeId, "close-1");
  assert.deepEqual(
    state.counts.map((entry) => entry.quantity),
    Array(11).fill(0),
  );
  assert.equal(state.archives.length, 1);
  assert.equal(harness.repository.archives.length, 1);
});

test("同一业务日可连续保存多个不可变归档，历史按新到旧选择", async () => {
  const harness = createHarness();
  await harness.presenter.load();

  harness.presenter.setCount(2_000, 1);
  await harness.presenter.saveAndPrint();
  harness.presenter.startRecount();
  harness.presenter.setCount(2_000, 2);
  await harness.presenter.saveAndPrint();

  assert.deepEqual(
    harness.presenter.getState().archives.map((archive) => archive.closeId),
    ["close-2", "close-1"],
  );
  assert.equal(harness.presenter.getState().selectedArchive?.closeId, "close-2");
  assert.deepEqual(
    harness.repository.commits.map((commit) => commit.archive.businessDate),
    ["2026-07-28", "2026-07-28"],
  );
});

test("打开已日结的日期默认显示结果，还没日结的显示点钞；刷新不把正在点钞的店员切走", async () => {
  const open = createHarness();
  await open.presenter.load();
  assert.equal(open.presenter.getState().activePane, "count");

  const closed = createHarness();
  closed.repository.archives.push(archive("old-close"));
  await closed.presenter.load();
  assert.equal(closed.presenter.getState().activePane, "history");
  assert.equal(closed.presenter.getState().selectedArchive?.closeId, "old-close");

  closed.presenter.startRecount();
  assert.equal(closed.presenter.getState().activePane, "count");
  await closed.presenter.load();
  assert.equal(closed.presenter.getState().activePane, "count");
  closed.presenter.setCount(5_000, 3);

  // 取消：回到结果，点的数不留，也没有多存一份。
  closed.presenter.cancelRecount();
  assert.equal(closed.presenter.getState().activePane, "history");
  assert.equal(closed.presenter.getState().countedCashCents, 0);
  closed.presenter.startRecount();
  assert.equal(closed.presenter.getState().countedCashCents, 0);
  assert.equal(closed.repository.commits.length, 0);
});

test("还没日结时没有结果可回，取消不起作用；没有保存权限不能重新点钞", async () => {
  const open = createHarness();
  await open.presenter.load();
  open.presenter.setCount(5_000, 1);
  open.presenter.cancelRecount();
  assert.equal(open.presenter.getState().activePane, "count");
  assert.equal(open.presenter.getState().countedCashCents, 5_000);

  const viewOnly = createHarness({ permissions: [DAILY_CLOSE_VIEW_PERMISSION] });
  viewOnly.repository.archives.push(archive("old-close"));
  await viewOnly.presenter.load();
  viewOnly.presenter.startRecount();
  assert.equal(viewOnly.presenter.getState().activePane, "history");
  assert.equal(viewOnly.presenter.getState().statusCode, "permission-required");
});

test("选日期立即加载那一天；点到一半去看别的日期，回来张数还在", async () => {
  const harness = createHarness();
  harness.repository.archives.push({
    ...archive("yesterday"),
    businessDate: "2026-07-27",
  });
  await harness.presenter.load();
  harness.presenter.setCount(5_000, 3);

  await harness.presenter.openBusinessDate("2026-07-27");
  const past = harness.presenter.getState();
  assert.equal(past.kind, "ready");
  assert.equal(past.summary?.businessDate, "2026-07-27");
  assert.equal(past.activePane, "history");
  assert.equal(past.countedCashCents, 0);
  assert.equal(past.todaySummary?.businessDate, "2026-07-28", "左侧今天那行仍有数据");

  await harness.presenter.openBusinessDate("2026-07-28");
  const today = harness.presenter.getState();
  assert.equal(today.activePane, "count");
  assert.equal(today.countedCashCents, 15_000);
  assert.equal(today.varianceCents, 14_000, "差额按当天应有现金重算");

  // 保存后草稿作废：离开再回来显示结果，不会带出刚存过的张数。
  await harness.presenter.saveAndPrint();
  await harness.presenter.openBusinessDate("2026-07-27");
  await harness.presenter.openBusinessDate("2026-07-28");
  assert.equal(harness.presenter.getState().activePane, "history");
  assert.equal(harness.presenter.getState().countedCashCents, 0);
});

test("左侧记录不限日期取最近 60 份；读取失败只影响左侧，当天日结照常", async () => {
  const harness = createHarness();
  harness.repository.archives.push(
    { ...archive("d27"), businessDate: "2026-07-27", savedAtIso: "2026-07-27T08:00:00.000Z" },
    { ...archive("d26"), businessDate: "2026-07-26", savedAtIso: "2026-07-26T08:00:00.000Z" },
  );
  await harness.presenter.load();
  assert.deepEqual(harness.repository.listScopes.at(-1), {
    businessDate: null,
    deviceCode: "IPAD-1",
    limit: 60,
    storeCode: "S1",
  });
  assert.deepEqual(
    harness.presenter.getState().recentArchives.map((entry) => entry.closeId),
    ["d27", "d26"],
  );
  harness.presenter.setCount(10_000, 1);
  await harness.presenter.saveAndPrint();
  assert.equal(
    harness.presenter.getState().recentArchives[0]?.closeId,
    "close-1",
    "刚保存的立即出现在左侧",
  );

  const failed = createHarness();
  failed.repository.recentFails = true;
  await failed.presenter.load();
  assert.equal(failed.presenter.getState().kind, "ready");
  assert.equal(failed.presenter.getState().statusCode, null);
  assert.equal(failed.presenter.getState().recentStatus, "failed");
  failed.presenter.setCount(10_000, 1);
  await failed.presenter.saveAndPrint();
  assert.equal(failed.presenter.getState().statusCode, "saved-printed");
});

test("同一营业日保留未保存点钞，切换日期后从 0 开始", async () => {
  const harness = createHarness();
  await harness.presenter.load();
  harness.presenter.setCount(5_000, 3);

  assert.equal(harness.presenter.setBusinessDate("2026-07-28"), true);
  assert.equal(
    harness.presenter
      .getState()
      .counts.find((entry) => entry.denominationCents === 5_000)
      ?.quantity,
    3,
  );
  assert.equal(harness.presenter.setBusinessDate("2026-07-27"), true);
  assert.equal(
    harness.presenter
      .getState()
      .counts.find((entry) => entry.denominationCents === 5_000)
      ?.quantity,
    0,
  );
});

test("保存失败保留点钞；补打只打印已选归档并带 reprint 标记", async () => {
  const failed = createHarness({ saveFails: true });
  await failed.presenter.load();
  failed.presenter.setCount(5_000, 3);
  await failed.presenter.saveAndPrint();
  assert.equal(
    failed.presenter
      .getState()
      .counts.find((entry) => entry.denominationCents === 5_000)?.quantity,
    3,
  );
  assert.equal(failed.presenter.getState().statusCode, "save-failed");

  const reprint = createHarness();
  reprint.repository.archives.push(archive("old-close"));
  await reprint.presenter.load();
  reprint.presenter.selectArchive("old-close");
  await reprint.presenter.reprintSelected();
  assert.equal(reprint.printer.jobs.at(-1)?.reprint, true);
  assert.equal(reprint.printer.jobs.at(-1)?.archive.closeId, "old-close");
  assert.match(
    reprint.printer.jobs.at(-1)?.document.lines.join("\n") ?? "",
    /REPRINT|补打/,
  );
});

test("日结补打无论成功或失败都记录冻结员工身份", async () => {
  const succeeded = createHarness();
  succeeded.repository.archives.push(archive("reprint-success"));
  await succeeded.presenter.load();
  await succeeded.presenter.reprintSelected();

  assert.deepEqual(succeeded.audit.events, [
    {
      eventId: "close-1",
      eventType: "DAILY_CLOSE_REPRINT",
      occurredAtIso: "2026-07-28T08:00:00.000Z",
      orderGuid: null,
      correlationId: "reprint-success",
      payload: {
        action: "daily-close-reprint",
        status: "Printed",
        reason: "daily-close-reprint",
        source: "ipad-pos",
        outcome: "Succeeded",
        requestingCashierId: "C1",
        requestingCashierName: "Alice",
        requestingUserGuid: "U1",
      },
    },
  ]);

  const failed = createHarness({ printFails: true });
  failed.repository.archives.push(archive("reprint-failed"));
  await failed.presenter.load();
  await failed.presenter.reprintSelected();
  assert.equal(failed.presenter.getState().statusCode, "reprint-failed");
  assert.equal(failed.audit.events[0]?.payload.status, "Failed");
  assert.equal(failed.audit.events[0]?.payload.outcome, "Failed");
});

test("日结单已打印、仅现金单失败时，保存与补打都如实报告现金单失败，归档与审计照常保留", async () => {
  const saved = createHarness({ cashSlipFails: true });
  await saved.presenter.load();
  assert.equal(saved.presenter.setCount(10_000, 1), true);
  await saved.presenter.saveAndPrint();
  assert.equal(saved.presenter.getState().statusCode, "saved-cash-slip-failed");
  assert.equal(saved.repository.commits.length, 1);

  const reprint = createHarness({ cashSlipFails: true });
  reprint.repository.archives.push(archive("cash-slip-reprint"));
  await reprint.presenter.load();
  await reprint.presenter.reprintSelected();
  assert.equal(reprint.presenter.getState().statusCode, "reprint-cash-slip-failed");
  assert.equal(reprint.audit.events[0]?.payload.status, "Failed");
});

test("日结补打的审计故障不覆盖已经确认的打印结果", async () => {
  const harness = createHarness({ auditFails: true });
  harness.repository.archives.push(archive("reprint-audit-failure"));
  await harness.presenter.load();
  await harness.presenter.reprintSelected();

  assert.equal(harness.printer.jobs.length, 1);
  assert.equal(harness.presenter.getState().statusCode, "reprint-printed");
  assert.deepEqual(harness.audit.events, []);
});

test("打印失败写明原因：没选打印机、连不上打印机各有自己的提示，保存与补打都区分", async () => {
  for (const [code, savedStatus, reprintStatus] of [
    [
      DAILY_CLOSE_PRINTER_NOT_SELECTED_CODE,
      "saved-printer-not-selected",
      "reprint-printer-not-selected",
    ],
    [
      DAILY_CLOSE_PRINTER_CONNECT_FAILED_CODE,
      "saved-printer-connect-failed",
      "reprint-printer-connect-failed",
    ],
    // 认不出的原因保留原来的笼统提示，不猜。
    ["PRINTER_OUTCOME_UNKNOWN", "saved-print-failed", "reprint-failed"],
  ] as const) {
    const harness = createHarness({ printErrorCode: code });
    await harness.presenter.load();
    harness.presenter.setCount(10_000, 1);
    await harness.presenter.saveAndPrint();
    assert.equal(harness.presenter.getState().statusCode, savedStatus);
    assert.equal(harness.repository.archives.length, 1, "归档已保存，不因打印失败回滚");

    await harness.presenter.reprintSelected();
    assert.equal(harness.presenter.getState().statusCode, reprintStatus);
  }
});

test("当天已有归档且点钞全为 0：先请店员确认，取消则不保存，确认才多存一份", async () => {
  const harness = createHarness({ printFails: true });
  await harness.presenter.load();
  harness.presenter.setCount(10_000, 1);
  await harness.presenter.saveAndPrint();
  assert.equal(harness.repository.commits.length, 1);
  assert.equal(harness.presenter.getState().countedCashCents, 0, "保存后点钞清零");

  // 2026-12-13 Kotara：打印失败后店员又点了两次保存，多出两份实点 $0 的归档。
  await harness.presenter.saveAndPrint();
  await harness.presenter.saveAndPrint();
  assert.equal(harness.presenter.getState().zeroCountConfirmOpen, true);
  assert.equal(harness.repository.commits.length, 1);

  harness.presenter.cancelZeroCountSave();
  assert.equal(harness.presenter.getState().zeroCountConfirmOpen, false);
  assert.equal(harness.repository.commits.length, 1);
  // 确认框没打开时，确认动作不得绕过检查直接保存。
  await harness.presenter.confirmZeroCountSave();
  assert.equal(harness.repository.commits.length, 1);

  await harness.presenter.saveAndPrint();
  await harness.presenter.confirmZeroCountSave();
  assert.equal(harness.presenter.getState().zeroCountConfirmOpen, false);
  assert.equal(harness.repository.commits.length, 2);
  assert.equal(harness.repository.commits[1]?.archive.countedCashCents, 0);
});

test("当天第一份归档允许实点为 0，重新点过钞的第二份也不用确认", async () => {
  const harness = createHarness();
  await harness.presenter.load();
  await harness.presenter.saveAndPrint();
  assert.equal(harness.repository.commits.length, 1);
  assert.ok(!harness.presenter.getState().zeroCountConfirmOpen);

  harness.presenter.setCount(5, 1);
  await harness.presenter.saveAndPrint();
  assert.equal(harness.repository.commits.length, 2);
  assert.ok(!harness.presenter.getState().zeroCountConfirmOpen);
});

function createHarness(
  options: Partial<{
    permissions: readonly string[];
    auditFails: boolean;
    printFails: boolean;
    /** 打印层抛出带原因码的错误。 */
    printErrorCode: string;
    /** 日结单已确认打印，随后的现金单失败（对齐 WPF #478）。 */
    cashSlipFails: boolean;
    saveFails: boolean;
    /** 打印只在第 N 次之前失败（用于「先失败、补打成功」）。 */
    printFailsFirstN: number;
    /** 自动锁定动作本身抛错。 */
    lockFails: boolean;
  }> = {},
) {
  const events: string[] = [];
  // 自动锁定：锁动作与延时调度都由测试手动驱动，不依赖真实计时器。
  const autoLock = {
    locks: 0,
    scheduled: [] as { task: () => void; delayMs: number }[],
  };
  let printAttempts = 0;
  const repository = new MemoryRepository(events);
  repository.saveFails = options.saveFails ?? false;
  const audit = {
    events: [] as AuditEventDraft[],
    async append(entries: readonly AuditEventDraft[]) {
      if (options.auditFails) throw new Error("audit store unavailable");
      this.events.push(...entries);
    },
  };
  const printer = {
    jobs: [] as DailyClosePrintJob[],
    async print(job: DailyClosePrintJob) {
      this.jobs.push(job);
      events.push(`print:${job.archive.closeId}`);
      printAttempts += 1;
      if (options.printFails) throw new Error("usb://secret-printer");
      if (options.printErrorCode) {
        throw Object.assign(new Error("printer"), { code: options.printErrorCode });
      }
      if (printAttempts <= (options.printFailsFirstN ?? 0)) {
        throw new Error("usb://secret-printer");
      }
      if (options.cashSlipFails) {
        throw Object.assign(new Error("cash slip"), {
          code: "DAILY_CLOSE_CASH_SLIP_NOT_CONFIRMED",
        });
      }
    },
  };
  const ids = ["close-1", "audit-1", "close-2", "audit-2"];
  const presenter = new DailyClosePresenter({
    businessTimeZone: "Australia/Brisbane",
    createId: () => ids.shift() ?? "unexpected-id",
    audit,
    identity: {
      cashierId: "C1",
      cashierName: "Alice",
      userGuid: "U1",
      deviceCode: "IPAD-1",
      permissions:
        options.permissions ??
        [
          DAILY_CLOSE_VIEW_PERMISSION,
          DAILY_CLOSE_SAVE_PERMISSION,
          DAILY_CLOSE_REPRINT_PERMISSION,
        ],
      storeCode: "S1",
    },
    initialBusinessDate: "2026-07-28",
    now: () => new Date("2026-07-28T08:00:00.000Z"),
    printer,
    receiptLocale: "en",
    receiptPaper: "58mm",
    repository,
    storeName: "Sunnybank",
    autoLock: {
      async lock() {
        autoLock.locks += 1;
        if (options.lockFails) throw new Error("keychain unavailable");
      },
    },
    schedule: (task, delayMs) => {
      autoLock.scheduled.push({ task, delayMs });
    },
  });
  return { audit, autoLock, events, presenter, printer, repository };
}

class MemoryRepository implements DailyCloseRepositoryPort {
  public readonly archives: DailyCloseArchive[] = [];
  public readonly commits: DailyCloseArchiveCommit[] = [];
  public readonly summaryScopes: DailyCloseScope[] = [];
  public readonly listScopes: unknown[] = [];
  public saveFails = false;
  /** 只让「不限日期」的最近记录读取失败。 */
  public recentFails = false;

  public constructor(private readonly events: string[]) {}

  public async summarize(scope: DailyCloseScope): Promise<DailyCloseSummary> {
    this.summaryScopes.push(scope);
    return summary(scope);
  }

  public async saveArchive(input: DailyCloseArchiveCommit) {
    if (this.saveFails) throw new Error("sqlite://secret-path");
    this.events.push(`save:${input.archive.closeId}`);
    this.commits.push(input);
    this.archives.unshift(input.archive);
    return { replayed: false, archive: input.archive };
  }

  public async getArchive(closeId: string) {
    return (
      this.archives.find((candidate) => candidate.closeId === closeId) ??
      null
    );
  }

  public async listArchives(input: {
    storeCode: string;
    deviceCode: string;
    businessDate?: string | null;
    limit: number;
  }) {
    this.listScopes.push(input);
    if (this.recentFails && !input.businessDate) {
      throw new Error("sqlite://secret-path");
    }
    return this.archives
      .filter(
        (candidate) =>
          candidate.storeCode === input.storeCode &&
          candidate.deviceCode === input.deviceCode &&
          (!input.businessDate ||
            candidate.businessDate === input.businessDate),
      )
      .slice(0, input.limit);
  }
}

function summary(scope: DailyCloseScope): DailyCloseSummary {
  return {
    ...scope,
    orderCount: 4,
    returnQuantity: "2",
    // 分期默认没有：与分期计入日结之前的口径一致。
    installmentPayments: [
      { method: "cash", salesCents: 0, refundCents: 0, netCents: 0 },
      { method: "card", salesCents: 0, refundCents: 0, netCents: 0 },
      { method: "voucher", salesCents: 0, refundCents: 0, netCents: 0 },
    ],
    installmentPaymentCount: 0,
    tenders: [
      {
        method: "cash",
        salesCents: 1_200,
        refundCents: -200,
        netCents: 1_000,
      },
      {
        method: "card",
        salesCents: 2_000,
        refundCents: 0,
        netCents: 2_000,
      },
      {
        method: "voucher",
        salesCents: 500,
        refundCents: -100,
        netCents: 400,
      },
    ],
    cashRoundingCents: 0,
    cashInCents: 0,
    cashOutCents: 0,
    expectedCashCents: 1_000,
  };
}

function archive(closeId: string): DailyCloseArchive {
  const scope: DailyCloseScope = {
    businessDate: "2026-07-28",
    periodFromIso: "2026-07-27T14:00:00.000Z",
    periodToIso: "2026-07-28T14:00:00.000Z",
    storeCode: "S1",
    deviceCode: "IPAD-1",
  };
  return {
    ...summary(scope),
    closeId,
    savedCashierId: "C1",
    savedCashierName: "Alice",
    savedAtIso: "2026-07-28T08:00:00.000Z",
    denominations: [
      10_000, 5_000, 2_000, 1_000, 500, 200, 100, 50, 20, 10, 5,
    ].map((denominationCents) => ({
      denominationCents:
        denominationCents as DailyCloseArchive["denominations"][number]["denominationCents"],
      quantity: 0,
      subtotalCents: 0,
    })),
    notesSubtotalCents: 0,
    coinsSubtotalCents: 0,
    countedCashCents: 0,
    varianceCents: -1_000,
  };
}

test("日结保存并打印成功后延时自动锁定；延时到点才真正锁，且只锁一次", async () => {
  const harness = createHarness();
  await harness.presenter.load();
  harness.presenter.setCount(10_000, 1);

  await harness.presenter.saveAndPrint();

  assert.equal(harness.presenter.getState().statusCode, "saved-printed");
  assert.equal(harness.autoLock.scheduled.length, 1);
  assert.equal(harness.autoLock.scheduled[0]?.delayMs, 2_000);
  assert.equal(harness.autoLock.locks, 0);
  assert.equal(harness.presenter.getState().returnToSales, undefined);

  // 停留结束：先请求页面退回收银页，锁屏再延后一小段，发生在收银页上。
  harness.autoLock.scheduled[0]?.task();
  assert.equal(harness.presenter.getState().returnToSales, true);
  assert.equal(harness.autoLock.locks, 0);
  assert.equal(harness.autoLock.scheduled.length, 2);
  assert.equal(harness.autoLock.scheduled[1]?.delayMs, 800);
  harness.autoLock.scheduled[1]?.task();
  assert.equal(harness.autoLock.locks, 1);
});

test("店员在停留期间自己离开日结页：不再请求退回，到点直接锁定", async () => {
  const harness = createHarness();
  await harness.presenter.load();
  await harness.presenter.saveAndPrint();
  harness.presenter.destroy();

  harness.autoLock.scheduled[0]?.task();
  assert.equal(harness.autoLock.scheduled.length, 1);
  assert.equal(harness.autoLock.locks, 1);
});

test("保存失败或打印失败都不立即锁定，店员须能看到失败提示", async () => {
  const saveFailed = createHarness({ saveFails: true });
  await saveFailed.presenter.load();
  await saveFailed.presenter.saveAndPrint();
  assert.equal(saveFailed.autoLock.scheduled.length, 0);

  const printFailed = createHarness({ printFails: true });
  await printFailed.presenter.load();
  await printFailed.presenter.saveAndPrint();
  assert.equal(printFailed.presenter.getState().statusCode, "saved-print-failed");
  assert.equal(printFailed.autoLock.scheduled.length, 0);
});

test("打印失败后补打本次归档成功才锁定；补打旧归档不锁", async () => {
  const harness = createHarness({ printFailsFirstN: 1 });
  harness.repository.archives.push(archive("old-close"));
  await harness.presenter.load();
  // 已有归档时实点 $0 会先弹确认，这里按正常日结先点钞。
  harness.presenter.setCount(10_000, 1);
  await harness.presenter.saveAndPrint();
  assert.equal(harness.autoLock.scheduled.length, 0);

  // 先补打旧归档：不是本次日结，不得触发锁定。
  harness.presenter.selectArchive("old-close");
  await harness.presenter.reprintSelected();
  assert.equal(harness.presenter.getState().statusCode, "reprint-printed");
  assert.equal(harness.autoLock.scheduled.length, 0);

  // 补打本次保存的归档成功 → 锁定。
  harness.presenter.selectArchive("close-1");
  await harness.presenter.reprintSelected();
  assert.equal(harness.autoLock.scheduled.length, 1);
});

test("自动锁定失败被吞掉，不影响已完成的日结", async () => {
  const harness = createHarness({ lockFails: true });
  await harness.presenter.load();
  await harness.presenter.saveAndPrint();

  // 锁动作抛错：任务本身不得抛出，也不得留下未处理 rejection（node:test 会因此失败）。
  harness.autoLock.scheduled[0]?.task();
  harness.autoLock.scheduled[1]?.task();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(harness.autoLock.locks, 1);
  assert.equal(harness.repository.archives.length, 1);
  assert.equal(harness.presenter.getState().statusCode, "saved-printed");
});

test("日结保存 / 打印失败：界面状态不变，原始异常写 daily-close.diagnostic", async () => {
  const seen: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => seen.push(draft));
  try {
    const failed = createHarness({ saveFails: true });
    await failed.presenter.load();
    failed.presenter.setCount(5_000, 3);
    await failed.presenter.saveAndPrint();
    assert.equal(failed.presenter.getState().statusCode, "save-failed");
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.category, "daily-close.diagnostic");
    assert.equal(seen[0]?.level, "Error");
    assert.equal(seen[0]?.properties?.action, "save-archive");
    assert.equal(seen[0]?.properties?.errorCode, "save-failed");
    assert.equal((seen[0]?.error as Error).message, "sqlite://secret-path");
    assert.equal(typeof seen[0]?.properties?.["ctx.closeId"], "string");

    const printFailed = createHarness({ printFails: true });
    await printFailed.presenter.load();
    printFailed.presenter.setCount(5_000, 1);
    await printFailed.presenter.saveAndPrint();
    assert.equal(printFailed.presenter.getState().statusCode, "saved-print-failed");
    assert.equal(printFailed.repository.archives.length, 1, "归档已保存，不因打印失败回滚");
    assert.equal(seen.length, 2);
    assert.equal(seen[1]?.level, "Warning");
    assert.equal(seen[1]?.properties?.action, "print-after-save");
    assert.equal(seen[1]?.properties?.errorCode, "saved-print-failed");
  } finally {
    uninstall();
  }
});
