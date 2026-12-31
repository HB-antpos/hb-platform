package expo.modules.hbhidkeys

import android.view.KeyCharacterMap
import android.view.KeyEvent

/** 一次实体按键在扫码拦截里的归类。 */
internal enum class HidKeyKind {
  /** 条码字符：拼进当前这一枪。 */
  CHARACTER,

  /** 回车 / Tab：一枪结束，把拼好的整码交给 JS。 */
  TERMINATOR,

  /** Shift / Caps Lock：扫码枪打大写字母时会带，吃掉即可，不影响字符本身。 */
  MODIFIER,

  /** 其它键（返回、音量、方向键、带 Ctrl/Alt 的组合键等）：不拦，照常交给系统和页面。 */
  PASS,
}

/**
 * 判断一个实体按键要不要被扫码拦截。纯函数，只看键码、该键在当前修饰键状态下对应的字符和
 * 是否带控制类修饰键，不依赖安卓运行时，便于 JVM 单测。
 *
 * KeyEvent / KeyCharacterMap 的常量是编译期常量，会被内联，单测里不会加载安卓类。
 */
internal object HBHidKeyPolicy {
  fun classify(keyCode: Int, unicodeChar: Int, hasControlModifiers: Boolean): HidKeyKind {
    // Ctrl / Alt / Meta / Fn 组合键是键盘快捷键，扫码枪不会发，一律放行。
    if (hasControlModifiers) return HidKeyKind.PASS
    when (keyCode) {
      KeyEvent.KEYCODE_ENTER,
      KeyEvent.KEYCODE_NUMPAD_ENTER,
      KeyEvent.KEYCODE_TAB -> return HidKeyKind.TERMINATOR
      KeyEvent.KEYCODE_SHIFT_LEFT,
      KeyEvent.KEYCODE_SHIFT_RIGHT,
      KeyEvent.KEYCODE_CAPS_LOCK -> return HidKeyKind.MODIFIER
    }
    return if (isBarcodeCharacter(unicodeChar)) HidKeyKind.CHARACTER else HidKeyKind.PASS
  }

  /**
   * 可打印字符才算条码内容：排除 0（该键不产生字符）、控制字符、组合重音（死键）以及
   * 超出 BMP 的码点（扫码枪不会发，且一个 Char 装不下）。
   */
  fun isBarcodeCharacter(unicodeChar: Int): Boolean {
    if (unicodeChar <= 0) return false
    if (unicodeChar and KeyCharacterMap.COMBINING_ACCENT != 0) return false
    if (unicodeChar > Char.MAX_VALUE.code) return false
    return !Character.isISOControl(unicodeChar)
  }
}
