package expo.modules.hbhidkeys

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HBInputDeviceTrackerTest {
  private fun device(
    deviceId: Int,
    name: String = "USBScn",
    keyboard: Boolean = true,
    external: Boolean? = true,
    virtual: Boolean = false,
  ) = HBInputDeviceSnapshot(
    deviceId = deviceId,
    name = name,
    vendorId = 0x1a86,
    productId = 0x5720,
    descriptor = "1a2b3c4d5e6f",
    sources = 0x101,
    keyboard = keyboard,
    external = external,
    virtual = virtual,
  )

  @Test
  fun externalAndKeyboardDevicesAreRelevant() {
    assertTrue(device(1).relevant)
    // Android 10 以下没有 external：键盘类照记。
    assertTrue(device(1, external = null).relevant)
    // 个别机型把 USB 枪认成内置：键盘类仍记。
    assertTrue(device(1, external = false).relevant)
    assertTrue(device(1, keyboard = false, external = true).relevant)
  }

  @Test
  fun builtInAndVirtualDevicesAreIgnored() {
    assertFalse(device(1, keyboard = false, external = false).relevant)
    assertFalse(device(1, keyboard = false, external = null).relevant)
    assertFalse(device(-1, virtual = true).relevant)
  }

  @Test
  fun removedDeviceKeepsTheDetailsSeenBeforeItLeft() {
    val tracker = HBInputDeviceTracker()
    tracker.reset(listOf(device(5)))

    assertEquals(device(5), tracker.removed(5))
    // 同一台只报一次移除。
    assertNull(tracker.removed(5))
  }

  @Test
  fun addedAndChangedDevicesAreRememberedWithTheLatestDetails() {
    val tracker = HBInputDeviceTracker()

    assertEquals(device(7), tracker.added(device(7)))
    assertEquals(device(7, name = "Renamed"), tracker.changed(device(7, name = "Renamed")))
    assertEquals(device(7, name = "Renamed"), tracker.removed(7))
  }

  @Test
  fun irrelevantOrVanishedDevicesAreNotReported() {
    val tracker = HBInputDeviceTracker()
    tracker.reset(listOf(device(1, keyboard = false, external = false)))

    assertNull(tracker.added(null))
    assertNull(tracker.changed(device(2, keyboard = false, external = false)))
    assertNull(tracker.removed(1))
    assertNull(tracker.removed(2))
  }

  @Test
  fun resetForgetsDevicesFromThePreviousRegistration() {
    val tracker = HBInputDeviceTracker()
    tracker.reset(listOf(device(3)))
    tracker.reset(emptyList())

    assertNull(tracker.removed(3))
  }
}
