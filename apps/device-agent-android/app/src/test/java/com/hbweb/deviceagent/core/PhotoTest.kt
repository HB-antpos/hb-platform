package com.hbweb.deviceagent.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream

class PhotoTest {
  private val now = 1_800_000_000_000L
  private val hour = 60 * 60 * 1000L

  /** 安卓的 org.json 没有公开 keySet()，按 keys() 收集。 */
  private fun JSONObject.keyNames(): Set<String> = keys().asSequence().toSet()

  private fun parse(findDevice: String) = PolicyParser.parse("""{"policyVersion":5,"findDevice":$findDevice}""")

  // ---- 策略 ----

  @Test
  fun `没有 photo 一节、为 null 时拍照关，拍完提示默认开，不算问题`() {
    for (policy in listOf(parse("""{"enabled":true}"""), parse("""{"enabled":true,"photo":null}"""))) {
      assertTrue(policy.findDevice.enabled)
      assertEquals(PhotoPolicy(enabled = false, noticeAfterCapture = true), policy.findDevice.photo)
      assertFalse(policy.findDevice.photoEnabled)
      assertTrue(policy.problems.isEmpty())
    }
    // 旧策略连 findDevice 都没有。
    assertEquals(PhotoPolicy.OFF, PolicyParser.parse("""{"policyVersion":5}""").findDevice.photo)
  }

  @Test
  fun `photo 只认明确的 true，并且要查找设备也开着`() {
    assertTrue(parse("""{"enabled":true,"photo":{"enabled":true,"noticeAfterCapture":true}}""").findDevice.photoEnabled)
    assertFalse(parse("""{"enabled":true,"photo":{"enabled":"true"}}""").findDevice.photoEnabled)
    assertFalse(parse("""{"enabled":true,"photo":{"enabled":1}}""").findDevice.photoEnabled)
    assertFalse(parse("""{"enabled":true,"photo":{}}""").findDevice.photoEnabled)
    // 主后台保证不会这样下发；万一下发了，管家自己再取一次「且」。
    val offParent = parse("""{"enabled":false,"photo":{"enabled":true}}""")
    assertFalse(offParent.findDevice.photo.enabled)
    assertFalse(offParent.findDevice.photoEnabled)
  }

  @Test
  fun `noticeAfterCapture 缺失或不是布尔按 true，明确 false 才不提示`() {
    assertTrue(parse("""{"enabled":true,"photo":{"enabled":true}}""").findDevice.photo.noticeAfterCapture)
    assertTrue(parse("""{"enabled":true,"photo":{"enabled":true,"noticeAfterCapture":"false"}}""").findDevice.photo.noticeAfterCapture)
    assertTrue(parse("""{"enabled":true,"photo":{"enabled":true,"noticeAfterCapture":0}}""").findDevice.photo.noticeAfterCapture)
    assertFalse(parse("""{"enabled":true,"photo":{"enabled":true,"noticeAfterCapture":false}}""").findDevice.photo.noticeAfterCapture)
  }

  @Test
  fun `photo 不是对象时拍照关并上报，不认识的字段忽略`() {
    val bad = parse("""{"enabled":true,"photo":true}""")
    assertFalse(bad.findDevice.photoEnabled)
    assertTrue(bad.findDevice.enabled)
    assertEquals(listOf("findDevice.photo：格式不对，已按不启用处理"), bad.problems)
    // Web 策略正文里的门店范围等字段到了平板上也不影响解析。
    val extra = parse("""{"enabled":true,"photo":{"enabled":true,"allStores":false,"storeCodes":["1042"],"x":1}}""")
    assertTrue(extra.findDevice.photoEnabled)
    assertTrue(extra.problems.isEmpty())
  }

