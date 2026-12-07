package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * 每天允许升级的时间段，按平板本机时间，分钟数从零点算起：含开始、不含结束，允许跨午夜。
 * 开始与结束相同表示「永远不在时间段内」，用作时间段配错时的安全值（见 [CLOSED]）。
 */
data class UpgradeWindow(val startMinutes: Int, val endMinutes: Int) {
  fun contains(minuteOfDay: Int): Boolean = when {
    startMinutes < endMinutes -> minuteOfDay in startMinutes until endMinutes
    startMinutes > endMinutes -> minuteOfDay >= startMinutes || minuteOfDay < endMinutes
    else -> false
  }

  companion object {
    /** 时间段配错时用它：宁可一直不升级，也不能在收银中升级。 */
    val CLOSED = UpgradeWindow(0, 0)
  }
}

/** 策略里一个受管应用的目标状态。证书不在策略里，写死在 [ManagedPackages]。 */
data class AppPolicy(
  val packageName: String,
  val versionCode: Long,
  /** 安装包 SHA-256，小写十六进制。 */
  val sha256: String,
  /** 下载地址；为空表示走管家凭据保护的下载接口。 */
  val url: String?,
  val blockUninstall: Boolean,
  val runtimePermissions: List<String>,
  /** 总部明确要求：不是管家装的就先卸载再全新安装（会丢掉该应用的本地数据）。 */
  val reinstallIfForeignInstaller: Boolean,
  /**
   * 只在这个时间段里动已经装着的应用（覆盖升级、先卸再装）；为 null 表示不限制。
   * 全新安装不受它限制：机器上还没有这个应用，不存在打断使用的问题。
   */
  val upgradeWindow: UpgradeWindow? = null,
)

sealed interface SystemUpdateRule {
  /** 不设策略，系统更新照出厂行为。 */
  data object Unmanaged : SystemUpdateRule
  data object Automatic : SystemUpdateRule
  /** 推迟 30 天（安卓上限）。 */
  data object Postpone : SystemUpdateRule
  /** 只在每天这个时间窗内装，分钟数从零点算起，允许跨午夜。 */
  data class Windowed(val startMinutes: Int, val endMinutes: Int) : SystemUpdateRule
}

/**
 * 屏幕相关的基线。安卓 16 一上锁屏，系统就强制结束所有录屏（MediaProjection 的
 * STOP_REASON_KEYGUARD），远程协助随即黑屏；不出锁屏、插电不熄屏，录屏才不会被掐。
 * 旧策略里没有这一项，两项都按「不管」处理。
 */
data class ScreenPolicy(
  /** 关掉锁屏。平板设了锁屏密码 / PIN 时安卓不允许，管家会上报为问题。 */
  val keyguardDisabled: Boolean = false,
  /** 插着电（交流、USB、无线、底座）时屏幕不熄灭。 */
  val stayOnWhilePluggedIn: Boolean = false,
)

data class DevicePolicy(
  val policyVersion: Long,
  val apps: List<AppPolicy>,
  val systemUpdate: SystemUpdateRule,
  /** 只会是 [PolicyParser.SUPPORTED_RESTRICTIONS] 里的名字。 */
  val restrictions: Set<String>,
  /** 策略里被忽略的内容及原因，随心跳上报，方便总部发现配错。 */
  val problems: List<String>,
  val screen: ScreenPolicy = ScreenPolicy(),
  /** 锁机要求（第 3 期）。旧策略里没有这一节，按不锁机处理。 */
  val kiosk: KioskPolicy = KioskPolicy.OFF,
  /** 查找设备（定位上报、远程响铃、唤醒通道）。旧策略里没有这一节，按不启用处理。 */
  val findDevice: FindDevicePolicy = FindDevicePolicy.OFF,
  /** 电池监控的采样间隔。对所有受管平板常开；旧策略里没有这一节，按默认 5 分钟采样。 */
  val battery: BatteryPolicy = BatteryPolicy.DEFAULT,
  /**
   * 丢失模式。缺这一节或读不懂时是「维持现状」，原因在 [LostDirective.Keep] 里，由丢失模式核对那一步随心跳上报
   * （不进 [problems]：那里记的是「已忽略 / 已按默认处理」的项，这里没有默认值可按）。
   */
  val lostMode: LostDirective = LostDirective.Keep("lostMode：策略里没有这一节，维持现状"),
  /**
   * 这台平板在总部登记的门店号，只用来更新屏幕上显示的门店。
   * 旧版主后台不带、为 null 或读不懂时是 null，本机沿用原来记着的。
   */
  val storeCode: String? = null,
  /** 门店名称，只用来显示。旧版主后台不带；总部的门店档案里查不到时是 null。 */
  val storeName: String? = null,
)

