package expo.modules.hbintercom

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import java.util.concurrent.CopyOnWriteArraySet
import kotlin.concurrent.thread
import org.json.JSONObject

/** 有人打来。推送、等来电的连接和实时事件带的都是这些。 */
internal data class CallInvite(
  val callId: String,
  val ticket: String,
  val kind: String,
  val callerGuid: String,
  val callerName: String,
  val conversationName: String,
  val otherNames: List<String>,
  val peopleCount: Int,
  val ringUntilMs: Long,
  /** 「试响一次」：走的是同一套来电界面，接或拒都只是收掉。 */
  val test: Boolean = false,
) {
  val isVideo get() = kind == "video"

  companion object {
    fun fromPush(data: Map<String, String>) = CallInvite(
      callId = data["callId"] ?: "test",
      ticket = data["ticket"].orEmpty(),
      kind = data["kind"] ?: "voice",
      callerGuid = data["callerGuid"].orEmpty(),
      callerName = data["callerName"].orEmpty(),
      conversationName = data["conversationName"].orEmpty(),
      otherNames = data["otherNames"].orEmpty().split('\n').filter { it.isNotEmpty() },
      peopleCount = data["peopleCount"]?.toIntOrNull() ?: 2,
      ringUntilMs = data["ringUntil"]?.toLongOrNull() ?: 0,
      test = data["hbCall"] == "test",
    )

    fun testRing() = fromPush(
      mapOf("hbCall" to "test", "ringUntil" to (System.currentTimeMillis() + HBCallCenter.RING_MS).toString()),
    )
  }
}

/**
 * 这台手机上的电话：响铃、接听、拒接、挂断。整个 App 只有一个，一次只有一通。
 * 连上通话服务器、收发声音和画面是 JS 的事，这里只告诉它「接了」「挂了」。
 * 状态只在主线程上改；JS 随时能读 [snapshot]。
 */
internal object HBCallCenter {
  const val RING_MS = 45_000L

  enum class Phase(val value: String) { Ringing("ringing"), Answering("answering"), Active("active") }

  class Call(
    val callId: String,
    val ticket: String,
    val kind: String,
    val outgoing: Boolean,
    /** 来电才有。 */
    val invite: CallInvite?,
    var phase: Phase,
  ) {
    /** 通知上写谁：来电是打来的人，打出去的是对方。 */
    var title = ""
    /** 接听成功后群聊服务回的 CallJoined 原文（JSON）。打出去的电话由 JS 自己拿着，这里是 null。 */
    var joined: String? = null
    /** 点的是「用语音接」：接起来但不开摄像头。 */
    var cameraOff = false
  }

  private val main = Handler(Looper.getMainLooper())
  var call: Call? = null
    private set
  private val finished = ArrayDeque<String>()
  /** 来电界面开着时听状态变化，自己关掉。 */
  val observers = CopyOnWriteArraySet<() -> Unit>()

  @Volatile var sink: ((String, Map<String, Any?>) -> Unit)? = null

  @Volatile var snapshot: Map<String, Any?> = mapOf("call" to null, "audioActive" to true)
    private set

  /** 正在打电话（不含响着）：对讲让出声音。 */
  @Volatile var inCall = false
    private set

  fun onMain(block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
  }

  private fun publish() {
    val shown = call?.takeIf { it.invite?.test != true }
    inCall = shown != null && shown.phase != Phase.Ringing
    snapshot = mapOf(
      "call" to shown?.let {
        mapOf(
          "callId" to it.callId, "ticket" to it.ticket, "kind" to it.kind, "phase" to it.phase.value,
          "outgoing" to it.outgoing, "joined" to it.joined, "muted" to false, "cameraOff" to it.cameraOff,
        )
      },
      // 安卓的声音没有系统代管，什么时候都能开。苹果那边要等系统说可以。
      "audioActive" to true,
    )
    runCatching { sink?.invoke("onCallChanged", snapshot) }
    observers.forEach { it() }
  }

  // ───────── 来电 ─────────

  /** 推送、等来电的连接、实时连接三条路都会来，同一通只响一次。 */
  fun ring(context: Context, invite: CallInvite) = onMain {
    val app = context.applicationContext
    if (call != null || invite.callId in finished || invite.ringUntilMs <= System.currentTimeMillis()) return@onMain
    if (HBCallStore.apiBaseUrl(app) == null || (!invite.test && invite.ticket.isEmpty())) return@onMain
    call = Call(invite.callId, invite.ticket, invite.kind, outgoing = false, invite = invite, phase = Phase.Ringing)
      .also { it.title = invite.callerName }
    HBCallService.update(app)
    publish()
    watchRinging(app, invite)
  }

  /** 没有「停止响铃」的推送，所以响着的时候每两秒去问一次还要不要响。 */
  private fun watchRinging(app: Context, invite: CallInvite) {
    thread(name = "hb-call-ring") {
      val mine = userGuidOf(invite.ticket)
      while (true) {
        runCatching { Thread.sleep(2_000) }
        val current = call
        if (current?.callId != invite.callId || current.phase != Phase.Ringing) return@thread
        if (System.currentTimeMillis() >= invite.ringUntilMs) {
          finish(app, invite.callId, "missed", onlyRinging = true)
          return@thread
        }
        if (invite.test) continue
        val state = try {
          val dto = HBCallApi.send(app, "GET", "current", "Call ${invite.ticket}")
          if (dto == null || !dto.isNull("endedAt")) "ended" else stateOf(dto, mine)
        } catch (error: IntercomHttpException) {
          if (error.status == 401) "ended" else continue
        } catch (_: Exception) {
          continue // 网络不通就接着响
        }
        if (state != "ringing") {
          finish(app, invite.callId, if (state == "joined") "answeredElsewhere" else "remote", onlyRinging = true)
          return@thread
        }
      }
    }
  }

