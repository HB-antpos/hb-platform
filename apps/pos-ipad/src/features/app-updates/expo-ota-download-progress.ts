/**
 * expo-updates 原生状态机的最小视图：只取「是否正在下载」与下载进度（0–1）。
 * 进度来自原生层按资源文件数平均的结果，不是字节数，所以界面只显示百分比。
 */
export type ExpoUpdatesStateContextView = Readonly<{
  isDownloading?: unknown;
  downloadProgress?: unknown;
}>;

export interface ExpoUpdatesStateEmitterPort {
  addUpdatesStateChangeListener(
    listener: (event: Readonly<{ context: ExpoUpdatesStateContextView }>) => void,
  ): Readonly<{ remove(): void }>;
}

/**
 * 把 expo-updates 状态事件转成「下载进度」回调，供后台下载显示进度条。
 * - 只在 isDownloading 为 true 时转发，检查阶段与空闲阶段的事件一律忽略；
 * - 非数字或越界的值不转发，界面保持「不确定」状态，绝不伪造百分比；
 * - 订阅失败（旧原生包或测试替身没有该事件）时返回空的取消函数，不影响下载本身。
 */
export function createExpoOtaDownloadProgressSubscriber(
  emitter: ExpoUpdatesStateEmitterPort,
): (listener: (fraction: number) => void) => () => void {
  return (listener) => {
    let subscription: Readonly<{ remove(): void }> | null = null;
    try {
      subscription = emitter.addUpdatesStateChangeListener((event) => {
        const context = event?.context;
        if (!context || context.isDownloading !== true) return;
        const fraction = context.downloadProgress;
        if (typeof fraction !== "number" || !Number.isFinite(fraction)) return;
        if (fraction < 0 || fraction > 1) return;
        try {
          listener(fraction);
        } catch {
          // 展示层的异常不能影响 expo-updates 的事件分发。
        }
      });
    } catch {
      return () => undefined;
    }
    return () => {
      try {
        subscription?.remove();
      } catch {
        // 取消订阅失败只会多收几次已无人处理的进度事件。
      }
    };
  };
}
