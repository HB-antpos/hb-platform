/**
 * 应用内重载（Updates.reloadAsync）前先释放提示音播放器。
 *
 * 中文注释：
 * 1. 每个提示音播放器占一条系统音轨，安卓限制单个 App 最多 40 条。重载时 expo-audio 把释放排进
 *    主线程队列，队列紧接着就被取消；主线程一忙，旧播放器就留在进程里。重载几次后新音轨建不出来，
 *    所有提示音都没有声音，直到进程被杀（锁机的平板要重启整机）。所以必须等释放做完再重载。
 * 2. 释放只是尽力而为：出错或迟迟不返回都不能挡住重载（支付配置切换、热更新重启都走这里）。
 * 3. 重载失败时旧界面还在继续收银，要把提示音建回来。
 */
export const SOUND_RELEASE_BEFORE_RELOAD_TIMEOUT_MS = 2_000;

export type ReloadSoundHolder = Readonly<{
  /** 释放全部播放器，原生层真正释放完才算结束。 */
  release(): Promise<void>;
  /** 重载失败后重新建好播放器。 */
  restore(): void;
}>;

const holders = new Set<ReloadSoundHolder>();

/** 提示音组件建好播放器后登记，返回取消登记的函数。 */
export function registerReloadSoundHolder(holder: ReloadSoundHolder): () => void {
  holders.add(holder);
  return () => {
    holders.delete(holder);
  };
}

export async function reloadWithSoundsReleased(
  reload: () => Promise<void>,
  timeoutMs = SOUND_RELEASE_BEFORE_RELOAD_TIMEOUT_MS,
): Promise<void> {
  const held = [...holders];
  await Promise.all(
    held.map((holder) => settleWithin(() => holder.release(), timeoutMs)),
  );
  try {
    await reload();
  } catch (error) {
    for (const holder of held) {
      try {
        holder.restore();
      } catch {
        // 提示音建不回来不能盖住真正的重载错误。
      }
    }
    throw error;
  }
}

/** 等 operation 结束（成功、失败、同步抛错都算），最多等 timeoutMs。 */
function settleWithin(
  operation: () => Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      operation().then(done, done);
    } catch {
      done();
    }
  });
}
