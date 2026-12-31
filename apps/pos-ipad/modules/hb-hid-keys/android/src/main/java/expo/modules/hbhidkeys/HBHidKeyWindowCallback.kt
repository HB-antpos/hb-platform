package expo.modules.hbhidkeys

import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.Menu
import android.view.Window

/**
 * 包在 Activity 窗口原有回调外面的一层，只多做一件事：按键先给扫码拦截看，拦下的不再往下传。
 *
 * 安卓按键分发顺序是「输入法 → 窗口回调（这里）→ 焦点控件」。安卓上不再挂隐藏输入框，
 * 页面没有输入框聚焦时输入法不会介入，扫码枪的按键第一站就到这里：
 * 三星键盘不会再弹实体键盘工具栏，回车 / Tab 也到不了焦点所在的按钮。
 *
 * 其余回调全部原样转给原回调（Kotlin 委托只转抽象方法，两个带默认实现的方法显式转发）。
 * owner 用来识别是不是本模块实例装的：JS 重载后模块会重建，旧包装要先拆掉再装新的。
 */
internal class HBHidKeyWindowCallback(
  val delegate: Window.Callback,
  val owner: Any,
  private val interceptor: (KeyEvent) -> Boolean,
) : Window.Callback by delegate {
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val intercepted = try {
      interceptor(event)
    } catch (_: Throwable) {
      // 拦截出错时绝不能吞键：交回原流程，最多退化成没有拦截。
      false
    }
    return intercepted || delegate.dispatchKeyEvent(event)
  }

  override fun onProvideKeyboardShortcuts(
    data: MutableList<KeyboardShortcutGroup>?,
    menu: Menu?,
    deviceId: Int,
  ) {
    delegate.onProvideKeyboardShortcuts(data, menu, deviceId)
  }

  override fun onPointerCaptureChanged(hasCapture: Boolean) {
    delegate.onPointerCaptureChanged(hasCapture)
  }
}
