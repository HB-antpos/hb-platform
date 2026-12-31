package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** 丢失全屏页与系统锁屏上的文字。 */
class LostNoticeTextTest {
  @Test
  fun `总部没设标题用默认的，员工未归还不说是丢失的平板`() {
    assertEquals("Lost tablet", LostNoticeText.titleEnglish(" ", tracked = true))
    assertEquals("丢失的平板", LostNoticeText.titleChinese("", tracked = true))
    assertEquals("Please call us", LostNoticeText.titleEnglish("", tracked = false))
    assertEquals("请联系我们", LostNoticeText.titleChinese("", tracked = false))
    assertEquals("Stolen tablet", LostNoticeText.titleEnglish(" Stolen tablet ", tracked = true))
  }

  @Test
  fun `留言里英文接中文的分成两段，总部自己换了行的照总部的`() {
    assertEquals(
      "This tablet has been reported lost. Please call the number below.\n此平板已报失，请拨打下方电话。",
      LostNoticeText.messageLines("This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。"),
    )
    assertEquals("Call us 请\n打电话", LostNoticeText.messageLines(" Call us 请\n打电话 "))
    // 中文段以引号开头：引号跟着中文走。
    assertEquals("Please return it.\n「热卖」门店的平板", LostNoticeText.messageLines("Please return it. 「热卖」门店的平板"))
  }

  @Test
  fun `只有一种语言、中文在前的不拆`() {
    assertEquals("Please call us.", LostNoticeText.messageLines("Please call us."))
    assertEquals("请拨打下方电话。Please call.", LostNoticeText.messageLines("请拨打下方电话。Please call."))
    assertEquals("「热卖」的平板", LostNoticeText.messageLines("「热卖」的平板"))
    assertEquals("", LostNoticeText.messageLines(" "))
  }

  @Test
  fun `系统锁屏：留言、电话、英文一行、中文一行，空的不留空行`() {
    assertEquals(
      listOf("此平板已报失", "+61 2 9000 0000", LostNoticeText.LOCK_SCREEN_TRACKED_EN, "本设备可能正在定位和拍照"),
      LostNoticeText.lockScreen(" 此平板已报失", "+61 2 9000 0000 ", tracked = true).split("\n"),
    )
    assertEquals(
      listOf(LostNoticeText.LOCK_SCREEN_TRACKED_EN, LostNoticeText.LOCK_SCREEN_TRACKED_ZH),
      LostNoticeText.lockScreen(" ", "", tracked = true).split("\n"),
    )
  }

  @Test
  fun `员工未归还只说已锁定，不写定位和拍照`() {
    val text = LostNoticeText.lockScreen("请送回", "0290000000", tracked = false)
    assertEquals(listOf("请送回", "0290000000", LostNoticeText.LOCK_SCREEN_LOCKED_EN, LostNoticeText.LOCK_SCREEN_LOCKED_ZH), text.split("\n"))
    assertFalse(text.contains("location") || text.contains("定位") || text.contains("拍照"))
  }
}
