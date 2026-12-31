package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONObject

/** 锁机时系统设置放不放：整包放行，或者完全不放。 */
enum class SettingsAccess(val wire: String) {
  FULL("full"),
  NONE("none"),
}

/** 锁着的时候保留哪些系统界面。[wire] 是策略里的写法。 */
enum class SystemUiItem(val wire: String) {
  SYSTEM_INFO("systemInfo"),
  HOME("home"),
  OVERVIEW("overview"),
  NOTIFICATIONS("notifications"),
  POWER_MENU("powerMenu"),
  ;

  companion object {
    fun fromWire(value: String): SystemUiItem? = entries.firstOrNull { it.wire == value }

    /**
     * 策略里没带这一项时的默认值：状态栏信息、主屏键、最近任务、关机菜单。
     * 用户 12-06 定保留主屏键与关机菜单；同日又定「收银、远程协助等名单内的 App 之间能自由切换」，
     * 所以默认也开最近任务。锁着时最近任务里只拉得起名单内的 App，名单外的点了会被系统拦下。
     */
    val DEFAULT: Set<SystemUiItem> = setOf(SYSTEM_INFO, HOME, OVERVIEW, POWER_MENU)
  }
}

/** 锁机时放行的浏览器。为 null 表示不放浏览器。 */
data class BrowserPolicy(
  val packageName: String,
  /** 点「浏览器」入口时打开的网址；null 表示打开浏览器本身。 */
  val startUrl: String?,
  /** 只允许访问的网站；空表示不限制（用户 12-05 定：先不限制）。 */
  val allowedUrls: List<String>,
)

/**
 * 下发给本机的锁机要求（服务端已按门店范围算好）。
 * 方向上的取舍：读不懂总开关时**不锁**——错锁的代价（店里收不了银、够不着设置）比漏锁大。
 */
data class KioskPolicy(
  val enabled: Boolean,
  /** 登记宽限期的截止时刻（Unix 毫秒）；在此之前不锁。0 表示不适用。 */
  val notBeforeMs: Long = 0,
  val settingsAccess: SettingsAccess = SettingsAccess.FULL,
  val systemUi: Set<SystemUiItem> = SystemUiItem.DEFAULT,
  val autoLaunchCashier: Boolean = true,
  /** 锁着的时候禁用 USB 调试与开发者选项（用户 12-06 改定：默认不禁，要禁由总部在策略里打开）。 */
  val blockDebugging: Boolean = false,
  val browser: BrowserPolicy? = null,
  val extraPackages: List<String> = emptyList(),
  val maintenancePackages: List<String> = emptyList(),
) {
  companion object {
    val OFF = KioskPolicy(enabled = false)
  }
}

/** 锁机名单相关的固定规则。纯逻辑，不引用安卓类。 */
object KioskRules {
  const val SETTINGS_PACKAGE = "com.android.settings"
  const val CHROME_PACKAGE = "com.android.chrome"
  const val SYSTEM_UI_PACKAGE = "com.android.systemui"

  /**
   * 不接受由策略常驻放行的包（只能进维护名单）。与主后台的拒绝名单一致。
   * 系统安装器也在这里，但它已由管家自己固定放行（见 [SYSTEM_INSTALLER_PACKAGES]），策略里不需要、也不接受再写一遍。
   */
  val DENIED_PACKAGES: Set<String> = setOf(
    "com.android.vending",
    "com.android.packageinstaller",
    "com.google.android.packageinstaller",
    "com.sec.android.app.samsungapps",
  )

