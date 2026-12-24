import type {
  DailyCloseArchive,
  DailyCloseSummary,
  DailyCloseTenderBreakdown,
  DailyCloseTenderMethod,
} from "@/core/contracts";

/** 左侧记录默认取最近多少份；更早的用日期框查。 */
export const DAILY_CLOSE_RECENT_LIMIT = 60;

/** 左侧记录的一行：一个营业日，多份时以最后一份为准。 */
export type DailyCloseDay = Readonly<{
  businessDate: string;
  /** 这一天最后保存的一份；null 表示还没日结（只有「今天」会出现）。 */
  latest: DailyCloseArchive | null;
  /** 这一天共有几份；null 表示列表可能没取全，不显示份数。 */
  archiveCount: number | null;
}>;

/** 新的在前，与仓储 `ORDER BY saved_at_iso DESC, close_id DESC` 同一口径。 */
export function sortArchivesNewestFirst(
  archives: readonly DailyCloseArchive[],
): readonly DailyCloseArchive[] {
  return Object.freeze(
    [...archives].sort(
      (left, right) =>
        compareText(right.savedAtIso, left.savedAtIso) ||
        compareText(right.closeId, left.closeId),
    ),
  );
}

/** 合并两批归档，同一份只留一条。 */
export function mergeArchives(
  ...groups: readonly (readonly DailyCloseArchive[])[]
): readonly DailyCloseArchive[] {
  const byId = new Map<string, DailyCloseArchive>();
  for (const group of groups) {
    for (const archive of group) byId.set(archive.closeId, archive);
  }
  return sortArchivesNewestFirst([...byId.values()]);
}

/**
 * 按营业日把记录分组：今天单独一行，其余从新到旧。
 *
 * `dayArchives` 是当前打开那一天的完整记录，份数以它为准；最近记录取满上限时，
 * 最后一份所在的那天可能还有更早的没取到，份数返回 null，不显示一个可能偏少的数。
 */
export function groupDailyCloseDays(input: {
  businessDate: string;
  dayArchives: readonly DailyCloseArchive[];
  recentArchives: readonly DailyCloseArchive[];
  recentLimit: number;
  today: string;
}): Readonly<{ today: DailyCloseDay; earlier: readonly DailyCloseDay[] }> {
  const { businessDate, dayArchives, recentArchives, recentLimit, today } =
    input;
  const incompleteDate =
    recentArchives.length >= recentLimit
      ? (recentArchives[recentArchives.length - 1]?.businessDate ?? null)
      : null;
  const byDate = new Map<string, DailyCloseArchive[]>();
  for (const archive of mergeArchives(recentArchives, dayArchives)) {
    const group = byDate.get(archive.businessDate);
    if (group) group.push(archive);
    else byDate.set(archive.businessDate, [archive]);
  }
  const toDay = (date: string): DailyCloseDay => {
    const group = byDate.get(date) ?? [];
    return Object.freeze({
      archiveCount:
        date === incompleteDate && date !== businessDate ? null : group.length,
      businessDate: date,
      latest: group[0] ?? null,
    });
  };
  return Object.freeze({
    earlier: Object.freeze(
      [...byDate.keys()]
        .filter((date) => date !== today)
        .sort((left, right) => compareText(right, left))
        .map(toDay),
    ),
    today: toDay(today),
  });
}

export type DailyCloseChangeKey =
  | "orders"
  | "returnQuantity"
  | DailyCloseTenderMethod
  | "installments"
  | "cashRounding"
  | "cashIn"
  | "cashOut"
  | "expectedCash";

export type DailyCloseChangeRow = Readonly<{
  key: DailyCloseChangeKey;
  unit: "count" | "money";
  before: number;
  after: number;
}>;

export type DailyCloseChange = Readonly<{
  /**
   * unchanged：日结后没有变化。sales：有新的销售、退货或分期收款。
   * cash-movement：只有现金存入 / 取出。
   */
  kind: "unchanged" | "sales" | "cash-movement";
  orderDelta: number;
  /** 应有现金差多少；以前的日期不比较这一项，为 null。 */
  expectedCashDeltaCents: number | null;
  rows: readonly DailyCloseChangeRow[];
}>;

