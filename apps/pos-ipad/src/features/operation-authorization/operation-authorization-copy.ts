import type { OperationAuthorizationFailureReason } from "./operation-authorization-service";

import { fillCopyTemplate } from "@/i18n/device-noun";

export type OperationAuthorizationLocale = "en" | "zh";

export type OperationAuthorizationCopyKey =
  | "eyebrow"
  | "title"
  | "description"
  | "requestedAction"
  | "paymentRecoveryPaid"
  | "paymentRecoveryUnpaid"
  | "paymentRecoveryUncertain"
  | "paymentRecoverySquareRefundOtherwise"
  | "paymentRecoveryZellerLateApproval"
  | "paymentTenderVoidUnreleased"
  | "returnResolveUnknownRefund"
  | "cashIn"
  | "cashOut"
  | "cashMovementVoid"
  | "specialProductsAddToCart"
  | "specialProductsDownload"
  | "specialProductsAdd"
  | "specialProductsRemove"
  | "specialProductsReorder"
  | "specialProductsMoveToCategory"
  | "specialProductsOrganize"
  | "inputLabel"
  | "inputHint"
  | "keyboard"
  | "privacy"
  | "cancel"
  | "submit"
  | "verifying"
  | "barcodeRequired"
  | "authenticationFailed"
  | "permissionDenied"
  | "identityMismatch"
  | "ticketInvalid"
  | "validationFailed";

const COPY: Readonly<
  Record<OperationAuthorizationLocale, Readonly<Record<OperationAuthorizationCopyKey, string>>>
> = {
  en: {
    eyebrow: "SUPERVISOR APPROVAL",
    title: "Approval required",
    description:
      "Scan an authorized supervisor barcode to continue this operation.",
    requestedAction: "Requested action: {{action}}",
    paymentRecoveryPaid: "Manually confirm card payment received",
    paymentRecoveryUnpaid: "Manually confirm no card payment",
    paymentRecoveryUncertain: "Keep card payment awaiting verification",
    paymentRecoverySquareRefundOtherwise: "Confirm rejected Square refund was refunded another way",
    paymentRecoveryZellerLateApproval: "Confirm late Zeller result was checked and dealt with",
    paymentTenderVoidUnreleased: "Void blocked gift card tender",
    returnResolveUnknownRefund: "Resolve an unknown card refund",
    cashIn: "Put cash into the drawer (cash in)",
    cashOut: "Take cash out of the drawer (cash out)",
    cashMovementVoid: "Void a cash in / cash out record",
    specialProductsAddToCart: "Add a special product to the cart",
    specialProductsDownload: "Download special product updates",
    specialProductsAdd: "Add a special product",
    specialProductsRemove: "Remove a special product",
    specialProductsReorder: "Reorder special products",
    specialProductsMoveToCategory: "Move a special product to another category",
    specialProductsOrganize: "Organize special products",
    inputLabel: "Supervisor barcode",
    inputHint: "Scan supervisor barcode",
    keyboard: "Keyboard",
    privacy:
      "The barcode is masked, used only for this approval, and cleared immediately after submission.",
    cancel: "Cancel",
    submit: "Verify supervisor",
    verifying: "Verifying…",
    barcodeRequired: "Scan a supervisor barcode to continue.",
    authenticationFailed:
      "The barcode was not accepted. Check it and scan again.",
    permissionDenied:
      "This supervisor cannot approve the requested operation.",
    identityMismatch:
      "The supervisor must be authorized for this store and {{device}}.",
    ticketInvalid:
      "The supervisor authorization is not currently valid. Scan another authorized barcode.",
    validationFailed:
      "Approval could not be verified safely. Please scan again or cancel.",
  },
  zh: {
    eyebrow: "主管授权",
    title: "此操作需要主管批准",
    description: "请扫描具有相应权限的主管条码后继续。",
    requestedAction: "申请操作：{{action}}",
    paymentRecoveryPaid: "人工确认刷卡已收款",
    paymentRecoveryUnpaid: "人工确认刷卡未扣款",
    paymentRecoveryUncertain: "保留刷卡待核实状态",
    paymentRecoverySquareRefundOtherwise: "确认被拒的 Square 退款已用其他方式退给顾客",
    paymentRecoveryZellerLateApproval: "确认迟到的 Zeller 刷卡结果已核对处理",
    paymentTenderVoidUnreleased: "作废已阻断的购物券付款",
    returnResolveUnknownRefund: "主管结案：退款结果未知",
    cashIn: "向钱箱存入现金",
    cashOut: "从钱箱取出现金",
    cashMovementVoid: "冲正现金存入 / 取出记录",
    specialProductsAddToCart: "把特殊商品加入购物车",
    specialProductsDownload: "下载特殊商品更新",
    specialProductsAdd: "添加特殊商品",
    specialProductsRemove: "取消特殊商品标记",
    specialProductsReorder: "调整特殊商品顺序",
    specialProductsMoveToCategory: "把特殊商品移到其他分类",
    specialProductsOrganize: "整理特殊商品",
    inputLabel: "主管条码",
    inputHint: "扫描主管条码",
    keyboard: "键盘",
    privacy: "条码会被遮罩，仅用于本次授权，并在提交后立即清除。",
    cancel: "取消",
    submit: "核验主管",
    verifying: "正在核验…",
    barcodeRequired: "请扫描主管条码后继续。",
    authenticationFailed: "条码未获接受，请检查后重新扫描。",
    permissionDenied: "该主管没有批准此操作的权限。",
    identityMismatch: "主管必须已获当前门店和这台 {{device}} 的授权。",
    ticketInvalid: "主管授权当前无效，请扫描其他已授权条码。",
    validationFailed: "无法安全核验此次授权，请重新扫描或取消。",
  },
};

