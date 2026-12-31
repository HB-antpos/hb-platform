/** 员工收银条码的固定位数（EAN-13 长度；能登录的员工码都是 13 位纯数字）。 */
const CASHIER_BARCODE_LENGTH = 13;

/**
 * 还原扫码枪「一码连读两遍」的登录输入，只保留第一遍。
 *
 * 收银页的扫码会经过 HidScannerRouter 的同码连读过滤，登录页的可见输入框不经过它。
 * 第一遍的回车处理得慢时，第二遍的数字已经进了输入框，提交内容就成了「整码 + 整码」
 * 或「整码 + 第二遍开头几位」（线上出现过 26、15、14 位），服务端查不到而拒绝。
 *
 * 只处理「超过 13 位的纯数字，且 13 位之后逐位重复前面」的内容：
 * 正常 13 位条码（哪怕首尾数字相同）、两个不同的码、紧急登录二维码都原样返回。
 */
export function collapseRepeatedCashierScan(value: string): string {
  const text = value.trim();
  if (text.length <= CASHIER_BARCODE_LENGTH || !/^[0-9]+$/u.test(text)) {
    return value;
  }
  for (let index = CASHIER_BARCODE_LENGTH; index < text.length; index += 1) {
    if (text[index] !== text[index - CASHIER_BARCODE_LENGTH]) return value;
  }
  return text.slice(0, CASHIER_BARCODE_LENGTH);
}
