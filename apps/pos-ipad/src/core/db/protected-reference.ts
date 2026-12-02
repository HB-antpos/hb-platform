/**
 * 受保护引用生成器的前缀包装。
 *
 * 背景（2026-12-02 POS_1042_0047 退货卡单的真正原因）：代金券准备 / 令牌 / 分期代金券持久化三个存储
 * 对「受保护引用」有格式要求——固定前缀（vpc_ / vpr_）、长度 ≥ 20、字符集 [A-Za-z0-9_-]，不满足就抛
 * TypeError（如「Voucher preparation reference is invalid.」）。但生产接线（expo-pos-runtime）传入的
 * 是裸 `Crypto.randomUUID()`，没有前缀；测试里一律用 `vpc_abcdefghijklmnop` 这类假值所以一直没暴露。
 * 结果：任何走到「准备代金券」的流程（代金券代替退款、代金券付款、分期代金券）都会在落库前抛错，
 * 退货被执行器吞成「结果未知」且永远恢复不了。
 *
 * 做法：在 PosDatabase 工厂这个唯一咽喉点统一包一层——裸 id 自动补前缀，已带前缀的原样返回
 * （测试里的假值不受影响）。存储自身的格式校验保持不变，作为最后一道闸门。
 */
export type ProtectedReferencePrefix = "vpc_" | "vpr_";

export function withProtectedReferencePrefix(
  createId: () => string,
  prefix: ProtectedReferencePrefix,
): () => string {
  return () => {
    const raw = createId().trim();
    return raw.startsWith(prefix) ? raw : `${prefix}${raw}`;
  };
}
