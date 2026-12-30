package com.hbweb.deviceagent.kiosk

import com.hbweb.deviceagent.core.KioskState
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KioskHomeMathTest {
  @Test
  fun `接着电源才自动进收银_没接就停在桌面页`() {
    assertTrue(KioskHomeMath.autoLaunches(policyOn = true, cashierInstalled = true, state = KioskState.LOCKED, pluggedIn = true))
    assertFalse(KioskHomeMath.autoLaunches(policyOn = true, cashierInstalled = true, state = KioskState.LOCKED, pluggedIn = false))
  }

  @Test
  fun `读不到电源状态时照旧自动进收银`() {
    assertTrue(KioskHomeMath.autoLaunches(policyOn = true, cashierInstalled = true, state = KioskState.LOCKED, pluggedIn = null))
  }

  @Test
  fun `接着电源也要策略开着_收银装好_正锁着`() {
    assertFalse(KioskHomeMath.autoLaunches(policyOn = false, cashierInstalled = true, state = KioskState.LOCKED, pluggedIn = true))
    assertFalse(KioskHomeMath.autoLaunches(policyOn = true, cashierInstalled = false, state = KioskState.LOCKED, pluggedIn = true))
    for (state in KioskState.entries.filter { it != KioskState.LOCKED }) {
      assertFalse("$state", KioskHomeMath.autoLaunches(policyOn = true, cashierInstalled = true, state = state, pluggedIn = true))
    }
  }

  @Test
  fun `倒计时秒数向上取整_到点才显示0`() {
    assertEquals(10, KioskHomeMath.secondsLeft(0, 10_000))
    assertEquals(1, KioskHomeMath.secondsLeft(9_001, 10_000))
    assertEquals(0, KioskHomeMath.secondsLeft(10_000, 10_000))
    assertEquals(0, KioskHomeMath.secondsLeft(12_000, 10_000))
  }

  @Test
  fun `倒计时细条从0走到1000_越界按两头算`() {
    assertEquals(0, KioskHomeMath.elapsedPermille(0, 0, 10_000))
    assertEquals(400, KioskHomeMath.elapsedPermille(4_000, 0, 10_000))
    assertEquals(1000, KioskHomeMath.elapsedPermille(10_000, 0, 10_000))
    assertEquals(0, KioskHomeMath.elapsedPermille(-500, 0, 10_000))
    assertEquals(1000, KioskHomeMath.elapsedPermille(20_000, 0, 10_000))
    assertEquals(1000, KioskHomeMath.elapsedPermille(5, 10, 10))
  }

  @Test
  fun `入口不超过4块时均分整列`() {
    // 一列高 872、间距 20。
    assertEquals(277, KioskHomeMath.tileExtent(872, 3, 20))
    assertEquals(203, KioskHomeMath.tileExtent(872, 4, 20))
    assertEquals(872, KioskHomeMath.tileExtent(872, 1, 20))
  }

  @Test
  fun `入口超过4块时排3块半_块高不随数量变矮`() {
    val five = KioskHomeMath.tileExtent(872, 5, 20)
    assertEquals(232, five)
    assertEquals(five, KioskHomeMath.tileExtent(872, 8, 20))
    // 3 块加 3 个间距放得下，第 4 块只露出一部分。
    assertEquals(true, five * 3 + 20 * 3 < 872 && five * 4 + 20 * 3 > 872)
  }

  @Test
  fun `没有入口或还没量出高度时为0`() {
    assertEquals(0, KioskHomeMath.tileExtent(872, 0, 20))
    assertEquals(0, KioskHomeMath.tileExtent(0, 3, 20))
  }

  @Test
  fun `竖屏这一列的高度与每块高度对得上`() {
    assertEquals(0, KioskHomeMath.tilesViewport(124, 0, 16))
    for (count in 1..6) {
      val viewport = KioskHomeMath.tilesViewport(124, count, 16)
      assertEquals("$count 块", 124, KioskHomeMath.tileExtent(viewport, count, 16))
    }
  }

  @Test
  fun `上次同步是今天只写时分_更早的带月日`() {
    val sydney = ZoneId.of("Australia/Sydney")
    val now = ZonedDateTime.of(2026, 12, 6, 9, 5, 0, 0, sydney).toInstant().toEpochMilli()
    val earlierToday = ZonedDateTime.of(2026, 12, 6, 0, 1, 0, 0, sydney).toInstant().toEpochMilli()
    val lastNight = ZonedDateTime.of(2026, 12, 5, 23, 59, 0, 0, sydney).toInstant().toEpochMilli()
    assertEquals("Hm", KioskHomeMath.syncTimeSkeleton(earlierToday, now, sydney, use24Hour = true))
    assertEquals("MMMdHm", KioskHomeMath.syncTimeSkeleton(lastNight, now, sydney, use24Hour = true))
  }

  @Test
  fun `12小时制时上次同步也用12小时制`() {
    val sydney = ZoneId.of("Australia/Sydney")
    val now = ZonedDateTime.of(2026, 12, 6, 19, 35, 0, 0, sydney).toInstant().toEpochMilli()
    val earlierToday = ZonedDateTime.of(2026, 12, 6, 19, 34, 0, 0, sydney).toInstant().toEpochMilli()
    val lastNight = ZonedDateTime.of(2026, 12, 5, 23, 59, 0, 0, sydney).toInstant().toEpochMilli()
    assertEquals("hm", KioskHomeMath.syncTimeSkeleton(earlierToday, now, sydney, use24Hour = false))
    assertEquals("MMMdhm", KioskHomeMath.syncTimeSkeleton(lastNight, now, sydney, use24Hour = false))
  }
}