  @Test
  fun `拍照开着时通用限制对账不撤相机开关锁，关掉后照常撤`() {
    val toggle = PhotoRules.CAMERA_TOGGLE_RESTRICTION
    assertEquals("disallow_camera_toggle", toggle)
    val applied = setOf("no_factory_reset", toggle, FindDeviceRules.LOCATION_RESTRICTION)
    val desired = emptySet<String>()
    assertEquals(setOf("no_factory_reset"), FindDeviceRules.restrictionsToClear(applied, desired, findDeviceEnabled = true, photoEnabled = true))
    assertEquals(setOf("no_factory_reset", toggle), FindDeviceRules.restrictionsToClear(applied, desired, findDeviceEnabled = true, photoEnabled = false))
    // 原来三参数的调用照旧（拍照默认按关）。
    assertEquals(setOf("no_factory_reset", toggle), FindDeviceRules.restrictionsToClear(applied, desired, findDeviceEnabled = true))
  }

  // ---- 前置检查与指令结果 ----

  @Test
  fun `前置检查按 策略、解锁、权限、停用、镜头 的顺序，前一项不过就不问后面的`() {
    val asked = mutableListOf<String>()
    fun check(enabled: Boolean, unlocked: Boolean, granted: Boolean, disabled: Boolean, lenses: LensAvailability): String? {
      asked.clear()
      return PhotoCommands.precheck(
        enabled,
        unlocked,
        permissionGranted = { asked += "permission"; granted },
        cameraDisabled = { asked += "disabled"; disabled },
        lenses = { asked += "lenses"; lenses },
      )
    }
    val both = LensAvailability(front = true, back = true)
    assertEquals(PhotoCommands.DISABLED, check(false, false, false, true, LensAvailability.NONE))
    assertEquals(emptyList<String>(), asked)
    assertEquals(PhotoCommands.NOT_UNLOCKED, check(true, false, false, true, LensAvailability.NONE))
    // 未解锁时不碰相机服务。
    assertEquals(emptyList<String>(), asked)
    assertEquals(PhotoCommands.PERMISSION_DENIED, check(true, true, false, true, LensAvailability.NONE))
    assertEquals(listOf("permission"), asked)
    assertEquals(PhotoCommands.CAMERA_DISABLED, check(true, true, true, true, LensAvailability.NONE))
    assertEquals(listOf("permission", "disabled"), asked)
    assertEquals(PhotoCommands.NO_CAMERA, check(true, true, true, false, LensAvailability.NONE))
    assertEquals(listOf("permission", "disabled", "lenses"), asked)
    assertNull(check(true, true, true, false, both))
    assertNull(check(true, true, true, false, LensAvailability(front = false, back = true)))
  }

  @Test
  fun `至少拍到一张 DONE，detail 写每只镜头的结果，黑只跟在 OK 后面`() {
    val ok = LensResult(LensStatus.OK)
    assertEquals(CommandOutcome.DONE to "front:OK back:OK", PhotoCommands.outcome(ok, ok))
    assertEquals(
      CommandOutcome.DONE to "front:OK,dark back:CAMERA_IN_USE",
      PhotoCommands.outcome(LensResult(LensStatus.OK, dark = true), LensResult(LensStatus.CAMERA_IN_USE, dark = true)),
    )
    assertEquals(CommandOutcome.DONE to "front:NO_CAMERA back:OK", PhotoCommands.outcome(LensResult(LensStatus.NO_CAMERA), ok))
  }

  @Test
  fun `一张都没拍到 FAILED，detail 照样写成 front 与 back`() {
    assertEquals(
      CommandOutcome.FAILED to "front:CAMERA_IN_USE back:TIMEOUT",
      PhotoCommands.outcome(LensResult(LensStatus.CAMERA_IN_USE), LensResult(LensStatus.TIMEOUT)),
    )
    assertEquals(
      CommandOutcome.FAILED to "front:NO_CAMERA back:CAMERA_ERROR",
      PhotoCommands.outcome(LensResult(LensStatus.NO_CAMERA), LensResult(LensStatus.CAMERA_ERROR)),
    )
  }

