/**
 * 宽屏内容栏（纯逻辑，不依赖 React Native，便于单测）。
 *
 * iPad 上页面不再铺满整屏，而是居中成一条有上限的内容栏。
 * 上限取 680：与底部弹层（BusinessSheet / StorePickerModal 等）和设置页已有的限宽一致，
 * 页面与弹层的左右边正好对齐，不另起一个新数字。
 */
export const WIDE_CONTENT_MAX_WIDTH = 680;

/**
 * 页面实际可用的内容宽度。
 * - 不限宽的设备（iPhone、安卓、按 iPhone 兼容模式运行的旧 iPad 包）：就是窗口宽度；
 * - 限宽的设备（原生运行的 iPad）：窗口宽度与内容栏上限取小。iPad 分屏 / 窗口化把窗口拉窄时自动回到窗口宽度。
 *
 * 页面里按「宽度够不够」切换布局的判断（例如首页商品两列）要用这个值，而不是窗口宽度，
 * 否则窗口很宽、内容栏却只有 680 时会误判成宽屏。
 */
export function resolveContentWidth(windowWidth: number, constrained: boolean): number {
  if (!constrained) {
    return windowWidth;
  }
  return Math.min(windowWidth, WIDE_CONTENT_MAX_WIDTH);
}
