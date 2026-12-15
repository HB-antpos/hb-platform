package expo.modules.hbintercom

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/** 服务端明确拒绝（有状态码和错误码）。网络不通是普通的 IOException。 */
internal class IntercomHttpException(
  val status: Int,
  val errorCode: String,
  message: String,
) : IOException(message)

internal class IntercomPoll(val bytes: ByteArray, val nextSeq: Int, val ended: Boolean)

/** 原生层用对讲令牌调的那几个接口。都是阻塞调用，只能在后台线程里用。 */
internal class HBIntercomApi(private val session: IntercomSession) {
  private fun open(method: String, path: String, readTimeoutMs: Int = 10_000): HttpURLConnection {
    val connection = URL("${session.apiBaseUrl}/intercom/rt/$path").openConnection() as HttpURLConnection
    connection.requestMethod = method
    connection.connectTimeout = 8_000
    connection.readTimeout = readTimeoutMs
    connection.setRequestProperty("Authorization", "Intercom ${session.token}")
    connection.setRequestProperty("Accept", "application/json")
    return connection
  }

  private fun failure(connection: HttpURLConnection): IntercomHttpException {
    val text = runCatching { connection.errorStream?.bufferedReader()?.use { it.readText() } }.getOrNull().orEmpty()
    val body = runCatching { JSONObject(text) }.getOrNull()
    return IntercomHttpException(
      connection.responseCode,
      body?.optString("errorCode").orEmpty(),
      body?.optString("message").orEmpty(),
    )
  }

  private fun send(connection: HttpURLConnection, contentType: String?, body: ByteArray?): JSONObject? {
    try {
      if (connection.requestMethod != "GET") {
        val bytes = body ?: ByteArray(0)
        connection.doOutput = true
        if (contentType != null) connection.setRequestProperty("Content-Type", contentType)
        connection.setFixedLengthStreamingMode(bytes.size)
        connection.outputStream.use { it.write(bytes) }
      }
      if (connection.responseCode !in 200..299) throw failure(connection)
      val text = connection.inputStream.bufferedReader().use { it.readText() }
      return runCatching { JSONObject(text).optJSONObject("data") }.getOrNull()
    } finally {
      connection.disconnect()
    }
  }

  fun json(method: String, path: String, body: JSONObject? = null): JSONObject? =
    send(open(method, path), if (body != null) "application/json" else null, body?.toString()?.toByteArray())

  fun upload(talkId: String, seq: Int, chunk: ByteArray) {
    send(open("POST", "talk/$talkId/audio?seq=$seq"), "application/octet-stream", chunk)
  }

  /** 长响应：服务端有声音就往下写，说完才关。调用方负责 disconnect。 */
  fun openStream(talkId: String): HttpURLConnection {
    // 服务端 3 秒没声音就收回话语权，8 秒读不到东西可以认为连接坏了。
    val connection = open("GET", "talk/$talkId/audio?from=0", readTimeoutMs = 8_000)
    connection.setRequestProperty("Accept", "application/octet-stream")
    if (connection.responseCode !in 200..299) {
      val error = failure(connection)
      connection.disconnect()
      throw error
    }
    return connection
  }

  /** 分次取：有新声音立刻回，没有最多等 2 秒。 */
  fun poll(talkId: String, from: Int): IntercomPoll {
    val connection = open("GET", "talk/$talkId/audio?from=$from&poll=true")
    try {
      if (connection.responseCode !in 200..299) throw failure(connection)
      val bytes = connection.inputStream.use { it.readBytes() }
      return IntercomPoll(
        bytes,
        connection.getHeaderField("X-Intercom-Next-Seq")?.toIntOrNull() ?: from,
        connection.getHeaderField("X-Intercom-Ended") == "true",
      )
    } finally {
      connection.disconnect()
    }
  }
}
