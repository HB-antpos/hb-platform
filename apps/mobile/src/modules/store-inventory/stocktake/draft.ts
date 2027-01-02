// 一张没盘完的单在手机上分两份存：
// - 底稿 CountSheet：最近一次从服务器拿到的整张单，加上手机认过的商品；
// - 草稿 CountDraft：还没得到服务器答复的录入、待认领的码，和核对时选过的。每录一条只写这份小的。
// 界面上的数 = 底稿的行 + 草稿里没确认的按先后重放。这里都是纯函数；落盘见 draft-store.ts，补传见 session.ts。
import type {
  CountDetail,
  CountLine,
  CountProduct,
  CountSummary,
  EntryInput,
  EntryMode,
  EntryResult,
  EntryStatus,
  MissingDecision,
  Unclaimed,
} from "./types";

/** 盘点单里的一格：一个商品，或套装的一个子项。名称货号一起存着，断网重开之后列表照样看得懂。 */
export interface CountSlot {
  productCode: string;
  /** 不是套装的是空串 */
  setCodeId: string;
  itemNumber?: string;
  childItemNumber?: string;
  productName?: string;
  productImage?: string;
  /** 存放的箱里几件，按打包记录自动算进去；套装是这个子项自己的件数 */
  storedQuantity: number;
}

/** 要人处理的录入是怎么回事；存上了的不在队列里。 */
export interface EntryProblem {
  status: Exclude<EntryStatus, "saved" | "duplicate">;
  message?: string;
  product?: CountProduct;
  candidates: CountProduct[];
}

/** 一条录入，从按下「确定」那一刻存到服务器答复为止。 */
export interface PendingEntry {
  entryId: string;
  /** 录入那一刻手机上的时间（毫秒） */
  enteredAt: number;
  /** 最早能按几点算，见 settleAttempt；没有就是 enteredAt */
  notBefore?: number;
  mode: EntryMode;
  quantity: number;
  /** 人填的箱内件数；没有 = 按打包记录自动算 */
  boxQuantity?: number;
  /** 手机认不出的只有原始条码，由服务器认 */
  code?: string;
  slot?: CountSlot;
  problem?: EntryProblem;
}

/** 一条还没传上去的「待认领」。照片先存在 App 自己的目录里，传完就删。 */
export interface PendingUnclaimed {
  entryId: string;
  enteredAt: number;
  code: string;
  quantity?: number;
  photoFile?: string;
  /** 照片已经传上去、记录还没有 */
  photoKey?: string;
  /** 照片传过几次、服务器那边都没存上 */
  photoTries?: number;
  /** 服务器不收，不会自己再传 */
  isRefused?: boolean;
}

export interface CountSheet extends CountDetail {
  products: CountProduct[];
}

export interface CountDraft {
  entries: PendingEntry[];
  unclaimed: PendingUnclaimed[];
  /** 核对时给「上次盘到、这次没盘到」选的，提交之前一直留着 */
  choices: MissingDecision[];
}

export const EMPTY_DRAFT: CountDraft = { entries: [], unclaimed: [], choices: [] };

export function slotKey({ productCode, setCodeId }: Pick<CountSlot, "productCode" | "setCodeId">): string {
  return `${productCode}/${setCodeId}`;
}

/** 认出了商品、也定了是哪一格，才能这么取。 */
export function slotOf(product: CountProduct, setCodeId: string): CountSlot {
  const child = product.children.find((item) => item.setCodeId === setCodeId);
  return {
    productCode: product.productCode,
    setCodeId,
    itemNumber: product.itemNumber,
    childItemNumber: child && (child.itemNumber ?? child.barcode ?? child.setCodeId),
    productName: product.productName,
    productImage: product.productImage,
    storedQuantity: product.children.length > 0 ? (child?.storedQuantity ?? 0) : product.storedQuantity,
  };
}

export function slotOfLine(line: CountLine): CountSlot {
  const { productCode, setCodeId, itemNumber, childItemNumber, productName, productImage, boxQuantity } = line;
  return { productCode, setCodeId, itemNumber, childItemNumber, productName, productImage, storedQuantity: boxQuantity };
}

/** 手机上能用来认码的商品。联网认过的是新的，放在前面。 */
export function knownProducts(sheet: CountSheet | null): CountProduct[] {
  const products = new Map<string, CountProduct>();
  for (const product of [...(sheet?.products ?? []), ...(sheet?.expected.map((item) => item.product) ?? [])]) {
    if (!products.has(product.productCode)) products.set(product.productCode, product);
  }
  return [...products.values()];
}

