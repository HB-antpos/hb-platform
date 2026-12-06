// 远程照片的内存缓存（纯逻辑，不依赖 React Native，便于单测）。
// - 同一张图在本屏内只取一次：主后台每取一次都记一条「查看」审计，重复取会把查看次数虚增；
// - 图片只以 data: 地址放在内存里，交给 <Image> 显示：不进 react-query、不写文件、不落本机存储；
// - 离开页面（dispose）时取消在途请求、丢掉全部 data: 地址，之后才到的结果直接丢弃。
// 取图函数由外部注入：生产用 fetchDeviceAgentPhotoDataUri（外面包 iOS 系统 HTTP 缓存清理），测试用假函数。

export type DeviceAgentPhotoImageState =
  | { status: "loading" }
  | { status: "ready"; uri: string }
  | { status: "error"; error: unknown };

export interface DeviceAgentPhotoImageLoader {
  /** 开始取一张图；正在取或已经取到的不重复取，失败过的可以再取（用户点「重试」）。已释放后调用什么也不做。 */
  load: (photoId: string) => void;
  get: (photoId: string) => DeviceAgentPhotoImageState | undefined;
  /** 离开页面：取消在途请求、清空缓存。 */
  dispose: () => void;
}

export function createDeviceAgentPhotoImageLoader(options: {
  fetchImage: (photoId: string, signal: AbortSignal) => Promise<string>;
  /** 状态有变化（开始取、取到、失败）时通知界面重绘。 */
  onChange: () => void;
}): DeviceAgentPhotoImageLoader {
  const states = new Map<string, DeviceAgentPhotoImageState>();
  const controllers = new Map<string, AbortController>();
  let disposed = false;

  const settle = (photoId: string, controller: AbortController, state: DeviceAgentPhotoImageState) => {
    // 已释放，或这次请求已被取消（释放时取消）：结果丢弃，不再写回任何 data: 地址。
    if (disposed || controller.signal.aborted || controllers.get(photoId) !== controller) return;
    controllers.delete(photoId);
    states.set(photoId, state);
    options.onChange();
  };

  return {
    load(photoId) {
      if (disposed) return;
      const current = states.get(photoId);
      if (current && current.status !== "error") return;
      const controller = new AbortController();
      controllers.set(photoId, controller);
      states.set(photoId, { status: "loading" });
      options.onChange();
      let request: Promise<string>;
      try {
        request = options.fetchImage(photoId, controller.signal);
      } catch (error) {
        request = Promise.reject(error);
      }
      request.then(
        (uri) => settle(photoId, controller, { status: "ready", uri }),
        (error: unknown) => settle(photoId, controller, { status: "error", error }),
      );
    },
    get(photoId) {
      return disposed ? undefined : states.get(photoId);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      states.clear();
    },
  };
}