class PolicyFormatException(message: String) : Exception(message)

/**
 * 解析总部下发的策略。
 *
 * 整体结构不对直接拒收（抛 [PolicyFormatException]，管家继续用上一份策略）；
 * 单个应用或单条限制有问题时只忽略那一项并记进 [DevicePolicy.problems]，
 * 这样一处配错不会拖住其它应用的更新。
 */
object PolicyParser {
  /**
   * 管家内置可接受的限制名单，其余一律忽略并上报。第 3 期锁机整包放行系统设置之后，
   * 限制项是挡危险操作的主要手段，在一期三条的基础上放开了一批（键名对过 AOSP UserManager）。
   * 与主后台的白名单一致。
   */
  val SUPPORTED_RESTRICTIONS: Set<String> = setOf(
    "no_factory_reset",
    "no_safe_boot",
    "no_add_user",
    "no_control_apps",
    "no_modify_accounts",
    "no_install_unknown_sources",
    "no_config_date_time",
    "no_network_reset",
    "no_airplane_mode",
    "no_usb_file_transfer",
    "no_config_locale",
    "no_config_vpn",
    "no_config_tethering",
    "no_config_screen_timeout",
  )

  /**
   * 明确禁止由通用限制项开启的：没锁机的门店照旧保留 adb，出问题时现场还有排查手段。
   * 锁机门店禁调试走专门的 kiosk.blockDebugging，只在锁着的时候由管家加上（见 KioskController）。
   */
  private val FORBIDDEN_RESTRICTIONS: Set<String> = setOf("no_debugging_features")

  private val SHA256 = Regex("^[A-Fa-f0-9]{64}$")
  private val PERMISSION = Regex("^android\\.permission\\.[A-Z0-9_]+$")
  private const val MINUTES_PER_DAY = 24 * 60

  fun parse(json: String): DevicePolicy {
    val root = try {
      JSONObject(json)
    } catch (error: JSONException) {
      throw PolicyFormatException("策略不是合法的 JSON 对象")
    }
    val policyVersion = root.optLong("policyVersion", -1)
    if (policyVersion < 1) throw PolicyFormatException("策略缺少有效的 policyVersion")

    val problems = mutableListOf<String>()
    val apps = parseApps(root.optJSONArray("apps"), problems)
    val systemUpdate = parseSystemUpdate(root.optJSONObject("systemUpdate"), problems)
    val restrictions = parseRestrictions(root.optJSONArray("restrictions"), problems)
    val screen = parseScreen(root, problems)
    val kiosk = KioskPolicyParser.parse(root, problems)
    val findDevice = FindDevicePolicyParser.parse(root, problems)
    val battery = BatteryPolicyParser.parse(root, problems)
    val lostMode = LostModePolicyParser.parse(root)
    return DevicePolicy(
      policyVersion, apps, systemUpdate, restrictions, problems, screen, kiosk, findDevice, battery, lostMode,
      storeCode = parseShownText(root, "storeCode"),
      storeName = parseShownText(root, "storeName"),
    )
  }

  /** 只认非空字符串。不用 optString：它会把 JSON null 读成字符串 "null"，那会直接显示在屏幕上。 */
  private fun parseShownText(root: JSONObject, key: String): String? =
    (root.opt(key) as? String)?.trim()?.ifEmpty { null }

  /** 没带或是 null 就是两项都不管；带了但不是对象时同样不管，并上报让总部发现。 */
  private fun parseScreen(root: JSONObject, problems: MutableList<String>): ScreenPolicy {
    if (root.isNull("screen")) return ScreenPolicy()
    val item = root.optJSONObject("screen")
    if (item == null) {
      problems += "screen：格式不对，已按不管理处理"
      return ScreenPolicy()
    }
    return ScreenPolicy(
      keyguardDisabled = item.optBoolean("keyguardDisabled", false),
      stayOnWhilePluggedIn = item.optBoolean("stayOnWhilePluggedIn", false),
    )
  }

