package expo.modules.hbexternaldisplay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HBExternalDisplayLayoutAndMediaTest {
  private val epsilon = 1e-9

  private fun assertRect(expected: HBExternalDisplayRect, actual: HBExternalDisplayRect) {
    assertEquals(expected.x, actual.x, epsilon)
    assertEquals(expected.y, actual.y, epsilon)
    assertEquals(expected.width, actual.width, epsilon)
    assertEquals(expected.height, actual.height, epsilon)
  }

  @Test
  fun fourByThreeCanvasUsesTheNarrowCartShare() {
    val metrics = HBExternalDisplayLayoutMetrics(1024.0, 768.0)

    assertEquals(1.0, metrics.scale, epsilon)
    // 4:3 画布宽 1024 → 购物车占 68%。
    assertRect(HBExternalDisplayRect(18.0, 18.0, 988.0 * 0.68, 560.0), metrics.cartFrame)
    assertRect(HBExternalDisplayRect(18.0 + 988.0 * 0.68 + 18.0, 18.0, 988.0 * 0.32 - 18.0, 560.0), metrics.advertFrame)
    assertRect(HBExternalDisplayRect(18.0, 598.0, 988.0, 152.0), metrics.summaryFrame)
  }

  @Test
  fun fullHdPanelsScaleWithHeightAndAlignToTheRightMargin() {
    val metrics = HBExternalDisplayLayoutMetrics(1920.0, 1080.0)
    val margin = 18.0 * metrics.scale

    assertEquals(1080.0 / 768.0, metrics.scale, epsilon)
    assertEquals(1920.0 - margin, metrics.advertFrame.x + metrics.advertFrame.width, epsilon)
    assertEquals(metrics.cartFrame.height, metrics.advertFrame.height, epsilon)
    assertEquals(1080.0 - margin, metrics.summaryFrame.y + metrics.summaryFrame.height, epsilon)
    assertEquals(
      18.0 * metrics.scale,
      metrics.advertFrame.x - (metrics.cartFrame.x + metrics.cartFrame.width),
      epsilon,
    )
  }

  @Test
  fun pixelLayoutIsTheDipLayoutTimesDensity() {
    // 原生层按像素算、React 层按 dp 算：公式线性，像素矩形 = dp 矩形 × 密度。
    val dip = HBExternalDisplayLayoutMetrics(1920.0 / 2.125, 1080.0 / 2.125)
    val pixels = HBExternalDisplayLayoutMetrics(1920.0, 1080.0)

    assertEquals(dip.advertFrame.x * 2.125, pixels.advertFrame.x, 1e-6)
    assertEquals(dip.advertFrame.width * 2.125, pixels.advertFrame.width, 1e-6)
  }

  @Test
  fun invalidSizesFallBackToEmptyFrames() {
    val metrics = HBExternalDisplayLayoutMetrics(0.0, Double.NaN)

    assertEquals(1.0, metrics.scale, epsilon)
    assertEquals(HBExternalDisplayRect.ZERO, metrics.advertFrame)
  }

  @Test
  fun videoRetryStateAllowsTwoFailuresPerAdvertAndResetsOnChange() {
    val state = HBExternalDisplayVideoRetryState()
    val first = HBExternalDisplayAdvertIdentity("video", "file:///a.mp4")
    val second = HBExternalDisplayAdvertIdentity("video", "file:///b.mp4")

    state.prepare(first)
    state.recordFailure(first)
    assertTrue(state.shouldRetry(first))
    state.prepare(first)
    state.recordFailure(first)
    assertFalse(state.canAttempt(first))
    assertFalse(state.shouldRetry(first))

    state.prepare(second)
    assertTrue(state.canAttempt(first))
    // 已换成另一条广告：旧广告的重试作废。
    assertFalse(state.shouldRetry(first))

    state.reset()
    assertEquals(null, state.lastRequestedIdentity)
  }

  @Test
  fun imageSampleSizeKeepsAtLeastTheTargetResolution() {
    assertEquals(2, HBExternalDisplayMediaMath.sampleSize(4000, 3000, 1920, 1080))
    assertEquals(4, HBExternalDisplayMediaMath.sampleSize(7680, 4320, 1920, 1080))
    assertEquals(1, HBExternalDisplayMediaMath.sampleSize(1280, 720, 1920, 1080))
    assertEquals(1, HBExternalDisplayMediaMath.sampleSize(0, 0, 1920, 1080))
  }

  @Test
  fun aspectFitNeverCropsTheVideo() {
    assertEquals(1f to 0.75f, HBExternalDisplayMediaMath.aspectFitScale(400, 300, 1920, 1080))
    val (portraitX, portraitY) = HBExternalDisplayMediaMath.aspectFitScale(400, 300, 1080, 1920)
    assertEquals(0.421875f, portraitX, 1e-6f)
    assertEquals(1f, portraitY, 0f)
    assertEquals(1f to 1f, HBExternalDisplayMediaMath.aspectFitScale(400, 300, 0, 0))
  }
}
