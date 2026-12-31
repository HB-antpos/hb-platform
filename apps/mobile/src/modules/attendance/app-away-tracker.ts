/**
 * 统计一次扫码打卡期间 App 离开前台的次数和时长，用于诊断「等定位时员工切走 / 锁屏」。
 * 纯逻辑，不依赖 react-native；由调用方把 AppState 的变化喂进来。
 *
 * inactive：iOS 上被系统弹框、控制中心等盖住，JS 仍在运行。
 * 其余非 active 状态（background 等）一律算后台：JS 计时器停摆，定位也不再更新。
 * 安卓没有 inactive，系统权限弹框也会表现为 background。
 */
export interface AppAwaySnapshot {
  /** 离开 active 的次数；inactive 再到 background 只算一次。 */
  count: number;
  inactiveMs: number;
  backgroundMs: number;
}

export function createAppAwayTracker(now: () => number = Date.now) {
  let state = "active";
  let since = now();
  let count = 0;
  let inactiveMs = 0;
  let backgroundMs = 0;

  // 把上一个状态持续到现在的时长记到对应的桶里。
  const settle = () => {
    const current = now();
    const elapsed = Math.max(0, current - since);
    if (state === "inactive") inactiveMs += elapsed;
    else if (state !== "active") backgroundMs += elapsed;
    since = current;
  };

  return {
    /** 每次扫码开始时清零，并以当时的 App 状态为起点。 */
    reset(currentState: string = "active") {
      state = currentState;
      since = now();
      count = 0;
      inactiveMs = 0;
      backgroundMs = 0;
    },
    onChange(next: string) {
      if (next === state) return;
      settle();
      if (state === "active") count += 1;
      state = next;
    },
    snapshot(): AppAwaySnapshot {
      settle();
      return { count, inactiveMs, backgroundMs };
    },
  };
}
