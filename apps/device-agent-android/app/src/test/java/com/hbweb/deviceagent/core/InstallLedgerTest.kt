package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 被拦 / 挂起之后的退避：不能重试成死循环，也不能永远不再试。 */
class InstallLedgerTest {
  private val hour = 60 * InstallBackoff.MINUTE_MS
  private val t0 = 1_800_000_000_000L

  private fun app(versionCode: Long = 22, sha: String = "c".repeat(64)) = AppPolicy(
    packageName = ManagedPackages.CASHIER,
    versionCode = versionCode,
    sha256 = sha,
    url = null,
    blockUninstall = true,
    runtimePermissions = emptyList(),
    reinstallIfForeignInstaller = false,
  )

  @Test
  fun `安装回调分类 被应用验证拦下单独算一类`() {
    assertEquals(InstallOutcome.SUCCESS, SessionOutcome.classify(0, 1, null))
    assertEquals(InstallOutcome.NEEDS_USER_ACTION, SessionOutcome.classify(-1, 0, null))
    // 联想实测的原样回调：status=3，消息里带 VERIFICATION_FAILURE。
    assertEquals(
      InstallOutcome.BLOCKED_BY_VERIFIER,
      SessionOutcome.classify(3, 0, "INSTALL_FAILED_VERIFICATION_FAILURE: Install not allowed"),
    )
    assertEquals(InstallOutcome.BLOCKED_BY_VERIFIER, SessionOutcome.classify(3, -22, null))
    assertEquals(InstallOutcome.INSTALL_FAILED, SessionOutcome.classify(4, -4, "INSTALL_FAILED_INSUFFICIENT_STORAGE"))
    assertEquals(InstallOutcome.INSTALL_FAILED, SessionOutcome.classify(1, 0, null))
  }

  @Test
  fun `没有记录时可以立刻尝试`() {
    assertTrue(InstallBackoff.mayAttempt(null, app(), t0))
  }

  @Test
  fun `被 Play 保护机制拦下后间隔从一小时起翻倍 最长一天一次`() {
    var ledger = InstallLedger.EMPTY
    val expectedHours = listOf(1, 2, 4, 8, 16, 24, 24)
    var now = t0
    for (hours in expectedHours) {
      ledger = ledger.started(app(), now).failed(app(), InstallOutcome.BLOCKED_BY_VERIFIER, "Install not allowed", now)
      val record = ledger.get(ManagedPackages.CASHIER)!!
      assertEquals(now + hours * hour, InstallBackoff.nextAttemptAtMs(record))
      assertFalse(InstallBackoff.mayAttempt(record, app(), now + hours * hour - 1))
      assertTrue(InstallBackoff.mayAttempt(record, app(), now + hours * hour))
      now += hours * hour
    }
  }

  @Test
  fun `提交前先记一笔 所以进程中途被结束也会按退避来`() {
    val ledger = InstallLedger.EMPTY.started(app(), t0)
    val record = ledger.get(ManagedPackages.CASHIER)!!

    assertEquals(InstallOutcome.IN_FLIGHT, record.outcome)
    assertEquals(1, record.failures)
    assertFalse(InstallBackoff.mayAttempt(record, app(), t0 + hour - 1))
  }

  @Test
  fun `提交过的那次失败不重复计数`() {
    val ledger = InstallLedger.EMPTY
      .started(app(), t0)
      .failed(app(), InstallOutcome.TIMED_OUT, null, t0 + 1000)

    assertEquals(1, ledger.get(ManagedPackages.CASHIER)!!.failures)
  }

  @Test
  fun `网络原因的下载失败恢复得快`() {
    var ledger = InstallLedger.EMPTY.failed(app(), InstallOutcome.DOWNLOAD_FAILED, "timeout", t0)
    assertEquals(t0 + 15 * InstallBackoff.MINUTE_MS, InstallBackoff.nextAttemptAtMs(ledger.get(ManagedPackages.CASHIER)!!))

    repeat(10) { ledger = ledger.failed(app(), InstallOutcome.DOWNLOAD_FAILED, "timeout", t0) }
    assertEquals(t0 + 2 * hour, InstallBackoff.nextAttemptAtMs(ledger.get(ManagedPackages.CASHIER)!!))
  }

