// 聊天文字加密存在手机上，最长 6 个月。这里只有存取的规则，不碰原生组件，方便单测；接到手机上在 local-history-runtime.ts。
//
// 服务器上的才是准的，手机上的只是副本：丢了、坏了就删掉重新下载，绝不影响聊天。
// 每 50 条一段，整段加密后存一行，库里看得到的只有会话编号、段号、条数和时间。
// 打卡卡片只存这个账号开始在这台手机上存以后的：换账号登录，之前的卡片不再同步到手机上，要看时向服务器要。
// 图片、语音和文件只存「这里有一张图」，文件本身不存；译文、没发出去的消息、总部看的自己不在的群都不存。
import type { SqliteConnectionPort } from "@/shared/db/types";
import { applyRecall, firstSeqOf, hasContentOf, MESSAGE_PAGE_SIZE, mergeItems, type RoomMessages } from "./messages";
import type { ChatMessage, MessageChanges, MessagePage, RecalledMessage } from "./types";

export const HISTORY_MONTHS = 6;
const SEGMENT_SIZE = 50;
/** 消息的格式变了就加一：旧的整个删掉重新下载，不写转换。2：认得文件消息；以前的版本把它存成了「看不了」。 */
const FORMAT_VERSION = 2;
/** 读手机上的最多等这么久，等不到就当没有，直接问服务器。 */
const READ_TIMEOUT_MS = 500;

/** 往前看的范围。以前的打卡卡片不显示，一页要多看几条才凑得够；不能超过服务端一页的上限，核对时才能一次取全。 */
const READ_SPAN = 100;

/** 跳过的只占个位置：序号要连着，不然会当成缺了一条，一直去补。 */
type StoredMessage = ChatMessage & { skipped?: true };
const skip = (message: ChatMessage): StoredMessage => ({ ...message, sender: null, body: null, payload: null, replyTo: null, mentions: [], skipped: true });

/** 清掉已经撤回的原文，包括别人引用里的；没有要清的原样返回。 */
function clearRecalled(items: ChatMessage[], recalled: readonly RecalledMessage[]): ChatMessage[] {
  const room: RoomMessages = { items, hasOlder: false };
  return recalled.reduce((current, event) => (hasContentOf(current, event.seq) ? applyRecall(current, event) : current), room).items;
}

const segmentOf = (seq: number) => Math.floor((seq - 1) / SEGMENT_SIZE);
const segmentStart = (segment: number) => segment * SEGMENT_SIZE + 1;

/** context 会一起参与加密：哪个会话的第几段对不上就解不开。 */
export interface HistoryCipher {
  seal(text: string, context: string): Promise<Uint8Array>;
  open(sealed: Uint8Array, context: string): Promise<string>;
}

// visible_after：只看得到这个序号之后的。stored_from：慢慢补的时候补到这一条为止，再早的不用要了。
const SCHEMA = `
CREATE TABLE IF NOT EXISTS history_state (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS history_room (
  conversation_id TEXT PRIMARY KEY,
  visible_after INTEGER NOT NULL DEFAULT 0,
  stored_from INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS history_segment (
  conversation_id TEXT NOT NULL,
  segment INTEGER NOT NULL,
  message_count INTEGER NOT NULL,
  oldest_at INTEGER NOT NULL,
  newest_at INTEGER NOT NULL,
  sealed BLOB NOT NULL,
  PRIMARY KEY (conversation_id, segment)
);`;

interface SegmentRow {
  segment: number;
  message_count: number;
  oldest_at: number;
  sealed: Uint8Array;
}

interface RoomRow {
  visible_after: number;
  stored_from: number;
}

/** 一个账号的库。所有操作排队执行：一段要先读出来、合并、再写回去，不能交错。 */
export class LocalHistoryStore {
  private tail: Promise<unknown> = Promise.resolve();
  private cursor: string | null = null;
  /** 这次运行知道的撤回。撤回先到、撤回之前发出去的请求后到时，存之前再清一遍。 */
  private readonly recalled = new Map<string, Map<number, RecalledMessage>>();
  /** 这个账号从什么时候开始在这台手机上存（服务器的时间）。 */
  private startedAt = Infinity;

  private constructor(
    private readonly db: SqliteConnectionPort,
    private readonly cipher: HistoryCipher,
    private readonly now: () => Date,
  ) {}

