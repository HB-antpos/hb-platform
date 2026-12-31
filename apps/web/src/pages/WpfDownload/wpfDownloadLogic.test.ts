import assert from 'node:assert/strict'

import { buildWpfDownloadUrl, shouldAutoDownloadWpf, WPF_DOWNLOAD_PATH } from './wpfDownloadLogic'

// ===== 下载地址：服务端 302 到当前生产策略的安装程序 =====
assert.equal(WPF_DOWNLOAD_PATH, '/api/wpf-app-releases/latest/download')
assert.equal(
  buildWpfDownloadUrl('', 'https://hotbargain.vip'),
  'https://hotbargain.vip/api/wpf-app-releases/latest/download',
  '没有配置 API 域名时用当前站点',
)
assert.equal(
  buildWpfDownloadUrl(' https://api.example.test/ ', 'https://hotbargain.vip'),
  'https://api.example.test/api/wpf-app-releases/latest/download',
  '配置了 API 域名就用它，并去掉首尾空白与末尾斜杠',
)
assert.equal(buildWpfDownloadUrl(undefined, 'https://hotbargain.vip/').startsWith('https://hotbargain.vip/api/'), true)

// ===== 只有 Windows 电脑自动下载 =====
const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0'
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
const WINDOWS_PHONE_UA = 'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/52.0.2743.116 Mobile Safari/537.36 Edge/15.14977'

assert.equal(shouldAutoDownloadWpf({ userAgent: WINDOWS_UA, platform: 'Win32' }), true)
assert.equal(shouldAutoDownloadWpf({ userAgent: MAC_UA, platform: 'MacIntel' }), false, 'Mac 装不了 .exe')
assert.equal(shouldAutoDownloadWpf({ userAgent: IPHONE_UA }), false, '手机打开只显示说明')
assert.equal(shouldAutoDownloadWpf({ userAgent: ANDROID_UA }), false)
assert.equal(shouldAutoDownloadWpf({ userAgent: WINDOWS_PHONE_UA }), false)
assert.equal(shouldAutoDownloadWpf({}), false, '没有 UA 时不自动下载')

console.log('wpfDownloadLogic tests passed')
