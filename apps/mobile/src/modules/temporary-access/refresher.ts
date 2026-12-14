/**
 * 临时权限的刷新调度：合并同时发生的刷新、控制最短间隔。依赖注入，便于单测。
 */
export interface TemporaryAccessRefresherDeps {
  refreshCurrentUser: () => Promise<unknown>;
  refreshMenu: () => Promise<unknown>;
  now?: () => number;
}

export interface TemporaryAccessRefreshOptions {
  /** 距上次刷新不足这个时间就跳过；不传表示不限。 */
  minIntervalMs?: number;
  /**
   * 必须用调用之后的数据（打卡成功后）：正在跑的那次可能在打卡之前就发出了，
   * 读到的还是旧状态，所以等它结束再完整跑一次。
   */
  force?: boolean;
}

export function createTemporaryAccessRefresher(deps: TemporaryAccessRefresherDeps) {
  const now = deps.now ?? Date.now;
  let inFlight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  let lastStartedAtMs: number | null = null;

  async function run() {
    // 先账号后菜单：菜单里页面消失时，账号数据里已经有「已下班 / 已闭店」，提示才说得出原因。
    // 两步各自容错，失败时保留现状，等下一次触发。
    await deps.refreshCurrentUser().catch((error) => {
      console.warn("[temporary-access] failed to refresh current user", error);
    });
    await deps.refreshMenu().catch((error) => {
      console.warn("[temporary-access] failed to refresh menu", error);
    });
  }

  function start(): Promise<void> {
    lastStartedAtMs = now();
    const current = run().finally(() => {
      if (inFlight === current) inFlight = null;
    });
    inFlight = current;
    return current;
  }

  return {
    refresh(options: TemporaryAccessRefreshOptions = {}): Promise<void> {
      if (inFlight) {
        if (!options.force) return inFlight;
        queued ??= inFlight.then(() => {
          queued = null;
          return start();
        });
        return queued;
      }
      const tooSoon =
        !options.force
        && lastStartedAtMs !== null
        && now() - lastStartedAtMs < (options.minIntervalMs ?? 0);
      return tooSoon ? Promise.resolve() : start();
    },
  };
}
