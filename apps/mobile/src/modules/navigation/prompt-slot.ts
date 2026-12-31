// 自动弹出的提醒共用一个位置：价格提醒、贺卡任务同一时间只能有一个占着，不会叠在一起。
// 占位是同步的（不经过 React 状态），两边各自读完本机存储、前后脚要弹时也不会都弹出来。

export type PromptId = "price-reminder" | "seasonal-card-task";

let holder: PromptId | null = null;
const listeners = new Set<() => void>();

/** 占住位置；已被另一个提醒占着时返回 false，调用方这次不要弹、也不要记成已弹。 */
export function acquirePromptSlot(id: PromptId): boolean {
  if (holder && holder !== id) return false;
  if (!holder) {
    holder = id;
    listeners.forEach((listener) => listener());
  }
  return true;
}

export function releasePromptSlot(id: PromptId): void {
  if (holder !== id) return;
  holder = null;
  listeners.forEach((listener) => listener());
}

export const getPromptSlotHolder = (): PromptId | null => holder;

export function subscribePromptSlot(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
