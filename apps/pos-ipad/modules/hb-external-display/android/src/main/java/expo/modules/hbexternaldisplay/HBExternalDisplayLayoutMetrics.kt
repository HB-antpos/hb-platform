package expo.modules.hbexternaldisplay

import kotlin.math.max
import kotlin.math.min

internal data class HBExternalDisplayRect(
  val x: Double,
  val y: Double,
  val width: Double,
  val height: Double,
) {
  companion object {
    val ZERO = HBExternalDisplayRect(0.0, 0.0, 0.0, 0.0)
  }
}

/**
 * 客显几何：React 层透明广告窗口与原生媒体层必须使用同一套公式。
 * s = 屏高 / 768（WPF 设计画布高），所有 WPF 像素值乘 s；不做 WPF 的宽屏两侧留白，直接铺满屏幕宽度。
 * 与 TS resolveCustomerDisplayLayout、iOS HBExternalDisplayLayoutMetrics 逐值一致；改这里必须三处同步。
 *
 * 公式对宽高是线性的，所以原生层直接用像素尺寸计算，结果就是 React 层（dp）矩形乘以密度。
 */
internal class HBExternalDisplayLayoutMetrics(width: Double, height: Double) {
  val scale: Double
  val cartFrame: HBExternalDisplayRect
  val advertFrame: HBExternalDisplayRect
  val summaryFrame: HBExternalDisplayRect

  init {
    if (!(width.isFinite() && height.isFinite() && width > 0 && height > 0)) {
      scale = 1.0
      cartFrame = HBExternalDisplayRect.ZERO
      advertFrame = HBExternalDisplayRect.ZERO
      summaryFrame = HBExternalDisplayRect.ZERO
    } else {
      val s = height / 768.0
      // 画布宽夹在 1024…1366 之间；越窄购物车占比越大，最多 0.68（对应 WPF ResolveCartColumnShare）。
      val canvasWidth = min(max(768.0 * width / height, 1024.0), 1366.0)
      val cartShare = 0.60 + 0.08 * ((1366.0 - canvasWidth) / (1366.0 - 1024.0))
      val margin = 18.0 * s
      val summaryHeight = 152.0 * s
      val gap = 20.0 * s
      val contentWidth = width - 2 * margin
      val contentHeight = height - 2 * margin - summaryHeight - gap
      val cartWidth = contentWidth * cartShare
      // 购物车与广告之间固定留 18s。
      val advertWidth = contentWidth * (1 - cartShare) - margin

      scale = s
      cartFrame = HBExternalDisplayRect(margin, margin, cartWidth, contentHeight)
      advertFrame = HBExternalDisplayRect(margin + cartWidth + margin, margin, advertWidth, contentHeight)
      summaryFrame = HBExternalDisplayRect(margin, margin + contentHeight + gap, contentWidth, summaryHeight)
    }
  }
}
