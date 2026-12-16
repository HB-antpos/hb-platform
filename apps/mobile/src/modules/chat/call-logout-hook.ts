// 退出登录时的「这台手机不再接电话」钩子。做法和 intercom-logout-hook.ts 一样：
// auth-store 只依赖这个小文件，通话运行时加载时把真正的函数登记进来。
type CallLogoutHook = () => Promise<unknown>;

let hook: CallLogoutHook | null = null;

export function registerCallLogoutHook(next: CallLogoutHook | null): void {
  hook = next;
}

/** 永远不抛错，耗时上限由钩子自己保证（3 秒）。 */
export async function runCallLogoutHook(): Promise<void> {
  try {
    await hook?.();
  } catch {
    // 吞掉：退出登录必须继续
  }
}