  @Test
  fun `有人按了重试：下载失败立刻再下，被系统拦下的照旧等`() {
    val network = InstallLedger.EMPTY.failed(app(), InstallOutcome.DOWNLOAD_FAILED, "timeout", t0).get(ManagedPackages.CASHIER)!!
    assertFalse(InstallBackoff.mayAttempt(network, app(), t0 + 1))
    assertTrue(InstallBackoff.mayAttempt(network, app(), t0 + 1, byHand = true))
    val blocked = InstallLedger.EMPTY.failed(app(), InstallOutcome.BLOCKED_BY_VERIFIER, null, t0).get(ManagedPackages.CASHIER)!!
    assertFalse(InstallBackoff.mayAttempt(blocked, app(), t0 + 1, byHand = true))
  }

  @Test
  fun `策略换了目标包就从头再来`() {
    val ledger = InstallLedger.EMPTY
      .started(app(), t0)
      .failed(app(), InstallOutcome.BLOCKED_BY_VERIFIER, null, t0)
    val record = ledger.get(ManagedPackages.CASHIER)!!

    assertFalse(InstallBackoff.mayAttempt(record, app(), t0 + 1))
    assertTrue(InstallBackoff.mayAttempt(record, app(versionCode = 23), t0 + 1))
    assertTrue(InstallBackoff.mayAttempt(record, app(sha = "d".repeat(64)), t0 + 1))
    // 新目标的失败次数重新从 1 算。
    assertEquals(1, ledger.started(app(versionCode = 23), t0).get(ManagedPackages.CASHIER)!!.failures)
  }

  @Test
  fun `时钟被往回拨时不按旧记录死等`() {
    val record = InstallLedger.EMPTY.started(app(), t0).get(ManagedPackages.CASHIER)!!
    assertTrue(InstallBackoff.mayAttempt(record, app(), t0 - 1))
  }

  @Test
  fun `成功后清零 已是目标版本时把进行中结算为成功`() {
    val failed = InstallLedger.EMPTY.started(app(), t0).failed(app(), InstallOutcome.INSTALL_FAILED, "x", t0)
    val succeeded = failed.started(app(), t0 + hour).succeeded(app(), t0 + hour)
    assertEquals(0, succeeded.get(ManagedPackages.CASHIER)!!.failures)
    assertTrue(InstallBackoff.mayAttempt(succeeded.get(ManagedPackages.CASHIER), app(), t0 + hour))

    // 管家升级自己：提交后进程被结束，下一轮发现已是目标版本。
    val settled = InstallLedger.EMPTY.started(app(), t0).settledAsInstalled(app())
    assertEquals(InstallOutcome.SUCCESS, settled.get(ManagedPackages.CASHIER)!!.outcome)
    // 目标不同的旧记录不动。
    val untouched = InstallLedger.EMPTY.started(app(), t0).settledAsInstalled(app(versionCode = 23))
    assertEquals(InstallOutcome.IN_FLIGHT, untouched.get(ManagedPackages.CASHIER)!!.outcome)
  }

  @Test
  fun `存取往返一致 读不出来按没有记录处理`() {
    val ledger = InstallLedger.EMPTY
      .started(app(), t0)
      .failed(app(), InstallOutcome.BLOCKED_BY_VERIFIER, "x".repeat(1000), t0)
    val restored = InstallLedger.fromJson(ledger.toJson())

    val record = restored.get(ManagedPackages.CASHIER)!!
    assertEquals(ledger.get(ManagedPackages.CASHIER)!!.copy(), record)
    // 失败说明截断，免得把很长的系统消息存进去。
    assertEquals(300, record.detail!!.length)

    assertNull(InstallLedger.fromJson("not json").get(ManagedPackages.CASHIER))
    assertNull(InstallLedger.fromJson(null).get(ManagedPackages.CASHIER))
    assertNull(InstallLedger.fromJson("""{"com.hbweb.posipad": {"outcome": "WHAT"}}""").get(ManagedPackages.CASHIER))
  }
}
