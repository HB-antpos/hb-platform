// 一个用户在这台手机上的盘点：录入先存手机，在后台传；断网攒着，连上了补传。
// 页面只管录和看，什么时候传、传没传上、要不要再试都在这里。不依赖 React Native，存储、接口、时钟由外面给，方便测。
import { createSerialRunner } from "@/modules/attendance/location-sample-queue";
import { inventoryErrorCode } from "../errors";
import { lookupKnownCode } from "./codes";
import {
  appendEntry,
  applyResults,
  applyUnclaimed,
  canSend,
  EMPTY_DRAFT,
  knownProducts,
  learnProducts,
  leftCount,
  mergeChoices,
  nextBatch,
  refusedUnclaimed,
  settleAttempt,
  toEntryInput,
  waitingUnclaimed,
  type CountDraft,
  type CountSheet,
  type CountSlot,
  type PendingEntry,
  type PendingUnclaimed,
} from "./draft";
import { createDraftStore, type KeyValueStorage, type LocalCount } from "./draft-store";
import { failureOf, isRetryable, type SyncFailure } from "./failures";
import type {
  CountDetail,
  CountLookup,
  EntriesResult,
  EntryInput,
  MissingDecision,
  Unclaimed,
  UnclaimedInput,
} from "./types";

/** 认码最多等这么久，再久就先按原始条码记下：人站在货架前等不了 30 秒。 */
const LOOKUP_TIMEOUT_MS = 8_000;
/** 刚才就没连上的，只稍微等一下，看恢复了没有。 */
const OFFLINE_LOOKUP_TIMEOUT_MS = 2_500;
/** 手机自己也认得的，等得更短。 */
const KNOWN_LOOKUP_TIMEOUT_MS = 1_500;
/** 我们自己等不下去的 */
const TIMED_OUT = "ETIMEDOUT";

/** 照片传到第几次还存不上，就不带照片记：不能为一张照片把整张单卡在手机上交不了。 */
const MAX_PHOTO_TRIES = 3;

export interface CountState {
  local: LocalCount;
  sheet: CountSheet | null;
  draft: CountDraft;
  isSending: boolean;
  /** 最近一次没成的原因；成了就清掉 */
  failure: SyncFailure | null;
}

export interface SessionState {
  /** 手机上存的读出来了没有 */
  isLoaded: boolean;
  counts: Readonly<Record<string, CountState>>;
}

/** 刚按下「确定」的一条；编号和时刻在存的时候加。 */
export type NewEntry = Pick<PendingEntry, "mode" | "quantity" | "boxQuantity" | "code" | "slot">;
export type NewUnclaimed = Pick<PendingUnclaimed, "code" | "quantity" | "photoFile">;

export interface SessionDeps {
  /** 登录用户，存的东西按它分开 */
  owner: string;
  storage: KeyValueStorage;
  api: {
    fetchCount: (countGuid: string) => Promise<CountDetail>;
    lookupCode: (countGuid: string, code: string, signal: AbortSignal) => Promise<CountLookup>;
    saveEntries: (countGuid: string, entries: EntryInput[]) => Promise<EntriesResult>;
    uploadPhoto: (storeCode: string, image: ArrayBuffer) => Promise<{ photoKey: string }>;
    saveUnclaimed: (countGuid: string, input: UnclaimedInput) => Promise<Unclaimed>;
  };
  photos: { read: (file: string) => Promise<ArrayBuffer>; remove: (file: string) => void };
  now: () => number;
  newId: () => string;
  /** 过一会儿再做一件事 */
  later: (task: () => void) => void;
  /** 现在登录的还是不是这个用户。换了账号就不能再传，不然会记在别人名下。 */
  isCurrent: () => boolean;
}

/** 已经提交或作废，不能再录了。 */
export function isClosed({ sheet }: Pick<CountState, "sheet">): boolean {
  return sheet !== null && sheet.count.status !== "in-progress";
}

