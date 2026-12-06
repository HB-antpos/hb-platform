package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Test

/** 首次开通页的五行清单：按同步报上来的步骤推进。 */
class SyncProgressTest {
  private fun after(vararg steps: SyncStep) = steps.fold(SetupChecklist()) { list, step -> list.on(step) }

  private fun SetupChecklist.states() = items.map { it.state }

  private val todo = SetupState.TODO
  private val active = SetupState.NOW
  private val done = SetupState.DONE
  private val failed = SetupState.FAILED

  @Test
  fun `一路顺利`() {
    assertEquals(listOf(todo, todo, todo, todo, todo), SetupChecklist().states())
    assertEquals(listOf(active, todo, todo, todo, todo), after(SyncStep.Registering).states())
    assertEquals(listOf(done, active, todo, todo, todo), after(SyncStep.Registering, SyncStep.FetchingPolicy).states())
    val downloading = after(SyncStep.FetchingPolicy, SyncStep.Downloading(ManagedPackages.CASHIER, 64))
    assertEquals(listOf(done, done, active, todo, todo), downloading.states())
    assertEquals(64, downloading.items[2].percent)
    val installing = downloading.on(SyncStep.Installing(ManagedPackages.CASHIER))
    assertEquals(null, installing.items[2].percent)
    val end = installing
      .on(SyncStep.AppFinished(ManagedPackages.CASHIER, settled = true, failure = null))
      .on(SyncStep.AppFinished(ManagedPackages.RUSTDESK, settled = true, failure = null))
      .on(SyncStep.Applying)
    assertEquals(listOf(done, done, done, done, active), end.states())
    assertEquals(listOf(done, done, done, done, done), end.on(SyncStep.Reporting).states())
  }

  @Test
  fun `已经登记过的重试：第一步直接打勾`() {
    assertEquals(listOf(done, active, todo, todo, todo), after(SyncStep.FetchingPolicy).states())
  }

  @Test
  fun `有一个没装上：原因记在那一行，后面照走，最后还是没装上`() {
    val list = after(
      SyncStep.FetchingPolicy,
      SyncStep.AppFinished(ManagedPackages.CASHIER, settled = true, failure = null),
      SyncStep.Downloading(ManagedPackages.RUSTDESK, 10),
      SyncStep.AppFinished(ManagedPackages.RUSTDESK, settled = false, failure = InstallOutcome.DOWNLOAD_FAILED),
      SyncStep.Applying,
      SyncStep.Reporting,
    )
    assertEquals(listOf(done, done, done, failed, done), list.states())
    assertEquals(InstallOutcome.DOWNLOAD_FAILED, list.items[3].failure)
    assertEquals(1, list.failedApps)
  }

  @Test
  fun `策略里没有的应用不留一行空着`() {
    val list = after(SyncStep.FetchingPolicy, SyncStep.AppFinished(ManagedPackages.CASHIER, true, null), SyncStep.Applying)
    assertEquals(listOf(done, done, done, done, active), list.states())
  }

  @Test
  fun `管家升级自己没成不算进那两个应用`() {
    val list = after(SyncStep.FetchingPolicy, SyncStep.AppFinished(ManagedPackages.AGENT, false, InstallOutcome.INSTALL_FAILED))
    assertEquals(0, list.failedApps)
    assertEquals(failed, list.state(SetupRow.APPLY))
  }

  @Test
  fun `登记不上或取不到设置：由结果标出是哪一行`() {
    assertEquals(listOf(failed, todo, todo, todo, todo), after(SyncStep.Registering).failed(SetupRow.REGISTER).states())
    assertEquals(listOf(done, failed, todo, todo, todo), after(SyncStep.FetchingPolicy).failed(SetupRow.SETTINGS).states())
  }
}