// ---- 界面上的行 ----

export interface DraftLine {
  key: string;
  /** 没有 = 只有原始条码，联网后再认 */
  slot?: CountSlot;
  code?: string;
  shelfQuantity: number;
  boxQuantity: number;
  /** 服务器记下的盘点时刻，分店当地的字面值 */
  countedAt?: string;
  countedByName?: string;
  /** 有还没传上去的录入时，最后一条是什么时候录的（手机时间） */
  pendingAt?: number;
}

/** 一条录入、或正在录的商品，算在哪一行上。没认出来的按原始条码归。 */
export function rowKeyOf({ slot, code }: Pick<PendingEntry, "slot" | "code">): string {
  return slot ? slotKey(slot) : `code:${code}`;
}

/** 这条录入按几点算。 */
function effectiveAt(entry: PendingEntry): number {
  return Math.max(entry.enteredAt, entry.notBefore ?? entry.enteredAt);
}

/**
 * 盘到现在一共有哪些行。没传上去的录入按录的先后接在服务器的行后面重放：add 累加、set 覆盖、remove 去掉。
 * 要人处理的不算在内。刚录的排最前面。
 */
export function replay(lines: readonly CountLine[], entries: readonly PendingEntry[]): DraftLine[] {
  const rows = new Map<string, DraftLine>(
    lines.map((line) => [slotKey(line), {
      key: slotKey(line),
      slot: slotOfLine(line),
      shelfQuantity: line.shelfQuantity,
      boxQuantity: line.boxQuantity,
      countedAt: line.countedAt,
      countedByName: line.countedByName,
    }]),
  );
  for (const entry of entries.filter((item) => !item.problem)) {
    const key = rowKeyOf(entry);
    const before = rows.get(key);
    if (entry.mode === "remove") {
      rows.delete(key);
      continue;
    }
    rows.set(key, {
      key,
      slot: entry.slot,
      code: entry.code,
      shelfQuantity: entry.mode === "add" ? (before?.shelfQuantity ?? 0) + entry.quantity : entry.quantity,
      // 人填过的一直算数；没填过的按打包记录，打包记录以这一行头一次录的时候为准。
      boxQuantity: entry.boxQuantity ?? before?.boxQuantity ?? entry.slot?.storedQuantity ?? 0,
      pendingAt: entry.enteredAt,
    });
  }
  return [...rows.values()].sort(byNewest);
}

/** 没传上去的都比传上去的新；手机时间和分店时间不能直接比。 */
function byNewest(left: DraftLine, right: DraftLine): number {
  if (left.pendingAt !== undefined || right.pendingAt !== undefined) return (right.pendingAt ?? 0) - (left.pendingAt ?? 0);
  return (right.countedAt ?? "").localeCompare(left.countedAt ?? "");
}

/** 上次在这个区域盘到、这次还没盘的。 */
export function remainingExpected(sheet: CountSheet | null, lines: readonly DraftLine[]): { product: CountProduct; slot: CountSlot }[] {
  const counted = new Set(lines.map((line) => line.key));
  return (sheet?.expected ?? []).flatMap(({ product, setCodeIds }) =>
    setCodeIds.map((setCodeId) => ({ product, slot: slotOf(product, setCodeId) })).filter(({ slot }) => !counted.has(slotKey(slot))),
  );
}

// ---- 队列 ----
// 谁先谁后只看排队的位置。时刻会往后挪（见 settleAttempt），不能拿来比。

/** 接口一次最多收这么多条。 */
const ENTRIES_PER_REQUEST = 100;

/**
 * 这条会记到哪几个商品上：认出来的就那一个；等人选子项、选商品的是候选的那几个；别的问题不会再记进这张单，一个也没有。
 * 只有条码、还没问过服务器的是 undefined：哪个都可能。
 */
function productCodesOf({ slot, problem }: PendingEntry): string[] | undefined {
  if (!problem) return slot && [slot.productCode];
  return [problem.product, ...problem.candidates].flatMap((product) => product?.productCode ?? []);
}

/**
 * 两条录入的先后要不要紧。同一格的要紧。断网时只记了条码的、还没选子项的，说不准是不是同一格：
 * 都是累加就无所谓谁先谁后，有重数或者删除就当它是同一格。
 */
