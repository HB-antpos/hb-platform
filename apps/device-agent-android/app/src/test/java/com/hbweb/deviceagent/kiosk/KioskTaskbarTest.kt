package com.hbweb.deviceagent.kiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KioskTaskbarTest {
  /** 假的系统栏：按顺序记下被要求做了什么。 */
  private class FakeBar : KioskTaskbar.Bar {
    val calls = mutableListOf<String>()
    override fun hide() { calls += "hide" }
    override fun show() { calls += "show" }
    override fun scheduleRehide(delayMs: Long) { calls += "schedule $delayMs" }
    override fun cancelRehide() { calls += "cancel" }
    fun take(): List<String> = calls.toList().also { calls.clear() }
  }

  private val bar = FakeBar()
  private var locked = true
  private val taskbar = KioskTaskbar(bar) { locked }

  @Test
  fun `只在锁机期间且手势导航时藏`() {
    assertTrue(KioskTaskbar.shouldHide(kioskActive = true, navigationMode = 2))
    assertFalse(KioskTaskbar.shouldHide(kioskActive = false, navigationMode = 2))
    // 三键、两键：返回和最近任务的按钮就在这条栏上；读不到时也不藏。
    assertFalse(KioskTaskbar.shouldHide(kioskActive = true, navigationMode = 0))
    assertFalse(KioskTaskbar.shouldHide(kioskActive = true, navigationMode = 1))
    assertFalse(KioskTaskbar.shouldHide(kioskActive = true, navigationMode = null))
  }

  @Test
  fun `到最前面就藏_手势叫出来后过3秒再收`() {
    // 页面刚铺好、还没到最前面时系统就报一次「看得见」，不能当成被手势叫出来。
    taskbar.onBarVisible(true)
    assertEquals(emptyList<String>(), bar.take())
    taskbar.onFocusChanged(true)
    taskbar.onBarVisible(false)
    assertEquals(listOf("hide"), bar.take())

    // 露着的时候系统可能连报几次，只排一次，不往后推。
    taskbar.onBarVisible(true)
    taskbar.onBarVisible(true)
    assertEquals(listOf("schedule 3000"), bar.take())
    taskbar.onRehideTime()
    assertEquals(listOf("hide"), bar.take())

    // 收走之后再被叫出来，照样再收。
    taskbar.onBarVisible(false)
    taskbar.onBarVisible(true)
    assertEquals(listOf("schedule 3000"), bar.take())
  }

  @Test
  fun `离开页面就不再收_回来时立刻收`() {
    taskbar.onFocusChanged(true)
    taskbar.onBarVisible(true)
    bar.take()
    taskbar.onFocusChanged(false)
    assertEquals(listOf("cancel"), bar.take())
    // 取消前已经到点的那一下也不动：这时最前面是最近任务或收银，不归管家管。
    taskbar.onRehideTime()
    taskbar.onBarVisible(true)
    assertEquals(emptyList<String>(), bar.take())
    taskbar.onFocusChanged(true)
    assertEquals(listOf("hide"), bar.take())
  }

  @Test
  fun `栏自己收回去了就不用再收`() {
    taskbar.onFocusChanged(true)
    taskbar.onBarVisible(true)
    bar.take()
    taskbar.onBarVisible(false)
    assertEquals(listOf("cancel"), bar.take())
  }

  @Test
  fun `没锁机时完全不动系统栏`() {
    locked = false
    taskbar.onFocusChanged(true)
    taskbar.onBarVisible(true)
    taskbar.onFocusChanged(false)
    taskbar.onFocusChanged(true)
    assertEquals(emptyList<String>(), bar.take())
  }

  @Test
  fun `页面开着时锁机解除_到点不再收_回到页面时还给系统`() {
    taskbar.onFocusChanged(true)
    taskbar.onBarVisible(true)
    bar.take()
    locked = false
    taskbar.onRehideTime()
    assertEquals(emptyList<String>(), bar.take())
    taskbar.onFocusChanged(false)
    taskbar.onFocusChanged(true)
    assertEquals(listOf("show"), bar.take())
    // 只还一次。
    taskbar.onFocusChanged(true)
    assertEquals(emptyList<String>(), bar.take())
  }
}