export function resolveOperationAuthorizationLocale(
  locale: string | null | undefined,
): OperationAuthorizationLocale {
  return locale?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function operationAuthorizationText(
  locale: OperationAuthorizationLocale,
  key: OperationAuthorizationCopyKey,
  values?: Readonly<Record<string, string | number>>,
): string {
  return fillCopyTemplate(COPY[locale][key], locale, values);
}

export function operationAuthorizationActionCopyKey(
  action: string,
  screen?: string,
): OperationAuthorizationCopyKey | null {
  // 特殊商品页沿用 WPF 的动作名（add / remove / download …），这些词太通用，要带上页面一起认。
  if (screen === "special-products") {
    switch (action) {
      case "add-to-cart":
        return "specialProductsAddToCart";
      case "download":
        return "specialProductsDownload";
      case "add":
        return "specialProductsAdd";
      case "remove":
        return "specialProductsRemove";
      case "move":
      case "move-up":
      case "move-down":
      case "move-front":
        return "specialProductsReorder";
      case "move-to-category":
        return "specialProductsMoveToCategory";
      case "enter-edit-mode":
        return "specialProductsOrganize";
      default:
        return null;
    }
  }
  switch (action) {
    case "payment-recovery-paid":
      return "paymentRecoveryPaid";
    case "payment-recovery-unpaid":
      return "paymentRecoveryUnpaid";
    case "payment-recovery-uncertain":
      return "paymentRecoveryUncertain";
    case "payment-recovery-square-refund-otherwise":
      return "paymentRecoverySquareRefundOtherwise";
    case "payment-recovery-zeller-late-approval":
      return "paymentRecoveryZellerLateApproval";
    case "payment-tender-void-unreleased":
      return "paymentTenderVoidUnreleased";
    case "resolve-unknown-refund":
      return "returnResolveUnknownRefund";
    case "cash-in":
      return "cashIn";
    case "cash-out":
      return "cashOut";
    case "cash-movement-void":
      return "cashMovementVoid";
    default:
      return null;
  }
}

export function operationAuthorizationFailureCopyKey(
  reason: OperationAuthorizationFailureReason,
): OperationAuthorizationCopyKey {
  switch (reason) {
    case "AUTHENTICATION_FAILED":
      return "authenticationFailed";
    case "PERMISSION_DENIED":
    case "EMERGENCY_OVERRIDE_DENIED":
      return "permissionDenied";
    case "STORE_OR_DEVICE_MISMATCH":
    case "AUTHORIZER_IDENTITY_INVALID":
      return "identityMismatch";
    case "AUTHORIZATION_TICKET_INVALID":
      return "ticketInvalid";
    case "AUTHORIZATION_VALIDATION_FAILED":
    case "NO_ACTIVE_CASHIER":
    case "ACTION_ID_CONFLICT":
    case "ANOTHER_AUTHORIZATION_PENDING":
    case "CANCELLED":
    case "REVOKED":
      return "validationFailed";
  }
}
