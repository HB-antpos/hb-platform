/**
 * WPF 收银端下载短链页（/wpf）的纯逻辑。
 * 移动端「App 安装」页让门店在电脑浏览器输入 hotbargain.vip/wpf，由这个页面跳到匿名下载入口；
 * 服务端每次按当前生产更新策略 302 到安装程序，所以短链不用跟着版本改。
 */
import type { NavigatorLike } from '../AppDownload/appDownloadLogic'

export const WPF_DOWNLOAD_PATH = '/api/wpf-app-releases/latest/download'

/** 拼下载的绝对地址；配置了 API 域名就用它，否则用当前站点（与 /app 页同一规则）。 */
export function buildWpfDownloadUrl(apiBaseUrl: string | undefined, origin: string): string {
  const base = (apiBaseUrl ?? '').trim() || origin
  return `${base.replace(/\/+$/, '')}${WPF_DOWNLOAD_PATH}`
}

/**
 * 只有 Windows 电脑才自动开始下载：手机或 Mac 打开这个链接时装不了 .exe，
 * 只显示按钮和说明，避免白白下载几十 MB。
 */
export function shouldAutoDownloadWpf(nav: NavigatorLike): boolean {
  const userAgent = nav.userAgent ?? ''
  return /Windows NT/i.test(userAgent) && !/Windows Phone/i.test(userAgent)
}
