package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** 开通时带进来的参数：二维码附加参数，或 adb 开通后在状态页手填。 */
data class EnrollmentParams(
  /** 一次性开通令牌。 */
  val token: String,
  /** 门店号。 */
  val storeCode: String?,
  /** 只有调试包会采用：把总部接口指到本机模拟服务。 */
  val serverBaseUrl: String?,
) {
  companion object {
    const val KEY_TOKEN = "enrollToken"
    const val KEY_STORE = "storeCode"
    const val KEY_SERVER = "serverBaseUrl"

    /** 没有令牌就没法登记，返回 null。 */
    fun from(values: Map<String, String?>): EnrollmentParams? {
      val token = values[KEY_TOKEN]?.trim().orEmpty()
      if (token.isEmpty()) return null
      return EnrollmentParams(
        token = token,
        storeCode = values[KEY_STORE]?.trim()?.ifEmpty { null },
        serverBaseUrl = values[KEY_SERVER]?.trim()?.trimEnd('/')?.ifEmpty { null },
      )
    }
  }
}

/** 登记成功后总部发回的本机凭据。 */
data class EnrollmentResult(val deviceId: String, val deviceKey: String, val storeCode: String?)

/** 心跳里一个受管应用的现状。 */
data class AppStatus(
  val packageName: String,
  val installedVersionCode: Long?,
  val installerPackage: String?,
  val targetVersionCode: Long?,
  val lastOutcome: InstallOutcome?,
  val lastDetail: String?,
  val failures: Int,
  val nextAttemptAtMs: Long,
  /** 策略给这个应用定的升级时间段；没有限制为 null。 */
  val upgradeWindow: UpgradeWindow? = null,
  /** 新版本要装，但现在不在升级时间段里，所以还没装。这是按计划等待，不是失败。 */
  val waitingForUpgradeWindow: Boolean = false,
)

/** 心跳内容：总部靠它知道每台平板管没管住、装到哪一版、卡在哪里。 */
data class Heartbeat(
  val agentVersionCode: Long,
  val agentVersionName: String,
  val isDeviceOwner: Boolean,
  val appliedPolicyVersion: Long?,
  val androidRelease: String,
  val sdkInt: Int,
  val securityPatch: String,
  val manufacturer: String,
  val model: String,
  val serialNumber: String?,
  val apps: List<AppStatus>,
  val policyProblems: List<String>,
  val sentAtMs: Long,
  /** 本机收银 App 报上来的收银机身份；没报过为 null。 */
  val cashier: CashierLink? = null,
  /** 能不能远程重置锁屏密码；这一版之前的管家不报这一项。 */
  val lockReset: LockResetStatus? = null,
  /** 指令已处理到哪个编号，以及最近几条的结果。 */
  val commands: CommandJournal? = null,
  /** 锁机现状；这一版之前的管家不报这一项。 */
  val kiosk: KioskStatus? = null,
  /** 查找设备的三节：只有策略 findDevice.enabled=true（且平板已解锁）时才带，为 null 时心跳里连键都不出现。 */
  val location: LocationReport? = null,
  val sound: SoundStatus? = null,
  val wakeChannel: WakeChannelStatus? = null,
  /** 电池监控：当前读数与一批本机样本。登记请求里的心跳不带；为 null 时心跳里连键都不出现。 */
  val battery: BatteryReport? = null,
  /** 远程拍照：只有 findDevice.enabled && photo.enabled 且已解锁时才带，为 null 时心跳里连键都不出现。 */
  val camera: CameraStatus? = null,
  /** 丢失模式：每次都带（未解锁时、不在丢失中也带）；这一版之前的管家不报这一项。 */
  val lostMode: LostModeStatus? = null,
)

/** 与总部接口之间的 JSON 往来。主后台的响应统一包在 data 里，这里两种形状都认。 */
object AgentMessages {
  fun enrollmentRequest(params: EnrollmentParams, heartbeat: Heartbeat): String =
    JSONObject()
      .put("token", params.token)
      .put("storeCode", params.storeCode ?: JSONObject.NULL)
      .put("device", heartbeatJson(heartbeat))
      .toString()

  fun parseEnrollment(body: String): EnrollmentResult? {
    val data = unwrap(body) ?: return null
    val deviceId = data.optString("deviceId")
    val deviceKey = data.optString("deviceKey")
    if (deviceId.isEmpty() || deviceKey.isEmpty()) return null
    val store = if (data.isNull("storeCode")) null else data.optString("storeCode").ifEmpty { null }
    return EnrollmentResult(deviceId, deviceKey, store)
  }

