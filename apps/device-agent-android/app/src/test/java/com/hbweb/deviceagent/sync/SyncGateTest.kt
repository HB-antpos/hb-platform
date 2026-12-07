package com.hbweb.deviceagent.sync

import com.hbweb.deviceagent.core.LocationPlanning
import com.hbweb.deviceagent.core.WakeLoopPlanner
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncGateTest {
  private val gate = SyncGate()

  /** 另起一个线程占住门，做完 [check] 再放开。 */
  private fun whileHeld(check: () -> Unit) {
    val entered = CountDownLatch(1)
    val release = CountDownLatch(1)
    val holder = thread {
      gate.enter {
        entered.countDown()
        release.await()
      }
    }
    entered.await()
    try {
      check()
    } finally {
      release.countDown()
      holder.join()
    }
  }

  @Test
  fun `同一时刻只跑一轮，后到的不排队也不执行`() {
    var ran = false
    whileHeld { assertNull(gate.enter { ran = true }) }
    assertFalse(ran)
    assertEquals("放开之后照常进", "ok", gate.enter { "ok" })
  }

  @Test
  fun `后到的留个记号，正在跑的看得到；没人来就没有；下一轮开始时清掉`() {
    whileHeld {
      assertFalse(gate.someoneWaiting)
      gate.enter { }
      assertTrue(gate.someoneWaiting)
    }
    // 上一轮留下的记号不能让下一轮也不等定位。
    gate.enter { assertFalse(gate.someoneWaiting) }
  }

  @Test
  fun `一轮出错也会放开`() {
    runCatching { gate.enter { error("这一轮出错") } }
    // 换一个线程进：同一个线程重复进本来就不受阻，看不出放没放开。
    var entered = false
    thread { gate.enter { entered = true } }.join()
    assertTrue(entered)
  }

  /** 真机上的原样：定时同步在室内等 GPS，总部这时下了指令。以前要等满 30 秒，指令才进得来。 */
  @Test(timeout = 20_000)
  fun `正在等定位的那一轮，来了别的同步就马上收尾，唤醒通道歇 2 秒再来时进得去`() {
    val waiting = CountDownLatch(1)
    val neverFixed = CountDownLatch(1)
    var gotFix: Boolean? = null
    val timed = thread {
      gate.enter {
        waiting.countDown()
        gotFix = LocationPlanning.awaitFix(neverFixed, LocationPlanning.CAPTURE_BUDGET_MS) { gate.someoneWaiting }
      }
    }
    waiting.await()

    val knockedAt = System.nanoTime()
    assertNull("门还占着", gate.enter { })
    timed.join(10_000)
    val tookMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - knockedAt)

    assertFalse("那一轮还在等定位", timed.isAlive)
    assertEquals(false, gotFix)
    assertTrue("收尾用了 $tookMs 毫秒", tookMs < WakeLoopPlanner.BUSY_RETRY_MS)
    assertNotNull(gate.enter { })
  }
}
