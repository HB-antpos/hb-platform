package com.hbweb.deviceagent.core

import org.json.JSONException
import org.json.JSONObject

/**
 * 从登记页扫到（或用扫码枪打进输入框）的内容里认出开通码。
 *
 * 认两种：总部网页「生成开通码」里的二维码（就是开机向导扫的那一个，一段 JSON，开通码在附加参数里），
 * 和单独一串开通码。别的二维码一律不认：门店里到处是商品码、付款码，扫错了不该发到总部去试。
 */
object SetupCode {
  /** 安卓规定的键名，与主后台 DeviceAgentProvisioning.BuildQrPayload 写的一致。 */
  private const val KEY_ADMIN_EXTRAS = "android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE"

  /** 形状与主后台 DeviceAgentCredentials 的一致：20 位、没有 0 / 1 / I / O，分隔的连字符和空白不算，不分大小写。 */
  private val CODE = Regex("^[2-9A-HJ-NP-Z]{20}$")
  private val SEPARATORS = Regex("[\\s-]")

  /** 认不出来返回 null。 */
  fun read(text: String): EnrollmentParams? {
    val trimmed = text.trim()
    if (trimmed.startsWith("{")) return fromProvisioningQr(trimmed)
    return if (looksLikeCode(trimmed)) EnrollmentParams(trimmed, null, null) else null
  }

  private fun fromProvisioningQr(json: String): EnrollmentParams? {
    val extras = try {
      JSONObject(json).optJSONObject(KEY_ADMIN_EXTRAS)
    } catch (error: JSONException) {
      null
    } ?: return null
    val values = listOf(EnrollmentParams.KEY_TOKEN, EnrollmentParams.KEY_STORE, EnrollmentParams.KEY_SERVER)
      .associateWith { key -> extras.opt(key) as? String }
    return EnrollmentParams.from(values)?.takeIf { looksLikeCode(it.token) }
  }

  private fun looksLikeCode(text: String): Boolean = CODE.matches(text.replace(SEPARATORS, "").uppercase())
}

/** 扫码用的画面尺寸。 */
object ScanSizing {
  /** 所有硬件等级都保证「预览 + 同尺寸分析」能同时开的上限。 */
  private const val MAX_LONG_EDGE = 1920
  private const val MAX_SHORT_EDGE = 1080

  /** 不超过 1080p 的最大一档：开通二维码有 80 多个点宽，画面越清楚离得越远也扫得到。都超了就取最小一档。 */
  fun choose(sizes: List<PixelSize>): PixelSize? {
    val valid = sizes.filter { it.valid }
    return valid.filter { it.longEdge <= MAX_LONG_EDGE && minOf(it.width, it.height) <= MAX_SHORT_EDGE }.maxByOrNull { it.area }
      ?: valid.minByOrNull { it.area }
  }

  /**
   * 预览控件该多大，才能不变形地铺满 [viewWidth]×[viewHeight]（多出来的两边裁掉）。
   * [rotationDegrees] 是画面相对屏幕转了多少：90 / 270 时显示出来宽高对调。
   */
  fun cover(frame: PixelSize, rotationDegrees: Int, viewWidth: Int, viewHeight: Int): PixelSize {
    val swapped = rotationDegrees % 180 != 0
    val width = if (swapped) frame.height else frame.width
    val height = if (swapped) frame.width else frame.height
    val scale = maxOf(viewWidth.toDouble() / width, viewHeight.toDouble() / height)
    return PixelSize(Math.ceil(width * scale).toInt(), Math.ceil(height * scale).toInt())
  }
}

/** 把画面正中一块放大一倍（双线性），给认码用。 */
object ScanZoom {
  /** 取画面短边的七成，比取景框（五成多）大一圈，没对准也在里面。 */
  private const val SHARE_PERCENT = 70

  /** 放大后的正方形，每行 [side] 字节，没有填充。 */
  class Square(val luma: ByteArray, val side: Int)

  fun centre(luma: ByteArray, stride: Int, width: Int, height: Int): Square {
    val source = minOf(width, height) * SHARE_PERCENT / 100
    val left = (width - source) / 2
    val top = (height - source) / 2
    val side = (source - 1) * 2
    val out = ByteArray(side * side)
    for (y in 0 until side) {
      val upper = (top + y / 2) * stride + left
      // 偶数行正好落在原来的一行上，奇数行取上下两行的中间；列同理。
      val lower = if (y % 2 == 0) upper else upper + stride
      var at = y * side
      for (x in 0 until side) {
        val from = x / 2
        val to = from + x % 2
        val sum = (luma[upper + from].toInt() and 0xFF) + (luma[upper + to].toInt() and 0xFF) +
          (luma[lower + from].toInt() and 0xFF) + (luma[lower + to].toInt() and 0xFF)
        out[at++] = (sum shr 2).toByte()
      }
    }
    return Square(out, side)
  }
}
