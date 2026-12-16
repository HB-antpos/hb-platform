package expo.modules.hbintercom

import android.content.Context
import android.util.Base64
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import java.util.UUID
import org.json.JSONObject

/**
 * 这台手机接电话要用的东西。锁屏时被推送叫醒的进程里没有 JS，原生层靠它去接听和拒接。
 * 里面没有登录令牌：每通电话的令牌（ticket）随来电一起来，只管那一通。
 */
internal object HBCallStore {
  private const val PREFERENCES = "hb_call"

  private fun preferences(context: Context) =
    context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  /** 群聊接口前缀，到 /chat-api/v1 为止，不带结尾的斜杠。没有 = 没登录或没有通话权限，来电一律不接。 */
  fun apiBaseUrl(context: Context): String? =
    preferences(context).getString("apiBaseUrl", null)?.takeIf { it.isNotEmpty() }

  /** 这台手机的固定编号，重装才会变。服务端靠它认「在哪台手机上接的」。 */
  fun deviceId(context: Context): String = remembered(context, "deviceId") { UUID.randomUUID().toString() }

  /** 没有谷歌服务的 PDA 等来电用的令牌。自己生成，登记时告诉服务端，以后带着它挂连接。 */
  fun waitToken(context: Context): String = remembered(context, "waitToken") {
    val bytes = ByteArray(32).also(SecureRandom()::nextBytes)
    Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
  }

  private fun remembered(context: Context, key: String, create: () -> String): String = synchronized(this) {
    preferences(context).getString(key, null)
      ?: create().also { preferences(context).edit().putString(key, it).apply() }
  }

  fun configure(context: Context, apiBaseUrl: String, labels: Map<String, String>) {
    preferences(context).edit()
      .putString("apiBaseUrl", apiBaseUrl)
      .putString("labels", JSONObject(labels).toString())
      .apply()
  }

  fun isWaiting(context: Context): Boolean = preferences(context).getBoolean("waiting", false)

  fun setWaiting(context: Context, waiting: Boolean) {
    preferences(context).edit().putBoolean("waiting", waiting).apply()
  }

  /** 退出登录。等来电的令牌也换掉：上一个人的不能接着用。 */
  fun clear(context: Context) {
    preferences(context).edit().remove("apiBaseUrl").remove("labels").remove("waiting").remove("waitToken").apply()
  }

  /** 来电界面和通知上的字由 JS 按当时的语言存下来（原生层没有 App 的翻译表）；没存过的用英文兜底。 */
  fun label(context: Context, key: String, fallback: String): String =
    runCatching { JSONObject(preferences(context).getString("labels", "{}") ?: "{}").optString(key) }
      .getOrNull()?.takeIf { it.isNotBlank() } ?: fallback
}

/** 原生层调的通话接口。都是阻塞调用，只能在后台线程里用。被拒时抛 [IntercomHttpException]。 */
internal object HBCallApi {
  fun send(
    context: Context, method: String, path: String, authorization: String, body: JSONObject? = null,
    readTimeoutMs: Int = 10_000,
  ): JSONObject? {
    val base = HBCallStore.apiBaseUrl(context) ?: throw IntercomHttpException(401, "", "signed out")
    val connection = URL("$base/calls/rt/$path").openConnection() as HttpURLConnection
    try {
      connection.requestMethod = method
      connection.connectTimeout = 8_000
      connection.readTimeout = readTimeoutMs
      connection.setRequestProperty("Authorization", authorization)
      connection.setRequestProperty("Accept", "application/json")
      if (method != "GET") {
        val bytes = body?.toString()?.toByteArray() ?: ByteArray(0)
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setFixedLengthStreamingMode(bytes.size)
        connection.outputStream.use { it.write(bytes) }
      }
      if (connection.responseCode !in 200..299) {
        val text = runCatching { connection.errorStream?.bufferedReader()?.use { it.readText() } }.getOrNull().orEmpty()
        val error = runCatching { JSONObject(text) }.getOrNull()
        throw IntercomHttpException(
          connection.responseCode, error?.optString("errorCode").orEmpty(), error?.optString("message").orEmpty(),
        )
      }
      val text = connection.inputStream.bufferedReader().use { it.readText() }
      return runCatching { JSONObject(text).optJSONObject("data") }.getOrNull()
    } finally {
      connection.disconnect()
    }
  }
}