  /**
   * 系统安装器：锁着时一律放行（12-07 用户要求「锁机模式不能阻拦 App 自己更新」）。
   *
   * - 收银 App 的「发现新版本」、RustDesk 的升级都要拉起系统安装器让店员点「安装」；
   *   安装器不在名单里时系统直接拦下（日志 `Attempted Lock Task Mode violation … InstallStart`），店员点了没反应。
   * - 管家静默安装被 Play 保护机制拦下时（新包它「还不认识」），这条店员确认的路就是兜底：
   *   经系统安装器、有人点「安装」的覆盖升级，Play 保护机制不拦（12-05 联想实测）。
   * - 安装器没有桌面图标，桌面页不会多出入口；它只在别的 App 发起安装时出现，装什么由发起方决定。
   *
   * 不同厂商包名不同：这里放两个常见名，管家再把平板上实际处理安装包的系统应用补进来（见 KioskController）。
   */
  val SYSTEM_INSTALLER_PACKAGES: List<String> = listOf(
    "com.google.android.packageinstaller",
    "com.android.packageinstaller",
  )

  const val MAX_EXTRA_PACKAGES = 16
  const val MAX_MAINTENANCE_PACKAGES = 8
  const val MAX_ALLOWED_URLS = 100
  const val MAX_URL_LENGTH = 255
  const val MAX_START_URL_LENGTH = 2048

  /*
   * 锁定任务功能的取值，照抄安卓公开接口 DevicePolicyManager.LOCK_TASK_FEATURE_*（固定值），以便本机测试。
   */
  const val FEATURE_SYSTEM_INFO = 1
  const val FEATURE_NOTIFICATIONS = 2
  const val FEATURE_HOME = 4
  const val FEATURE_OVERVIEW = 8
  const val FEATURE_GLOBAL_ACTIONS = 16
  const val FEATURE_KEYGUARD = 32

  /**
   * 策略里保留的系统界面换成系统的功能位。
   * @param keyguard 丢失期间为 true：锁定任务默认不出锁屏，不加「出锁屏」这一位，丢失模式设的 PIN 等于没设。
   *   平时不加：锁机的平板不该出锁屏，一上锁屏安卓 16 就掐断远程协助的录屏。
   */
  fun lockTaskFeatures(items: Set<SystemUiItem>, keyguard: Boolean): Int {
    val features = items.fold(0) { flags, item ->
      flags or when (item) {
        SystemUiItem.SYSTEM_INFO -> FEATURE_SYSTEM_INFO
        SystemUiItem.HOME -> FEATURE_HOME
        SystemUiItem.OVERVIEW -> FEATURE_OVERVIEW
        SystemUiItem.NOTIFICATIONS -> FEATURE_NOTIFICATIONS
        SystemUiItem.POWER_MENU -> FEATURE_GLOBAL_ACTIONS
      }
    }
    return if (keyguard) features or FEATURE_KEYGUARD else features
  }

  private val PACKAGE_NAME = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")

  fun isPackageName(value: String): Boolean = value.length <= 255 && PACKAGE_NAME.matches(value)

  /**
   * 此刻应当写进系统的锁定任务名单。三个受管包固定在最前（管家自己必须在名单里，桌面页才锁得住），
   * 紧跟着系统安装器（两个常见名 + 平板上解析到的 [resolvedInstallers]，不像包名的丢掉）；
   * 浏览器只在「放得出来」时加入；维护模式期间临时加上维护名单。
   * [temporaryPackages]：远程协助一键配置期间临时放行的系统设置（悬浮窗、无障碍两页），不像包名的丢掉。
   */
  fun lockTaskPackages(
    policy: KioskPolicy,
    browserReady: Boolean,
    maintenanceActive: Boolean,
    resolvedInstallers: Collection<String> = emptyList(),
    temporaryPackages: Collection<String> = emptyList(),
  ): List<String> {
    val result = LinkedHashSet<String>()
    result += ManagedPackages.AGENT
    result += ManagedPackages.CASHIER
    result += ManagedPackages.RUSTDESK
    result += SYSTEM_INSTALLER_PACKAGES
    result += resolvedInstallers.filter { isPackageName(it) }
    if (browserReady) policy.browser?.let { result += it.packageName }
    if (policy.settingsAccess == SettingsAccess.FULL) result += SETTINGS_PACKAGE
    result += policy.extraPackages
    if (maintenanceActive) result += policy.maintenancePackages
    result += temporaryPackages.filter { isPackageName(it) }
    return result.toList()
  }
}

