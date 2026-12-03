// 打包入口：仓库订货网页窗口里的键盘模式（HID）扫码枪识别，由 scripts/build-ordering-shop-scan.mjs 打成一段注入脚本。
//
// 中文注释：
// 1. 网页拿着键盘焦点时，扫码枪敲的键进的是网页，App 的隐藏输入框收不到；所以在网页里识别。
// 2. 识别逻辑直接用浏览器订货插件的 barcode-scan.js（供应商订货助手页签同款）：
//    中途停顿 300ms 内最多续拼 2 次；断得更久就整枪作废，不会拿后半截残码去查；
//    只认回车 / Tab 收尾的完整条码，识别后拦下回车并把已写进输入框的条码字符还原。
// 3. 识别出的整码发给 App，由订货工作台按当前页签分发（与蓝牙扫码枪同一条路径）。
import { attachBarcodeScanner } from '../../../../../supplier-order-extension/src/lib/barcode-scan.js';

// 与 src/features/ordering/ordering-config.ts 的 ORDERING_SCAN_CHANNEL 保持一致（测试校验）。
const SCAN_CHANNEL = 'hb-ordering-scan';
// 货号最短 4 位；插件默认 8 位是按零售条码定的，仓库订货也会扫货号标签。
const MIN_CODE_LENGTH = 4;

(function () {
  // 同一页面只挂一次：页面脚本执行前就注入，SPA 内跳转不会重复执行，整页刷新会重新挂。
  if (window.__hbOrderingShopScan) return;
  Object.defineProperty(window, '__hbOrderingShopScan', {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  attachBarcodeScanner(window, {
    detectorOptions: { minLength: MIN_CODE_LENGTH },
    onScan(code) {
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({ channel: SCAN_CHANNEL, barcode: code }));
      } catch {
        // App 桥不在（不是在订货模式里打开）时什么也不做。
      }
    },
  });
})();
