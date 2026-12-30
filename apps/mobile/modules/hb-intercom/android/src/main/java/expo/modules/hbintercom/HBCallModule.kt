package expo.modules.hbintercom

import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

internal class CallInviteRecord : Record {
  @Field var callId: String = ""
  @Field var ticket: String = ""
  @Field var kind: String = "voice"
  @Field var callerGuid: String = ""
  @Field var callerName: String = ""
  @Field var conversationName: String = ""
  @Field var otherNames: List<String> = emptyList()
  @Field var peopleCount: Int = 2
  /** 响到什么时候，毫秒。 */
  @Field var ringUntil: Double = 0.0
}

internal class CallStartRecord : Record {
  @Field var callId: String = ""
  @Field var ticket: String = ""
  @Field var kind: String = "voice"
  @Field var title: String = ""
}

/** JS 这边的入口。打给谁、谁能打由群聊服务定，声音画面由 JS 里的 LiveKit 收发，这里只管响铃、通知和前台服务。 */
class HBCallModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("HBCall")

    // onCallChanged 每次都带完整的现状；onCallEnded 说明怎么结束的；onDeviceChanged 是推送令牌换了，要重新登记。
    Events("onCallChanged", "onCallEnded", "onDeviceChanged")

    OnCreate {
      HBCallCenter.sink = { name, body -> sendEvent(name, body) }
    }

    OnDestroy {
      HBCallCenter.sink = null
    }

    // 登录后调。回来的是要登记到群聊服务的这台手机：有谷歌服务的带 FCM 令牌，没有的带等来电的令牌。
    AsyncFunction("configure") { apiBaseUrl: String, labels: Map<String, String>, promise: Promise ->
      HBCallStore.configure(context, apiBaseUrl.trimEnd('/'), labels)
      HBCallService.ensureChannels(context)
      if (!hasGoogle(context)) {
        promise.resolve(device(null))
        return@AsyncFunction
      }
      val asked = runCatching {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
          val token = if (task.isSuccessful) task.result?.takeIf { it.isNotEmpty() } else null
          // 有谷歌服务却取不到令牌（没网、服务太旧）：先不登记，下次打开 App 再来。
          if (token == null) {
            promise.reject("ERR_HB_CALL_TOKEN", "FCM token is not available", task.exception)
          } else {
            promise.resolve(device(token))
          }
        }
      }
      asked.exceptionOrNull()?.let { promise.reject("ERR_HB_CALL_TOKEN", it.message, it) }
    }

    // 登记成功后调：没有谷歌服务的设备从这时起在后台等来电。有谷歌服务的什么都不用做。
    AsyncFunction("registered") {
      if (hasGoogle(context)) {
        HBCallWaitService.stop(context)
      } else {
        HBCallStore.setWaiting(context, true)
        HBCallWaitService.start(context)
      }
    }

    AsyncFunction("clear") {
      HBCallCenter.clear(context)
    }

    // 同步：JS 刚起来时第一帧就要知道有没有正在打的电话，锁屏上不能先闪出别的内容。
    Function("getState") { HBCallCenter.snapshot }

    AsyncFunction("handleInvite") { invite: CallInviteRecord ->
      HBCallCenter.ring(
        context,
        CallInvite(
          callId = invite.callId, ticket = invite.ticket, kind = invite.kind, callerGuid = invite.callerGuid,
          callerName = invite.callerName, conversationName = invite.conversationName, otherNames = invite.otherNames,
          peopleCount = invite.peopleCount, ringUntilMs = invite.ringUntil.toLong(),
        ),
      )
    }

    AsyncFunction("startCall") { options: CallStartRecord ->
      HBCallCenter.startCall(context, options.callId, options.ticket, options.kind, options.title)
    }

    AsyncFunction("endCall") { callId: String, reason: String ->
      HBCallCenter.end(context, callId, reason)
    }

    // 拿到麦克风、摄像头权限以后调，前台服务补上这两种类型，切到后台才不会被关掉。
    AsyncFunction("refreshService") {
      if (HBCallCenter.inCall) HBCallCenter.onMain { HBCallService.update(context) }
    }

    AsyncFunction("setScreen") { keepOn: Boolean, nearEar: Boolean ->
      HBCallCenter.onMain {
        HBCallWindow.keepScreenOn(keepOn)
        HBCallWindow.setNearEar(nearEar)
      }
    }

    AsyncFunction("isCellular") {
      val connectivity = context.getSystemService(ConnectivityManager::class.java)
      connectivity.getNetworkCapabilities(connectivity.activeNetwork)
        ?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true
    }

    Function("isLocked") { HBCallWindow.isLocked(context) }

    AsyncFunction("requestUnlock") {
      HBCallCenter.onMain { HBCallWindow.requestUnlock() }
    }

    // 「来电检查」页用：每一项现在行不行。
    AsyncFunction("getRingChecks") {
      mapOf(
        "notifications" to NotificationManagerCompat.from(context).areNotificationsEnabled(),
        "fullScreen" to canUseFullScreen(context),
        "battery" to context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName),
        "google" to hasGoogle(context),
      )
    }

    AsyncFunction("openRingSetting") { check: String -> openSetting(check) }
  }

  private fun device(token: String?) = mapOf(
    "deviceId" to HBCallStore.deviceId(context),
    "pushKind" to if (token == null) null else "fcm",
    "pushToken" to token,
    "sandbox" to false,
    "waitToken" to if (token == null) HBCallStore.waitToken(context) else null,
  )

  private fun openSetting(check: String) {
    val packageUri = Uri.parse("package:${context.packageName}")
    val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri)
    val intent = when {
      check == "notifications" && Build.VERSION.SDK_INT >= 26 ->
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      check == "fullScreen" && Build.VERSION.SDK_INT >= 34 ->
        Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, packageUri)
      check == "battery" -> Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, packageUri)
      else -> details
    }
    try {
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: ActivityNotFoundException) {
      // 有些 PDA 删掉了这几个设置页：退到应用详情。
      context.startActivity(details.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }

  companion object {
    internal fun hasGoogle(context: Context): Boolean = runCatching {
      GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
    }.getOrDefault(false)

    private fun canUseFullScreen(context: Context): Boolean =
      Build.VERSION.SDK_INT < 34 ||
        context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
  }
}