function mustKeepOrder(left: PendingEntry, right: PendingEntry): boolean {
  if (!left.problem && !right.problem) {
    if (rowKeyOf(left) === rowKeyOf(right)) return true;
    if (left.slot && right.slot) return false;
  }
  if (left.mode === "add" && right.mode === "add") return false;
  const [mine, others] = [productCodesOf(left), productCodesOf(right)];
  // 前面那条不会再记进这张单了：不用等它。
  if (mine?.length === 0) return false;
  return !mine || !others || mine.some((code) => others.includes(code));
}

/** 新录的一条接到队尾。 */
export function appendEntry(draft: CountDraft, entry: PendingEntry): CountDraft {
  // 手机的钟往回拨过的话，先录的那条看起来反而更晚：后录的跟着它算，不能排到它前面。
  const latest = Math.max(...draft.entries.filter((item) => mustKeepOrder(item, entry)).map(effectiveAt));
  return { ...draft, entries: [...draft.entries, latest > entry.enteredAt ? { ...entry, notBefore: latest } : entry] };
}

/** 在等服务器答复的。要人处理的不算，它们不会自己再传。 */
export function waitingEntries(draft: CountDraft): PendingEntry[] {
  return draft.entries.filter((entry) => !entry.problem);
}

export function waitingUnclaimed(draft: CountDraft): PendingUnclaimed[] {
  return draft.unclaimed.filter((item) => !item.isRefused);
}

/** 还有几条没传上去。 */
export function waitingCount(draft: CountDraft): number {
  return waitingEntries(draft).length + waitingUnclaimed(draft).length;
}

/** 手机上还剩几条没记进单子的：没传上去的，加上服务器没收下、等人处理的。 */
export function leftCount({ entries, unclaimed }: CountDraft): number {
  return entries.length + unclaimed.length;
}

/** 要人处理的录入。 */
export function problemEntries(draft: CountDraft): PendingEntry[] {
  return draft.entries.filter((entry) => entry.problem);
}

/** 服务器不收的待认领，只能删掉。 */
export function refusedUnclaimed(draft: CountDraft): PendingUnclaimed[] {
  return draft.unclaimed.filter((item) => item.isRefused);
}

/**
 * 这一次传哪些。先后要紧的一次只传最前面的一条，得到答复了才轮到下一条：没收到答复的可能还在路上，手机早就放弃了的，
 * 信号回来照样会送到；要是后录的先记下、它才到，「录 10，马上重数成 8」就变成 18。有了答复，它再迟到服务器也只当重复。
 * 前面那条还在等人选的也一样要等：选好之后它是按原来录的时刻补进去的。
 */
export function nextBatch(draft: CountDraft): PendingEntry[] {
  const batch: PendingEntry[] = [];
  const earlier: PendingEntry[] = [];
  for (const entry of draft.entries) {
    if (!entry.problem && !earlier.some((before) => mustKeepOrder(before, entry))) batch.push(entry);
    if (batch.length === ENTRIES_PER_REQUEST) break;
    earlier.push(entry);
  }
  return batch;
}

/** 有没有现在就能传的。只剩下后录的在等人给先录的选子项，就没有。 */
export function canSend(draft: CountDraft): boolean {
  return nextBatch(draft).length > 0 || waitingUnclaimed(draft).length > 0;
}

/** 手机只报「多少秒之前录的」，不报几点：手机的钟可能不准，由服务器按自己的钟倒推。 */
export function toEntryInput(entry: PendingEntry, now: number): EntryInput {
  const { entryId, slot, code, mode, quantity, boxQuantity } = entry;
  return {
    entryId,
    ...(slot ? { productCode: slot.productCode, setCodeId: slot.setCodeId } : { code }),
    mode,
    quantity,
    boxQuantity,
    // 接口收整数。只舍不入：后录的宁可算晚半秒，也不能排到先录的前面。
    secondsAgo: Math.max(0, Math.floor((now - effectiveAt(entry)) / 1000)),
  };
}

const isStored = (status: EntryStatus) => status === "saved" || status === "duplicate";

