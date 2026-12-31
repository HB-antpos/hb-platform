// React Native 0.88（Expo SDK 58）把 InteractionManager 从核心里删掉了：生产包里取到 undefined，
// 开发包里一访问就抛错。官方建议改用 requestIdleCallback。
// 这里沿用原来「等当前这一轮渲染 / 动画让出 JS 线程后再执行」的用法，并保留可取消的句柄，
// 调用点（无障碍焦点回落、弹窗展示完成后的测量）只换函数名，不改结构。
export type AfterInteractionsTask = { cancel: () => void };

export function runAfterInteractions(callback: () => void): AfterInteractionsTask {
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(() => callback());
    return { cancel: () => cancelIdleCallback(handle) };
  }
  // 没有空闲回调的环境（如 Node 测试）退回到下一轮宏任务。
  const timer = setTimeout(callback, 0);
  return { cancel: () => clearTimeout(timer) };
}