  @Test
  fun `相机被占用记 CAMERA_IN_USE，其它相机错误记 CAMERA_ERROR`() {
    // CameraAccessException.reason：DISABLED=1、DISCONNECTED=2、ERROR=3、IN_USE=4、MAX_CAMERAS_IN_USE=5。
    assertEquals(LensStatus.CAMERA_ERROR, LensStatus.fromAccessReason(1))
    assertEquals(LensStatus.CAMERA_IN_USE, LensStatus.fromAccessReason(2))
    assertEquals(LensStatus.CAMERA_ERROR, LensStatus.fromAccessReason(3))
    assertEquals(LensStatus.CAMERA_IN_USE, LensStatus.fromAccessReason(4))
    assertEquals(LensStatus.CAMERA_IN_USE, LensStatus.fromAccessReason(5))
    // StateCallback.onError：IN_USE=1、MAX_CAMERAS_IN_USE=2、DISABLED=3、DEVICE=4、SERVICE=5。
    assertEquals(LensStatus.CAMERA_IN_USE, LensStatus.fromDeviceError(1))
    assertEquals(LensStatus.CAMERA_IN_USE, LensStatus.fromDeviceError(2))
    assertEquals(LensStatus.CAMERA_ERROR, LensStatus.fromDeviceError(3))
    assertEquals(LensStatus.CAMERA_ERROR, LensStatus.fromDeviceError(4))
    assertEquals(LensStatus.CAMERA_ERROR, LensStatus.fromDeviceError(5))
  }

  // ---- 时序 ----

  @Test
  fun `单只镜头封顶 8 秒，两只合计封顶 20 秒`() {
    assertEquals(8_000, PhotoTiming.lensBudgetMs(0))
    assertEquals(8_000, PhotoTiming.lensBudgetMs(8_000))
    assertEquals(5_000, PhotoTiming.lensBudgetMs(15_000))
    assertEquals(0, PhotoTiming.lensBudgetMs(25_000))
    assertEquals(8_000, PhotoTiming.lensBudgetMs(-3))
    // 剩下的不到 2 秒就不再开下一只。
    assertTrue(PhotoTiming.lensBudgetMs(18_500) < PhotoTiming.MIN_LENS_BUDGET_MS)
  }

  @Test
  fun `预热收敛且跑满约 1 秒就拍，不收敛最多等 1 点 5 秒`() {
    assertFalse(PhotoTiming.warmupDone(400, converged = true))
    assertTrue(PhotoTiming.warmupDone(1_000, converged = true))
    assertFalse(PhotoTiming.warmupDone(1_200, converged = false))
    assertTrue(PhotoTiming.warmupDone(1_500, converged = false))
  }

  // ---- 尺寸、压缩、方向 ----

  @Test
  fun `拍照尺寸取长边不超过 1600 的最大一档`() {
    val sizes = listOf(PixelSize(4000, 3000), PixelSize(1920, 1080), PixelSize(1600, 1200), PixelSize(1600, 900), PixelSize(640, 480))
    assertEquals(PixelSize(1600, 1200), PhotoSizing.chooseJpegSize(sizes))
    // 竖着的也按长边算。
    assertEquals(PixelSize(1200, 1600), PhotoSizing.chooseJpegSize(listOf(PixelSize(1200, 1600), PixelSize(1800, 2400))))
    // 一档都没有时取最小的一档，拍完再缩。
    assertEquals(PixelSize(1920, 1080), PhotoSizing.chooseJpegSize(listOf(PixelSize(4000, 3000), PixelSize(1920, 1080))))
    assertNull(PhotoSizing.chooseJpegSize(emptyList()))
    assertNull(PhotoSizing.chooseJpegSize(listOf(PixelSize(0, 0))))
  }

  @Test
  fun `预热用的 YUV 取长边至少 320 的最小一档`() {
    val sizes = listOf(PixelSize(1920, 1080), PixelSize(640, 480), PixelSize(320, 240), PixelSize(176, 144))
    assertEquals(PixelSize(320, 240), PhotoSizing.chooseAnalysisSize(sizes))
    assertEquals(PixelSize(176, 144), PhotoSizing.chooseAnalysisSize(listOf(PixelSize(176, 144), PixelSize(160, 120))))
    assertNull(PhotoSizing.chooseAnalysisSize(emptyList()))
  }

