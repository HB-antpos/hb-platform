package com.hbweb.deviceagent.core

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test

class AgentLanguageTest {
  @Test
  fun `现在中文切英文_其余都切中文`() {
    assertEquals(AgentLanguage.ENGLISH, AgentLanguage.nextLanguage(Locale.forLanguageTag("zh-CN")))
    assertEquals(AgentLanguage.ENGLISH, AgentLanguage.nextLanguage(Locale.forLanguageTag("zh-Hant-TW")))
    assertEquals(AgentLanguage.CHINESE, AgentLanguage.nextLanguage(Locale.forLanguageTag("en-AU")))
    // 系统是没有文案的语言时界面落回英文，按钮写「中」，点了切中文。
    assertEquals(AgentLanguage.CHINESE, AgentLanguage.nextLanguage(Locale.forLanguageTag("ja-JP")))
  }

  @Test
  fun `切英文_系统是带地区的英文就沿用系统的`() {
    assertEquals(Locale.forLanguageTag("en-US"), AgentLanguage.targetLocale(AgentLanguage.ENGLISH, Locale.forLanguageTag("en-US")))
    // 安卓 14 的地区偏好（温度单位等）以扩展形式挂在系统语言上，一并保留。
    val withPrefs = Locale.forLanguageTag("en-AU-u-mu-celsius")
    assertEquals(withPrefs, AgentLanguage.targetLocale(AgentLanguage.ENGLISH, withPrefs))
  }

  @Test
  fun `切英文_系统不是英文或没地区时用澳洲英文`() {
    val auEnglish = Locale.forLanguageTag("en-AU")
    assertEquals(auEnglish, AgentLanguage.targetLocale(AgentLanguage.ENGLISH, Locale.forLanguageTag("zh-CN")))
    assertEquals(auEnglish, AgentLanguage.targetLocale(AgentLanguage.ENGLISH, Locale.forLanguageTag("en")))
    assertEquals(auEnglish, AgentLanguage.targetLocale(AgentLanguage.ENGLISH, null))
  }

  @Test
  fun `切中文_一律简体中文中国`() {
    val zhCn = Locale.forLanguageTag("zh-CN")
    assertEquals(zhCn, AgentLanguage.targetLocale(AgentLanguage.CHINESE, Locale.forLanguageTag("en-AU")))
    assertEquals(zhCn, AgentLanguage.targetLocale(AgentLanguage.CHINESE, Locale.forLanguageTag("zh-TW")))
    assertEquals(zhCn, AgentLanguage.targetLocale(AgentLanguage.CHINESE, null))
  }

  @Test
  fun `来回点两下回到原来的语言`() {
    val system = Locale.forLanguageTag("en-AU")
    val first = AgentLanguage.toggleTarget(system, system)
    assertEquals(Locale.forLanguageTag("zh-CN"), first)
    assertEquals(system, AgentLanguage.toggleTarget(first, system))
    // 系统是中文：先切到澳洲英文，再切回简体中文。
    val zhSystem = Locale.forLanguageTag("zh-CN")
    val english = AgentLanguage.toggleTarget(zhSystem, zhSystem)
    assertEquals(Locale.forLanguageTag("en-AU"), english)
    assertEquals(zhSystem, AgentLanguage.toggleTarget(english, zhSystem))
  }
}