  /** 取策略接口响应里的策略正文（去掉外层 data）。 */
  fun policyBody(body: String): String? = unwrap(body)?.toString()

  fun heartbeat(heartbeat: Heartbeat): String = heartbeatJson(heartbeat).toString()

  private fun unwrap(body: String): JSONObject? {
    val root = try {
      JSONObject(body)
    } catch (error: JSONException) {
      return null
    }
    return root.optJSONObject("data") ?: root
  }

  private fun heartbeatJson(heartbeat: Heartbeat): JSONObject {
    val apps = JSONArray()
    for (app in heartbeat.apps) {
      apps.put(
        JSONObject()
          .put("package", app.packageName)
          .put("installedVersionCode", app.installedVersionCode ?: JSONObject.NULL)
          .put("installerPackage", app.installerPackage ?: JSONObject.NULL)
          .put("targetVersionCode", app.targetVersionCode ?: JSONObject.NULL)
          .put("lastOutcome", app.lastOutcome?.name ?: JSONObject.NULL)
          .put("lastDetail", app.lastDetail ?: JSONObject.NULL)
          .put("failures", app.failures)
          .put("nextAttemptAtMs", app.nextAttemptAtMs)
          .put(
            "upgradeWindow",
            app.upgradeWindow?.let { window ->
              JSONObject().put("startMinutes", window.startMinutes).put("endMinutes", window.endMinutes)
            } ?: JSONObject.NULL,
          )
          .put("waitingForUpgradeWindow", app.waitingForUpgradeWindow),
      )
    }
    return JSONObject()
      .put("agentVersionCode", heartbeat.agentVersionCode)
      .put("agentVersionName", heartbeat.agentVersionName)
      .put("isDeviceOwner", heartbeat.isDeviceOwner)
      .put("appliedPolicyVersion", heartbeat.appliedPolicyVersion ?: JSONObject.NULL)
      .put("androidRelease", heartbeat.androidRelease)
      .put("sdkInt", heartbeat.sdkInt)
      .put("securityPatch", heartbeat.securityPatch)
      .put("manufacturer", heartbeat.manufacturer)
      .put("model", heartbeat.model)
      .put("serialNumber", heartbeat.serialNumber ?: JSONObject.NULL)
      .put("apps", apps)
      .put("policyProblems", JSONArray(heartbeat.policyProblems))
      .put("sentAtMs", heartbeat.sentAtMs)
      .put(
        "cashier",
        heartbeat.cashier?.let { link ->
          JSONObject()
            .put("storeCode", link.storeCode)
            .put("deviceCode", link.deviceCode)
            .put("reportedAtMs", link.reportedAtMs)
        } ?: JSONObject.NULL,
      )
      .put(
        "lockReset",
        heartbeat.lockReset?.let { status ->
          JSONObject().put("tokenRegistered", status.tokenRegistered).put("tokenActive", status.tokenActive)
        } ?: JSONObject.NULL,
      )
      .put("lastCommandId", heartbeat.commands?.lastHandledId ?: JSONObject.NULL)
      .put(
        "commandResults",
        JSONArray().also { array -> heartbeat.commands?.results?.forEach { array.put(CommandJournal.resultJson(it)) } },
      )
      .put("kiosk", heartbeat.kiosk?.toJson() ?: JSONObject.NULL)
      .apply {
        // 约定：查找设备关着时三节都不带（不是带 null）。主后台以「心跳里有 location 对象」判断管家已开始上报。
        heartbeat.location?.let { put("location", it.toJson()) }
        heartbeat.sound?.let { put("sound", it.toJson()) }
        heartbeat.wakeChannel?.let { put("wakeChannel", it.toJson()) }
        // 电池监控与查找设备无关：同步发心跳时（含未解锁时）都带；主后台以「心跳里有 battery 对象」判断管家版本支持。
        heartbeat.battery?.let { put("battery", it.toJson()) }
        // 约定第 4 节：拍照关着时不带（不是带 null）。主后台以「心跳里有 camera 对象」判断能不能下拍照指令。
        heartbeat.camera?.let { put("camera", it.toJson()) }
        // 丢失模式：不在丢失中也带（state=NONE）。主后台以「心跳里有 lostMode 对象」判断能不能标记丢失。
        heartbeat.lostMode?.let { put("lostMode", it.toJson()) }
      }
  }
}
