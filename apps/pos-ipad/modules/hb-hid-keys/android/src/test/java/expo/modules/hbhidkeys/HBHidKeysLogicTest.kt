package expo.modules.hbhidkeys

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HBHidKeysLogicTest {
  @Test
  fun barcodeDigitsAndLettersAreCharacters() {
    assertEquals(HidKeyKind.CHARACTER, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_9, '9'.code, false))
    assertEquals(HidKeyKind.CHARACTER, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_A, 'A'.code, false))
    assertEquals(HidKeyKind.CHARACTER, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_MINUS, '-'.code, false))
  }

  @Test
  fun enterNumpadEnterAndTabEndAScan() {
    assertEquals(HidKeyKind.TERMINATOR, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_ENTER, '\n'.code, false))
    assertEquals(HidKeyKind.TERMINATOR, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_NUMPAD_ENTER, '\n'.code, false))
    assertEquals(HidKeyKind.TERMINATOR, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_TAB, '\t'.code, false))
  }

  @Test
  fun shiftIsSwallowedButSystemAndShortcutKeysPass() {
    assertEquals(HidKeyKind.MODIFIER, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_SHIFT_LEFT, 0, false))
    assertEquals(HidKeyKind.PASS, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_BACK, 0, false))
    assertEquals(HidKeyKind.PASS, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_VOLUME_UP, 0, false))
    assertEquals(HidKeyKind.PASS, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_DPAD_DOWN, 0, false))
    // Ctrl+C 之类的快捷键、Ctrl+回车都不拦。
    assertEquals(HidKeyKind.PASS, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_C, 'c'.code, true))
    assertEquals(HidKeyKind.PASS, HBHidKeyPolicy.classify(KeyEvent.KEYCODE_ENTER, '\n'.code, true))
  }

  @Test
  fun controlAndDeadKeysAreNotBarcodeCharacters() {
    assertFalse(HBHidKeyPolicy.isBarcodeCharacter(0))
    assertFalse(HBHidKeyPolicy.isBarcodeCharacter(0x1b))
    assertFalse(HBHidKeyPolicy.isBarcodeCharacter('`'.code or android.view.KeyCharacterMap.COMBINING_ACCENT))
    assertTrue(HBHidKeyPolicy.isBarcodeCharacter(' '.code))
  }

  @Test
  fun accumulatorJoinsAFastScanAndClearsAfterTerminator() {
    val accumulator = HBHidScanAccumulator()
    "9528503822011".forEachIndexed { index, ch -> accumulator.append(ch, 1_000L + index * 5) }
    assertEquals("9528503822011", accumulator.terminate(1_070L))
    assertNull(accumulator.terminate(1_080L))
  }

  @Test
  fun backToBackScansStaySeparate() {
    // 连扫：上一枪回车后立刻开始下一枪，两枪互不串码。
    val accumulator = HBHidScanAccumulator()
    "111".forEachIndexed { index, ch -> accumulator.append(ch, 1_000L + index) }
    assertEquals("111", accumulator.terminate(1_003L))
    "222".forEachIndexed { index, ch -> accumulator.append(ch, 1_004L + index) }
    assertEquals("222", accumulator.terminate(1_007L))
  }

  @Test
  fun staleFragmentIsDroppedBeforeTheNextScan() {
    val accumulator = HBHidScanAccumulator(idleResetMs = 600)
    accumulator.append('x', 1_000L)
    "123".forEachIndexed { index, ch -> accumulator.append(ch, 2_000L + index) }
    assertEquals("123", accumulator.terminate(2_010L))
    accumulator.append('y', 3_000L)
    assertNull(accumulator.terminate(3_700L))
  }

  @Test
  fun overlongInputIsDiscarded() {
    val accumulator = HBHidScanAccumulator(maxLength = 4)
    "12345".forEachIndexed { index, ch -> accumulator.append(ch, 1_000L + index) }
    assertEquals(0, accumulator.pendingLength)
    assertNull(accumulator.terminate(1_010L))
  }
}
