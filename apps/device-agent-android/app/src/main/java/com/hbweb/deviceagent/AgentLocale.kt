package com.hbweb.deviceagent

import android.app.Activity
import android.app.LocaleManager
import android.os.Build
import android.os.LocaleList
import com.hbweb.deviceagent.core.AgentLanguage

/**
 * 管家自己的界面语言（只改管家，不改系统语言）：桌面页底栏、状态页右上角的「EN / 中」按钮调这里。
 *
 * 安卓 13 起用系统的「应用语言」接口（LocaleManager）：
 * - 选择由系统保存，重启管家、重启平板后都还在；管家升级后也在——前提是清单里声明了
 *   android:localeConfig（res/xml/locales_config.xml），安卓 14 起应用升级后会把名单外的应用语言重置掉。
 * - 管家所有页面、解锁对话框、提示和通知一起切换；开着的页面由系统自动重建，进程的默认语言也跟着变
 *   （桌面页的日期、上次同步的写法和 12/24 小时制默认值都按新语言算）。
 * - 与调试时用的 `adb shell cmd locale set-app-locales com.hbweb.deviceagent` 是同一份设置。
 *
 * 安卓 12（minSdk 31–32）没有这个接口：按钮不显示，界面跟系统语言走。门店平板都是安卓 14 及以上，
 * minSdk 停在 31 只是为了扫码开通；在 12 上自己套语言要改每个页面的 attachBaseContext、再改进程默认语言，
 * 通知和后台服务的文字仍然切不过来，也没有安卓 12 真机能验，所以取舍为不做。
 */
object AgentLocale {
  /** 这台平板能不能切换管家语言（安卓 13 起）。不能时页面上不放按钮。 */
  val supported: Boolean
    get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

  /** 在中文和英文之间切换。用按钮所在页面当前显示的语言判断往哪边切。 */
  fun toggle(activity: Activity) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val manager = activity.getSystemService(LocaleManager::class.java) ?: return
    val current = activity.resources.configuration.locales[0]
    val systemLocales = manager.systemLocales
    val system = if (systemLocales.isEmpty) null else systemLocales[0]
    // 设好后系统会重建管家开着的页面，按钮上的字和所有文案随之换成新语言。
    manager.applicationLocales = LocaleList(AgentLanguage.toggleTarget(current, system))
  }
}