/**
 * 解析策略里的 `kiosk` 一节。与 [PolicyParser] 的规矩一致：单项有问题只忽略那一项并记进 problems。
 */
internal object KioskPolicyParser {
  fun parse(root: JSONObject, problems: MutableList<String>): KioskPolicy {
    if (root.isNull("kiosk")) return KioskPolicy.OFF
    val item = root.optJSONObject("kiosk")
    if (item == null) {
      problems += "kiosk：格式不对，已按不锁机处理"
      return KioskPolicy.OFF
    }
    // 只认明确的 true；字符串 "true"、数字 1 都不算——读不懂总开关时不锁。
    if (item.opt("enabled") != true) return KioskPolicy.OFF

    val settingsAccess = when (val raw = item.opt("settingsAccess")) {
      SettingsAccess.FULL.wire -> SettingsAccess.FULL
      SettingsAccess.NONE.wire -> SettingsAccess.NONE
      else -> {
        // 够不着设置（换不了 Wi-Fi）的代价比多放一个包大；限制项照样挡着危险操作。
        problems += "kiosk.settingsAccess：不认识 $raw，已按整包放行处理"
        SettingsAccess.FULL
      }
    }

    val blockDebugging = when (val raw = item.opt("blockDebugging")) {
      is Boolean -> raw
      else -> {
        // 与默认值一致按「不禁」：读不懂时宁可留着 adb，也不冒锁死后连 adb 都没有的险。
        problems += "kiosk.blockDebugging：缺失或读不懂，已按不禁用调试处理"
        false
      }
    }

    return KioskPolicy(
      enabled = true,
      notBeforeMs = item.optLong("notBeforeMs", 0).coerceAtLeast(0),
      settingsAccess = settingsAccess,
      systemUi = parseSystemUi(item, problems),
      autoLaunchCashier = item.opt("autoLaunchCashier") as? Boolean ?: true,
      blockDebugging = blockDebugging,
      browser = parseBrowser(item, problems),
      extraPackages = parsePackages(
        item.optJSONArray("extraPackages"), "kiosk.extraPackages", KioskRules.MAX_EXTRA_PACKAGES, allowDenied = false, problems,
      ),
      maintenancePackages = parsePackages(
        item.optJSONArray("maintenancePackages"), "kiosk.maintenancePackages", KioskRules.MAX_MAINTENANCE_PACKAGES,
        allowDenied = true, problems,
      ),
    )
  }

  private fun parseSystemUi(item: JSONObject, problems: MutableList<String>): Set<SystemUiItem> {
    if (item.isNull("systemUi")) return SystemUiItem.DEFAULT
    val array = item.optJSONArray("systemUi")
    if (array == null) {
      problems += "kiosk.systemUi：格式不对，已按默认处理"
      return SystemUiItem.DEFAULT
    }
    val result = LinkedHashSet<SystemUiItem>()
    for (index in 0 until array.length()) {
      val raw = array.opt(index)
      val value = (raw as? String)?.let(SystemUiItem::fromWire)
      if (value == null) problems += "kiosk.systemUi：不认识 $raw，已忽略" else result += value
    }
    // 系统要求「最近任务」「通知」必须和主屏键一起开，否则设置时直接抛异常。少放比整份设不上好。
    if (SystemUiItem.HOME !in result) {
      for (dependent in listOf(SystemUiItem.OVERVIEW, SystemUiItem.NOTIFICATIONS)) {
        if (result.remove(dependent)) problems += "kiosk.systemUi：${dependent.wire} 要和 home 一起开，已忽略"
      }
    }
    return result
  }