  @Test
  fun `超过 600 KB 或长边超过 1600 才重新压缩，目标是长边 1280 质量 80`() {
    val size = PixelSize(1600, 1200)
    assertEquals(614_400, PhotoSizing.MAX_UPLOAD_BYTES)
    assertFalse(PhotoSizing.needsRecompress(614_400, size))
    assertTrue(PhotoSizing.needsRecompress(614_401, size))
    assertTrue(PhotoSizing.needsRecompress(100_000, PixelSize(1920, 1080)))
    assertEquals(1280 to 80, PhotoSizing.RECOMPRESS_STEPS.first())
    // 兜底的几档只会更小、更省，不会比第一档大。
    assertTrue(PhotoSizing.RECOMPRESS_STEPS.all { (edge, quality) -> edge <= 1280 && quality <= 80 })
  }

  @Test
  fun `等比缩到指定长边，解码采样取 2 的幂`() {
    assertEquals(PixelSize(1280, 960), PhotoSizing.scaledTo(PixelSize(1600, 1200), 1280))
    assertEquals(PixelSize(720, 1280), PhotoSizing.scaledTo(PixelSize(1080, 1920), 1280))
    assertEquals(PixelSize(800, 600), PhotoSizing.scaledTo(PixelSize(800, 600), 1280))
    assertEquals(1, PhotoSizing.sampleSizeFor(PixelSize(1600, 1200), 1280))
    assertEquals(2, PhotoSizing.sampleSizeFor(PixelSize(4000, 3000), 1280))
    assertEquals(4, PhotoSizing.sampleSizeFor(PixelSize(5120, 3840), 1280))
    assertEquals(1, PhotoSizing.sampleSizeFor(PixelSize(0, 0), 1280))
  }

  @Test
  fun `JPEG 方向按镜头安装角度与屏幕方向算，前摄方向相反`() {
    // 后摄：安装角 − 屏幕角。
    assertEquals(90, PhotoOrientation.jpegOrientation(90, 0, frontFacing = false))
    assertEquals(0, PhotoOrientation.jpegOrientation(90, 90, frontFacing = false))
    assertEquals(180, PhotoOrientation.jpegOrientation(90, 270, frontFacing = false))
    // 前摄：安装角 + 屏幕角。
    assertEquals(270, PhotoOrientation.jpegOrientation(270, 0, frontFacing = true))
    assertEquals(0, PhotoOrientation.jpegOrientation(270, 90, frontFacing = true))
    assertEquals(180, PhotoOrientation.jpegOrientation(270, 270, frontFacing = true))
    // 屏幕角就近取 90 的倍数，越界的角度先规整。
    assertEquals(0, PhotoOrientation.jpegOrientation(90, 100, frontFacing = false))
    assertEquals(90, PhotoOrientation.jpegOrientation(450, 360, frontFacing = false))
    assertEquals(270, PhotoOrientation.surfaceRotationDegrees(3))
  }

  @Test
  fun `EXIF 方向换成要转的角度`() {
    assertEquals(0, PhotoOrientation.rotationFromExif(1))
    assertEquals(180, PhotoOrientation.rotationFromExif(3))
    assertEquals(90, PhotoOrientation.rotationFromExif(6))
    assertEquals(270, PhotoOrientation.rotationFromExif(8))
    assertEquals(0, PhotoOrientation.rotationFromExif(0))
  }

