package expo.modules.hbintercom

import android.content.Context

/** 这一次对讲的信息。锁屏时被推送叫醒的进程里没有 JS，原生层只靠它去取声音。 */
internal data class IntercomSession(
  /** 群聊接口前缀，到 /chat-api/v1 为止，不带结尾的斜杠。 */
  val apiBaseUrl: String,
  /** 对讲令牌：只能调 intercom/rt 下面的接口，对讲一关就作废。 */
  val token: String,
  val sessionId: String,
  val conversationId: String,
  val channelName: String,
  val userGuid: String,
  /** 通知上的字由 JS 按当前语言传进来（原生层没有 App 的翻译表）；没传的用英文兜底。 */
  val labels: Map<String, String> = emptyMap(),
) {
  fun label(key: String, fallback: String): String = labels[key]?.takeIf { it.isNotBlank() } ?: fallback
}

/**
 * 存在 App 私有目录里（其它 App 读不到）。令牌只在这一次对讲有效，
 * 下班、退出登录或被关闭后服务端立刻作废，所以不另外加密。
 */
internal object HBIntercomStore {
  private const val PREFERENCES = "hb_intercom"

  private fun preferences(context: Context) =
    context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  fun load(context: Context): IntercomSession? {
    val stored = preferences(context)
    val token = stored.getString("token", null)?.takeIf { it.isNotEmpty() } ?: return null
    return IntercomSession(
      apiBaseUrl = stored.getString("apiBaseUrl", null) ?: return null,
      token = token,
      sessionId = stored.getString("sessionId", "").orEmpty(),
      conversationId = stored.getString("conversationId", "").orEmpty(),
      channelName = stored.getString("channelName", "").orEmpty(),
      userGuid = stored.getString("userGuid", "").orEmpty(),
      labels = runCatching {
        val json = org.json.JSONObject(stored.getString("labels", "{}") ?: "{}")
        json.keys().asSequence().associateWith { json.optString(it) }
      }.getOrDefault(emptyMap()),
    )
  }

  fun save(context: Context, session: IntercomSession) {
    preferences(context).edit()
      .putString("apiBaseUrl", session.apiBaseUrl)
      .putString("token", session.token)
      .putString("sessionId", session.sessionId)
      .putString("conversationId", session.conversationId)
      .putString("channelName", session.channelName)
      .putString("userGuid", session.userGuid)
      .putString("labels", org.json.JSONObject(session.labels).toString())
      .apply()
  }

  fun clear(context: Context) {
    preferences(context).edit().clear().apply()
  }
}

/** 原生层和 JS 之间的事件出口。JS 没在跑（锁屏被叫醒）时没人听，事件直接丢掉。 */
internal object HBIntercomRuntime {
  @Volatile var sink: ((String, Map<String, Any?>) -> Unit)? = null

  private val handledTalks = LinkedHashSet<String>()

  fun emit(name: String, body: Map<String, Any?>) {
    runCatching { sink?.invoke(name, body) }
  }

  /** 同一句话会从推送和实时连接各来一次通知，只认第一次。 */
  fun claimTalk(talkId: String): Boolean = synchronized(handledTalks) {
    if (!handledTalks.add(talkId)) return false
    if (handledTalks.size > 50) handledTalks.remove(handledTalks.first())
    true
  }
}
