/**
 * 正在登记预定或改取货时间：这时来了提醒只出提示条，不弹窗盖住填到一半的内容。
 * 模块级标记：提醒挂在路由栈之外，登记页在路由栈里，两边没有共同的父组件可以传。
 */
let editing = 0;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of [...listeners]) listener();
}

/** 开始编辑；返回的函数在离开时调用一次，多调无害。 */
export function beginBalloonBookingEditing(): () => void {
  editing += 1;
  publish();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    editing -= 1;
    publish();
  };
}

export function isBalloonBookingEditing(): boolean {
  return editing > 0;
}

export function subscribeBalloonBookingEditing(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