  /** 拼一个只有 EXIF 方向标记的最小 JPEG 头（可选先放一段 JFIF）。 */
  private fun exifJpeg(orientation: Int, little: Boolean, withJfif: Boolean = false): ByteArray {
    val out = ByteArrayOutputStream()
    fun u16(value: Int) {
      if (little) {
        out.write(value and 0xFF); out.write(value shr 8 and 0xFF)
      } else {
        out.write(value shr 8 and 0xFF); out.write(value and 0xFF)
      }
    }
    fun u32(value: Int) {
      if (little) {
        u16(value and 0xFFFF); u16(value ushr 16)
      } else {
        u16(value ushr 16); u16(value and 0xFFFF)
      }
    }
    out.write(0xFF); out.write(0xD8)
    if (withJfif) {
      out.write(byteArrayOf(0xFF.toByte(), 0xE0.toByte(), 0, 16, 'J'.code.toByte(), 'F'.code.toByte(), 'I'.code.toByte(), 'F'.code.toByte(), 0))
      out.write(ByteArray(9))
    }
    out.write(0xFF); out.write(0xE1)
    // 长度 = 长度字段 2 + "Exif\0\0" 6 + TIFF 头 8 + 条目数 2 + 一个条目 12 + 下一个 IFD 4。
    val length = 2 + 6 + 8 + 2 + 12 + 4
    out.write(length shr 8); out.write(length and 0xFF)
    out.write("Exif".toByteArray()); out.write(0); out.write(0)
    out.write(if (little) 'I'.code else 'M'.code); out.write(if (little) 'I'.code else 'M'.code)
    u16(42); u32(8)
    u16(1)
    u16(0x0112); u16(3); u32(1); u16(orientation); u16(0)
    u32(0)
    out.write(0xFF); out.write(0xDA)
    return out.toByteArray()
  }

  @Test
  fun `读 JPEG 里的 EXIF 方向，大小端都认，可以跳过前面的 JFIF 段`() {
    assertEquals(6, JpegExif.orientation(exifJpeg(6, little = true)))
    assertEquals(8, JpegExif.orientation(exifJpeg(8, little = false)))
    assertEquals(3, JpegExif.orientation(exifJpeg(3, little = true, withJfif = true)))
  }

