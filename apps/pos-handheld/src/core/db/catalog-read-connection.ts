import type { NativeSqliteOperations } from "@hb/pos-db/core/db/serialized-sqlite-connection";
import type {
  SqliteConnectionPort,
  SqlRunResult,
  SqlValue,
} from "@hb/pos-db/core/db/types";

/**
 * 只读连接自身的原生调用失败（关库、SQLITE_BUSY、解锁失效等）。
 * 只有这类错误才回退主连接；查询逻辑本身抛出的业务错误照常向上抛，不重复执行。
 */
export class CatalogReadConnectionError extends Error {
  public constructor(public override readonly cause: unknown) {
    super(
      `Catalog read connection failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    this.name = "CatalogReadConnectionError";
  }
}

class AsyncSerialQueue {
  private tail: Promise<void> = Promise.resolve();

  public enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  public drain(): Promise<void> {
    return this.tail;
  }
}

/**
 * 第二条已解锁的 SQLCipher 连接，只用于扫码 / 搜索的目录读取。
 *
 * - 连接级 `PRAGMA query_only = ON`：任何写入都会被 SQLite 拒绝；
 * - 自带串行队列：只读查询彼此串行，但不再排在主连接的写事务后面（WAL 下读写可并行）；
 * - 读事务用 BEGIN DEFERRED：一次扫码的多条查询看到同一个快照，不会跨在目录切换中间；
 * - 原生失败统一包装成 CatalogReadConnectionError，由上层回退主连接。
 */
export class ReadOnlySqliteConnection implements SqliteConnectionPort {
  /** 关闭请求后拒绝新的查询；已排队的查询照常执行完，再执行原生 close。 */
  private closeRequested = false;

  public constructor(
    private readonly native: NativeSqliteOperations,
    private readonly queue = new AsyncSerialQueue(),
    private readonly transactionScope = false,
  ) {}

  public isClosed(): boolean {
    return this.closeRequested;
  }

  public exec(sql: string): Promise<void> {
    return this.enqueueNative(() => this.native.exec(sql));
  }

  public run(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<SqlRunResult> {
    return this.enqueueNative(() => this.native.run(sql, parameters));
  }

  public getFirst<T extends object>(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<T | null> {
    return this.enqueueNative(() => this.native.getFirst<T>(sql, parameters));
  }

  public getAll<T extends object>(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<readonly T[]> {
    return this.enqueueNative(() => this.native.getAll<T>(sql, parameters));
  }

  /** 只读连接不提供写事务；误用时直接拒绝，绝不在第二条连接上 BEGIN IMMEDIATE。 */
  public withExclusiveTransaction<T>(
    _operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    return Promise.reject(
      new Error("Read-only catalog connection cannot start a write transaction."),
    );
  }

  /** BEGIN DEFERRED … COMMIT：同一快照内完成多条读取。 */
  public withReadTransaction<T>(
    operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    if (this.transactionScope) {
      return Promise.reject(new Error("Nested SQLite read transactions are not supported."));
    }
    if (this.closeRequested) return Promise.reject(closedError());
    return this.queue.enqueue(async () => {
      await wrapNative(() => this.native.exec("BEGIN DEFERRED;"));
      const transactionQueue = new AsyncSerialQueue();
      const transaction = new ReadOnlySqliteConnection(
        this.native,
        transactionQueue,
        true,
      );
      try {
        const result = await operation(transaction);
        await transactionQueue.drain();
        await wrapNative(() => this.native.exec("COMMIT;"));
        return result;
      } catch (error: unknown) {
        await transactionQueue.drain();
        // 读事务没有写入，回滚失败也不会丢数据；保留原始错误供上层判断是否回退。
        await this.native.exec("ROLLBACK;").catch(() => undefined);
        throw error;
      }
    });
  }

  public close(): Promise<void> {
    if (this.transactionScope) {
      return Promise.reject(new Error("A transaction-scoped connection cannot be closed."));
    }
    if (this.closeRequested) return this.queue.drain();
    this.closeRequested = true;
    return this.queue.enqueue(() => this.native.close());
  }

  private enqueueNative<T>(operation: () => Promise<T>): Promise<T> {
    // 中文注释：事务内的查询已在外层队列操作里串行执行，不能再入外层队列（否则自锁）。
    if (this.transactionScope) return wrapNative(operation);
    if (this.closeRequested) return Promise.reject(closedError());
    return this.queue.enqueue(() => wrapNative(operation));
  }
}

function closedError(): CatalogReadConnectionError {
  return new CatalogReadConnectionError(new Error("Read connection is closed."));
}

async function wrapNative<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error: unknown) {
    if (error instanceof CatalogReadConnectionError) throw error;
    throw new CatalogReadConnectionError(error);
  }
}

export type CatalogReadRouterDiagnostic =
  | Readonly<{ kind: "reader-open-failed"; message: string }>
  | Readonly<{ kind: "reader-read-failed"; message: string; consecutiveFailures: number }>
  | Readonly<{ kind: "reader-disabled"; consecutiveFailures: number }>;

export type CatalogReadOptions = Readonly<{
  /** 多条查询需要同一快照时为 true（默认）；单条查询可省掉 BEGIN/COMMIT 两次原生调用。 */
  snapshot?: boolean;
}>;

/** 连续失败达到此数后停用只读连接，本次运行余下时间全部回到主连接。 */
const MAX_CONSECUTIVE_READER_FAILURES = 3;

/**
 * 扫码 / 搜索读取的路由：只读连接可用时走只读连接（不排在写队列后面），
 * 否则或出错时回退主连接的串行队列——收银永远可用，只是回到原来的速度。
 */
export class CatalogReadRouter {
  private reader: ReadOnlySqliteConnection | null = null;
  private opening: Promise<void> | null = null;
  private closed = false;
  private consecutiveFailures = 0;

  public constructor(
    private readonly primary: SqliteConnectionPort,
    private readonly onDiagnostic: (event: CatalogReadRouterDiagnostic) => void = () => undefined,
  ) {}

  /**
   * 后台打开只读连接（SQLCipher 每开一次库都要跑一次密钥派生，放后台不拖慢启动）。
   * 打开期间与失败时，读取照常走主连接。
   */
  public attach(open: () => Promise<ReadOnlySqliteConnection>): Promise<void> {
    if (this.opening) return this.opening;
    const opening = (async () => {
      let connection: ReadOnlySqliteConnection;
      try {
        connection = await open();
      } catch (error: unknown) {
        this.onDiagnostic({ kind: "reader-open-failed", message: errorMessage(error) });
        return;
      }
      if (this.closed) {
        // 打开期间已关库：立即关掉，绝不留下游离的已解锁连接。
        await connection.close().catch(() => undefined);
        return;
      }
      this.reader = connection;
    })();
    this.opening = opening;
    return opening;
  }

  /** 诊断 / 测试用：只读连接当前是否在用。 */
  public isReaderActive(): boolean {
    return this.reader !== null && !this.reader.isClosed();
  }

  public async read<T>(
    operation: (connection: SqliteConnectionPort) => Promise<T>,
    options: CatalogReadOptions = {},
  ): Promise<T> {
    const reader = this.closed ? null : this.reader;
    if (reader === null) return operation(this.primary);
    try {
      const result = options.snapshot === false
        ? await operation(reader)
        : await reader.withReadTransaction(operation);
      this.consecutiveFailures = 0;
      return result;
    } catch (error: unknown) {
      if (!(error instanceof CatalogReadConnectionError)) throw error;
      this.noteReaderFailure(reader, error);
      // 读操作幂等：回到主连接重做一次，收银不受影响。
      return operation(this.primary);
    }
  }

  /** 关库前调用：等在途打开结束，再关只读连接；主连接由调用方随后关闭。 */
  public async close(): Promise<void> {
    this.closed = true;
    await this.opening?.catch(() => undefined);
    const reader = this.reader;
    this.reader = null;
    await reader?.close().catch(() => undefined);
  }

  private noteReaderFailure(
    reader: ReadOnlySqliteConnection,
    error: CatalogReadConnectionError,
  ): void {
    this.consecutiveFailures += 1;
    this.onDiagnostic({
      kind: "reader-read-failed",
      message: errorMessage(error.cause),
      consecutiveFailures: this.consecutiveFailures,
    });
    if (this.consecutiveFailures < MAX_CONSECUTIVE_READER_FAILURES) return;
    if (this.reader === reader) this.reader = null;
    this.onDiagnostic({
      kind: "reader-disabled",
      consecutiveFailures: this.consecutiveFailures,
    });
    void reader.close().catch(() => undefined);
  }
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // 诊断只保留前 200 字符，且不含 SQL 参数（参数从不进错误消息）。
  return message.slice(0, 200);
}
