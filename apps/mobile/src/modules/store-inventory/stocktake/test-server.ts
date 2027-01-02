// 测试用的小服务器，照后端 StocktakeCountService 的规则记录入：同一格里按编号去重、按录入时刻先后重放，
// 时刻是「处理到这一条的那一刻 − 几秒之前」，同一份草稿的再按序号摆正。另外能断网、丢响应、变慢、报错。
import { AxiosError, type AxiosResponse } from "axios";
import { lookupKnownCode } from "./codes";
import { slotKey } from "./draft";
import { countLineOf, countOf } from "./test-data";
import type { SessionDeps } from "./session";
import type { CountDetail, CountLine, CountProduct, EntryInput, EntryResult, ExpectedProduct, Unclaimed } from "./types";

interface Recorded extends Pick<EntryInput, "entryId" | "draftId" | "sequence" | "mode" | "quantity" | "boxQuantity"> {
  at: number;
}

/** 照后端 StocktakeEntryLog.Add：同一份草稿的只看序号，时刻对不上就挪到前后两条之间，排在后录的前面。 */
function addTo(history: readonly Recorded[], entry: Recorded): Recorded[] {
  const isSameDraft = (other: Recorded) => entry.draftId !== undefined && other.draftId === entry.draftId;
  const earlier = history.filter((other) => isSameDraft(other) && other.sequence! <= entry.sequence!).at(-1);
  const laterIndex = history.findIndex((other) => isSameDraft(other) && other.sequence! > entry.sequence!);
  const at = Math.min(Math.max(entry.at, earlier?.at ?? entry.at), history[laterIndex]?.at ?? Infinity);
  return history.toSpliced(laterIndex < 0 ? history.length : laterIndex, 0, { ...entry, at });
}

export const networkError = () => new AxiosError("Network Error", "ERR_NETWORK");
export const rejection = (status: number, errorCode: string) =>
  new AxiosError("x", "ERR_BAD_REQUEST", undefined, undefined, { status, data: { success: false, errorCode, message: errorCode } } as AxiosResponse);

/** 测试自己往前拨。 */
export function createClock(start = Date.parse("2027-01-01T04:00:00Z")) {
  const clock = { now: start, advance: (ms: number) => { clock.now += ms; } };
  return clock;
}

export function createTestServer(clock: ReturnType<typeof createClock>, products: readonly CountProduct[], expected: ExpectedProduct[] = []) {
  const slots = new Map<string, { productCode: string; setCodeId: string; history: Recorded[] }>();
  const unclaimed: (Unclaimed & { entryId: string; photoKey?: string })[] = [];
  const server = {
    status: "in-progress" as CountDetail["count"]["status"],
    /** 每次请求先看这里：抛错就是没连上或者服务器不收 */
    before: (_path: string): void => undefined,
    /** 处理完、答复之前：抛错就是记下了但手机没收到 */
    after: (_path: string): void => undefined,
    /** 请求走到服务器、等到轮到自己要多久（毫秒） */
    latency: 0,
    /** 一份请求一个，在途时把它攥住就能插进别的操作 */
    hold: null as Promise<void> | null,
    requests: [] as { path: string; entries?: EntryInput[] }[],
    batches: () => server.requests.flatMap((request) => request.entries ? [request.entries] : []),
    lines,
    unclaimed,
    photos: [] as number[],
  };

  function lines(): CountLine[] {
    return [...slots.values()].flatMap(({ productCode, setCodeId, history }) => {
      let [shelf, box, isRemoved] = [0, undefined as number | undefined, false];
      // 稳定排序：同一时刻的按到达先后。
      for (const entry of [...history].sort((left, right) => left.at - right.at)) {
        if (entry.mode === "remove") [shelf, box, isRemoved] = [0, undefined, true];
        else [shelf, box, isRemoved] = [entry.mode === "add" ? shelf + entry.quantity : entry.quantity, entry.boxQuantity ?? box, false];
      }
      const product = products.find((item) => item.productCode === productCode);
      const stored = product?.children.length ? product.children.find((child) => child.setCodeId === setCodeId)?.storedQuantity : product?.storedQuantity;
      return isRemoved ? [] : [countLineOf(productCode, shelf, { setCodeId, boxQuantity: box ?? stored ?? 0 })];
    });
  }

  const count = () => countOf({ status: server.status, lineCount: lines().length });

  function save(entry: EntryInput, processedAt: number): EntryResult {
    const product = entry.productCode ? products.find((item) => item.productCode === entry.productCode) : undefined;
    const found = product ? { status: "found" as const, product, setCodeId: entry.setCodeId } : lookupKnownCode(products, entry.code ?? "");
    const base = { entryId: entry.entryId, candidates: [] };
    if (!found) return { ...base, status: "not-found" };
    if (found.status !== "found") return { ...base, status: found.status, product: found.product, candidates: found.candidates };
    const slot = { productCode: found.product!.productCode, setCodeId: found.setCodeId ?? "" };
    const key = slotKey(slot);
    const history = slots.get(key)?.history ?? [];
    const line = () => lines().find((item) => slotKey(item) === key);
    if (history.some((item) => item.entryId === entry.entryId)) return { ...base, status: "duplicate", line: line() };
    if (server.status !== "in-progress") return { ...base, status: "closed", message: "这张盘点单已经提交" };
    const { entryId, draftId, sequence, mode, quantity, boxQuantity, secondsAgo } = entry;
    const recorded = { entryId, draftId, sequence, mode, quantity, boxQuantity, at: processedAt - secondsAgo * 1000 };
    slots.set(key, { ...slot, history: addTo(history, recorded) });
    return { ...base, status: "saved", line: line() };
  }

  async function handle<T>(path: string, run: () => T, entries?: EntryInput[]): Promise<T> {
    server.requests.push({ path, entries });
    await server.hold;
    server.before(path);
    clock.advance(server.latency);
    const result = run();
    server.after(path);
    // 和真的一样过一遍 JSON，值是 undefined 的字段会没掉。
    return JSON.parse(JSON.stringify(result)) as T;
  }

  const api: SessionDeps["api"] = {
    fetchCount: () => handle("detail", () => ({ count: count(), lines: lines(), expected, unclaimed })),
    lookupCode: (_countGuid, code) => handle(`lookup ${code}`, () => {
      const found = lookupKnownCode(products, code) ?? { status: "not-found", isCaseCode: false, candidates: [] };
      // 认出是哪个商品，才带上它在这张单里录过的行；让人选的、认不出的是空的。
      return { ...found, lines: lines().filter((line) => line.productCode === found.product?.productCode) };
    }),
    saveEntries: (_countGuid, entries) => {
      const sent = JSON.parse(JSON.stringify(entries)) as EntryInput[];
      return handle("entries", () => {
        const results = sent.map((entry) => save(entry, clock.now));
        return { count: count(), results };
      }, sent);
    },
    uploadPhoto: (storeCode, image) => handle(`photo ${storeCode}`, () => {
      server.photos.push(image.byteLength);
      return { photoKey: `key-${server.photos.length}` };
    }),
    saveUnclaimed: (countGuid, input) => handle("unclaimed", () => {
      const existing = unclaimed.find((item) => item.entryId === input.entryId);
      if (existing) return existing;
      if (server.status === "voided") throw rejection(409, "COUNT_NOT_OPEN");
      const saved = { ...input, unclaimedGuid: `u${unclaimed.length + 1}`, countGuid, status: "pending" as const, createdAt: "2027-01-01T14:00:00" };
      unclaimed.push(saved);
      return saved;
    }),
  };
  return { server, api };
}
