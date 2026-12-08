/** 小票、客显、付款草稿和退款单都拒绝的控制字符：C0（含换行、回车、制表符）、DEL 与 C1。 */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/u;
const CONTROL_RUN_WITH_SPACES = /\s*[\u0000-\u001f\u007f-\u009f]+\s*/gu;

/**
 * 把商品名称整理成一行：控制字符连同两侧空白换成一个空格。
 *
 * 商品资料里有两百多个在用商品的名称中间带换行（从表格粘贴进来的）。目录和购物车照收，
 * 付款草稿却拒绝控制字符，结果是能加购、一点付款就失败，现金和刷卡都一样。
 *
 * 只动真的带控制字符的名称，其余原样返回（包括连续空格）；非字符串也原样返回，
 * 空名称、类型不对仍由各处原有校验拒绝，这里不放宽任何规则。
 */
export function printableProductName<T>(value: T): T | string {
  if (typeof value !== "string" || !CONTROL_CHARACTER.test(value)) return value;
  return value.replace(CONTROL_RUN_WITH_SPACES, " ").trim();
}

/**
 * 货号同样整理成一行；整理后什么都不剩就当作没有货号。
 * 商品编码和条码是上传、查价用的身份，不在这里改写。
 */
export function printableItemNumber<T>(value: T): T | string | null {
  const printable = printableProductName(value);
  return typeof printable === "string" && printable.trim() === "" ? null : printable;
}