  private fun stateOf(call: JSONObject, userGuid: String): String? {
    val people = call.optJSONArray("participants") ?: return null
    for (index in 0 until people.length()) {
      val person = people.optJSONObject(index) ?: continue
      if (person.optString("userGuid").equals(userGuid, ignoreCase = true)) return person.optString("state")
    }
    return null
  }

  /** 令牌的第二段就是我的账号编号。 */
  internal fun userGuidOf(ticket: String): String = runCatching {
    String(Base64.decode(ticket.split('.')[1], Base64.URL_SAFE or Base64.NO_PADDING))
  }.getOrDefault("")

  // ───────── 接、拒、挂 ─────────

  fun answer(context: Context, voiceOnly: Boolean) = onMain {
    val app = context.applicationContext
    val answering = call?.takeIf { it.phase == Phase.Ringing } ?: return@onMain
    if (answering.invite?.test == true) {
      finish(app, answering.callId, "hangup")
      return@onMain
    }
    answering.phase = Phase.Answering
    answering.cameraOff = voiceOnly
    HBIntercomService.yieldToCall(app)
    // 马上停铃，但通知和前台服务留着：接通之前进程不能被系统收走。
    HBCallService.update(app)
    publish()
    thread(name = "hb-call-answer") {
      val result = runCatching {
        HBCallApi.send(
          app, "POST", "answer", "Call ${answering.ticket}", JSONObject().put("deviceId", HBCallStore.deviceId(app)),
        ) ?: throw IllegalStateException("answer returned no data")
      }
      onMain {
        if (call !== answering) return@onMain
        val joined = result.getOrNull()
        if (joined == null) {
          val elsewhere = (result.exceptionOrNull() as? IntercomHttpException)?.errorCode == "CHAT_CALL_ANSWERED_ELSEWHERE"
          finish(app, answering.callId, if (elsewhere) "answeredElsewhere" else "failed")
          return@onMain
        }
        answering.phase = Phase.Active
        answering.joined = joined.toString()
        // 先更新状态再开界面：App 的第一帧就是通话页，锁屏上不会闪出别的内容。
        publish()
        HBCallWindow.apply(answering)
        HBCallWindow.open(app)
      }
    }
  }

  /** 拒接（响着）或挂断（接了）。 */
  fun hangUp(context: Context) = onMain {
    val app = context.applicationContext
    val ending = call ?: return@onMain
    leave(app, ending)
    finish(app, ending.callId, if (ending.phase == Phase.Ringing) "declined" else "hangup")
  }

  /** JS 那边打出去的，或者中途加入成功的。 */
  fun startCall(context: Context, callId: String, ticket: String, kind: String, title: String) = onMain {
    val app = context.applicationContext
    val existing = call
    if (existing?.callId == callId) return@onMain
    if (existing != null) hangUp(app)
    val started = Call(callId, ticket, kind, outgoing = true, invite = null, phase = Phase.Active).also { it.title = title }
    call = started
    HBIntercomService.yieldToCall(app)
    HBCallService.update(app)
    HBCallWindow.apply(started)
    publish()
  }

  fun end(context: Context, callId: String, reason: String) = onMain {
    val current = call?.takeIf { it.callId == callId } ?: return@onMain
    if (reason == "hangup") hangUp(context) else finish(context.applicationContext, current.callId, reason)
  }

  private fun finish(app: Context, callId: String, reason: String, onlyRinging: Boolean = false) = onMain {
    val ended = call?.takeIf { it.callId == callId } ?: return@onMain
    if (onlyRinging && ended.phase != Phase.Ringing) return@onMain
    call = null
    if (ended.invite?.test != true) {
      finished.addLast(callId)
      if (finished.size > 20) finished.removeFirst()
    }
    HBCallService.stop(app)
    HBCallWindow.apply(null)
    publish()
    if (ended.invite?.test != true) {
      runCatching { sink?.invoke("onCallEnded", mapOf("callId" to callId, "reason" to reason)) }
    }
  }

  /** 告诉服务端我挂了 / 不接。网络抖了就再试两次。 */
  private fun leave(app: Context, ending: Call) {
    if (ending.invite?.test == true) return
    thread(name = "hb-call-leave") {
      for (delay in longArrayOf(0, 2_000, 4_000)) {
        runCatching { Thread.sleep(delay) }
        try {
          HBCallApi.send(app, "POST", "leave", "Call ${ending.ticket}")
          return@thread
        } catch (_: IntercomHttpException) {
          return@thread
        } catch (_: Exception) {
          // 网络不通：等一会儿再试
        }
      }
    }
  }

  /** 退出登录：正在打的挂掉，以后的来电不接。 */
  fun clear(context: Context) = onMain {
    val app = context.applicationContext
    if (call != null) hangUp(app)
    HBCallWaitService.stop(app)
    HBCallStore.clear(app)
  }
}
