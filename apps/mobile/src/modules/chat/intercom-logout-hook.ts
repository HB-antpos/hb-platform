// 退出登录时的「关闭对讲」钩子。做法和 push-logout-hook.ts 一样：
// auth-store 只依赖这个小文件，对讲运行时加载时把真正的函数登记进来，避免 auth-store ↔ 群聊的循环依赖。
// 没登记（没进过主界面、旧包没有对讲原生层）时什么都不做。
type IntercomLogoutHook = () => Promise<unknown>;

let hook: IntercomLogoutHook | null = null;

export function registerIntercomLogoutHook(next: IntercomLogoutHook | null): void {
  hook = next;
}

/** 永远不抛错：关对讲是尽力而为，不能影响退出登录。耗时上限由钩子自己保证（3 秒）。 */
export async function runIntercomLogoutHook(): Promise<void> {
  const current = hook;
  if (!current) return;
  try {
    await current();
  } catch {
    // 吞掉：退出登录必须继续
  }
}
