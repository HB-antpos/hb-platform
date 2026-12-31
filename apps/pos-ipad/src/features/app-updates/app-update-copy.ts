import type { AppUpdateRestartDecision } from "./app-update-coordinator";

export const appUpdateEnglishCopy = {
  "eyebrow.optional": "NEW VERSION",
  "eyebrow.required": "HB POS UPDATE",
  "optional.nativeTitle": "A new App Store version is available",
  "optional.otaTitle": "A new HB POS update is available",
  "required.nativeTitle": "Update HB POS to continue",
  "required.otaTitle": "Finish this HB POS update to continue",
  "optional.body":
    "You can update now or continue working and choose Later.",
  "required.body":
    "This terminal is safe to update. Sales pages stay locked until the update finishes.",
  "required.postponableBody":
    "The last sale is finished, so this terminal is ready to update. If you're busy, postpone it and HB POS will remind you later.",
  "required.noPostponesLeft": "No postpones left. Update now to keep selling.",
  "action.openStore": "Open App Store",
  "action.installOta": "Install update",
  "action.working": "Updating…",
  "action.later": "Later",
  "action.settings": "Settings",
  "action.support": "Update support",
  "action.registration": "Device registration",
  "error.notSafe":
    "Finish the current sale or payment recovery before updating.",
  "error.unavailable":
    "The verified update is not available yet. Check the network and try again.",
  "restartPending.title": "Update downloaded. Reopen HB POS to finish",
  "restartPending.body":
    "Swipe up from the bottom to open the app switcher, close HB POS, then open it again. The update takes effect on the next launch and all data on this terminal is kept.",
  "restartPending.restartTitle": "Update downloaded. Restart HB POS to finish",
  "restartPending.restartBody":
    "Tap Restart now to switch to the new version in a few seconds; all data on this terminal is kept. If you don't restart now, the update also takes effect the next time HB POS opens.",
  "action.restartNow": "Restart now",
  "action.restarting": "Restarting…",
  "error.restartFailed":
    "Restart failed. Swipe up from the bottom, close HB POS, then open it again.",
  "error.busy": "HB POS is syncing data. Try again in a few seconds.",
  "action.downloading": "Downloading…",
  "progress.downloading": "Downloading the new version",
  "apk.title": "New HB POS installer downloaded",
  "apk.body":
    "Tap Install and confirm in the Android installer. When it finishes, tap Open to return to HB POS. Data, device registration and Bluetooth pairing are all kept.",
  "action.install": "Install",
  "action.installing": "Opening installer…",
  "error.installPermission":
    "In the settings page that just opened, allow HB POS to install unknown apps, then come back and tap Install.",
  "error.installFailed":
    "The installer failed verification. It was removed and will download again.",
  "blocked.active-cart":
    "The current sale still has items. Take payment or clear the cart, then update.",
  "blocked.unresolved-payment": "A payment on this terminal is still unresolved.",
  "blocked.pending-durable-write":
    "Local data is still being saved. Try again in a few seconds.",
  "blocked.recovery-required": "A return on this terminal still needs recovery.",
  "blocked.fulfilment-in-flight":
    "Printing or the cash drawer is still working. Try again shortly.",
  "blocked.invalid-safety-snapshot":
    "Could not confirm that this terminal is idle.",
  "blockDetail.payment-draft-recovery": "Open Payment recovery to finish it.",
  "blockDetail.payment-voucher-reversal":
    "A voucher reversal is unfinished. Open the payment page to retry it.",
  "blockDetail.payment-linkly-ack":
    "A Linkly card payment is waiting for terminal confirmation. Keep the network on and try again shortly.",
  "blockDetail.payment-check-failed": "Payment status could not be read.",
  "blockDetail.installment-payment":
    "An installment payment needs recovery. Open Installments to finish it.",
  "blockDetail.installment-lifecycle":
    "An installment action is unfinished. Open Installments to finish it.",
  "blockDetail.installment-ack":
    "An installment payment is waiting for provider confirmation. Keep the network on and try again shortly.",
  "blockDetail.installment-parked":
    "A parked installment action is still unfinished. Open Payment recovery and finish it in the Installments section.",
  "blockDetail.installment-check-failed": "Installment status could not be read.",
  "blockDetail.return-recovery": "Open Returns to finish the recovery.",
  "blockDetail.return-check-failed": "Return status could not be read.",
  "apk.requiredTitle": "Install the new HB POS version to keep selling",
  "apk.requiredBody":
    "This version is no longer supported. Tap Install and confirm in the Android installer. When it finishes, tap Open to return to HB POS. Data, device registration and Bluetooth pairing are all kept.",
  "action.postpone": "Remind me in 30 min",
  "apk.postponesLeft": "You can postpone {count} more time(s).",
  "apk.noPostponesLeft": "No postpones left. Install now to keep selling.",
} as const;

