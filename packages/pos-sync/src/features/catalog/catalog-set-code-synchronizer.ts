import type {
  CatalogSetCodeList,
  CatalogSetCodeRemotePort,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";

/** 多久问一次服务端清单有没有变；上次没拉成的早点再试。 */
const REFRESH_INTERVAL_MS = 30 * 60_000;
const RETRY_INTERVAL_MS = 5 * 60_000;

export interface CatalogSetCodeStoragePort {
  getVersion(storeCode: string): Promise<string | null>;
  replace(
    list: CatalogSetCodeList,
    beforeWrite: () => Promise<void>,
  ): Promise<void>;
}

/** 只记门店和错误码，不记商品、条码。404 / 501 是服务端还没有这个接口。 */
export type CatalogSetCodeSyncFailure = Readonly<{
  storeCode: string;
  errorCode?: string;
  httpStatus?: number;
}>;

export type CatalogSetCodeSynchronizerOptions = Readonly<{
  storeCode: string;
  remote: CatalogSetCodeRemotePort;
  storage: CatalogSetCodeStoragePort;
  /** 每次写库前给前台收银让路。 */
  batchPacer: Readonly<{ beforeBatch(signal?: AbortSignal): Promise<unknown> }>;
  /** 毫秒时间戳。 */
  now(): number;
  onFailure(failure: CatalogSetCodeSyncFailure): void;
}>;

/**
 * 套装码清单的后台刷新。不跟着商品目录走：大屏和手持的目录只有人点了才下载。
 * 启动、回前台、联网恢复、每分钟的定时器都来叫它，多久真去问一次由它自己管。
 *
 * 清单只用来显示和提示：旧服务端没有这个接口、断网、内容不对，都留着本机原来的，绝不抛错。
 */
export class CatalogSetCodeSynchronizer {
  private readonly lifetime = new AbortController();
  private running: Promise<void> | null = null;
  private lastRun: Readonly<{ at: number; succeeded: boolean }> | null = null;

  public constructor(
    private readonly options: CatalogSetCodeSynchronizerOptions,
  ) {}

  /** 正在拉就等同一份：两份一起写会互相删掉对方的行。 */
  public requestSync(): Promise<void> {
    if (this.running) return this.running;
    if (!this.isDue()) return Promise.resolve();
    this.running = this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** 关闭 runtime 时叫停。写到一半停下来，版本是空的，下次会整份重拉。 */
  public dispose(): void {
    this.lifetime.abort();
  }

  private isDue(): boolean {
    if (this.lifetime.signal.aborted) return false;
    if (this.lastRun === null) return true;
    const elapsed = this.options.now() - this.lastRun.at;
    const interval = this.lastRun.succeeded
      ? REFRESH_INTERVAL_MS
      : RETRY_INTERVAL_MS;
    // 负数 = 本机时钟被往回拨过，当作到时间了。
    return elapsed < 0 || elapsed >= interval;
  }

  private async run(): Promise<void> {
    const { storeCode, remote, storage, batchPacer, now } = this.options;
    const { signal } = this.lifetime;
    let succeeded = false;
    try {
      const list = await remote.getSetCodes({
        storeCode,
        knownVersion: await storage.getVersion(storeCode),
        signal,
      });
      if (list.changed) {
        await storage.replace(list, async () => {
          await batchPacer.beforeBatch(signal);
          // React Native 的 AbortSignal 没有 throwIfAborted。
          if (signal.aborted) throw new Error("CATALOG_SET_CODES_STOPPED");
        });
      }
      succeeded = true;
    } catch (error) {
      if (!signal.aborted) this.report(error);
    }
    this.lastRun = { at: now(), succeeded };
  }

  private report(error: unknown): void {
    const { code, status } = (error ?? {}) as Readonly<{
      code?: unknown;
      status?: unknown;
    }>;
    try {
      this.options.onFailure({
        storeCode: this.options.storeCode,
        ...(typeof code === "string" ? { errorCode: code } : {}),
        ...(typeof status === "number" ? { httpStatus: status } : {}),
      });
    } catch {
      // 记日志失败也不能往外抛。
    }
  }
}