  /**
   * 浏览器是名单里最大的口子：任何一处读不懂都**不放浏览器**并上报。
   * 要限制网站却不是 Chrome 时同样不放——别的浏览器不认这份受管配置，限制不住。
   */
  private fun parseBrowser(item: JSONObject, problems: MutableList<String>): BrowserPolicy? {
    if (item.isNull("browser")) return null
    val browser = item.optJSONObject("browser")
    if (browser == null) {
      problems += "kiosk.browser：格式不对，没有放行浏览器"
      return null
    }
    if (browser.opt("enabled") != true) return null

    val packageName = browser.opt("packageName") as? String
    if (packageName == null || !KioskRules.isPackageName(packageName)) {
      problems += "kiosk.browser：包名无效，没有放行浏览器"
      return null
    }
    if (ManagedPackages.find(packageName) != null || packageName == KioskRules.SETTINGS_PACKAGE ||
      packageName in KioskRules.DENIED_PACKAGES
    ) {
      problems += "kiosk.browser：$packageName 不能当浏览器放行"
      return null
    }

    val startUrl = when (val raw = browser.opt("startUrl")) {
      null, JSONObject.NULL, "" -> null
      is String -> raw
      else -> {
        problems += "kiosk.browser：startUrl 格式不对，没有放行浏览器"
        return null
      }
    }
    if (startUrl != null && (startUrl.length > KioskRules.MAX_START_URL_LENGTH || !isHttpUrl(startUrl))) {
      problems += "kiosk.browser：startUrl 不是 http(s) 网址，没有放行浏览器"
      return null
    }

    val allowed = mutableListOf<String>()
    if (!browser.isNull("allowedUrls")) {
      val array = browser.optJSONArray("allowedUrls")
      if (array == null || array.length() > KioskRules.MAX_ALLOWED_URLS) {
        problems += "kiosk.browser：allowedUrls 格式不对，没有放行浏览器"
        return null
      }
      for (index in 0 until array.length()) {
        val url = array.opt(index) as? String
        if (url == null || url.isBlank() || url.length > KioskRules.MAX_URL_LENGTH) {
          problems += "kiosk.browser：allowedUrls 里有无效的项，没有放行浏览器"
          return null
        }
        allowed += url.trim()
      }
    }
    if (allowed.isNotEmpty() && packageName != KioskRules.CHROME_PACKAGE) {
      problems += "kiosk.browser：只有 Chrome 认网站名单，$packageName 限制不住，没有放行浏览器"
      return null
    }
    return BrowserPolicy(packageName, startUrl, allowed.distinct())
  }

  private fun parsePackages(
    array: JSONArray?,
    field: String,
    max: Int,
    allowDenied: Boolean,
    problems: MutableList<String>,
  ): List<String> {
    if (array == null) return emptyList()
    val result = LinkedHashSet<String>()
    for (index in 0 until array.length()) {
      val name = array.opt(index) as? String
      when {
        name == null || !KioskRules.isPackageName(name) -> problems += "$field：${array.opt(index)} 不是有效的包名，已忽略"
        ManagedPackages.find(name) != null -> Unit // 受管包管家自己加，策略里带了也不算错。
        name == KioskRules.SETTINGS_PACKAGE && !allowDenied ->
          problems += "$field：系统设置请用 settingsAccess 放行，已忽略"
        name in KioskRules.DENIED_PACKAGES && !allowDenied -> problems += "$field：$name 不能常驻放行，已忽略"
        result.size >= max -> problems += "$field：超过 $max 个，$name 已忽略"
        else -> result += name
      }
    }
    return result.toList()
  }

  private fun isHttpUrl(value: String): Boolean {
    val lower = value.lowercase()
    val rest = when {
      lower.startsWith("https://") -> value.substring(8)
      lower.startsWith("http://") -> value.substring(7)
      else -> return false
    }
    return rest.isNotEmpty() && rest.none { it.isWhitespace() }
  }
}