/** 会自己接着传的：有能传的，也没有停下来等人（没权限、单子没了的要人点「再试一次」，或者回到页面）。 */
function canResend({ draft, failure }: CountState): boolean {
  return canSend(draft) && (failure === null || isRetryable(failure));
}

/** 已经提交或作废、手机上也没有剩下的：不用再存着。 */
export function isFinished(count: Pick<CountState, "sheet" | "draft">): boolean {
  return isClosed(count) && leftCount(count.draft) === 0;
}

export type StocktakeSession = ReturnType<typeof createStocktakeSession>;

export function createStocktakeSession(deps: SessionDeps) {
  const store = createDraftStore(deps.owner, deps.storage);
  // 手机上的读改写排成一队：录入和补传的结果会同时改同一张单。只包存取，绝不跨着网络等。
  const disk = createSerialRunner();
  // 网络也只有一条道：录入不会有两份同时在传；取整张单也不和录入交错，不然同一条会在界面上算两遍。
  const network = createSerialRunner();
  const listeners = new Set<() => void>();
  /** 正在清掉的单 */
  const forgetting = new Set<string>();
  let state: SessionState = { isLoaded: false, counts: {} };

  function setCounts(counts: SessionState["counts"]) {
    state = { isLoaded: true, counts };
    listeners.forEach((listener) => listener());
  }

  function patch(countGuid: string, changes: Partial<CountState>) {
    const current = state.counts[countGuid];
    if (current) setCounts({ ...state.counts, [countGuid]: { ...current, ...changes } });
  }

  async function load(local: LocalCount): Promise<CountState> {
    const [sheet, draft] = [await store.loadSheet(local.countGuid), await store.loadDraft(local.countGuid)];
    return { local, sheet, draft, isSending: false, failure: null };
  }

  const ready = disk(async () => {
    const counts: Record<string, CountState> = {};
    for (const local of await store.loadIndex()) counts[local.countGuid] = await load(local);
    setCounts(counts);
  });

  const saveIndex = (counts: SessionState["counts"]) =>
    store.saveIndex(Object.values(counts).filter((count) => !isFinished(count)).map((count) => count.local));

  /**
   * 改一张单：先落盘再更新界面，App 随时被杀也不丢。
   * 底稿先写、草稿后写：停在中间最多是重传一遍，服务器认得同一个编号；反过来就会丢。
   */
  function edit(
    countGuid: string,
    change: (current: CountState) => Partial<Pick<CountState, "sheet" | "draft">> | null,
  ): Promise<void> {
    return disk(async () => {
      const current = state.counts[countGuid];
      const next = current ? change(current) : null;
      if (!next) return;
      if (isFinished({ ...current, ...next })) {
        await store.clear(countGuid);
        await saveIndex({ ...state.counts, [countGuid]: { ...current, ...next } });
      } else {
        if (next.sheet) await store.saveSheet(countGuid, next.sheet);
        if (next.draft) await store.saveDraft(countGuid, next.draft);
      }
      patch(countGuid, next);
    });
  }

  /** 开始（或接着）盘一张单，或者取到了最新的整张单：存到手机上，之后断网也能接着盘。 */
  function start(detail: CountDetail): Promise<void> {
    const { countGuid, storeCode, areaName, startedAt } = detail.count;
    return disk(async () => {
      const local: LocalCount = { countGuid, storeCode, areaName, startedAt };
      // 手机上可能还有这张单没传完的录入，只是索引坏了没列出来。
      const current = state.counts[countGuid] ?? (await load(local));
      const sheet: CountSheet = { ...detail, products: current.sheet?.products ?? [] };
      const counts = { ...state.counts, [countGuid]: { ...current, local, sheet, failure: null } };
      await saveIndex(counts);
      if (isFinished(counts[countGuid])) await store.clear(countGuid);
      else await store.saveSheet(countGuid, sheet);
      setCounts(counts);
    });
  }

  // ---- 补传 ----

  async function sendEntries(countGuid: string): Promise<void> {
    for (;;) {
      const batch = nextBatch(state.counts[countGuid]?.draft ?? EMPTY_DRAFT);
      if (batch.length === 0 || !deps.isCurrent()) return;
      const sentAt = deps.now();
      const { count, results } = await deps.api.saveEntries(countGuid, batch.map((entry) => toEntryInput(entry, sentAt)));
      const endedAt = deps.now();
      await edit(countGuid, ({ sheet, draft }) => applyResults(sheet, settleAttempt(draft, results, sentAt, endedAt), count, results));
      const answered = new Set(results.map((result) => result.entryId));
      // 一条都没答复，再传还是一样：停下来，不然会一直空转。
      if (!batch.some((entry) => answered.has(entry.entryId))) throw new Error();
    }
  }

  const removePhotos = (items: readonly PendingUnclaimed[]) =>
    items.forEach((item) => item.photoFile && deps.photos.remove(item.photoFile));

  const editUnclaimed = (countGuid: string, entryId: string, changes: Partial<PendingUnclaimed>) =>
    edit(countGuid, ({ draft }) => ({
      draft: { ...draft, unclaimed: draft.unclaimed.map((item) => (item.entryId === entryId ? { ...item, ...changes } : item)) },
    }));

  /**
   * 照片传上去，返回它的编号。照片本身有问题（打不开、格式不对）的返回空，不拦着记录：码和数量更要紧。
   * 服务器那边没存上的，照片是好的：过一会儿再传，几次都不行才不带照片。
   */
  async function sendPhoto(
    { countGuid, storeCode }: LocalCount,
    { entryId, photoTries = 0 }: PendingUnclaimed,
    file: string,
  ): Promise<string | undefined> {
    try {
      const { photoKey } = await deps.api.uploadPhoto(storeCode, await deps.photos.read(file));
      await editUnclaimed(countGuid, entryId, { photoKey });
      return photoKey;
    } catch (error) {
      const errorCode = inventoryErrorCode(error);
      if (errorCode === "PHOTO_STORAGE_FAILED" && photoTries + 1 < MAX_PHOTO_TRIES) {
        await editUnclaimed(countGuid, entryId, { photoTries: photoTries + 1 });
        throw error;
      }
      if (errorCode?.startsWith("PHOTO_") || failureOf(error).kind === "other") return undefined;
      throw error;
    }
  }

  async function sendUnclaimed(local: LocalCount): Promise<void> {
    const { countGuid } = local;
    for (const item of waitingUnclaimed(state.counts[countGuid]?.draft ?? EMPTY_DRAFT)) {
      if (!deps.isCurrent()) return;
      const { entryId, code, quantity, photoFile } = item;
      const photoKey = item.photoKey ?? (photoFile && (await sendPhoto(local, item, photoFile)));
      // 传照片的工夫可能已经换了账号。
      if (!deps.isCurrent()) return;
      try {
        const saved = await deps.api.saveUnclaimed(countGuid, { entryId, code, quantity, photoKey });
        await edit(countGuid, ({ sheet, draft }) => applyUnclaimed(sheet, draft, entryId, saved));
        removePhotos([item]);
      } catch (error) {
        const errorCode = inventoryErrorCode(error);
        if (errorCode !== "COUNT_NOT_OPEN" && errorCode !== "INVALID_REQUEST") throw error;
        await editUnclaimed(countGuid, entryId, { isRefused: true });
        // 单子作废了。取一次最新的，页面才知道不用再录。
        if (errorCode === "COUNT_NOT_OPEN") await start(await deps.api.fetchCount(countGuid));
      }
    }
  }

  async function sendAll(): Promise<void> {
    for (const countGuid of Object.keys(state.counts)) {
      const current = state.counts[countGuid];
      if (!current || forgetting.has(countGuid) || !canResend(current)) continue;
      patch(countGuid, { isSending: true });
      try {
        await sendEntries(countGuid);
        await sendUnclaimed(current.local);
        patch(countGuid, { isSending: false, failure: null });
      } catch (error) {
        const failure = failureOf(error);
        patch(countGuid, { isSending: false, failure });
        if (failure.kind === "offline") return;
      }
    }
  }

  let running: Promise<void> | null = null;
  let requested = false;
  let isResendPlanned = false;

  /** 没传完的过一会儿自己再传，不靠哪个页面开着：断网录完就走开、去弄别的事，连上了也要传上去。 */
  function resendLater() {
    if (isResendPlanned || !deps.isCurrent() || !Object.values(state.counts).some(canResend)) return;
    isResendPlanned = true;
    deps.later(() => {
      isResendPlanned = false;
      void sync();
    });
  }

  /** 把这个用户攒着的都传掉。同一时间只有一个在传；传的时候又录的，这一轮完了接着传。 */
  function sync(): Promise<void> {
    requested = true;
    running ??= network(async () => {
      try {
        await ready;
        while (requested) {
          requested = false;
          await sendAll();
        }
      } finally {
        // 和上面最后一次判断在同一拍里清掉，中间录的不会漏。
        running = null;
        resendLater();
      }
    });
    return running;
  }

  /** 人点了「再试一次」，或者回到页面、回到前台：停下来的也重新试。 */
  function retry(): Promise<void> {
    for (const [countGuid, count] of Object.entries(state.counts)) {
      if (count.failure && !isRetryable(count.failure)) patch(countGuid, { failure: null });
    }
    return sync();
  }

  /** 取最新的整张单。先把攒着的传掉；没传成的服务器可能已经记下了，这时取回来会多算一遍，就先不取。 */
  async function refresh(countGuid: string): Promise<SyncFailure | null> {
    await sync();
    return network(async () => {
      const current = state.counts[countGuid];
      if (!deps.isCurrent() || (current?.sheet && nextBatch(current.draft).length > 0)) return current?.failure ?? null;
      try {
        await start(await deps.api.fetchCount(countGuid));
        return null;
      } catch (error) {
        const failure = failureOf(error);
        // 单子没了，手机上也没有剩下的：没什么可留的。
        if (failure.kind === "gone" && current && leftCount(current.draft) === 0) await forget(countGuid);
        else patch(countGuid, { failure });
        return failure;
      }
    });
  }

  /** 正在盘的页面开着时每隔一会儿叫一次。没有要传的也看一眼：断过网的恢复了没有；行数对不上就是别人也在盘这张，取最新的。 */
  function tick(countGuid?: string): Promise<unknown> {
    const current = countGuid ? state.counts[countGuid] : undefined;
    if (!countGuid || !current || canSend(current.draft)) return sync();
    const isStale = current.sheet !== null && current.sheet.count.lineCount !== current.sheet.lines.length;
    return isStale || (current.failure && isRetryable(current.failure)) ? refresh(countGuid) : sync();
  }

  // ---- 录入 ----

  async function record(countGuid: string, entry: NewEntry): Promise<void> {
    const pending: PendingEntry = { ...entry, entryId: deps.newId(), enteredAt: deps.now() };
    await edit(countGuid, ({ draft }) => ({ draft: appendEntry(draft, pending) }));
    void sync();
  }

  /** 服务器没认出来的，人选定了是哪一格：同一个编号、原来的录入时刻，再传一次。 */
  async function resolve(countGuid: string, entryId: string, slot: CountSlot): Promise<void> {
    await edit(countGuid, ({ draft }) => ({
      draft: {
        ...draft,
        entries: draft.entries.map((entry) => (entry.entryId === entryId ? { ...entry, slot, code: undefined, problem: undefined } : entry)),
      },
    }));
    void sync();
  }

  /** 只能删服务器明确没记下的；还没得到答复的可能已经记下了，要删只能再录一条 remove。 */
  async function discard(countGuid: string, entryId: string): Promise<void> {
    await edit(countGuid, ({ draft }) => {
      const gone = refusedUnclaimed(draft).filter((item) => item.entryId === entryId);
      removePhotos(gone);
      return {
        draft: {
          ...draft,
          entries: draft.entries.filter((entry) => entry.entryId !== entryId || !entry.problem),
          unclaimed: draft.unclaimed.filter((item) => !gone.includes(item)),
        },
      };
    });
    // 可能有后录的在等它。
    void sync();
  }

  /** 不认识的码记成待认领。entryId：由队列里没认出来的那一条转过来的。 */
  async function addUnclaimed(countGuid: string, unclaimed: NewUnclaimed, entryId?: string): Promise<void> {
    const pending: PendingUnclaimed = { ...unclaimed, entryId: entryId ?? deps.newId(), enteredAt: deps.now() };
    await edit(countGuid, ({ draft }) => ({
      draft: {
        ...draft,
        entries: draft.entries.filter((entry) => entry.entryId !== entryId),
        unclaimed: [...draft.unclaimed, pending],
      },
    }));
    void sync();
  }

  function choose(countGuid: string, changes: readonly MissingDecision[]): Promise<void> {
    return edit(countGuid, ({ draft }) => ({ draft: { ...draft, choices: mergeChoices(draft.choices, changes) } }));
  }

  /** 手机上这张单的东西全清掉：提交好了，或者人看过没记进去的、点了「知道了」。 */
  function forget(countGuid: string): Promise<void> {
    // 存取要排队，这中间页面一换又会来补传：人刚说不要的，不能再传上去。
    forgetting.add(countGuid);
    return disk(async () => {
      const { [countGuid]: gone, ...rest } = state.counts;
      if (!gone) return;
      await store.clear(countGuid);
      await saveIndex(rest);
      removePhotos(gone.draft.unclaimed);
      setCounts(rest);
    }).finally(() => forgetting.delete(countGuid));
  }

  // ---- 认码 ----

  /** 到点就不等了，按没连上算。不能只靠掐断请求：它前面可能还在换登录凭证，那一段掐不断。 */
  async function ask(countGuid: string, code: string, timeoutMs: number): Promise<CountLookup> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error(), { code: TIMED_OUT }));
        controller.abort();
      }, timeoutMs);
    });
    try {
      return await Promise.race([deps.api.lookupCode(countGuid, code, controller.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 认一个码。联网时以服务器的为准：好几个商品可能共用一个条码，手机上只有其中认过的那几个，自己认会记到别的商品上。
   * 断网、或者等不到答复，用手机上有的认；手机也认不出的返回 null，由页面先按原始条码记下数量。没权限这类照样抛出去。
   */
  async function lookup(countGuid: string, code: string): Promise<CountLookup | null> {
    const before = state.counts[countGuid];
    const known = lookupKnownCode(knownProducts(before?.sheet ?? null), code);
    const isOffline = before?.failure?.kind === "offline";
    if (known && isOffline) return known;
    try {
      const found = await ask(countGuid, code, known ? KNOWN_LOOKUP_TIMEOUT_MS : isOffline ? OFFLINE_LOOKUP_TIMEOUT_MS : LOOKUP_TIMEOUT_MS);
      // 存不存得下都不耽误这一次。
      void edit(countGuid, ({ sheet, draft }) => {
        if (!sheet) return null;
        // 列出来让人选的不带录过的行，这时候换会把录过的抹掉。问的工夫里又有录入得到答复的，它带回来的行可能是旧的，也不换。
        const lines = found.product && sheet.lines === before?.sheet?.lines ? found.lines : undefined;
        const products = found.product ? [found.product] : found.candidates;
        return products.length > 0 ? { sheet: learnProducts(sheet, draft, products, lines) } : null;
      }).catch(() => undefined);
      if (before?.failure) {
        patch(countGuid, { failure: null });
        void sync();
      }
      return found;
    } catch (error) {
      const failure = failureOf(error);
      if (!isRetryable(failure)) throw error;
      // 手机认得、只是没等到的，不说成断网，不然那条提示会来回闪。
      if (!known || (error as { code?: unknown }).code !== TIMED_OUT) patch(countGuid, { failure });
      return known;
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    refresh,
    retry,
    tick,
    lookup,
    record,
    resolve,
    discard,
    addUnclaimed,
    choose,
    forget,
  };
}