/**
 * 日结之后有没有新交易：拿实时汇总和最后一份归档逐项比数值，不比时间，
 * 平板时钟被调过也不会误判。
 *
 * `scope: "past"` 只比订单数和各付款方式：早期归档的分期、进位、存取字段是升级时补的 0，
 * 全比会把没有变化的旧日期误报成有新交易。
 */
export function compareDailyClose(
  archive: DailyCloseSummary,
  current: DailyCloseSummary,
  scope: "today" | "past",
): DailyCloseChange {
  const full = scope === "today";
  const rows: DailyCloseChangeRow[] = [];
  const add = (
    key: DailyCloseChangeKey,
    before: number,
    after: number,
    options: { onlyWhenChanged?: boolean; unit?: "count" | "money" } = {},
  ) => {
    if (options.onlyWhenChanged && before === after) return;
    rows.push(
      Object.freeze({ after, before, key, unit: options.unit ?? "money" }),
    );
  };

  add("orders", archive.orderCount, current.orderCount, { unit: "count" });
  if (full) {
    add(
      "returnQuantity",
      Number(archive.returnQuantity),
      Number(current.returnQuantity),
      { onlyWhenChanged: true, unit: "count" },
    );
  }
  for (const method of ["cash", "card", "voucher"] as const) {
    add(
      method,
      tenderOf(archive.tenders, method).netCents,
      tenderOf(current.tenders, method).netCents,
    );
  }
  if (full) {
    add(
      "installments",
      installmentNetCents(archive),
      installmentNetCents(current),
      { onlyWhenChanged: true },
    );
    add("cashRounding", archive.cashRoundingCents, current.cashRoundingCents, {
      onlyWhenChanged: true,
    });
    add("cashIn", archive.cashInCents, current.cashInCents, {
      onlyWhenChanged: true,
    });
    // 取出在应有现金里是减项，按负数列出，和页面其它地方的符号一致。
    add("cashOut", negate(archive.cashOutCents), negate(current.cashOutCents), {
      onlyWhenChanged: true,
    });
    add("expectedCash", archive.expectedCashCents, current.expectedCashCents);
  }

  const salesChanged =
    archive.orderCount !== current.orderCount ||
    !sameTenders(archive.tenders, current.tenders) ||
    (full &&
      (Number(archive.returnQuantity) !== Number(current.returnQuantity) ||
        archive.installmentPaymentCount !== current.installmentPaymentCount ||
        !sameTenders(
          archive.installmentPayments,
          current.installmentPayments,
        ) ||
        archive.cashRoundingCents !== current.cashRoundingCents));
  const movementChanged =
    full &&
    (archive.cashInCents !== current.cashInCents ||
      archive.cashOutCents !== current.cashOutCents ||
      archive.expectedCashCents !== current.expectedCashCents);

  return Object.freeze({
    expectedCashDeltaCents: full
      ? current.expectedCashCents - archive.expectedCashCents
      : null,
    kind: salesChanged
      ? "sales"
      : movementChanged
        ? "cash-movement"
        : "unchanged",
    orderDelta: current.orderCount - archive.orderCount,
    rows: Object.freeze(rows),
  });
}

/** 分期付款净额合计（现金 + 刷卡 + 代金券）。 */
export function installmentNetCents(
  summary: Pick<DailyCloseSummary, "installmentPayments">,
): number {
  return summary.installmentPayments.reduce(
    (total, payment) => total + payment.netCents,
    0,
  );
}

function sameTenders(
  left: readonly DailyCloseTenderBreakdown[],
  right: readonly DailyCloseTenderBreakdown[],
): boolean {
  // 销售和退款分开比：只比净额会漏掉「卖一笔又退一笔」。
  return (["cash", "card", "voucher"] as const).every((method) => {
    const a = tenderOf(left, method);
    const b = tenderOf(right, method);
    return a.salesCents === b.salesCents && a.refundCents === b.refundCents;
  });
}

function tenderOf(
  tenders: readonly DailyCloseTenderBreakdown[],
  method: DailyCloseTenderMethod,
): DailyCloseTenderBreakdown {
  return (
    tenders.find((tender) => tender.method === method) ?? {
      method,
      netCents: 0,
      refundCents: 0,
      salesCents: 0,
    }
  );
}

/** 避免把 0 变成 -0。 */
function negate(cents: number): number {
  return cents === 0 ? 0 : -cents;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
