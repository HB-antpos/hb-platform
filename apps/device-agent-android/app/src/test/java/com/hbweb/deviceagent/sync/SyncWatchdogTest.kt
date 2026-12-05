package com.hbweb.deviceagent.sync

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncWatchdogTest {
  private val now = 1_800_000_000_000L

  @Test
  fun `刚同步过不补`() {
    assertFalse(SyncWatchdog.isStale(now - 60_000, now))
    // 周期任务两次之间正常也可能隔将近 30 分钟里的大半段，门槛之内不补。
    assertFalse(SyncWatchdog.isStale(now - SyncWatchdog.STALE_AFTER_MS, now))
  }

  @Test
  fun `太久没同步或从没同步过就补一次`() {
    assertTrue(SyncWatchdog.isStale(now - SyncWatchdog.STALE_AFTER_MS - 1, now))
    assertTrue(SyncWatchdog.isStale(0, now))
  }
}
