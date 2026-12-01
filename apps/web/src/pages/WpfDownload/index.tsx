import { WindowsOutlined } from '@ant-design/icons'
import { Button } from 'antd'
import { useEffect, useMemo } from 'react'

import { buildWpfDownloadUrl, shouldAutoDownloadWpf } from './wpfDownloadLogic'

// 与 /app 下载页共用一套公开页样式（类名 app-download- 前缀）。
import '../AppDownload/appDownload.css'

const PAGE_TITLE = 'Download HB POS for Windows'

/**
 * WPF 收银端下载短链（免登录、英文，与 /app 一致）。门店电脑浏览器输入 hotbargain.vip/wpf：
 * Windows 上自动开始下载当前正式版安装程序，页面始终留一个手动按钮，下载被拦截时还能点。
 * 下载响应不会让页面跳走，所以说明文字会一直留在屏幕上，顺带提示未签名安装程序怎么放行。
 */
export default function WpfDownloadPage() {
  const downloadUrl = useMemo(
    () => buildWpfDownloadUrl(import.meta.env.VITE_API_BASE_URL, window.location.origin),
    [],
  )
  const autoDownload = useMemo(() => shouldAutoDownloadWpf(window.navigator), [])

  useEffect(() => {
    // 公开页不该被搜索引擎收录。
    const robots = document.createElement('meta')
    robots.name = 'robots'
    robots.content = 'noindex,nofollow'
    document.head.append(robots)
    const previousTitle = document.title
    document.title = `${PAGE_TITLE} | Hot Bargain`
    return () => {
      robots.remove()
      document.title = previousTitle
    }
  }, [])

  useEffect(() => {
    if (autoDownload) window.location.replace(downloadUrl)
  }, [autoDownload, downloadUrl])

  return (
    <main className="app-download-page">
      <section className="app-download-card">
        <h1 className="app-download-title">{PAGE_TITLE}</h1>
        <p className="app-download-sub">
          {autoDownload
            ? 'Starting the download of the latest installer…'
            : 'Open this link on the store’s Windows computer to install HB POS.'}
        </p>
        <div className="app-download-actions">
          <Button type="primary" size="large" icon={<WindowsOutlined />} href={downloadUrl}>
            Download installer
          </Button>
        </div>
        <p className="app-download-note">
          {autoDownload ? 'If the download does not start, click the button above. ' : ''}
          If Windows shows “Windows protected your PC”, click More info, then Run anyway.
        </p>
      </section>
    </main>
  )
}
