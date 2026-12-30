/**
 * 面板关闭前的「草稿提交」登记表。
 *
 * CommitNumberField 只在失焦时提交输入；iOS 的小数键盘没有「完成」键，而底部弹层的「完成」按钮
 * 在滚动区外面，键盘开着时点它不会让输入框失焦，弹层直接卸载，刚输入的值就丢了，
 * 回到编辑页点「保存」发出去的还是旧值。所以弹层关闭前要先把所有输入框的草稿提交一遍。
 *
 * 每个输入框登记一个 flusher：没有草稿或提交成功返回 true，校验不通过返回 false（外层已显示原因）。
 * 同一时刻最多只有正在输入的那一个框有草稿（另一个框获得焦点前，前一个已经失焦提交），
 * 所以依次调用不会出现后一个提交覆盖前一个结果的情况。
 */
export type FieldFlusher = () => boolean;

export interface FieldFlushRegistry {
  /** 登记一个输入框的提交函数，返回注销函数（组件卸载时调用）。 */
  register(flusher: FieldFlusher): () => void;
  /** 提交全部草稿；任何一个校验不通过返回 false，调用方应保持面板打开让用户看到原因。 */
  flushAll(): boolean;
}

export function createFieldFlushRegistry(): FieldFlushRegistry {
  const flushers = new Set<FieldFlusher>();
  return {
    register(flusher) {
      flushers.add(flusher);
      return () => {
        flushers.delete(flusher);
      };
    },
    flushAll() {
      let ok = true;
      // 先拷贝一份：提交会触发重渲染，期间可能有输入框注销 / 重新登记。
      for (const flusher of [...flushers]) {
        if (!flusher()) ok = false;
      }
      return ok;
    },
  };
}
