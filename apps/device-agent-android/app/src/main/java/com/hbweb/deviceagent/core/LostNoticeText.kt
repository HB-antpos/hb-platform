package com.hbweb.deviceagent.core

/**
 * 丢失全屏页和系统锁屏上的文字。标题、留言、电话由总部在后台设置；下面的固定文字管家自己写，后台改不掉：
 * 「可能正在定位和拍照」是给拿着平板的人的告知，定位的案件一定要有。
 *
 * [tracked] = 这个案件会定位。「员工未归还」只锁屏和留言，不写这一句，也不说是丢失的平板。
 */
object LostNoticeText {
  const val DEFAULT_TITLE_EN_LOST = "Lost tablet"
  const val DEFAULT_TITLE_ZH_LOST = "丢失的平板"
  const val DEFAULT_TITLE_EN_NOT_RETURNED = "Please call us"
  const val DEFAULT_TITLE_ZH_NOT_RETURNED = "请联系我们"

  /** 锁屏显示行数有限，英文、中文各压成一行。 */
  const val LOCK_SCREEN_TRACKED_EN = "If found, please call the number above. This device may be recording its location and taking photos."
  const val LOCK_SCREEN_TRACKED_ZH = "本设备可能正在定位和拍照"
  const val LOCK_SCREEN_LOCKED_EN = "This tablet is locked. Please call the number above."
  const val LOCK_SCREEN_LOCKED_ZH = "本设备已锁定，请拨打上面的电话"

  /** 总部没设标题（旧版主后台不下发）时用默认的。 */
  fun titleEnglish(title: String, tracked: Boolean): String =
    title.trim().ifEmpty { if (tracked) DEFAULT_TITLE_EN_LOST else DEFAULT_TITLE_EN_NOT_RETURNED }

  fun titleChinese(title: String, tracked: Boolean): String =
    title.trim().ifEmpty { if (tracked) DEFAULT_TITLE_ZH_LOST else DEFAULT_TITLE_ZH_NOT_RETURNED }

  /**
   * 留言分行显示：总部自己换了行就照总部的；英文后面接着中文的，在第一个汉字前换行，两种语言各占一段。
   * 以中文开头的不动。
   */
  fun messageLines(message: String): String {
    val text = message.trim()
    if ('\n' in text) return text
    val firstHan = text.indexOfFirst { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.HAN }
    if (firstHan <= 0) return text
    // 中文段可能以引号、书名号开头，跟着中文走。
    val start = text.substring(0, firstHan).trimEnd { it in OPENING_MARKS }.length
    val english = text.substring(0, start).trim()
    return if (english.isEmpty()) text else english + "\n" + text.substring(start).trim()
  }

  /** 系统锁屏上的文字：留言、电话、固定的英文一行、固定的中文一行。留言或电话为空时不留空行。 */
  fun lockScreen(message: String, phone: String, tracked: Boolean): String {
    val fixed = if (tracked) listOf(LOCK_SCREEN_TRACKED_EN, LOCK_SCREEN_TRACKED_ZH) else listOf(LOCK_SCREEN_LOCKED_EN, LOCK_SCREEN_LOCKED_ZH)
    return (listOf(message.trim(), phone.trim()) + fixed).filter { it.isNotEmpty() }.joinToString("\n")
  }

  private const val OPENING_MARKS = "「『《（“‘【"
}
