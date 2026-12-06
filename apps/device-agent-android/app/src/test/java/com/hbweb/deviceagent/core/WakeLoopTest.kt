package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeLoopTest {
  /** 连续喂同一种结局，记下每次的退避。 */
  private fun delays(event: WakeEvent, times: Int, start: WakeLoop = WakeLoop()): List<Long> {
    var loop = start
    return (1..times).map {
      val step = WakeLoopPlanner.next(loop, event)
      loop = step.loop
      step.delayMs
    }
  }

  @Test
  fun `出错退避 5、10、20、40、60 秒封顶`() {
    assertEquals(listOf(5_000L, 10_000L, 20_000L, 40_000L, 60_000L, 60_000L), delays(WakeEvent.Failed, 6))
    assertEquals(WakeChannelState.BACKOFF, WakeLoopPlanner.next(WakeLoop(), WakeEvent.Failed).state)
  }

  @Test
  fun `连续 401 时封顶 5 分钟`() {
    assertEquals(
      listOf(5_000L, 10_000L, 20_000L, 40_000L, 80_000L, 160_000L, 300_000L, 300_000L),
      delays(WakeEvent.Unauthorized, 8),
    )
    // 401 之后来一次别的错误：回到 60 秒封顶。
    var loop = WakeLoop()
    repeat(7) { loop = WakeLoopPlanner.next(loop, WakeEvent.Unauthorized).loop }
    assertEquals(60_000L, WakeLoopPlanner.next(loop, WakeEvent.Failed).delayMs)
  }

  @Test
  fun `等待成功就清零出错计数`() {
    var loop = WakeLoop()
    repeat(4) { loop = WakeLoopPlanner.next(loop, WakeEvent.Failed).loop }
    val step = WakeLoopPlanner.next(loop, WakeEvent.Empty(25_000))
    assertEquals(0, step.loop.errorStreak)
    assertEquals(0L, step.delayMs)
    assertEquals(WakeChannelState.CONNECTED, step.state)
    assertEquals(5_000L, WakeLoopPlanner.next(step.loop, WakeEvent.Failed).delayMs)
  }

  @Test
  fun `没有新指令且挂满了就立刻再问；几乎立刻返回的歇 2 秒防空转`() {
    assertEquals(0L, WakeLoopPlanner.next(WakeLoop(), WakeEvent.Empty(25_000)).delayMs)
    assertEquals(WakeLoopPlanner.QUICK_EMPTY_PAUSE_MS, WakeLoopPlanner.next(WakeLoop(), WakeEvent.Empty(30)).delayMs)
  }

  @Test
  fun `另一轮同步正在跑时等 2 秒再发，不算一次唤醒同步`() {
    val loop = WakeLoop(lastWakeSyncAtMs = 1_000, noProgressStreak = 2)
    val step = WakeLoopPlanner.next(loop, WakeEvent.Synced(busy = true, progressed = false, atMs = 9_000))
    assertEquals(WakeLoopPlanner.BUSY_RETRY_MS, step.delayMs)
    assertEquals(1_000L, step.loop.lastWakeSyncAtMs)
    assertEquals(2, step.loop.noProgressStreak)
    assertEquals(WakeChannelState.CONNECTED, step.state)
  }

  @Test
  fun `两次唤醒同步之间至少隔 5 秒`() {
    assertEquals(0L, WakeLoopPlanner.syncDelayMs(WakeLoop(), 100))
    val loop = WakeLoopPlanner.next(WakeLoop(), WakeEvent.Synced(busy = false, progressed = true, atMs = 10_000)).loop
    assertEquals(10_000L, loop.lastWakeSyncAtMs)
    assertEquals(5_000L, WakeLoopPlanner.syncDelayMs(loop, 10_000))
    assertEquals(3_000L, WakeLoopPlanner.syncDelayMs(loop, 12_000))
    assertEquals(0L, WakeLoopPlanner.syncDelayMs(loop, 15_000))
    assertEquals(0L, WakeLoopPlanner.syncDelayMs(loop, 60_000))
    // 单调时钟不会倒退；即使传进来更早的时刻也不会等超过 5 秒。
    assertEquals(5_000L, WakeLoopPlanner.syncDelayMs(loop, 1_000))
  }

  @Test
  fun `同步了编号却没前进：从 10 秒起翻倍退避，最长 5 分钟；前进了就清零`() {
    val stuck = WakeEvent.Synced(busy = false, progressed = false, atMs = 1)
    assertEquals(
      listOf(10_000L, 20_000L, 40_000L, 80_000L, 160_000L, 300_000L, 300_000L),
      delays(stuck, 7),
    )
    assertEquals(WakeChannelState.BACKOFF, WakeLoopPlanner.next(WakeLoop(), stuck).state)

    var loop = WakeLoop()
    repeat(3) { loop = WakeLoopPlanner.next(loop, stuck).loop }
    val ok = WakeLoopPlanner.next(loop, WakeEvent.Synced(busy = false, progressed = true, atMs = 2))
    assertEquals(0, ok.loop.noProgressStreak)
    assertEquals(0L, ok.delayMs)
    // 一次「没有新指令」也说明卡住的指令已经没了。
    assertEquals(0, WakeLoopPlanner.next(loop, WakeEvent.Empty(25_000)).loop.noProgressStreak)
  }

  @Test
  fun `服务端说不在范围内就停`() {
    val step = WakeLoopPlanner.next(WakeLoop(errorStreak = 3), WakeEvent.Disabled)
    assertTrue(step.stop)
    assertEquals(WakeChannelState.OFF, step.state)
    assertFalse(WakeLoopPlanner.next(WakeLoop(), WakeEvent.Failed).stop)
  }

  @Test
  fun `翻倍计算不溢出`() {
    assertEquals(0L, WakeLoopPlanner.doubling(5_000, 0, 60_000))
    assertEquals(60_000L, WakeLoopPlanner.doubling(5_000, 1_000, 60_000))
  }

  @Test
  fun `等待接口的应答照约定解析`() {
    assertEquals(
      WaitResult(hasCommands = true, enabled = true),
      WaitResult.parse("""{"success":true,"data":{"hasCommands":true,"enabled":true},"message":null}"""),
    )
    assertEquals(WaitResult(hasCommands = false, enabled = false), WaitResult.parse("""{"success":true,"data":{"hasCommands":false,"enabled":false}}"""))
    // 不带外壳也认；只认明确的 true / false。
    assertEquals(WaitResult(hasCommands = false, enabled = true), WaitResult.parse("""{"hasCommands":"true","enabled":"false"}"""))
    assertNull(WaitResult.parse("不是 JSON"))
    assertNull(WaitResult.parse("""{"success":true,"data":{}}"""))
  }
}