export type AppUpdateCopyKey = keyof typeof appUpdateEnglishCopy;

export const appUpdateChineseCopy: Record<
  AppUpdateCopyKey,
  string
> = {
  "eyebrow.optional": "发现新版",
  "eyebrow.required": "应用更新",
  "optional.nativeTitle": "发现 App Store 新版本",
  "optional.otaTitle": "发现 HB POS 新版本",
  "required.nativeTitle": "更新 HB POS 后才能继续",
  "required.otaTitle": "完成 HB POS 更新后才能继续",
  "optional.body": "可以立即更新，也可选择稍后并继续当前工作。",
  "required.body": "当前交易已安全收口，升级完成前业务页面保持锁定。",
  "required.postponableBody":
    "当前交易已经收完，可以更新了。正忙的话可以先推迟，稍后会再提醒。",
  "required.noPostponesLeft": "推迟次数已用完，请现在更新后继续收银。",
  "action.openStore": "打开 App Store",
  "action.installOta": "安装更新",
  "action.working": "正在更新…",
  "action.later": "稍后",
  "action.settings": "设置",
  "action.support": "更新支持",
  "action.registration": "设备注册",
  "error.notSafe": "请先完成当前交易或支付恢复，再执行更新。",
  "error.unavailable": "已验证的更新暂不可用，请检查网络后重试。",
  "restartPending.title": "更新已下载，重开 HB POS 后生效",
  "restartPending.body":
    "从屏幕底部上滑打开多任务界面，关闭 HB POS 后重新打开，更新会在下次启动时生效，本机数据全部保留。",
  "restartPending.restartTitle": "更新已下载，重启 HB POS 后生效",
  "restartPending.restartBody":
    "点「立即重启」几秒内换上新版本，本机数据全部保留；暂不重启的话，下次打开 HB POS 时也会自动生效。",
  "action.restartNow": "立即重启",
  "action.restarting": "正在重启…",
  "error.restartFailed": "重启失败，请从屏幕底部上滑关闭 HB POS 后重新打开。",
  "error.busy": "正在同步数据，请稍等几秒再试。",
  "action.downloading": "正在下载…",
  "progress.downloading": "正在下载新版本",
  "apk.title": "新版安装包已下载好",
  "apk.body":
    "点「安装」后在系统安装器里再确认一次；装好后点「打开」回到 HB POS，本机数据、设备注册和蓝牙配对全部保留。",
  "action.install": "安装",
  "action.installing": "正在打开安装器…",
  "error.installPermission":
    "请在刚打开的系统设置里允许 HB POS「安装未知应用」，返回后再点「安装」。",
  "error.installFailed": "安装包校验没有通过，已删除并会重新下载。",
  "blocked.active-cart": "当前交易里还有商品，收完款或清空购物车后再更新。",
  "blocked.unresolved-payment": "本机还有未结清的付款。",
  "blocked.pending-durable-write": "本机数据还在保存，请稍等几秒再试。",
  "blocked.recovery-required": "本机还有退货需要恢复。",
  "blocked.fulfilment-in-flight": "小票打印或钱箱还在进行，请稍后再试。",
  "blocked.invalid-safety-snapshot": "无法确认本机是否空闲。",
  "blockDetail.payment-draft-recovery": "请打开「支付恢复中心」处理。",
  "blockDetail.payment-voucher-reversal": "有礼券撤销没完成，请进入付款页重试撤销。",
  "blockDetail.payment-linkly-ack": "有一笔 Linkly 刷卡在等终端确认，请保持联网稍后再试。",
  "blockDetail.payment-check-failed": "读取付款状态失败。",
  "blockDetail.installment-payment": "有分期付款待恢复，请打开「分期管理」处理。",
  "blockDetail.installment-lifecycle": "有分期操作没完成，请打开「分期管理」处理。",
  "blockDetail.installment-ack": "有分期付款在等支付方确认，请保持联网稍后再试。",
  "blockDetail.installment-parked": "有已移交的分期操作还没处理完，请打开「恢复中心」的「分期」分组处理。",
  "blockDetail.installment-check-failed": "读取分期状态失败。",
  "blockDetail.return-recovery": "请打开「退货」完成恢复。",
  "blockDetail.return-check-failed": "读取退货状态失败。",
  "apk.requiredTitle": "安装新版 HB POS 后才能继续收银",
  "apk.requiredBody":
    "当前版本已停止支持。点「安装」后在系统安装器里再确认一次；装好后点「打开」回到 HB POS，本机数据、设备注册和蓝牙配对全部保留。",
  "action.postpone": "30 分钟后再提醒",
  "apk.postponesLeft": "还可以推迟 {count} 次。",
  "apk.noPostponesLeft": "推迟次数已用完，请现在安装后继续收银。",
};

