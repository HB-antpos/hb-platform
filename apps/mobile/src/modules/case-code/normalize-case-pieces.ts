/** 接口可能带 ApiResponse 外壳，也可能已由客户端拆开；不是正整数一律当没记过。 */
export function normalizeCasePieces(payload: unknown): number | null {
  const outer = payload as { data?: unknown; piecesPerCase?: unknown } | null | undefined;
  const body = (outer?.data ?? outer) as { piecesPerCase?: unknown } | null | undefined;
  const value = body?.piecesPerCase;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}
