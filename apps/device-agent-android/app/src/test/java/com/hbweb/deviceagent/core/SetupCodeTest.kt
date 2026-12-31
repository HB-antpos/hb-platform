package com.hbweb.deviceagent.core

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.hbweb.deviceagent.provisioning.QrReader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SetupCodeTest {
  /** 与主后台 BuildQrPayload 拼出来的同形（值是编的）。 */
  private fun provisioningQr(extras: String) =
    """{"android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME":"com.hbweb.deviceagent/.AdminReceiver",""" +
      """"android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION":"https://hotbargain.vip/api/device-agent/provisioning/agent.apk",""" +
      """"android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",""" +
      """"android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED":true,""" +
      """"android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE":$extras}"""

  @Test
  fun `总部网页的开通二维码_取出开通码和门店`() {
    assertEquals(
      EnrollmentParams(CODE, "1013", null),
      SetupCode.read(provisioningQr("""{"enrollToken":"$CODE","storeCode":"1013"}""")),
    )
  }

  @Test
  fun `单独一串开通码_带不带连字符_大小写都认`() {
    for (text in listOf(CODE, " $CODE\n", "ABCDE-FGHJK-LMNPQ-23456", "abcde-fghjk-lmnpq-23456")) {
      assertEquals(text, EnrollmentParams(text.trim(), null, null), SetupCode.read(text))
    }
  }

  @Test
  fun `不是开通码的一律不认`() {
    val others = listOf(
      "",
      "   ",
      "9300675024235",
      "https://hotbargain.vip/",
      "WIFI:S:Shop;T:WPA;P:secret;;",
      // 少一位、多一位、用了没有的字符。
      CODE.dropLast(1),
      CODE + "A",
      CODE.replace('A', '0'),
      "{",
      "{}",
      """{"enrollToken":"$CODE"}""",
      provisioningQr("null"),
      provisioningQr("{}"),
      provisioningQr("""{"enrollToken":null}"""),
      provisioningQr("""{"enrollToken":"not-a-code","storeCode":"1013"}"""),
    )
    for (text in others) assertNull(text, SetupCode.read(text))
  }

  @Test
  fun `画面里的开通二维码能解出来_转过方向_行尾带填充也行`() {
    val payload = provisioningQr("""{"enrollToken":"$CODE","storeCode":"1013"}""")
    // 网页上用的纠错等级 L；画面 1280×720，二维码占 420 像素高。
    val matrix = QRCodeWriter().encode(payload, BarcodeFormat.QR_CODE, 420, 420, mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.L))
    for (turns in 0..3) {
      for (padding in listOf(0, 64)) {
        val stride = 1280 + padding
        val luma = ByteArray(stride * 720) { 0x90.toByte() }
        for (y in 0 until 420) for (x in 0 until 420) {
          val (u, v) = when (turns) {
            0 -> x to y
            1 -> 419 - y to x
            2 -> 419 - x to 419 - y
            else -> y to 419 - x
          }
          luma[(y + 150) * stride + x + 430] = if (matrix.get(u, v)) 0x10 else 0xF0.toByte()
        }
        assertEquals("转 $turns 次，填充 $padding", payload, QrReader().read(luma, stride, 1280, 720))
      }
    }
  }

  @Test
  fun `离得远_一个点不到三个像素也认得出`() {
    val payload = provisioningQr("""{"enrollToken":"$CODE","storeCode":"1013"}""")
    val matrix = QRCodeWriter().encode(payload, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.L, EncodeHintType.MARGIN to 4))
    val width = 1920
    val height = 1080
    for (pixelsPerModule in listOf(2.6, 3.1, 3.7, 4.5, 6.0)) {
      val size = (matrix.width * pixelsPerModule).toInt()
      val luma = ByteArray(width * height) { 0x90.toByte() }
      for (y in 0 until size) for (x in 0 until size) {
        // 一个像素里取 4×4 个点平均：点的边界不落在像素边界上，和相机拍到的一样发灰。
        var sum = 0
        for (i in 0 until 4) for (j in 0 until 4) {
          val u = ((x + (i + 0.5) / 4) / pixelsPerModule).toInt().coerceAtMost(matrix.width - 1)
          val v = ((y + (j + 0.5) / 4) / pixelsPerModule).toInt().coerceAtMost(matrix.width - 1)
          sum += if (matrix.get(u, v)) 0x20 else 0xE0
        }
        luma[(y + (height - size) / 2 + 17) * width + x + (width - size) / 2 - 23] = (sum / 16).toByte()
      }
      assertEquals("每个点 $pixelsPerModule 像素", payload, QrReader().read(luma, width, width, height))
    }
  }

  @Test
  fun `放大一倍时隔点取中间值_行尾填充不算进去`() {
    // 10×10 的画面取正中 7×7，行尾带 3 字节填充；第 x 列的亮度是 x 的 20 倍。
    val luma = ByteArray(13 * 10) { index -> if (index % 13 < 10) (index % 13 * 20).toByte() else 0xFF.toByte() }
    val zoom = ScanZoom.centre(luma, 13, 10, 10)
    assertEquals(12, zoom.side)
    assertEquals(listOf(20, 30, 40, 50), zoom.luma.take(4).map { it.toInt() and 0xFF })
    assertEquals(130, zoom.luma.last().toInt() and 0xFF)
  }

  @Test
  fun `画面里没有二维码时返回空`() {
    assertNull(QrReader().read(ByteArray(640 * 480) { 0x80.toByte() }, 640, 640, 480))
  }

  @Test
  fun `扫码画面取不超过1080p的最大一档_都超了取最小`() {
    val sizes = listOf(PixelSize(4000, 3000), PixelSize(1920, 1080), PixelSize(1440, 1080), PixelSize(1280, 720), PixelSize(640, 480))
    assertEquals(PixelSize(1920, 1080), ScanSizing.choose(sizes))
    // 1920×1440 长边没超，但短边超了，不在保证支持的范围里。
    assertEquals(PixelSize(1280, 960), ScanSizing.choose(listOf(PixelSize(1920, 1440), PixelSize(1280, 960))))
    assertEquals(PixelSize(2560, 1440), ScanSizing.choose(listOf(PixelSize(4000, 3000), PixelSize(2560, 1440))))
    assertNull(ScanSizing.choose(emptyList()))
  }

  @Test
  fun `预览铺满屏幕且不变形`() {
    val frame = PixelSize(1920, 1080)
    // 横屏平板 16:10，画面 16:9：高对齐，左右裁。
    assertEquals(PixelSize(3272, 1840), ScanSizing.cover(frame, 0, 2944, 1840))
    assertEquals(PixelSize(3272, 1840), ScanSizing.cover(frame, 180, 2944, 1840))
    // 竖屏：画面转了 90 度，显示出来是 1080×1920。
    assertEquals(PixelSize(1840, 3272), ScanSizing.cover(frame, 90, 1840, 2944))
  }

  private companion object {
    const val CODE = "ABCDEFGHJKLMNPQ23456"
  }
}
