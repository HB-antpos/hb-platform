package com.hbweb.deviceagent.net

import com.hbweb.deviceagent.core.DownloadSource
import com.hbweb.deviceagent.core.DownloadTarget
import com.hbweb.deviceagent.core.LostUploader
import com.hbweb.deviceagent.core.PhotoUpload
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.concurrent.atomic.AtomicReference

/** 调总部接口失败。status 为空表示连不上或读写中断。 */
internal class ApiException(val status: Int?, message: String, cause: Throwable? = null) : Exception(message, cause) {
  /** 连不上总部，或总部那边出错了：不是这台平板、也不是开通码的问题，过一会儿再试。 */
  val unreachable: Boolean get() = status == null || status >= 500
}

/**
 * 管家与总部主后台之间的全部网络往来（管家直连主后台，不经收银后台）。
 * 只在后台线程调用。
 */
internal class AgentApi(
  baseUrl: String,
  private val deviceId: String?,
  private val deviceKey: String?,
) {
  private val origin: String = DownloadSource.originOf(baseUrl) ?: throw ApiException(null, "总部接口地址无效")

  /** 用一次性开通令牌换本机凭据。这一步还没有凭据，不带认证头。 */
  fun enroll(body: String): String = request("POST", "/api/device-agent/enroll", body, authenticated = false)

  fun fetchPolicy(): String = request("GET", "/api/device-agent/policy", null, authenticated = true)

  fun heartbeat(body: String) {
    request("POST", "/api/device-agent/heartbeat", body, authenticated = true)
  }

  /**
   * 唤醒通道：等编号大于 [afterId] 的新指令，或者总部的丢失模式与本机的 [lostRev]（案件号.版本，没有案件为 0.0）不一致。
   * 服务端最多挂 25 秒，读超时按 [readTimeoutMs]（约定 40 秒）。
   * [inFlight] 用来让别的线程在停掉唤醒通道时直接断开这次请求，不用等它挂满。
   */
  fun waitForCommands(
    afterId: Long,
    lostRev: String,
    readTimeoutMs: Int,
    inFlight: AtomicReference<HttpURLConnection?>? = null,
  ): String =
    request(
      "GET",
      "/api/device-agent/commands/wait?after=${afterId.coerceAtLeast(0)}&lostRev=$lostRev",
      null,
      authenticated = true,
      readTimeoutMs = readTimeoutMs,
      inFlight = inFlight,
    )

  /**
   * 远程拍照上传一张（约定第 3 节）：`PUT /api/device-agent/photos/{commandId}/{lens}`，正文是 JPEG 原始字节，
   * 带本机凭据、拍照时刻与黑图标记。只发给主后台（与心跳同一个基址），不经对象存储。
   * 非 2xx 抛 [ApiException]（带状态码），连不上 / 读写中断抛状态码为 null 的；怎么处理由调用方按 PhotoUpload.classify 定。
   */
  fun uploadPhoto(path: String, jpeg: ByteArray, capturedAtMs: Long, dark: Boolean) {
    val connection = open(origin + path, authenticated = true)
    try {
      connection.requestMethod = "PUT"
      connection.doOutput = true
      connection.setFixedLengthStreamingMode(jpeg.size)
      connection.setRequestProperty("Accept", "application/json")
      connection.setRequestProperty("Content-Type", PhotoUpload.CONTENT_TYPE)
      connection.setRequestProperty(PhotoUpload.HEADER_CAPTURED_AT, capturedAtMs.toString())
      connection.setRequestProperty(PhotoUpload.HEADER_DARK, dark.toString())
      connection.outputStream.use { it.write(jpeg) }
      val status = connection.responseCode
      if (status !in 200..299) throw ApiException(status, "HTTP $status")
      // 响应正文（photoId、duplicate）管家用不上，读完让连接能复用。
      connection.inputStream.use { it.readBytes() }
    } catch (error: IOException) {
      throw ApiException(null, error.message ?: error.javaClass.simpleName, error)
    } finally {
      connection.disconnect()
    }
  }

  /** 丢失模式补传一批位置。非 2xx 抛 [ApiException]，怎么处理由 [LostUploader] 定。@return 应答正文。 */
  fun uploadLostLocations(body: String): String = request("POST", LostUploader.PATH, body, authenticated = true)

  private fun request(
    method: String,
    path: String,
    body: String?,
    authenticated: Boolean,
    readTimeoutMs: Int = READ_TIMEOUT_MS,
    inFlight: AtomicReference<HttpURLConnection?>? = null,
  ): String {
    val connection = open(origin + path, authenticated)
    connection.readTimeout = readTimeoutMs
    inFlight?.set(connection)
    try {
      connection.requestMethod = method
      connection.setRequestProperty("Accept", "application/json")
      if (body != null) {
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      }
      val status = connection.responseCode
      if (status !in 200..299) throw ApiException(status, "HTTP $status")
      return connection.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (error: IOException) {
      throw ApiException(null, error.message ?: error.javaClass.simpleName, error)
    } finally {
      inFlight?.compareAndSet(connection, null)
      connection.disconnect()
    }
  }

  /**
   * 把安装包下到 [part]，支持断点续传：定时任务一次最多跑十分钟，大包可能要分几轮下完。
   *
   * 跳转自己处理而不交给系统：凭据只发给总部接口；总部接口可以把请求转到对象存储桶，
   * 跳过去之后就不再带凭据，跳到其它地方一律拒绝。
   */
  fun download(target: DownloadTarget, part: File, onProgress: (Int) -> Unit, cancelled: () -> Boolean) {
    var url = target.url
    var sendCredential = target.sendCredential
    repeat(MAX_REDIRECTS + 1) {
      val existing = if (part.exists()) part.length() else 0L
      val connection = open(url, sendCredential)
      try {
        if (existing > 0) connection.setRequestProperty("Range", "bytes=$existing-")
        val status = connection.responseCode
        when (status) {
          HttpURLConnection.HTTP_OK, HttpURLConnection.HTTP_PARTIAL -> {
            val append = status == HttpURLConnection.HTTP_PARTIAL
            val offset = if (append) existing else 0L
            val remaining = connection.contentLengthLong
            val total = if (remaining >= 0) offset + remaining else -1L
            if (total > MAX_ARTIFACT_BYTES) throw ApiException(status, "安装包超过大小上限")
            copy(connection, part, append, offset, total, onProgress, cancelled)
            return
          }
          // 已经下完的文件再要「后面的部分」，服务器回 416：直接交给后面的 SHA-256 校验判断。
          HTTP_RANGE_NOT_SATISFIABLE -> if (existing > 0) return else throw ApiException(status, "HTTP $status")
          in 300..399 -> {
            val location = connection.getHeaderField("Location") ?: throw ApiException(status, "跳转没有目标地址")
            val next = URI(url).resolve(location).toString()
            sendCredential = when (DownloadSource.originOf(next)) {
              origin -> sendCredential
              DownloadSource.ARTIFACT_BUCKET_ORIGIN -> false
              else -> throw ApiException(status, "下载被跳转到不可信的地址")
            }
            url = next
          }
          else -> throw ApiException(status, "HTTP $status")
        }
      } catch (error: IOException) {
        throw ApiException(null, error.message ?: error.javaClass.simpleName, error)
      } catch (error: IllegalArgumentException) {
        throw ApiException(null, "跳转地址无效", error)
      } finally {
        connection.disconnect()
      }
    }
    throw ApiException(null, "跳转次数过多")
  }

  private fun copy(
    connection: HttpURLConnection,
    part: File,
    append: Boolean,
    offset: Long,
    total: Long,
    onProgress: (Int) -> Unit,
    cancelled: () -> Boolean,
  ) {
    var written = offset
    var lastPercent = -1
    connection.inputStream.use { input ->
      FileOutputStream(part, append).use { output ->
        val buffer = ByteArray(1 shl 16)
        while (true) {
          if (cancelled()) throw ApiException(null, "已取消")
          val read = input.read(buffer)
          if (read < 0) break
          output.write(buffer, 0, read)
          written += read
          if (written > MAX_ARTIFACT_BYTES) throw ApiException(null, "安装包超过大小上限")
          if (total > 0) {
            val percent = (written * 100 / total).toInt()
            if (percent != lastPercent) {
              lastPercent = percent
              onProgress(percent)
            }
          }
        }
        output.fd.sync()
      }
    }
  }

  private fun open(url: String, authenticated: Boolean): HttpURLConnection {
    val connection = try {
      URL(url).openConnection() as HttpURLConnection
    } catch (error: IOException) {
      throw ApiException(null, "地址无效", error)
    }
    connection.connectTimeout = CONNECT_TIMEOUT_MS
    connection.readTimeout = READ_TIMEOUT_MS
    connection.instanceFollowRedirects = false
    if (authenticated) {
      connection.setRequestProperty(HEADER_DEVICE_ID, deviceId ?: throw ApiException(null, "本机还没有凭据"))
      connection.setRequestProperty(HEADER_DEVICE_KEY, deviceKey ?: throw ApiException(null, "本机还没有凭据"))
    }
    return connection
  }

  private companion object {
    const val HEADER_DEVICE_ID = "X-Device-Agent-Id"
    const val HEADER_DEVICE_KEY = "X-Device-Agent-Key"
    const val CONNECT_TIMEOUT_MS = 15_000
    const val READ_TIMEOUT_MS = 60_000
    const val MAX_REDIRECTS = 3
    const val HTTP_RANGE_NOT_SATISFIABLE = 416
    /** 收银 App 约 190 MB；留足余量，同时防止异常响应把平板存储写满。 */
    const val MAX_ARTIFACT_BYTES = 1L shl 30
  }
}
