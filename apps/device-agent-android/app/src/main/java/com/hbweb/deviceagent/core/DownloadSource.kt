package com.hbweb.deviceagent.core

import java.net.URI
import java.net.URISyntaxException

/** 一个安装包从哪里下、要不要带管家凭据。 */
data class DownloadTarget(val url: String, val sendCredential: Boolean)

class UntrustedDownloadException(message: String) : Exception(message)

/**
 * 解析策略里的下载地址。
 *
 * 四项校验已经能保证装上的一定是我们签名的包；这里再限制来源是多一层防护：
 * 只从版本中心用的对象存储桶和总部接口下载，凭据也只发给总部接口。
 */
object DownloadSource {
  /** 版本中心安装包所在的对象存储桶，与收银 App 自更新信任的来源一致。 */
  const val ARTIFACT_BUCKET_ORIGIN = "https://hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com"

  /**
   * @param serverBaseUrl 总部接口地址，正式包固定为 https。
   * @param allowCleartextServer 只有调试包为真：允许总部接口是局域网里的 http 模拟服务。
   */
  fun resolve(app: AppPolicy, serverBaseUrl: String, allowCleartextServer: Boolean): DownloadTarget {
    val serverOrigin = originOf(serverBaseUrl)
      ?: throw UntrustedDownloadException("总部接口地址无效")
    if (!allowCleartextServer && !serverOrigin.startsWith("https://")) {
      throw UntrustedDownloadException("总部接口必须是 https")
    }
    if (app.url == null) {
      // 没给地址：走凭管家凭据下载的接口（公司版 RustDesk 的安装包不公开）。
      return DownloadTarget("$serverOrigin/api/device-agent/artifacts/${app.packageName}", sendCredential = true)
    }
    val origin = originOf(app.url) ?: throw UntrustedDownloadException("下载地址无效")
    return when (origin) {
      serverOrigin -> DownloadTarget(app.url, sendCredential = true)
      ARTIFACT_BUCKET_ORIGIN -> DownloadTarget(app.url, sendCredential = false)
      else -> throw UntrustedDownloadException("下载地址不在可信来源里：$origin")
    }
  }

  /** 取「协议://主机[:端口]」；带账号口令、片段或不是 http(s) 的地址一律不认。 */
  fun originOf(url: String): String? {
    val uri = try {
      URI(url)
    } catch (error: URISyntaxException) {
      return null
    }
    val scheme = uri.scheme?.lowercase() ?: return null
    val host = uri.host?.lowercase() ?: return null
    if (scheme != "https" && scheme != "http") return null
    if (uri.rawUserInfo != null || uri.rawFragment != null) return null
    val defaultPort = if (scheme == "https") 443 else 80
    val port = if (uri.port == -1 || uri.port == defaultPort) "" else ":${uri.port}"
    return "$scheme://$host$port"
  }
}