  /** 格式不对（别的版本留下的）会抛错，由调用方删掉重建。 */
  static async open(db: SqliteConnectionPort, cipher: HistoryCipher, now: () => Date = () => new Date()): Promise<LocalHistoryStore> {
    const store = new LocalHistoryStore(db, cipher, now);
    const version = (await db.getFirst<{ user_version: number }>("PRAGMA user_version"))?.user_version ?? 0;
    if (version !== 0 && version !== FORMAT_VERSION) throw new Error("HISTORY_FORMAT");
    if (version === 0) await db.exec(`${SCHEMA} PRAGMA user_version = ${FORMAT_VERSION};`);
    const valueOf = async (name: string) =>
      (await db.getFirst<{ value: string }>("SELECT value FROM history_state WHERE name = ?", [name]))?.value ?? null;
    store.cursor = await valueOf("cursor");
    store.startedAt = Date.parse((await valueOf("started_at")) ?? "") || Infinity;
    return store;
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => undefined);
    return result;
  }

  close = () => this.run(() => this.db.close());

  /** 上次问撤回问到什么时候；从没问过为空。 */
  getCursor = () => this.cursor;

  // ---- 读

  /** 最新一页。没有存过为空。 */
  latest(conversationId: string): Promise<RoomMessages | null> {
    return this.run(async () => {
      const last = await this.db.getFirst<{ segment: number }>(
        "SELECT MAX(segment) AS segment FROM history_segment WHERE conversation_id = ? HAVING MAX(segment) IS NOT NULL",
        [conversationId],
      );
      return last ? this.readTail(conversationId, last.segment, Infinity) : null;
    });
  }

  /** beforeSeq 前面紧挨着的最多 50 条。手机上接不上时为空，由调用方问服务器。 */
  older(conversationId: string, beforeSeq: number): Promise<MessagePage | null> {
    return this.run(async () => {
      if (beforeSeq <= 1) return null;
      const page = await this.readTail(conversationId, segmentOf(beforeSeq - 1), beforeSeq - 1, true);
      return page && { items: page.items, hasMore: page.hasOlder };
    });
  }

  /** 从 segment 这一段往前，取到 maxSeq 为止、没有断开的最后 50 条。mustTouch：最后一条必须正好是 maxSeq。 */
  private async readTail(conversationId: string, segment: number, maxSeq: number, mustTouch = false): Promise<RoomMessages | null> {
    const found: StoredMessage[] = [];
    for (let index = segment - READ_SPAN / SEGMENT_SIZE; index <= segment; index += 1) {
      found.push(...(await this.readSegment(conversationId, index)).filter((message) => message.seq <= maxSeq));
    }
    if (mustTouch && found[found.length - 1]?.seq !== maxSeq) return null;
    let start = found.length - 1;
    while (start > 0 && found[start - 1].seq === found[start].seq - 1) start -= 1;
    const items = found
      .slice(Math.max(start, found.length - READ_SPAN, 0))
      .filter((message) => !message.skipped)
      .slice(-MESSAGE_PAGE_SIZE);
    if (!items.length) return null;
    return { items, hasOlder: items[0].seq > (await this.roomOf(conversationId)).visible_after + 1 };
  }

  private async roomOf(conversationId: string): Promise<RoomRow> {
    const row = await this.db.getFirst<RoomRow>("SELECT visible_after, stored_from FROM history_room WHERE conversation_id = ?", [conversationId]);
    return row ?? { visible_after: 0, stored_from: 1 };
  }

  private async readSegment(conversationId: string, segment: number): Promise<StoredMessage[]> {
    const row = await this.db.getFirst<SegmentRow>("SELECT sealed FROM history_segment WHERE conversation_id = ? AND segment = ?", [
      conversationId,
      segment,
    ]);
    return row ? (JSON.parse(await this.cipher.open(row.sealed, `${conversationId}:${segment}`)) as StoredMessage[]) : [];
  }

  // ---- 写

  /** visibleFrom：服务器说比这一条更早的已经看不到了。 */
  save(conversationId: string, messages: readonly ChatMessage[], visibleFrom?: number): Promise<void> {
    return this.run(async () => {
      if (visibleFrom !== undefined) await this.setVisibleAfter(conversationId, visibleFrom - 1);
      await this.addMessages(conversationId, messages);
    });
  }

  /** 从没问过撤回之前不存：那时存下的，之后撤回了也没法知道。 */
  private async addMessages(conversationId: string, messages: readonly ChatMessage[]): Promise<void> {
    if (this.cursor === null || !messages.length) return;
    const { visible_after: visibleAfter } = await this.roomOf(conversationId);
    const cutoff = this.cutoff();
    const bySegment = new Map<number, ChatMessage[]>();
    for (const message of messages) {
      if (message.seq <= visibleAfter || Date.parse(message.createdAt) < cutoff) continue;
      const segment = segmentOf(message.seq);
      bySegment.set(segment, [...(bySegment.get(segment) ?? []), this.isOldPunch(message) ? skip(message) : message]);
    }
    const recalled = [...(this.recalled.get(conversationId)?.values() ?? [])];
    for (const [segment, incoming] of bySegment) {
      const items = mergeItems(await this.readSegment(conversationId, segment), incoming);
      await this.writeSegment(conversationId, segment, clearRecalled(items, recalled));
    }
  }

  private isOldPunch = (message: ChatMessage) => message.kind === "punch" && Date.parse(message.createdAt) < this.startedAt;

  private async writeSegment(conversationId: string, segment: number, messages: readonly ChatMessage[]): Promise<void> {
    if (!messages.length) {
      await this.db.run("DELETE FROM history_segment WHERE conversation_id = ? AND segment = ?", [conversationId, segment]);
      return;
    }
    const times = messages.map((message) => Date.parse(message.createdAt));
    const sealed = await this.cipher.seal(JSON.stringify(messages), `${conversationId}:${segment}`);
    await this.db.run(
      `INSERT OR REPLACE INTO history_segment (conversation_id, segment, message_count, oldest_at, newest_at, sealed)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [conversationId, segment, messages.length, Math.min(...times), Math.max(...times), sealed],
    );
  }

  private async setRoom(conversationId: string, room: RoomRow): Promise<void> {
    await this.db.run("INSERT OR REPLACE INTO history_room (conversation_id, visible_after, stored_from) VALUES (?, ?, ?)", [
      conversationId,
      room.visible_after,
      room.stored_from,
    ]);
  }

  recall(conversationId: string, recalled: readonly RecalledMessage[]): Promise<void> {
    return this.run(() => this.applyRecalls(conversationId, recalled));
  }

  /** 原消息清空；引用过它的消息也带着原文，一起清。引用只可能写在撤回之前，所以只看撤回之前的那几段。 */
  private async applyRecalls(conversationId: string, recalled: readonly RecalledMessage[]): Promise<void> {
    if (!recalled.length) return;
    const known = this.recalled.get(conversationId) ?? new Map<number, RecalledMessage>();
    for (const event of recalled) known.set(event.seq, event);
    this.recalled.set(conversationId, known);
    const rows = await this.db.getAll<SegmentRow>("SELECT segment, oldest_at FROM history_segment WHERE conversation_id = ?", [conversationId]);
    const touched = rows.filter((row) =>
      recalled.some(({ seq, recalledAt }) => row.segment >= segmentOf(seq) && row.oldest_at <= Date.parse(recalledAt)),
    );
    for (const { segment } of touched) {
      const before = await this.readSegment(conversationId, segment);
      const after = clearRecalled(before, recalled);
      if (after !== before) await this.writeSegment(conversationId, segment, after);
    }
  }

  /** 这个序号和更早的已经看不到了：删掉。起点往回退（重新拉进群）时，前面的又看得到，重新补。 */
  private async setVisibleAfter(conversationId: string, visibleAfter: number): Promise<void> {
    const room = await this.roomOf(conversationId);
    if (room.visible_after === visibleAfter) return;
    if (visibleAfter > room.visible_after) {
      const segment = segmentOf(visibleAfter);
      await this.db.run("DELETE FROM history_segment WHERE conversation_id = ? AND segment < ?", [conversationId, segment]);
      const kept = (await this.readSegment(conversationId, segment)).filter((message) => message.seq > visibleAfter);
      await this.writeSegment(conversationId, segment, kept);
    }
    await this.setRoom(conversationId, { visible_after: visibleAfter, stored_from: visibleAfter > room.visible_after ? room.stored_from : 1 });
  }

  /** 删掉这几个会话以外的。 */
  keepOnly(conversationIds: readonly string[]): Promise<void> {
    return this.run(() => this.dropOthers(conversationIds));
  }

  private async dropOthers(conversationIds: readonly string[]): Promise<void> {
    const kept = new Set(conversationIds);
    const stored = await this.db.getAll<{ conversation_id: string }>(
      "SELECT conversation_id FROM history_segment UNION SELECT conversation_id FROM history_room",
    );
    for (const { conversation_id: id } of stored) if (!kept.has(id)) await this.drop(id);
  }

  forget(conversationId: string): Promise<void> {
    return this.run(() => this.drop(conversationId));
  }

  private async drop(conversationId: string): Promise<void> {
    await this.db.run("DELETE FROM history_segment WHERE conversation_id = ?", [conversationId]);
    await this.db.run("DELETE FROM history_room WHERE conversation_id = ?", [conversationId]);
  }

  /** 离开期间的变化：不在的会话删掉、看不到的删掉、撤回的清空。全部做完才记下新的起点，中途断了下次从旧的重来。 */
  applyChanges({ cursor, conversations }: MessageChanges): Promise<void> {
    return this.run(async () => {
      await this.dropOthers(conversations.map((item) => item.conversationId));
      for (const { conversationId, visibleAfterSeq, recalled } of conversations) {
        await this.setVisibleAfter(conversationId, visibleAfterSeq);
        await this.applyRecalls(conversationId, recalled);
      }
      if (this.startedAt === Infinity) {
        await this.db.run("INSERT OR REPLACE INTO history_state (name, value) VALUES ('started_at', ?)", [cursor]);
        this.startedAt = Date.parse(cursor);
      }
      await this.db.run("INSERT OR REPLACE INTO history_state (name, value) VALUES ('cursor', ?)", [cursor]);
      this.cursor = cursor;
    });
  }

  // ---- 到期和补齐

  private cutoff(): number {
    const date = new Date(this.now());
    date.setMonth(date.getMonth() - HISTORY_MONTHS);
    return date.getTime();
  }

  /** 删掉满 6 个月的。一段里只有一部分到期时也要拆开删：冷清的群，一段可能跨好几个月。 */
  expire(): Promise<void> {
    return this.run(async () => {
      const cutoff = this.cutoff();
      const due = await this.db.getAll<{ conversation_id: string; segment: number; newest_at: number }>(
        "SELECT conversation_id, segment, newest_at FROM history_segment WHERE oldest_at < ? ORDER BY conversation_id, segment",
        [cutoff],
      );
      for (const { conversation_id: id, segment, newest_at: newestAt } of due) {
        const kept =
          newestAt < cutoff ? [] : (await this.readSegment(id, segment)).filter((message) => Date.parse(message.createdAt) >= cutoff);
        await this.writeSegment(id, segment, kept);
        await this.raiseStoredFrom(id, kept.length ? firstSeqOf(kept) : segmentStart(segment + 1));
      }
    });
  }

  private async raiseStoredFrom(conversationId: string, seq: number): Promise<void> {
    const room = await this.roomOf(conversationId);
    if (seq > room.stored_from) await this.setRoom(conversationId, { ...room, stored_from: seq });
  }

  /** 从最新的往回找第一处没存全的，返回该从哪条之前取；都全了为空。 */
  nextGap(conversationId: string, lastSeq: number): Promise<number | null> {
    return this.run(async () => {
      if (this.cursor === null || lastSeq < 1) return null;
      const room = await this.roomOf(conversationId);
      const from = Math.max(room.stored_from, room.visible_after + 1);
      const rows = await this.db.getAll<SegmentRow>("SELECT segment, message_count FROM history_segment WHERE conversation_id = ?", [conversationId]);
      const counts = new Map(rows.map((row) => [row.segment, row.message_count]));
      for (let segment = segmentOf(lastSeq); segment >= segmentOf(from) && lastSeq >= from; segment -= 1) {
        const end = Math.min(lastSeq, segmentStart(segment + 1) - 1);
        if ((counts.get(segment) ?? 0) < end - Math.max(from, segmentStart(segment)) + 1) return end + 1;
      }
      return null;
    });
  }

  /** 存下补来的一页；到头了（服务器说前面没有了，或者再往前就满 6 个月）就记下，以后不再往前要。 */
  fill(conversationId: string, beforeSeq: number, page: MessagePage): Promise<void> {
    return this.run(async () => {
      await this.addMessages(conversationId, page.items);
      const cutoff = this.cutoff();
      const kept = page.items.filter((message) => Date.parse(message.createdAt) >= cutoff);
      if (!page.hasMore || kept.length < page.items.length) await this.raiseStoredFrom(conversationId, kept.length ? firstSeqOf(kept) : beforeSeq);
    });
  }

  /** 占多少空间（字节）。 */
  size(): Promise<number> {
    return this.run(async () => (await this.db.getFirst<{ size: number | null }>("SELECT SUM(LENGTH(sealed)) AS size FROM history_segment"))?.size ?? 0);
  }
}

/** 打开、删掉这个库的办法，手机上的在 local-history-runtime.ts。 */
export interface HistoryHost {
  /** 现在打不开（比如锁着屏读不到密钥）返回空，下次用到时再试。 */
  open(): Promise<LocalHistoryStore | null>;
  /** 先删密钥，再关库、删库文件。 */
  destroy(store: LocalHistoryStore | null): Promise<void>;
}

/**
 * 聊天各处用的入口：读不到返回空，写失败不提示，从不抛错。
 * 出了任何错就把整个库删掉，这次运行不再用它，聊天退回只放内存。
 */
export class LocalHistory {
  private opening: Promise<LocalHistoryStore | null> | null = null;
  private destroying: Promise<void> | null = null;
  private off = false;
  /** 会话的记录每删一次就加一。删之前就发出去的请求，回来以后不能再存进来。 */
  private readonly epochs = new Map<string, number>();

  constructor(private readonly host: HistoryHost) {}

  private store(): Promise<LocalHistoryStore | null> {
    if (this.off) return Promise.resolve(null);
    this.opening ??= this.host.open().then(
      (store) => {
        if (!store) this.opening = null;
        return store;
      },
      async () => {
        await this.destroy(null);
        return null;
      },
    );
    return this.opening;
  }

  private destroy(store: LocalHistoryStore | null): Promise<void> {
    this.off = true;
    this.destroying ??= this.host.destroy(store).catch(() => undefined);
    return this.destroying;
  }

  private bumpEpochs(isGone: (conversationId: string) => boolean) {
    for (const [id, epoch] of this.epochs) if (isGone(id)) this.epochs.set(id, epoch + 1);
  }

  private async use<T>(operation: (store: LocalHistoryStore) => Promise<T>, isWanted: () => boolean = () => true): Promise<T | null> {
    const store = await this.store();
    if (!store || this.off || !isWanted()) return null;
    try {
      return await operation(store);
    } catch {
      // 关掉以后才轮到的那些也会走到这里，那不是坏了。
      if (!this.off) await this.destroy(store);
      return null;
    }
  }

  private async read<T>(operation: (store: LocalHistoryStore) => Promise<T>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.use(operation), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  latest = (conversationId: string) => this.read((store) => store.latest(conversationId));
  older = (conversationId: string, beforeSeq: number) => this.read((store) => store.older(conversationId, beforeSeq));

  /** 发请求之前拿，请求回来再用它存：中间这个会话的记录被删过，就不存。 */
  writer(conversationId: string) {
    const epoch = this.epochs.get(conversationId) ?? 0;
    this.epochs.set(conversationId, epoch);
    const isWanted = () => this.epochs.get(conversationId) === epoch;
    return {
      save: (messages: readonly ChatMessage[], visibleFrom?: number): Promise<unknown> =>
        this.use((store) => store.save(conversationId, messages, visibleFrom), isWanted),
      fill: (beforeSeq: number, page: MessagePage): Promise<unknown> =>
        this.use((store) => store.fill(conversationId, beforeSeq, page), isWanted),
    };
  }

  recall = (conversationId: string, recalled: readonly RecalledMessage[]) => void this.use((store) => store.recall(conversationId, recalled));

  forget(conversationId: string) {
    this.bumpEpochs((id) => id === conversationId);
    void this.use((store) => store.forget(conversationId));
  }

  keepOnly(conversationIds: readonly string[]) {
    this.bumpEpochs((id) => !conversationIds.includes(id));
    void this.use((store) => store.keepOnly(conversationIds));
  }

  /** 先清掉到期的，再告诉调用方从什么时候问起。打不开、停用了返回空。 */
  prepare = () =>
    this.use(async (store) => {
      await store.expire();
      return { since: store.getCursor() };
    });
  applyChanges(changes: MessageChanges) {
    this.bumpEpochs((id) => !changes.conversations.some((item) => item.conversationId === id));
    return this.use((store) => store.applyChanges(changes));
  }
  nextGap = (conversationId: string, lastSeq: number) => this.use((store) => store.nextGap(conversationId, lastSeq));
  size = async () => (await this.use((store) => store.size())) ?? 0;

  get isOff() {
    return this.off;
  }

  /** 会话结束但不删：库关上，内容留在手机里，同一个人登录回来接着用。 */
  async close(): Promise<void> {
    if (this.off) return;
    this.off = true;
    await (await this.opening)?.close().catch(() => undefined);
  }

  /** 退出登录、换账号、清除：全部删掉，这次运行不再用。正在打开的等它开完再删，不然删了又被它建出来。 */
  async wipe(): Promise<void> {
    this.off = true;
    await this.destroy((await this.opening) ?? null);
  }
}

/** 没登录时用：什么也读不到，什么也不存。 */
export const NO_HISTORY = new LocalHistory({ open: () => Promise.resolve(null), destroy: () => Promise.resolve() });
