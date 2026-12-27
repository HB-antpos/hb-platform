// auth-store 在会话结束时用。只在用到时才加载，避免 auth-store 和群聊互相引用（同 offline-catalog-teardown.ts）。

/** 退出登录、换账号最多等这么久。密钥是第一步删的，后面的没做完也已经打不开了。 */
const WIPE_TIMEOUT_MS = 3_000;

/** 登录过期、启动时连不上：内容留在手机里但打不开看不到，同一个人登录回来接着用。从不抛错。 */
export async function closeChatHistory(): Promise<void> {
  await import("./local-history-runtime").then((runtime) => runtime.closeLocalHistory()).catch(() => undefined);
}

/** 主动退出、换账号：删掉。从不抛错。 */
export async function wipeChatHistory(): Promise<void> {
  const wiped = import("./local-history-runtime").then((runtime) => runtime.wipeLocalHistory()).catch(() => undefined);
  await Promise.race([wiped, new Promise<void>((resolve) => setTimeout(resolve, WIPE_TIMEOUT_MS))]);
}
