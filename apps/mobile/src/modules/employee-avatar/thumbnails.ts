// 各处列表的小头像地址。同一瞬间画出来的几十个人合成一批去问，问过的一段时间内不再问。
// 不依赖 React Native，请求和时钟由外部注入。
import type { AvatarThumbnails } from "./types";

/** 与后端 EmployeeAvatarService.MaximumThumbnails 一致。 */
export const THUMBNAIL_BATCH = 200;
/** 过这么久再看到这个人时重新问一次：可能刚换了照片。 */
export const THUMBNAIL_FRESH_MS = 10 * 60_000;
/** 没对我开放、或请求失败，过这么久再试，不每画一个人就问一次。 */
export const THUMBNAIL_PAUSE_MS = { closed: 10 * 60_000, failed: 60_000 };
/** 连续失败时最多自动补问这么多次；再不行就等下次画到人时再问，不在后台一直问。 */
export const THUMBNAIL_MAX_RETRIES = 5;
/** 攒一小会儿再发，同一瞬间画出来的人合成一批。 */
const BATCH_DELAY_MS = 50;

type Entry = { url: string | null; askedAt: number };

export function createThumbnailStore({ fetch, now, defer }: {
  fetch: (userGuids: string[]) => Promise<AvatarThumbnails>;
  now: () => number;
  defer: (run: () => void, delayMs: number) => void;
}) {
  const entries = new Map<string, Entry>();
  const waiting = new Set<string>();
  const listeners = new Set<() => void>();
  let scheduled = false;
  // 作废已经排上的定时器用：换账号后不能让上一个账号的补问挡住新账号的第一批。
  let timer = 0;
  let pausedUntil = 0;
  let closed = false;
  let failures = 0;
  // 谁能看到谁的头像由服务端按当前账号决定：换了账号就全部重来，上一个账号还在路上的结果也不能写进来。
  let currentViewer = "";
  let generation = 0;

  function switchTo(viewer: string) {
    if (viewer === currentViewer) return;
    currentViewer = viewer;
    generation += 1;
    timer += 1;
    scheduled = false;
    pausedUntil = 0;
    closed = false;
    failures = 0;
    entries.clear();
    waiting.clear();
    notify();
  }

  const keyOf = (userGuid: string) => userGuid.trim().toLowerCase();
  const notify = () => listeners.forEach((listener) => listener());

  function schedule(delayMs: number) {
    if (scheduled) return;
    scheduled = true;
    const mine = (timer += 1);
    defer(() => {
      if (mine === timer) flush();
    }, delayMs);
  }

  /** 失败后等暂停结束自动补问，已经打开的页面不用退出重进。 */
  function retryLater() {
    if (failures <= THUMBNAIL_MAX_RETRIES) schedule(Math.max(0, pausedUntil - now()));
  }

  async function load(batch: string[], startedAt: number) {
    try {
      const { enabled, items } = await fetch(batch);
      if (startedAt !== generation) return;
      failures = 0;
      closed = !enabled;
      if (!enabled) {
        pausedUntil = now() + THUMBNAIL_PAUSE_MS.closed;
        entries.clear();
        waiting.clear();
      } else {
        const urls = new Map(items.map((item) => [keyOf(item.userGuid), item.url]));
        for (const key of batch) entries.set(key, { url: urls.get(key) ?? null, askedAt: now() });
      }
      notify();
    } catch {
      // 拿不到就继续显示字母（或上一次的照片），不打扰用户。
      if (startedAt !== generation) return;
      failures += 1;
      pausedUntil = now() + THUMBNAIL_PAUSE_MS.failed;
      for (const key of batch) waiting.add(key);
      retryLater();
    }
  }

  function flush() {
    scheduled = false;
    if (now() < pausedUntil) {
      if (!closed) retryLater();
      return;
    }
    const all = [...waiting];
    waiting.clear();
    for (let start = 0; start < all.length; start += THUMBNAIL_BATCH) void load(all.slice(start, start + THUMBNAIL_BATCH), generation);
  }

  return {
    get: (viewer: string, userGuid: string): string | null =>
      viewer === currentViewer ? (entries.get(keyOf(userGuid))?.url ?? null) : null,

    /** 画到这个人了：没问过或问了太久，就排进下一批。 */
    want(viewer: string, userGuid: string) {
      switchTo(viewer);
      const key = keyOf(userGuid);
      const entry = entries.get(key);
      const paused = now() < pausedUntil;
      if (!key || (paused && closed) || (entry && now() - entry.askedAt < THUMBNAIL_FRESH_MS)) return;
      waiting.add(key);
      // 失败后的暂停期里只排队，由补问的定时器一起带走。
      if (!paused) schedule(BATCH_DELAY_MS);
    },

    /** 图片打不开（多半是签名过期）：先退回字母。下次画到这个人时再问，不在原地反复重试。 */
    drop(userGuid: string, url: string) {
      const key = keyOf(userGuid);
      if (entries.get(key)?.url !== url) return;
      entries.set(key, { url: null, askedAt: now() - THUMBNAIL_FRESH_MS + THUMBNAIL_PAUSE_MS.failed });
      notify();
    },

    /** 刚审核通过或本人换了、撤了：马上重新问。 */
    refresh(viewer: string, userGuid: string) {
      const key = keyOf(userGuid);
      const entry = entries.get(key);
      if (entry) entries.set(key, { ...entry, askedAt: Number.NEGATIVE_INFINITY });
      this.want(viewer, userGuid);
    },

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