/**
 * 得到了答复，把先后要紧的、后录的往后挪到一定不会排到前面去的时刻。服务器按「自己处理的那一刻 − 几秒之前」倒推，
 * 所以传得慢的一条会被算晚：最多晚整个请求的时长，也不会晚过收到答复的那一刻。平时请求很快，挪不到一两秒。
 * 答复说「重复」的，是以前哪一次传的记下的，那一次可能刚刚才到：只能按收到答复的那一刻算。
 */
export function settleAttempt(draft: CountDraft, results: readonly EntryResult[], sentAt: number, endedAt: number): CountDraft {
  const answers = new Map(results.map((result) => [result.entryId, result]));
  /** 排在前面、刚记下的，和服务器最晚把它记成几点 */
  const stored: { entry: PendingEntry; latest: number }[] = [];
  const entries = draft.entries.map((entry) => {
    const notBefore = Math.max(...stored.filter((before) => mustKeepOrder(before.entry, entry)).map((before) => before.latest));
    const answer = answers.get(entry.entryId);
    if (answer && isStored(answer.status)) {
      stored.push({
        // 只有条码的，看答复才知道记到了哪一格：别的商品不用跟着挪。
        entry: answer.line ? { ...entry, slot: slotOfLine(answer.line) } : entry,
        latest: answer.status === "duplicate" ? endedAt : Math.min(endedAt, effectiveAt(entry) + (endedAt - sentAt) + 1000),
      });
    }
    return notBefore > effectiveAt(entry) ? { ...entry, notBefore } : entry;
  });
  return { ...draft, entries };
}

/** 服务器的答复并进来：存上的移出队列、行换成最新的；没存上的留着，写明原因等人处理。没答复到的原样留着。 */
export function applyResults(
  sheet: CountSheet | null,
  draft: CountDraft,
  count: CountSummary,
  results: readonly EntryResult[],
): { sheet: CountSheet; draft: CountDraft } {
  const answers = new Map(results.map((result) => [result.entryId, result]));
  let lines = sheet?.lines ?? [];
  const entries = draft.entries.flatMap((entry): PendingEntry[] => {
    const answer = answers.get(entry.entryId);
    if (!answer) return [entry];
    const { status, message, product, candidates } = answer;
    if (!isStored(status)) {
      return [{ ...entry, problem: { status: status as EntryProblem["status"], message, product, candidates } }];
    }
    // 存上了却没有行 = 这一行现在是删掉的。
    const key = answer.line ? slotKey(answer.line) : rowKeyOf(entry);
    const rest = lines.filter((line) => slotKey(line) !== key);
    lines = answer.line ? [...rest, answer.line] : rest;
    return [];
  });
  return {
    sheet: { ...(sheet ?? { expected: [], unclaimed: [], products: [] }), count, lines },
    draft: { ...draft, entries },
  };
}

export function applyUnclaimed(sheet: CountSheet | null, draft: CountDraft, entryId: string, saved: Unclaimed) {
  return {
    sheet: sheet && { ...sheet, unclaimed: [...sheet.unclaimed.filter((item) => item.unclaimedGuid !== saved.unclaimedGuid), saved] },
    draft: { ...draft, unclaimed: draft.unclaimed.filter((item) => item.entryId !== entryId) },
  };
}

/** 联网认出来的商品记下来，下次（断网时也）不用再问。lines 是服务器上这几个商品已经录过的行：别人可能刚录过。 */
export function learnProducts(
  sheet: CountSheet,
  draft: CountDraft,
  products: readonly CountProduct[],
  lines?: readonly CountLine[],
): CountSheet {
  const codes = new Set(products.map((product) => product.productCode));
  // 自己还有没得到答复的，服务器可能已经算进去了：这时换成它的行会多算一遍。
  const isSettled = !waitingEntries(draft).some((entry) => entry.slot && codes.has(entry.slot.productCode));
  return {
    ...sheet,
    products: [...products, ...sheet.products.filter((product) => !codes.has(product.productCode))],
    lines: lines && isSettled ? [...sheet.lines.filter((line) => !codes.has(line.productCode)), ...lines] : sheet.lines,
  };
}

// ---- 上次盘到、这次没盘到的 ----

/** 已经选过的换成新选的，没选过的加进去。 */
export function mergeChoices(choices: readonly MissingDecision[], changes: readonly MissingDecision[]): MissingDecision[] {
  const merged = new Map(choices.map((choice) => [slotKey(choice), choice]));
  for (const change of changes) merged.set(slotKey(change), change);
  return [...merged.values()];
}
