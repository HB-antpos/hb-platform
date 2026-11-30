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
  "error.downloadFailed":
    "The download didn't finish. Check the network, then tap Retry download.",
  "action.downloading": "Downloading…",
  "action.retryDownload": "Retry download",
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
  "error.downloadFailed": "下载没有完成，请检查网络后点「重试下载」。",
  "action.downloading": "正在下载…",
  "action.retryDownload": "重试下载",
  "progress.downloading": "正在下载新版本",
  "apk.title": "新版安装包已下载好",
  "apk.body":
    "点「安装」后在系统安装器里再确认一次；装好后点「打开」回到 HB POS，本机数据、设备注册和蓝牙配对全部保留。",
  "action.install": "安装",
  "action.installing": "正在打开安装器…",
  "error.installPermission":
    "请在刚打开的系统设置里允许 HB POS「安装未知应用」，返回后再点「安装」。",
  "error.installFailed": "安装包校验没有通过，已删除并会重新下载。",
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
