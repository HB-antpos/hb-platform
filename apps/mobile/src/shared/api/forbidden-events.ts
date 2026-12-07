/**
 * 接口返回 403 的通知。请求层不依赖任何业务模块，只负责喊一声；
 * 目前由外壳订阅：有临时权限的人遇到 403，多半是刚下班或闭店，要重新拉菜单。
 */
type Listener = () => void;

const listeners = new Set<Listener>();

export function subscribeApiForbidden(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitApiForbidden() {
  listeners.forEach((listener) => listener());
}
