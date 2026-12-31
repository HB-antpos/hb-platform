/**
 * 手动开箱返回 `not-found` 时一条指令都没发出，原因只能是本机设置：
 * 还没配置小票打印机，或「钱箱」开关没打开（新装机默认关闭，连接打印机不会自动打开它）。
 * 组合根把下面的原因码写进 `errorCode`，收银页据此告诉店员去哪里改。
 */
export const MANUAL_DRAWER_BLOCK_CODES = Object.freeze({
  printerMissing: "DRAWER_PRINTER_NOT_CONFIGURED",
  disabled: "DRAWER_DISABLED",
} as const);