  private fun parseApps(array: JSONArray?, problems: MutableList<String>): List<AppPolicy> {
    if (array == null) return emptyList()
    val result = LinkedHashMap<String, AppPolicy>()
    for (index in 0 until array.length()) {
      val item = array.optJSONObject(index)
      val packageName = item?.optString("package").orEmpty()
      if (item == null || packageName.isEmpty()) {
        problems += "apps[$index]：缺少 package，已忽略"
        continue
      }
      if (ManagedPackages.find(packageName) == null) {
        problems += "$packageName：不在管家的受管应用名单里，已忽略"
        continue
      }
      if (packageName in result) {
        problems += "$packageName：在策略里重复出现，只取第一条"
        continue
      }
      val versionCode = item.optLong("versionCode", -1)
      val sha256 = item.optString("sha256")
      val url = if (item.isNull("url")) null else item.optString("url").ifEmpty { null }
      if (versionCode < 1) {
        problems += "$packageName：versionCode 无效，已忽略"
        continue
      }
      if (!SHA256.matches(sha256)) {
        problems += "$packageName：sha256 不是 64 位十六进制，已忽略"
        continue
      }
      val permissions = mutableListOf<String>()
      val permissionArray = item.optJSONArray("runtimePermissions")
      if (permissionArray != null) {
        for (p in 0 until permissionArray.length()) {
          val name = permissionArray.optString(p)
          if (PERMISSION.matches(name)) permissions += name
          else problems += "$packageName：权限名 $name 无效，已忽略"
        }
      }
      result[packageName] = AppPolicy(
        packageName = packageName,
        versionCode = versionCode,
        sha256 = sha256.lowercase(),
        url = url,
        blockUninstall = item.optBoolean("blockUninstall", false),
        runtimePermissions = permissions.distinct(),
        reinstallIfForeignInstaller = item.optBoolean("reinstallIfForeignInstaller", false),
        upgradeWindow = parseUpgradeWindow(item, packageName, problems),
      )
    }
    return result.values.toList()
  }

  /**
   * 没带这一项就是不限制。带了但读不懂时不能当成不限制——那等于在收银中升级，
   * 所以按「永远不在时间段内」处理并上报，等总部改对。
   */
  private fun parseUpgradeWindow(item: JSONObject, packageName: String, problems: MutableList<String>): UpgradeWindow? {
    if (item.isNull("upgradeWindow")) return null
    val window = item.optJSONObject("upgradeWindow")
    val start = window?.optInt("startMinutes", -1) ?: -1
    val end = window?.optInt("endMinutes", -1) ?: -1
    if (start !in 0 until MINUTES_PER_DAY || end !in 0 until MINUTES_PER_DAY || start == end) {
      problems += "$packageName：升级时间段无效，已暂停升级（全新安装不受影响）"
      return UpgradeWindow.CLOSED
    }
    return UpgradeWindow(start, end)
  }

  private fun parseSystemUpdate(item: JSONObject?, problems: MutableList<String>): SystemUpdateRule {
    if (item == null) return SystemUpdateRule.Unmanaged
    return when (val type = item.optString("type")) {
      "none" -> SystemUpdateRule.Unmanaged
      "automatic" -> SystemUpdateRule.Automatic
      "postpone" -> SystemUpdateRule.Postpone
      "windowed" -> {
        val start = item.optInt("startMinutes", -1)
        val end = item.optInt("endMinutes", -1)
        if (start !in 0 until MINUTES_PER_DAY || end !in 0 until MINUTES_PER_DAY || start == end) {
          problems += "systemUpdate：时间窗无效，已按不管理处理"
          SystemUpdateRule.Unmanaged
        } else {
          SystemUpdateRule.Windowed(start, end)
        }
      }
      else -> {
        problems += "systemUpdate：不认识的类型 $type，已按不管理处理"
        SystemUpdateRule.Unmanaged
      }
    }
  }

  private fun parseRestrictions(array: JSONArray?, problems: MutableList<String>): Set<String> {
    if (array == null) return emptySet()
    val result = LinkedHashSet<String>()
    for (index in 0 until array.length()) {
      val name = array.optString(index)
      when {
        name in SUPPORTED_RESTRICTIONS -> result += name
        name in FORBIDDEN_RESTRICTIONS -> problems += "restrictions：$name 不允许由策略开启，已忽略"
        else -> problems += "restrictions：不认识 $name，已忽略"
      }
    }
    return result
  }
}
