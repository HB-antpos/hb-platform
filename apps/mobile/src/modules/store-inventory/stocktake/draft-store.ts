// 没盘完的单怎么存在手机上：按「登录用户 + 盘点单」各存两份（底稿、草稿），另有一个索引列出这个用户有哪几张。
// 键里带着用户，换账号登录看不到、也传不了别人的。坏掉的内容当没有，不能让页面打不开。
import { EMPTY_DRAFT, type CountDraft, type CountSheet, type PendingEntry, type PendingUnclaimed } from "./draft";
import type { EntryOrder } from "./types";

/** 索引里的一张单：底稿读不出来时，靠这几项也能认得出是哪家店、哪个区域的。 */
export interface LocalCount {
  countGuid: string;
  storeCode: string;
  /** 没有 = 单品盘点 */
  areaName?: string;
  startedAt: string;
}

export interface KeyValueStorage {
  getString(key: string): Promise<string | null>;
  setString(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const PREFIX = "store-stocktake:v1";

export function createDraftStore(owner: string, storage: KeyValueStorage) {
  const indexKey = `${PREFIX}:${owner}:index`;
  const sheetKey = (countGuid: string) => `${PREFIX}:${owner}:${countGuid}:sheet`;
  const draftKey = (countGuid: string) => `${PREFIX}:${owner}:${countGuid}:draft`;

  async function read(key: string): Promise<unknown> {
    try {
      const text = await storage.getString(key);
      return text ? JSON.parse(text) : null;
    } catch (error) {
      console.warn("[store-stocktake] 手机上存的盘点内容读不出来，当作没有", key, error);
      return null;
    }
  }
  const write = (key: string, value: unknown) => storage.setString(key, JSON.stringify(value));

  return {
    loadIndex: async () => parseIndex(await read(indexKey)),
    saveIndex: (counts: readonly LocalCount[]) => write(indexKey, counts),
    loadSheet: async (countGuid: string) => parseSheet(await read(sheetKey(countGuid))),
    saveSheet: (countGuid: string, sheet: CountSheet) => write(sheetKey(countGuid), sheet),
    loadDraft: async (countGuid: string) => parseDraft(await read(draftKey(countGuid))),
    saveDraft: (countGuid: string, draft: CountDraft) => write(draftKey(countGuid), draft),
    async clear(countGuid: string) {
      await storage.removeItem(sheetKey(countGuid));
      await storage.removeItem(draftKey(countGuid));
    },
  };
}

// ---- 读出来先认一遍 ----

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = <T>(value: unknown, isItem: (item: unknown) => item is T): T[] => (Array.isArray(value) ? value.filter(isItem) : []);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function isLocalCount(value: unknown): value is LocalCount {
  return isRecord(value) && isText(value.countGuid) && isText(value.storeCode) && isText(value.startedAt);
}

/** 缺了编号、时间、数量，或者说不出是哪个商品的，传上去也没用。 */
function isPendingEntry(value: unknown): value is PendingEntry {
  return isRecord(value)
    && isText(value.entryId)
    && isNumber(value.enteredAt)
    && isNumber(value.quantity)
    && (value.mode === "add" || value.mode === "set" || value.mode === "remove")
    && (isText(value.code) || (isRecord(value.slot) && isText(value.slot.productCode) && typeof value.slot.setCodeId === "string"));
}

function isPendingUnclaimed(value: unknown): value is PendingUnclaimed {
  return isRecord(value) && isText(value.entryId) && isNumber(value.enteredAt) && isText(value.code);
}

function isChoice(value: unknown): value is CountDraft["choices"][number] {
  return isRecord(value)
    && isText(value.productCode)
    && typeof value.setCodeId === "string"
    && (value.action === "zero" || value.action === "keep");
}

function isOrder(value: unknown): value is EntryOrder {
  return isRecord(value) && isText(value.draftId) && isNumber(value.sequence);
}

function parseIndex(value: unknown): LocalCount[] {
  return listOf(value, isLocalCount);
}

function parseDraft(value: unknown): CountDraft {
  if (!isRecord(value)) return EMPTY_DRAFT;
  return {
    entries: listOf(value.entries, isPendingEntry),
    lastOrder: isOrder(value.lastOrder) ? value.lastOrder : undefined,
    unclaimed: listOf(value.unclaimed, isPendingUnclaimed),
    choices: listOf(value.choices, isChoice),
  };
}

/** 底稿少一点没关系，联网时会重新取；形状不对就整份不要。 */
function parseSheet(value: unknown): CountSheet | null {
  if (!isRecord(value) || !isRecord(value.count) || !isText(value.count.countGuid)) return null;
  const lists = [value.lines, value.expected, value.unclaimed, value.products];
  return lists.every(Array.isArray) ? (value as unknown as CountSheet) : null;
}
