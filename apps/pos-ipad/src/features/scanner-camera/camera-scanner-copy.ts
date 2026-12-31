import type { ScannerCaptureContext } from "@/core/peripherals/scanner";
import { fillCopyTemplate } from "@/i18n/device-noun";

export const cameraScannerEnglishCopy = {
  "header.eyebrow": "Camera scan",
  "description": "Keep the barcode inside the frame. A successful scan returns to the current task immediately.",
  "description.cashier-login": "Hold your cashier barcode or QR code inside the frame. You will be signed in as soon as it is read.",
  "preview.label": "Camera barcode preview",
  "action.closeLabel": "Close camera scanner",
  "action.cancel": "Cancel",
  "action.switchCamera": "Switch camera",
  "inline.header.eyebrow": "Continuous scan",
  "inline.action.closeLabel": "Close continuous camera scanner",
  "inline.status.ready": "Ready to scan",
  "inline.status.verifying": "Verifying barcode",
  "inline.status.submitted": "Barcode submitted",
  "inline.status.failed": "Unable to submit",
  "permission.denied.title": "Camera permission denied",
  "permission.denied.body": "Allow Camera in {{device}} Settings, then try again. Manual entry is not used as a substitute for scanning.",
  "permission.denied.body.cashier-login": "Allow Camera for this app in {{device}} Settings, then try again. You can also close this window and sign in with the scanner or keyboard.",
  "unavailable.title": "Camera unavailable",
  "unavailable.body": "This device or Development Build has no camera scanning capability, so no barcode will be delivered.",
  "unavailable.body.cashier-login": "The camera on this {{device}} could not be opened. Close this window and sign in with the scanner or keyboard.",
  "permission.required.title": "Camera permission required",
  "permission.required.body": "Camera access is used only while scanning.",
  // App Store 审核 5.1.1(iv)：系统权限弹窗之前的说明页，按钮不能写「允许」这类引导授权的词，
  // 只能用「继续」这种中性说法，让用户在系统弹窗里自己决定。
  "action.continue": "Continue",
  "checking": "Checking camera",
  "starting": "Starting camera",
  "context.cashier-login": "Cashier sign-in",
  "context.dialog": "Dialog scan",
  "context.device-activation": "Device registration code",
  "context.scanner-test": "Scanner test",
  "context.emergency-qr": "Emergency QR",
  "context.product": "Product barcode",
  "context.product-search": "Product search",
  "context.supervisor-authorization": "Supervisor authorization",
} as const;

export type CameraScannerCopyKey = keyof typeof cameraScannerEnglishCopy;

const cameraScannerChineseCopy = {
  "header.eyebrow": "相机扫码",
  "description": "请将条码置于取景框内；成功后会立即返回当前操作。",
  "description.cashier-login": "请将收银员条码或二维码置于取景框内，识别后自动登录。",
  "preview.label": "相机条码取景",
  "action.closeLabel": "关闭相机扫码",
  "action.cancel": "取消",
  "action.switchCamera": "切换镜头",
  "inline.header.eyebrow": "连续扫码",
  "inline.action.closeLabel": "关闭连续相机扫码",
  "inline.status.ready": "准备扫码",
  "inline.status.verifying": "正在核验",
  "inline.status.submitted": "条码已提交",
  "inline.status.failed": "未能提交",
  "permission.denied.title": "相机权限已被拒绝",
  "permission.denied.body": "请在 {{device}} 设置中允许相机后重试；不会使用手动输入替代扫码。",
  "permission.denied.body.cashier-login": "请在 {{device}} 设置中允许本应用使用相机后重试；也可以关闭此窗口，改用扫码枪或键盘登录。",
  "unavailable.title": "相机不可用",
  "unavailable.body": "此设备或 Development Build 未提供相机扫码能力；为防止误入账，本次不会交付任何条码。",
  "unavailable.body.cashier-login": "这台 {{device}} 的相机打不开。请关闭此窗口，改用扫码枪或键盘登录。",
  "permission.required.title": "需要相机权限",
  "permission.required.body": "相机只在本次扫码期间使用。",
  "action.continue": "继续",
  "checking": "正在检查相机",
  "starting": "正在启动相机",
  "context.cashier-login": "收银员登录",
  "context.dialog": "对话框扫码",
  "context.device-activation": "设备注册码",
  "context.scanner-test": "扫码测试",
  "context.emergency-qr": "紧急二维码",
  "context.product": "商品条码",
  "context.product-search": "商品搜索",
  "context.supervisor-authorization": "主管授权",
} as const satisfies Record<CameraScannerCopyKey, string>;

const cameraScannerCopy = {
  en: cameraScannerEnglishCopy,
  zh: cameraScannerChineseCopy,
} as const;

export type CameraScannerLocale = keyof typeof cameraScannerCopy;

export function resolveCameraScannerLocale(language?: string): CameraScannerLocale {
  return language?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function cameraScannerText(
  locale: CameraScannerLocale,
  key: CameraScannerCopyKey,
): string {
  return fillCopyTemplate(cameraScannerCopy[locale][key], locale);
}

export function cameraScannerContextCopyKey(
  context: ScannerCaptureContext,
): CameraScannerCopyKey {
  return `context.${context}`;
}
