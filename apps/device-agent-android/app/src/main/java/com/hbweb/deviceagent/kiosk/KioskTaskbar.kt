package com.hbweb.deviceagent.kiosk

import android.provider.Settings
import android.view.ViewTreeObserver
import android.view.WindowInsets
import android.view.WindowInsetsController
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.ui.AgentUi

/**
 * 锁机时把系统任务栏（平板底部那条 Dock）从管家自己的页面上藏起来。
 *
 * 大屏安卓的任务栏是**原厂桌面**画的，跟着手势和最近任务走，不跟默认主屏走：管家当了默认主屏、锁定任务也开着，
 * 从别的 App 上滑回桌面时它照样被手势带出来（系统只在「屏幕固定」时收起它，设备所有者的锁定任务不算）。
 * 谷歌原版几秒后自己收回；联想的以为自己还在原厂主屏上，一直不收（12-07 真机：自动收起被 SUSPEND_IN_LAUNCHER 挂起），
 * 压住桌面页底部的按钮，还列着一排点了没反应的名单外 App。
 *
 * 任务栏和手势条是同一个系统窗口，在系统里登记成「导航栏」，前台页面请求隐藏导航栏就能把它收走，不用厂商接口。
 * 刚被手势带出来的几秒里藏不掉：桌面给窗口加了「强制显示导航栏」（forciblyShownTypes），请求先记着，标记一撤立刻生效。
 *
 * 藏的只是这条栏，手势不受影响：行为用 BEHAVIOR_DEFAULT，栏藏着时上滑回桌面、上滑停住开最近任务、侧滑返回都一次生效。
 * 这些手势会顺带把栏又叫出来，系统不会再替我们藏，所以由这里过几秒再收一次。
 * 只管得到管家自己的页面；收银、浏览器在前台时由它们自己的窗口说了算。
 */
internal class KioskTaskbar(private val bar: Bar, private val shouldHide: () -> Boolean) {
  /** 对系统栏能做的几件事。拆出来是为了在单元测试里换成假的。 */
  interface Bar {
    fun hide()
    fun show()
    fun scheduleRehide(delayMs: Long)
    fun cancelRehide()
  }

  private var focused = false
  private var hiding = false
  private var scheduled = false

  /** 页面到了最前面（或被通知栏、最近任务、别的 App 挡住）。 */
  fun onFocusChanged(hasFocus: Boolean) {
    focused = hasFocus
    cancel()
    if (!hasFocus) return
    if (shouldHide()) {
      hide()
    } else if (hiding) {
      // 页面还开着锁机就解除了：还给系统，别让普通平板留着一个没有手势条的页面。
      hiding = false
      bar.show()
    }
  }

  /** 系统报告这条栏现在看不看得见。被手势叫出来后留几秒再收：想点任务栏上的收银，来得及。 */
  fun onBarVisible(visible: Boolean) {
    if (!visible) {
      cancel()
      return
    }
    if (!focused || scheduled || !shouldHide()) return
    scheduled = true
    bar.scheduleRehide(REHIDE_MS)
  }

  fun onRehideTime() {
    scheduled = false
    if (focused && shouldHide()) hide()
  }

  private fun hide() {
    hiding = true
    bar.hide()
  }

  private fun cancel() {
    if (!scheduled) return
    scheduled = false
    bar.cancelRehide()
  }

  companion object {
    const val REHIDE_MS = 3_000L
    /** 系统设置 navigation_mode 的取值：2 = 全手势，0 = 三键，1 = 两键。安卓没有公开常量。 */
    private const val NAVIGATION_MODE = "navigation_mode"
    private const val MODE_GESTURE = 2

    /**
     * 只在锁机期间、手势导航时藏。三键导航的返回、主屏、最近任务按钮就在这条栏上，藏了店员没处按；
     * 而且三键时系统给它留了固定位置，本来就压不到页面。读不到导航方式按三键算，宁可不藏。
     */
    fun shouldHide(kioskActive: Boolean, navigationMode: Int?): Boolean = kioskActive && navigationMode == MODE_GESTURE

    /** 在 onCreate 里、搭界面之前调一次。 */
    fun attach(ui: AgentUi, store: AgentStore) {
      val activity = ui.activity
      val decor = activity.window.decorView
      lateinit var taskbar: KioskTaskbar
      val rehide = Runnable { taskbar.onRehideTime() }
      val bar = object : Bar {
        override fun hide() {
          decor.windowInsetsController?.run {
            systemBarsBehavior = WindowInsetsController.BEHAVIOR_DEFAULT
            hide(WindowInsets.Type.navigationBars())
          }
        }

        override fun show() {
          decor.windowInsetsController?.show(WindowInsets.Type.navigationBars())
        }

        override fun scheduleRehide(delayMs: Long) {
          decor.postDelayed(rehide, delayMs)
        }

        override fun cancelRehide() {
          decor.removeCallbacks(rehide)
        }
      }
      taskbar = KioskTaskbar(bar) {
        // 桌面页崩溃会触发自救、解除锁机，读系统设置出错不能带崩页面。
        val mode = runCatching { Settings.Secure.getInt(activity.contentResolver, NAVIGATION_MODE) }.getOrNull()
        shouldHide(store.kioskRuntime.active, mode)
      }
      ui.onNavigationBarVisible = taskbar::onBarVisible
      decor.viewTreeObserver.addOnWindowFocusChangeListener(ViewTreeObserver.OnWindowFocusChangeListener(taskbar::onFocusChanged))
    }
  }
}
