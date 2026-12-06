package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 「检查这台平板」的结论与每一项的判断。 */
class TabletCheckTest {
  private val now = 1_800_000_000_000L
  private val good = TabletFacts(
    managed = true, online = true, lastContactAtMs = now - 60_000, nowMs = now, pos = AppCheck.READY,
    batteryPercent = 80, pluggedIn = true, kiosk = KioskState.LOCKED,
  )

  private fun verdict(change: TabletFacts.() -> TabletFacts) = TabletCheck.verdict(good.change())

  @Test
  fun `一切正常；各种按计划的状态不算问题`() {
    assertEquals(CheckVerdict.OK, TabletCheck.verdict(good))
    assertEquals(CheckVerdict.OK, verdict { copy(pos = AppCheck.UPDATE_LATER) })
    assertEquals(CheckVerdict.OK, verdict { copy(pos = AppCheck.UPDATE_FAILED) })
    for (state in listOf(KioskState.OFF, KioskState.GRACE, KioskState.MAINTENANCE, KioskState.SUSPENDED, KioskState.PENDING_HOME)) {
      assertEquals(CheckVerdict.OK, verdict { copy(kiosk = state) })
    }
    assertEquals(CheckVerdict.OK, verdict { copy(batteryPercent = null, pluggedIn = null) })
  }

  @Test
  fun `几件事同时有问题时只说最要紧的一件，没网排在它引起的那几件前面`() {
    val broken = good.copy(
      online = false, lastContactAtMs = 0, pos = AppCheck.NOT_INSTALLED, kiosk = KioskState.FAILED, batteryPercent = 5, pluggedIn = false,
    )
    assertEquals(CheckVerdict.NOT_MANAGED, TabletCheck.verdict(broken.copy(managed = false)))
    assertEquals(CheckVerdict.NO_INTERNET, TabletCheck.verdict(broken))
    assertEquals(CheckVerdict.POS_MISSING, TabletCheck.verdict(broken.copy(online = true)))
    assertEquals(CheckVerdict.NO_CONTACT, TabletCheck.verdict(broken.copy(online = true, pos = AppCheck.READY)))
    assertEquals(CheckVerdict.LOCK_PROBLEM, TabletCheck.verdict(broken.copy(online = true, pos = AppCheck.READY, lastContactAtMs = now)))
    assertEquals(
      CheckVerdict.BATTERY_LOW,
      TabletCheck.verdict(broken.copy(online = true, pos = AppCheck.READY, lastContactAtMs = now, kiosk = KioskState.LOCKED)),
    )
  }

  @Test
  fun `一小时内联系上总部都算正常，从没联系上不算，时钟往回拨过不算过期`() {
    assertTrue(TabletCheck.contactFresh(now - TabletCheck.CONTACT_STALE_MS, now))
    assertFalse(TabletCheck.contactFresh(now - TabletCheck.CONTACT_STALE_MS - 1, now))
    assertFalse(TabletCheck.contactFresh(0, now))
    assertTrue(TabletCheck.contactFresh(now + 600_000, now))
  }

  @Test
  fun `电量低只在没插电时提醒`() {
    assertTrue(TabletCheck.batteryLow(15, pluggedIn = false))
    assertFalse(TabletCheck.batteryLow(16, pluggedIn = false))
    assertFalse(TabletCheck.batteryLow(5, pluggedIn = true))
    assertFalse(TabletCheck.batteryLow(5, pluggedIn = null))
  }

  // ---------------------------------------------------------------- 应用

  private val rule = ManagedPackages.find(ManagedPackages.CASHIER)!!
  private fun target(versionCode: Long = 21, window: UpgradeWindow? = null) = AppPolicy(
    packageName = ManagedPackages.CASHIER, versionCode = versionCode, sha256 = "a".repeat(64), url = null, blockUninstall = true,
    runtimePermissions = emptyList(), reinstallIfForeignInstaller = false, upgradeWindow = window,
  )
  private fun installed(versionCode: Long) = InstalledApp(versionCode, ManagedPackages.AGENT, "A".repeat(64))
  private fun check(target: AppPolicy?, installed: InstalledApp?, record: AttemptRecord? = null, minute: Int = 12 * 60) =
    TabletCheck.app(target, rule, installed, record, minute, now)

  @Test
  fun `没装、最新、更新中、等时间段、上次没装上`() {
    assertNull("策略里没有、也没装：这台用不着", check(null, null))
    assertEquals(AppCheck.NOT_INSTALLED, check(target(), null))
    assertEquals(AppCheck.READY, check(null, installed(21)))
    assertEquals(AppCheck.READY, check(target(), installed(21)))
    assertEquals("本机比策略还新也算好", AppCheck.READY, check(target(), installed(22)))
    assertEquals(AppCheck.UPDATE_DUE, check(target(), installed(20)))

    val night = UpgradeWindow(21 * 60, 5 * 60)
    assertEquals(AppCheck.UPDATE_LATER, check(target(window = night), installed(20)))
    assertEquals(AppCheck.UPDATE_DUE, check(target(window = night), installed(20), minute = 22 * 60))

    val failed = InstallLedger.EMPTY.failed(target(), InstallOutcome.BLOCKED_BY_VERIFIER, null, now).get(ManagedPackages.CASHIER)
    assertEquals(AppCheck.UPDATE_FAILED, check(target(), installed(20), failed))
    assertEquals("没装的不管试没试过都是没装", AppCheck.NOT_INSTALLED, check(target(), null, failed))
  }

  @Test
  fun `只有没装算错，等着更新的都只是等`() {
    assertEquals(CheckLevel.BAD, TabletCheck.level(AppCheck.NOT_INSTALLED))
    assertEquals(CheckLevel.GOOD, TabletCheck.level(AppCheck.READY))
    for (waiting in listOf(AppCheck.UPDATE_LATER, AppCheck.UPDATE_DUE, AppCheck.UPDATE_FAILED)) {
      assertEquals(CheckLevel.WAIT, TabletCheck.level(waiting))
    }
  }
}