  @Test
  fun `读不到 EXIF 方向一律当 1`() {
    assertEquals(1, JpegExif.orientation(ByteArray(0)))
    assertEquals(1, JpegExif.orientation(byteArrayOf(0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte())))
    // 没有 EXIF 段，直接到图像数据。
    assertEquals(1, JpegExif.orientation(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xDA.toByte(), 0, 2)))
    // 方向值不合法（0）。
    assertEquals(1, JpegExif.orientation(exifJpeg(0, little = true)))
    // 截断的段。
    val truncated = exifJpeg(6, little = true).copyOf(20)
    assertEquals(1, JpegExif.orientation(truncated))
  }

  // ---- 判黑 ----

  @Test
  fun `按行跨度与像素跨度取 Y 平面平均亮度，低于 20 记黑`() {
    // 4×2 的 Y 平面，每行带 2 字节填充（rowStride 6），填充里是会拉高平均值的 255。
    val plane = byteArrayOf(10, 10, 10, 10, -1, -1, 30, 30, 30, 30, -1, -1)
    assertEquals(20.0, PhotoBrightness.meanLuma(plane, 4, 2, rowStride = 6, pixelStride = 1, step = 1)!!, 1e-9)
    assertFalse(PhotoBrightness.isDark(20.0))
    assertTrue(PhotoBrightness.isDark(19.9))
    assertFalse(PhotoBrightness.isDark(null))
    // 隔点取样。
    assertEquals(10.0, PhotoBrightness.meanLuma(plane, 4, 2, rowStride = 6, pixelStride = 1, step = 2)!!, 1e-9)
    // 像素跨度 2（交错格式）：只取偶数位。
    val interleaved = byteArrayOf(5, 100, 5, 100)
    assertEquals(5.0, PhotoBrightness.meanLuma(interleaved, 2, 1, rowStride = 4, pixelStride = 2, step = 1)!!, 1e-9)
  }

  @Test
  fun `最后一行不带填充时越界的点跳过，参数不对为 null`() {
    // 2 行、rowStride 6，但缓冲只有 6 + 4 字节。
    val plane = byteArrayOf(0, 0, 0, 0, 9, 9, 0, 0, 0, 0)
    assertEquals(0.0, PhotoBrightness.meanLuma(plane, 4, 2, rowStride = 6, pixelStride = 1, step = 1)!!, 1e-9)
    assertNull(PhotoBrightness.meanLuma(plane, 0, 2, rowStride = 6, pixelStride = 1))
    assertNull(PhotoBrightness.meanLuma(ByteArray(0), 4, 2, rowStride = 6, pixelStride = 1))
  }

  // ---- 本机队列 ----

  private fun photo(commandId: Long, lens: PhotoLens, queuedAt: Long, dark: Boolean = false) =
    QueuedPhoto(commandId, lens, capturedAtMs = queuedAt - 1_000, dark = dark, queuedAtMs = queuedAt)

  @Test
  fun `队列最多 4 张，超出删最旧的`() {
    var queue = PhotoQueue.EMPTY
    val evicted = mutableListOf<QueuedPhoto>()
    for ((index, item) in listOf(
      photo(10, PhotoLens.FRONT, now),
      photo(10, PhotoLens.BACK, now + 1),
      photo(11, PhotoLens.FRONT, now + 2),
      photo(11, PhotoLens.BACK, now + 3),
      photo(12, PhotoLens.FRONT, now + 4),
    ).withIndex()) {
      val (next, dropped) = queue.added(item)
      queue = next
      if (index < 4) assertTrue(dropped.isEmpty())
      evicted += dropped
    }
    assertEquals(4, queue.size)
    assertEquals(listOf(photo(10, PhotoLens.FRONT, now)), evicted)
    assertEquals(listOf("10-back.jpg", "11-front.jpg", "11-back.jpg", "12-front.jpg"), queue.uploadOrder().map { it.fileName })
  }

  @Test
  fun `同一条指令同一只镜头再入队就替换，出队只删那一张`() {
    val (first, _) = PhotoQueue.EMPTY.added(photo(10, PhotoLens.FRONT, now))
    val (second, dropped) = first.added(photo(10, PhotoLens.FRONT, now + 5, dark = true))
    assertTrue(dropped.isEmpty())
    assertEquals(listOf(photo(10, PhotoLens.FRONT, now + 5, dark = true)), second.entries)
    val (both, _) = second.added(photo(10, PhotoLens.BACK, now + 6))
    assertEquals(listOf(photo(10, PhotoLens.BACK, now + 6)), both.removed(10, PhotoLens.FRONT).entries)
  }

  @Test
  fun `入队满 24 小时没传上去就放弃，时钟往回拨一天以上也放弃`() {
    val (queue, _) = PhotoQueue.EMPTY.added(photo(10, PhotoLens.FRONT, now))
    val (q2, _) = queue.added(photo(11, PhotoLens.FRONT, now + 2 * hour))
    val (kept, expired) = q2.withoutExpired(now + 24 * hour + 1)
    assertEquals(listOf(11L), kept.entries.map { it.commandId })
    assertEquals(listOf(10L), expired.map { it.commandId })
    // 正好 24 小时还留着。
    assertTrue(q2.withoutExpired(now + 24 * hour).second.isEmpty())
    // 时钟被往回拨了一天多。
    assertEquals(2, q2.withoutExpired(now - 25 * hour).second.size)
  }

  @Test
  fun `清单 JSON 往返一致，读不懂按空清单，单条坏的跳过`() {
    val (queue, _) = PhotoQueue.EMPTY.added(photo(10, PhotoLens.FRONT, now, dark = true))
    val (full, _) = queue.added(photo(10, PhotoLens.BACK, now + 1))
    assertEquals(full, PhotoQueue.fromJson(full.toJson()))
    assertEquals(PhotoQueue.EMPTY, PhotoQueue.fromJson(null))
    assertEquals(PhotoQueue.EMPTY, PhotoQueue.fromJson("not json"))
    assertEquals(PhotoQueue.EMPTY, PhotoQueue.fromJson("""{"photos":"x"}"""))
    val mixed = """{"photos":[{"commandId":0,"lens":"front","capturedAtMs":1,"queuedAtMs":1},
      {"commandId":5,"lens":"side","capturedAtMs":1,"queuedAtMs":1},
      {"commandId":6,"lens":"back","capturedAtMs":2,"queuedAtMs":3,"dark":true}]}"""
    assertEquals(listOf(QueuedPhoto(6, PhotoLens.BACK, 2, true, 3)), PhotoQueue.fromJson(mixed).entries)
  }

  @Test
  fun `文件名是 指令编号-镜头 点 jpg，别的文件名不认`() {
    assertEquals("123-front.jpg", PhotoQueue.fileName(123, PhotoLens.FRONT))
    assertEquals(123L to PhotoLens.BACK, PhotoQueue.parseFileName("123-back.jpg"))
    assertNull(PhotoQueue.parseFileName("queue.json"))
    assertNull(PhotoQueue.parseFileName("0-front.jpg"))
    assertNull(PhotoQueue.parseFileName("12-side.jpg"))
    assertNull(PhotoQueue.parseFileName("12-front.jpg.part"))
    assertNull(PhotoQueue.parseFileName("../12-front.jpg"))
  }

  // ---- 上传 ----

  @Test
  fun `上传 2xx 删，网络错、401、408、429、5xx 留着重试，其它 4xx 永久失败`() {
    assertEquals(PhotoUploadVerdict.DONE, PhotoUpload.classify(200))
    assertEquals(PhotoUploadVerdict.DONE, PhotoUpload.classify(201))
    assertEquals(PhotoUploadVerdict.RETRY, PhotoUpload.classify(null))
    for (status in listOf(401, 408, 429, 500, 502, 503, 504)) assertEquals("$status", PhotoUploadVerdict.RETRY, PhotoUpload.classify(status))
    for (status in listOf(400, 403, 404, 409, 413, 415)) assertEquals("$status", PhotoUploadVerdict.DROP, PhotoUpload.classify(status))
    // 约定没提到的按重试（24 小时后自然放弃）。
    assertEquals(PhotoUploadVerdict.RETRY, PhotoUpload.classify(302))
  }

  @Test
  fun `上传地址与请求头名照约定`() {
    assertEquals("/api/device-agent/photos/123/front", PhotoUpload.path(123, PhotoLens.FRONT))
    assertEquals("/api/device-agent/photos/9/back", PhotoUpload.path(9, PhotoLens.BACK))
    assertEquals("image/jpeg", PhotoUpload.CONTENT_TYPE)
    assertEquals("X-Photo-Captured-At-Ms", PhotoUpload.HEADER_CAPTURED_AT)
    assertEquals("X-Photo-Dark", PhotoUpload.HEADER_DARK)
  }

  // ---- 心跳 camera 一节 ----

  @Test
  fun `已授就是 GRANTED，没授时管理员授不了是 NOT_ADMIN_GRANTABLE，读不到按实际状态`() {
    assertEquals(CameraPermissionState.GRANTED, CameraPermissionState.of(granted = true, adminCanGrant = false))
    assertEquals(CameraPermissionState.GRANTED, CameraPermissionState.of(granted = true, adminCanGrant = null))
    assertEquals(CameraPermissionState.NOT_ADMIN_GRANTABLE, CameraPermissionState.of(granted = false, adminCanGrant = false))
    assertEquals(CameraPermissionState.DENIED, CameraPermissionState.of(granted = false, adminCanGrant = true))
    assertEquals(CameraPermissionState.DENIED, CameraPermissionState.of(granted = false, adminCanGrant = null))
  }

  @Test
  fun `camera 一节的键与约定一字不差，从没拍过 lastCapture 为 null`() {
    val status = CameraStatus(
      permission = CameraPermissionState.GRANTED,
      lenses = LensAvailability(front = true, back = false),
      disabledByPolicy = false,
      toggleLocked = true,
      pendingUploads = 2,
      lastCapture = null,
    )
    val json = status.toJson()
    assertEquals(setOf("permission", "lenses", "disabledByPolicy", "toggleLocked", "pendingUploads", "lastCapture"), json.keyNames())
    assertEquals("GRANTED", json.getString("permission"))
    assertEquals(setOf("front", "back"), json.getJSONObject("lenses").keyNames())
    assertTrue(json.getJSONObject("lenses").getBoolean("front"))
    assertFalse(json.getJSONObject("lenses").getBoolean("back"))
    assertTrue(json.getBoolean("toggleLocked"))
    assertEquals(2, json.getInt("pendingUploads"))
    assertTrue(json.isNull("lastCapture"))
    assertTrue(json.has("lastCapture"))
  }

  @Test
  fun `lastCapture 写 指令编号、时刻、前后两只的结果，本机存取往返一致`() {
    val record = PhotoCaptureRecord(123, 1_765_000_000_000, LensStatus.OK, LensStatus.CAMERA_IN_USE)
    val json = record.toJson()
    assertEquals(setOf("commandId", "atMs", "front", "back"), json.keyNames())
    assertEquals(123L, json.getLong("commandId"))
    assertEquals(1_765_000_000_000L, json.getLong("atMs"))
    assertEquals("OK", json.getString("front"))
    assertEquals("CAMERA_IN_USE", json.getString("back"))
    assertEquals(record, PhotoCaptureRecord.fromJson(json.toString()))
    assertNull(PhotoCaptureRecord.fromJson(null))
    assertNull(PhotoCaptureRecord.fromJson("{}"))
    assertNull(PhotoCaptureRecord.fromJson("""{"commandId":1,"atMs":2,"front":"MAYBE","back":"OK"}"""))
    assertNull(PhotoCaptureRecord.fromJson("not json"))
  }

  private fun heartbeat(camera: CameraStatus?) = Heartbeat(
    agentVersionCode = 1,
    agentVersionName = "0.1.0",
    isDeviceOwner = true,
    appliedPolicyVersion = 5,
    androidRelease = "16",
    sdkInt = 36,
    securityPatch = "2026-09-05",
    manufacturer = "LENOVO",
    model = "TB373FU",
    serialNumber = null,
    apps = emptyList(),
    policyProblems = emptyList(),
    sentAtMs = now,
    camera = camera,
  )

  @Test
  fun `拍照关着时心跳里连 camera 键都没有，开着时带上`() {
    assertFalse(JSONObject(AgentMessages.heartbeat(heartbeat(null))).has("camera"))
    val status = CameraStatus(
      CameraPermissionState.NOT_ADMIN_GRANTABLE,
      LensAvailability(front = true, back = true),
      disabledByPolicy = true,
      toggleLocked = false,
      pendingUploads = 0,
      lastCapture = PhotoCaptureRecord(7, now, LensStatus.OK, LensStatus.OK),
    )
    val camera = JSONObject(AgentMessages.heartbeat(heartbeat(status))).getJSONObject("camera")
    assertEquals("NOT_ADMIN_GRANTABLE", camera.getString("permission"))
    assertTrue(camera.getBoolean("disabledByPolicy"))
    assertEquals(7L, camera.getJSONObject("lastCapture").getLong("commandId"))
  }

  // ---- 拍完提示 ----

  @Test
  fun `拍完提示按实际拍到的镜头选措辞，一张没拍到或策略关了不提示`() {
    assertEquals(PhotoNoticeVariant.BOTH, PhotoNoticeVariant.toShow(true, LensStatus.OK, LensStatus.OK))
    assertEquals(PhotoNoticeVariant.FRONT_ONLY, PhotoNoticeVariant.toShow(true, LensStatus.OK, LensStatus.CAMERA_IN_USE))
    assertEquals(PhotoNoticeVariant.BACK_ONLY, PhotoNoticeVariant.toShow(true, LensStatus.NO_CAMERA, LensStatus.OK))
    assertNull(PhotoNoticeVariant.toShow(true, LensStatus.TIMEOUT, LensStatus.CAMERA_ERROR))
    assertNull(PhotoNoticeVariant.toShow(false, LensStatus.OK, LensStatus.OK))
  }

  @Test
  fun `主路线是相机前台服务，备用路线默认不开`() {
    assertFalse(PhotoRoute.USE_ACTIVITY_ROUTE)
    assertEquals(listOf(PhotoLens.FRONT, PhotoLens.BACK), PhotoLens.ORDER)
    assertEquals(PhotoLens.BACK, PhotoLens.fromWire("back"))
    assertNull(PhotoLens.fromWire("BACK"))
  }
}
