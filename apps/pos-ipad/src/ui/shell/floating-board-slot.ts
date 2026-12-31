import { useLayoutEffect, useSyncExternalStore } from "react";

/**
 * 盖在所有页面之上的两块浮层：收银屏消息、充气提醒。同一时间只显示一块。
 *
 * - 大卡片：谁先弹谁占着，直到它自己不再要大卡片；同时要时消息优先。
 *   被挡住的那一块什么都不显示，等前一块处理完再出来，不会两张卡片叠在一起。
 * - 都只要提示条：顶栏只有一行，先显示消息那条。
 */
export type FloatingBoardOwner = "message" | "balloon";
export type FloatingBoardForm = "none" | "strip" | "card";

/** 也是同时要时的先后顺序。 */
const OWNERS: readonly FloatingBoardOwner[] = ["message", "balloon"];

export function createFloatingBoardSlots() {
  const wanted: Record<FloatingBoardOwner, FloatingBoardForm> = {
    balloon: "none",
    message: "none",
  };
  let cardHolder: FloatingBoardOwner | null = null;
  const listeners = new Set<() => void>();
  const first = (form: FloatingBoardForm) =>
    OWNERS.find((owner) => wanted[owner] === form) ?? null;

  return {
    request(owner: FloatingBoardOwner, form: FloatingBoardForm): void {
      if (wanted[owner] === form) return;
      wanted[owner] = form;
      if (cardHolder === null || wanted[cardHolder] !== "card") {
        cardHolder = first("card");
      }
      for (const listener of [...listeners]) listener();
    },
    /** 这一块现在能不能显示。 */
    isVisible(owner: FloatingBoardOwner): boolean {
      return cardHolder === null ? first("strip") === owner : cardHolder === owner;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// 模块级单例：两块浮层各挂各的，没有共同的父组件可以传。
const slots = createFloatingBoardSlots();

/** 报上自己现在想要的形态，返回能不能显示。卸载时自动让出。 */
export function useFloatingBoardSlot(
  owner: FloatingBoardOwner,
  form: FloatingBoardForm,
): boolean {
  useLayoutEffect(() => {
    slots.request(owner, form);
  }, [form, owner]);
  useLayoutEffect(() => () => slots.request(owner, "none"), [owner]);
  const read = () => slots.isVisible(owner);
  return useSyncExternalStore(slots.subscribe, read, read);
}