/**
 * 安卓平板关闭 App 的手势与 iPad 不同（最近任务键 / 底部上滑停住，再把 App 划掉），
 * 只覆盖「手动重开」相关的两句；其余文案两端一致。
 */
const appUpdateAndroidEnglishOverrides: Readonly<
  Partial<Record<AppUpdateCopyKey, string>>
> = {
  "restartPending.body":
    "Open Recent apps (tap the Recents button, or swipe up from the bottom and hold), swipe HB POS away, then open it again. The update takes effect on the next launch and all data on this terminal is kept.",
  "error.restartFailed":
    "Restart failed. Close HB POS from Recent apps, then open it again.",
};

const appUpdateAndroidChineseOverrides: Readonly<
  Partial<Record<AppUpdateCopyKey, string>>
> = {
  "restartPending.body":
    "打开最近任务（点导航栏的最近任务键，或从屏幕底部上滑并停住），划掉 HB POS 后重新打开，更新会在下次启动时生效，本机数据全部保留。",
  "error.restartFailed": "重启失败，请在最近任务里划掉 HB POS 后重新打开。",
};

export function resolveAppUpdateCopy(
  language?: string,
  platform: "ios" | "android" = "ios",
): Readonly<Record<AppUpdateCopyKey, string>> {
  const chinese = language?.toLowerCase().startsWith("zh") === true;
  const base = chinese ? appUpdateChineseCopy : appUpdateEnglishCopy;
  if (platform !== "android") return base;
  return Object.freeze({
    ...base,
    ...(chinese
      ? appUpdateAndroidChineseOverrides
      : appUpdateAndroidEnglishOverrides),
  });
}

/**
 * 「立即重启 / 安装」被安全检查拦下时的具体说明：原因一句 + 去哪里处理一句 + 原因代码。
 * 代码供门店截图报障时直接对上中心日志；拿不到具体原因时退回通用提示。
 */
export function describeRestartBlock(
  copy: Readonly<Record<AppUpdateCopyKey, string>>,
  decision: AppUpdateRestartDecision | null,
): string {
  if (!decision || decision.canRestart) return copy["error.notSafe"];
  const reasonText = copy[`blocked.${decision.reason}` as AppUpdateCopyKey] as
    | string
    | undefined;
  if (!reasonText) return copy["error.notSafe"];
  const detail = decision.detail ?? null;
  const detailText = detail
    ? (copy[`blockDetail.${detail}` as AppUpdateCopyKey] as string | undefined) ?? ""
    : "";
  const code = detail ?? decision.reason;
  return `${[reasonText, detailText].filter(Boolean).join(" ")} [${code}]`;
}
