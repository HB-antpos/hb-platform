package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/*
 * 查找设备 · 远程拍照（第 1 期）里不碰安卓接口的部分：策略解析、前置检查顺序、指令结果、尺寸与压缩目标、
 * 方向、亮度判黑、本机队列（淘汰与过期）、上传响应码分类、心跳 `camera` 一节。
 * 方案见 docs/plans/2026-12-06-android-device-agent-remote-photo.md；字段名与主后台、Web、员工 App 共用，不能改。
 */

/** 走哪条路线拍照。真机验完再定，不进策略（方案「两条路线」）。 */
object PhotoRoute {
  /**
   * false（主路线）：只带 camera 类型的前台服务 PhotoService，没有界面。
   * true（备用路线）：先弹管家自己的全屏页 PhotoActivity，再拍——主路线在真机上拍不到（后台 / 息屏时相机被系统挡住）时改这里。
   * 两条路线共用同一套拍照代码（finddevice/CameraShooter），只是「谁让进程处在能用相机的状态」不同。
   */
  const val USE_ACTIVITY_ROUTE = false
}

// ---------------------------------------------------------------- 策略

/**
 * 策略 `findDevice.photo`。下发给平板的只有 `enabled` 与 `noticeAfterCapture`（门店范围已由主后台算好）。
 * [enabled] 已经和 `findDevice.enabled` 取过「且」：查找设备关着时拍照一定关。
 */
data class PhotoPolicy(val enabled: Boolean, val noticeAfterCapture: Boolean) {
  companion object {
    /** 旧策略没有 photo 一节、或读不懂时：拍照关；拍完提示默认开。 */
    val OFF = PhotoPolicy(enabled = false, noticeAfterCapture = true)
  }
}

internal object PhotoPolicyParser {
  /**
   * 约定第 1 节：`photo` 缺失 / null / 不是对象 / `enabled` 不是明确的 true → 拍照关；
   * `noticeAfterCapture` 缺失或不是布尔 → true。不认识的字段忽略。
   * `photo` 带了却不是对象时照 findDevice 的写法上报一条，方便总部发现配错。
   */
  fun parse(findDevice: JSONObject, findDeviceEnabled: Boolean, problems: MutableList<String>): PhotoPolicy {
    if (findDevice.isNull("photo")) return PhotoPolicy.OFF
    val item = findDevice.optJSONObject("photo")
    if (item == null) {
      problems += "findDevice.photo：格式不对，已按不启用处理"
      return PhotoPolicy.OFF
    }
    val notice = item.opt("noticeAfterCapture") as? Boolean ?: true
    // 与 findDevice 一样只认明确的 true；再和查找设备总开关取「且」（主后台已保证，这里再兜一次）。
    return PhotoPolicy(enabled = findDeviceEnabled && item.opt("enabled") == true, noticeAfterCapture = notice)
  }
}

/** 远程拍照的固定规则。 */
object PhotoRules {
  /**
   * 不让店员在快捷设置里关「相机访问」（关了应用只会收到黑画面，不报错）。即 `UserManager.DISALLOW_CAMERA_TOGGLE`，
   * 安卓 12 起有、只有设备所有者能设。注意它的键值是 `disallow_camera_toggle`，不是 `no_` 开头（方案里写的
   * `no_camera_toggle` 是笔误，以平台常量为准；这个键不上心跳，心跳只报 `toggleLocked`）。
   */
  const val CAMERA_TOGGLE_RESTRICTION = "disallow_camera_toggle"
}

// ---------------------------------------------------------------- 指令

/** 前后两只镜头。拍的顺序固定先前摄后后摄（拿着平板的人通常正对屏幕，前摄更有用）。 */
enum class PhotoLens(val wire: String) {
  FRONT("front"),
  BACK("back"),
  ;

  companion object {
    val ORDER: List<PhotoLens> = listOf(FRONT, BACK)

    fun fromWire(value: String): PhotoLens? = entries.firstOrNull { it.wire == value }
  }
}

/** 这台平板上有没有前 / 后朝向的镜头（CameraManager.getCameraIdList 里 LENS_FACING 为 FRONT / BACK 的）。 */
data class LensAvailability(val front: Boolean, val back: Boolean) {
  val any: Boolean get() = front || back

  fun has(lens: PhotoLens): Boolean = when (lens) {
    PhotoLens.FRONT -> front
    PhotoLens.BACK -> back
  }

  companion object {
    val NONE = LensAvailability(front = false, back = false)
  }
}

/** 一只镜头的结果，写进指令 detail 与心跳 `camera.lastCapture`（约定第 2 节）。 */
enum class LensStatus {
  OK,
  /** 相机被别的应用占着（多半是收银 App 在扫码）。不重试、不抢。 */
  CAMERA_IN_USE,
  CAMERA_ERROR,
  TIMEOUT,
  /** 这台没有这一朝向的镜头。 */
  NO_CAMERA,
  ;

  companion object {
    /**
     * `openCamera` 抛 CameraAccessException 时按 reason 归类。常量是安卓公开接口的固定值，照抄以便本机测试：
     * CAMERA_DISABLED=1、CAMERA_DISCONNECTED=2、CAMERA_ERROR=3、CAMERA_IN_USE=4、MAX_CAMERAS_IN_USE=5。
     * DISCONNECTED 的文档原因之一是「更高优先级的客户端要用这只相机」，与被占用同类，记 CAMERA_IN_USE。
     */
    fun fromAccessReason(reason: Int): LensStatus = when (reason) {
      2, 4, 5 -> CAMERA_IN_USE
      else -> CAMERA_ERROR
    }

    /**
     * CameraDevice.StateCallback.onError 的 error 归类：ERROR_CAMERA_IN_USE=1、ERROR_MAX_CAMERAS_IN_USE=2 记 CAMERA_IN_USE；
     * ERROR_CAMERA_DISABLED=3、ERROR_CAMERA_DEVICE=4、ERROR_CAMERA_SERVICE=5 记 CAMERA_ERROR。
     */
    fun fromDeviceError(error: Int): LensStatus = when (error) {
      1, 2 -> CAMERA_IN_USE
      else -> CAMERA_ERROR
    }
  }
}

/** 一只镜头这一次的结果。[dark] 只在拍到时有意义。 */
data class LensResult(val status: LensStatus, val dark: Boolean = false) {
  /** detail 里这一只的写法：`OK`、`OK,dark`、`CAMERA_IN_USE`……（黑只跟在 OK 后面）。 */
  fun wire(): String = if (status == LensStatus.OK && dark) "${status.name},dark" else status.name
}

object PhotoCommands {
  /** 前后摄各拍一张，不带参数（约定第 2 节）。 */
  const val PHOTO = "photo"

  // 一张都没拍到、且不是镜头各自的原因时，FAILED 的 detail（约定第 2 节，原样照抄）。
  const val DISABLED = "DISABLED"
  const val NOT_UNLOCKED = "NOT_UNLOCKED"
  const val PERMISSION_DENIED = "PERMISSION_DENIED"
  const val CAMERA_DISABLED = "CAMERA_DISABLED"
  const val NO_CAMERA = "NO_CAMERA"
  /** 相机前台服务起不来（备用路线下指全屏页起不来）。 */
  const val FGS_NOT_ALLOWED = "FGS_NOT_ALLOWED"
  /** 上一次拍照还没结束（同步线程等超时放弃了，那一次还在跑）。 */
  const val BUSY = "BUSY"

  private const val MAX_DETAIL_LENGTH = 200

  /**
   * 前置检查，顺序固定（方案「拍照怎么做 › 流程」第 1 步）：策略开 → 已解锁 → CAMERA 已授 → 相机没被策略停用 → 至少一只镜头。
   * 后几项要碰系统接口，用函数传进来，前面一项不过就不再问后面的（未解锁时不碰相机服务）。
   * @return 不满足时 FAILED 的 detail；都满足为 null。
   */
  fun precheck(
    enabled: Boolean,
    unlocked: Boolean,
    permissionGranted: () -> Boolean,
    cameraDisabled: () -> Boolean,
    lenses: () -> LensAvailability,
  ): String? = when {
    !enabled -> DISABLED
    !unlocked -> NOT_UNLOCKED
    !permissionGranted() -> PERMISSION_DENIED
    cameraDisabled() -> CAMERA_DISABLED
    !lenses().any -> NO_CAMERA
    else -> null
  }

  /**
   * 拍完之后的指令结果：至少拍到一张 DONE，一张都没拍到 FAILED；detail 都写成 `front:<S>[,dark] back:<S>[,dark]`。
   */
  fun outcome(front: LensResult, back: LensResult): Pair<CommandOutcome, String> {
    val detail = "front:${front.wire()} back:${back.wire()}".take(MAX_DETAIL_LENGTH)
    val anyShot = front.status == LensStatus.OK || back.status == LensStatus.OK
    return (if (anyShot) CommandOutcome.DONE else CommandOutcome.FAILED) to detail
  }
}

// ---------------------------------------------------------------- 时序

object PhotoTiming {
  /** 单只镜头最多等这么久（开相机 + 预热 + 拍 + 取图）。 */
  const val LENS_BUDGET_MS = 8_000L
  /** 两只镜头合计不超过这么久。 */
  const val TOTAL_BUDGET_MS = 20_000L
  /** 剩下的预算不到这么多时不再开下一只镜头，直接记 TIMEOUT（开相机本身就要一两秒）。 */
  const val MIN_LENS_BUDGET_MS = 2_000L
  /** 预热：小尺寸 YUV 流先跑约 1 秒，等自动曝光、对焦、白平衡收敛…… */
  const val WARMUP_TARGET_MS = 1_000L
  /** ……最多等 1.5 秒，不收敛也拍。 */
  const val WARMUP_MAX_MS = 1_500L
  /** 拍照的宿主（前台服务 / 全屏页）起来的等待上限。安卓要求前台服务 10 秒内转前台，同一个量级。 */
  const val HOST_START_TIMEOUT_MS = 10_000L
  /** 宿主起来之后同步线程还要等多久：两只镜头的总预算 + 压缩、写盘的余量。 */
  const val CAPTURE_WAIT_MS = TOTAL_BUDGET_MS + 5_000L

  /** 下一只镜头能用多少时间：单只封顶 8 秒，两只合计封顶 20 秒（[elapsedMs] 是前面已经用掉的）。 */
  fun lensBudgetMs(elapsedMs: Long): Long =
    (TOTAL_BUDGET_MS - elapsedMs.coerceAtLeast(0)).coerceIn(0, LENS_BUDGET_MS)

  /** 预热够不够：收敛了且跑满约 1 秒，或者已到 1.5 秒上限。 */
  fun warmupDone(elapsedMs: Long, converged: Boolean): Boolean =
    elapsedMs >= WARMUP_MAX_MS || (converged && elapsedMs >= WARMUP_TARGET_MS)
}

// ---------------------------------------------------------------- 图像参数

data class PixelSize(val width: Int, val height: Int) {
  val longEdge: Int get() = maxOf(width, height)
  val area: Long get() = width.toLong() * height
  val valid: Boolean get() = width > 0 && height > 0
}

object PhotoSizing {
  /** JPEG 从相机支持的尺寸里选长边不超过这个的最大一档（约 190 万像素）。 */
  const val MAX_LONG_EDGE = 1600
  const val JPEG_QUALITY = 80
  /** 每张上传不超过 600 KB（主后台 [RequestSizeLimit(614400)]）。 */
  const val MAX_UPLOAD_BYTES = 600 * 1024
  /** 超过 600 KB 时缩到这个长边重新压缩。 */
  const val RECOMPRESS_LONG_EDGE = 1280
  /** 预热用的 YUV 流：长边至少这么大的最小一档（只用来测光、判黑，越小越省）。 */
  const val ANALYSIS_MIN_LONG_EDGE = 320

  /**
   * 重新压缩依次尝试的（长边, 质量）。第一档就是方案定的 1280 / 80；后面几档只为「保证 ≤ 600 KB」兜底，
   * 1280 长边的 JPEG 正常远小于 600 KB，碰不到。
   */
  val RECOMPRESS_STEPS: List<Pair<Int, Int>> = listOf(
    RECOMPRESS_LONG_EDGE to JPEG_QUALITY,
    RECOMPRESS_LONG_EDGE to 70,
    RECOMPRESS_LONG_EDGE to 60,
    1024 to 60,
    800 to 60,
    640 to 50,
  )

  /**
   * 拍照尺寸：长边 ≤ 1600 的里面面积最大的一档。一档都没有（极少见）时取面积最小的一档，拍完再按 [needsRecompress] 缩小。
   */
  fun chooseJpegSize(sizes: List<PixelSize>): PixelSize? {
    val valid = sizes.filter { it.valid }
    return valid.filter { it.longEdge <= MAX_LONG_EDGE }.maxByOrNull { it.area } ?: valid.minByOrNull { it.area }
  }

  /** 预热用的 YUV 尺寸：长边 ≥ 320 的最小一档；都比 320 小就取最大一档。 */
  fun chooseAnalysisSize(sizes: List<PixelSize>): PixelSize? {
    val valid = sizes.filter { it.valid }
    return valid.filter { it.longEdge >= ANALYSIS_MIN_LONG_EDGE }.minByOrNull { it.area } ?: valid.maxByOrNull { it.area }
  }

  /**
   * 要不要重新压缩：超过 600 KB（方案原文），或者长边超过 1600（只在相机没有 ≤ 1600 的档、退而取了更大一档时发生；
   * 主后台拒收宽或高超过 2048 的图，所以也要缩）。
   */
  fun needsRecompress(bytes: Int, size: PixelSize): Boolean = bytes > MAX_UPLOAD_BYTES || size.longEdge > MAX_LONG_EDGE

  /** 等比缩到长边 [longEdge]；本来就不超过的原样返回。 */
  fun scaledTo(size: PixelSize, longEdge: Int): PixelSize {
    if (!size.valid || size.longEdge <= longEdge) return size
    val ratio = longEdge.toDouble() / size.longEdge
    return PixelSize(
      maxOf(1, Math.round(size.width * ratio).toInt()),
      maxOf(1, Math.round(size.height * ratio).toInt()),
    )
  }

  /** 解码时的 inSampleSize：2 的幂，取「缩完长边仍不小于 [targetLongEdge]」的最大值，省内存。 */
  fun sampleSizeFor(size: PixelSize, targetLongEdge: Int): Int {
    if (!size.valid || targetLongEdge <= 0) return 1
    var sample = 1
    while (size.longEdge / (sample * 2) >= targetLongEdge) sample *= 2
    return sample
  }
}

/** JPEG 方向。 */
object PhotoOrientation {
  /**
   * `JPEG_ORIENTATION`：按镜头安装角度（SENSOR_ORIENTATION）与当前屏幕方向（Display.getRotation() × 90）算，
   * 让照片在「平板按当前屏幕方向拿着」时是正的。后摄 = 安装角 − 屏幕角，前摄 = 安装角 + 屏幕角（前摄朝向相反）。
   * 屏幕角先就近取 90 的倍数。
   */
  fun jpegOrientation(sensorOrientation: Int, displayRotationDegrees: Int, frontFacing: Boolean): Int {
    val sensor = normalize(sensorOrientation)
    val display = normalize(((displayRotationDegrees + 45).floorDiv(90)) * 90)
    return if (frontFacing) (sensor + display) % 360 else (sensor - display + 360) % 360
  }

  /** Surface.ROTATION_0 / 90 / 180 / 270（取值 0–3）换成角度。 */
  fun surfaceRotationDegrees(rotation: Int): Int = normalize(rotation * 90)

  /**
   * EXIF Orientation 换成要顺时针转多少度才是正的。相机只会写 1 / 3 / 6 / 8；
   * 带镜像的 2 / 4 / 5 / 7 只取其中的旋转部分（重新压缩时不做镜像）。
   */
  fun rotationFromExif(orientation: Int): Int = when (orientation) {
    3, 4 -> 180
    6, 5 -> 90
    8, 7 -> 270
    else -> 0
  }

  private fun normalize(degrees: Int): Int = degrees.mod(360)
}

/**
 * 读 JPEG 里 EXIF 的 Orientation（0x0112）。相机按 `JPEG_ORIENTATION` 要么直接转像素、要么只写这个标记；
 * 重新压缩时 Bitmap 解码不看 EXIF、压出来的新 JPEG 也不带 EXIF，所以要先读出来、把像素转正。
 * 不用 android.media.ExifInterface：自己读一个标记就够，还能在本机单元测试里验。读不到一律当 1（正常）。
 */
object JpegExif {
  private const val ORIENTATION_TAG = 0x0112
  private const val TYPE_SHORT = 3

  fun orientation(jpeg: ByteArray): Int {
    if (jpeg.size < 4 || u8(jpeg, 0) != 0xFF || u8(jpeg, 1) != 0xD8) return 1
    var offset = 2
    while (offset + 4 <= jpeg.size) {
      if (u8(jpeg, offset) != 0xFF) return 1
      val marker = u8(jpeg, offset + 1)
      when {
        // 填充字节。
        marker == 0xFF -> {
          offset++
          continue
        }
        // 图像数据开始 / 结束：元数据段都在这之前。
        marker == 0xDA || marker == 0xD9 -> return 1
        // 没有长度的独立标记。
        marker == 0x01 || marker in 0xD0..0xD7 -> {
          offset += 2
          continue
        }
      }
      val length = (u8(jpeg, offset + 2) shl 8) or u8(jpeg, offset + 3)
      val segmentEnd = offset + 2 + length
      if (length < 2 || segmentEnd > jpeg.size) return 1
      if (marker == 0xE1 && length >= 8 && isExifHeader(jpeg, offset + 4)) {
        return tiffOrientation(jpeg, offset + 10, segmentEnd) ?: 1
      }
      offset = segmentEnd
    }
    return 1
  }

  private fun isExifHeader(bytes: ByteArray, at: Int): Boolean =
    at + 6 <= bytes.size &&
      bytes[at] == 'E'.code.toByte() && bytes[at + 1] == 'x'.code.toByte() &&
      bytes[at + 2] == 'i'.code.toByte() && bytes[at + 3] == 'f'.code.toByte() &&
      bytes[at + 4] == 0.toByte() && bytes[at + 5] == 0.toByte()

  /** TIFF 头 + 第 0 个 IFD 里找 Orientation。 */
  private fun tiffOrientation(bytes: ByteArray, start: Int, end: Int): Int? {
    if (start + 8 > end) return null
    val little = when {
      bytes[start] == 'I'.code.toByte() && bytes[start + 1] == 'I'.code.toByte() -> true
      bytes[start] == 'M'.code.toByte() && bytes[start + 1] == 'M'.code.toByte() -> false
      else -> return null
    }
    fun u16(at: Int): Int =
      if (little) u8(bytes, at) or (u8(bytes, at + 1) shl 8) else (u8(bytes, at) shl 8) or u8(bytes, at + 1)
    fun u32(at: Int): Long =
      if (little) {
        u16(at).toLong() or (u16(at + 2).toLong() shl 16)
      } else {
        (u16(at).toLong() shl 16) or u16(at + 2).toLong()
      }
    if (u16(start + 2) != 42) return null
    val ifdOffset = u32(start + 4)
    if (ifdOffset < 8 || start + ifdOffset + 2 > end) return null
    val ifd = start + ifdOffset.toInt()
    val count = u16(ifd)
    for (index in 0 until count) {
      val entry = ifd + 2 + index * 12
      if (entry + 12 > end) return null
      if (u16(entry) != ORIENTATION_TAG) continue
      if (u16(entry + 2) != TYPE_SHORT) return null
      return u16(entry + 8).takeIf { it in 1..8 }
    }
    return null
  }

  private fun u8(bytes: ByteArray, at: Int): Int = bytes[at].toInt() and 0xFF
}

/** 判「黑」：预热阶段最后一帧 YUV 的 Y 平面平均亮度低于 20 / 255。可能在包里、扣着放、或者关了灯。 */
object PhotoBrightness {
  const val DARK_THRESHOLD = 20.0
  /** 每隔几个像素取一个：320×240 取四千多个点，够判明暗，也不占预热的时间。 */
  const val SAMPLE_STEP = 4

  /**
   * Y 平面平均亮度（0–255）。按 rowStride / pixelStride 取（相机给的行可能带填充），越界的点跳过（最后一行往往不带填充）。
   * 参数不合法或一个点都没取到时为 null（当成不知道，不记黑）。
   */
  fun meanLuma(plane: ByteArray, width: Int, height: Int, rowStride: Int, pixelStride: Int, step: Int = SAMPLE_STEP): Double? {
    if (width <= 0 || height <= 0 || rowStride <= 0 || pixelStride <= 0 || step <= 0) return null
    var sum = 0L
    var count = 0L
    var y = 0
    while (y < height) {
      var x = 0
      while (x < width) {
        val index = y.toLong() * rowStride + x.toLong() * pixelStride
        if (index >= plane.size) break
        sum += plane[index.toInt()].toInt() and 0xFF
        count++
        x += step
      }
      y += step
    }
    return if (count == 0L) null else sum.toDouble() / count
  }

  fun isDark(meanLuma: Double?): Boolean = meanLuma != null && meanLuma < DARK_THRESHOLD
}

// ---------------------------------------------------------------- 本机队列

/** 队列里的一张：文件 `{commandId}-{front|back}.jpg` 在 `noBackupFilesDir/photos/` 里。 */
data class QueuedPhoto(
  val commandId: Long,
  val lens: PhotoLens,
  /** 拍照时刻（Unix 毫秒），上传时放在 X-Photo-Captured-At-Ms。 */
  val capturedAtMs: Long,
  val dark: Boolean,
  /** 首次入队时刻；满 24 小时还没传上去就放弃删除。 */
  val queuedAtMs: Long,
) {
  val fileName: String get() = PhotoQueue.fileName(commandId, lens)
}

/**
 * 本机待上传照片的清单。最多 4 张（两条指令的量），超出删最旧；入队满 24 小时没传上去就放弃；传完即删。
 * 只是清单，文件的增删由 finddevice/PhotoQueueStore 照这里的结论做。
 */
data class PhotoQueue(val entries: List<QueuedPhoto>) {
  val size: Int get() = entries.size

  /**
   * 入队。同一条指令同一只镜头已经有了就替换（指令执行到一半进程被结束、再执行一次时会这样）。
   * @return 新清单，以及因为超过 4 张被挤掉的（调用方删文件）。
   */
  fun added(photo: QueuedPhoto): Pair<PhotoQueue, List<QueuedPhoto>> {
    val others = entries.filterNot { it.commandId == photo.commandId && it.lens == photo.lens }
    val sorted = (others + photo).sortedWith(OLDEST_FIRST)
    val overflow = (sorted.size - MAX_PHOTOS).coerceAtLeast(0)
    return PhotoQueue(sorted.drop(overflow)) to sorted.take(overflow)
  }

  fun removed(commandId: Long, lens: PhotoLens): PhotoQueue =
    PhotoQueue(entries.filterNot { it.commandId == commandId && it.lens == lens })

  /**
   * 过期的分出来：入队满 24 小时。时钟被往回拨了 24 小时以上（入队时刻比现在还晚一天多）也算过期，免得永远删不掉。
   * @return 留下的清单，以及过期要删的。
   */
  fun withoutExpired(nowMs: Long): Pair<PhotoQueue, List<QueuedPhoto>> {
    val (expired, kept) = entries.partition { isExpired(it, nowMs) }
    return PhotoQueue(kept) to expired
  }

  /** 上传顺序：先入队的先传。 */
  fun uploadOrder(): List<QueuedPhoto> = entries.sortedWith(OLDEST_FIRST)

  fun toJson(): String {
    val array = JSONArray()
    for (entry in entries) {
      array.put(
        JSONObject()
          .put("commandId", entry.commandId)
          .put("lens", entry.lens.wire)
          .put("capturedAtMs", entry.capturedAtMs)
          .put("dark", entry.dark)
          .put("queuedAtMs", entry.queuedAtMs),
      )
    }
    return JSONObject().put("photos", array).toString()
  }

  companion object {
    const val MAX_PHOTOS = 4
    const val MAX_AGE_MS = 24 * 60 * 60 * 1000L
    val EMPTY = PhotoQueue(emptyList())

    private val OLDEST_FIRST: Comparator<QueuedPhoto> =
      compareBy<QueuedPhoto>({ it.queuedAtMs }, { it.commandId }, { it.lens.ordinal })
    private val FILE_NAME = Regex("^([1-9][0-9]{0,18})-(front|back)\\.jpg$")

    fun fileName(commandId: Long, lens: PhotoLens): String = "$commandId-${lens.wire}.jpg"

    /** 从文件名认出（指令编号, 镜头）；不是本队列的文件名返回 null。 */
    fun parseFileName(name: String): Pair<Long, PhotoLens>? {
      val match = FILE_NAME.matchEntire(name) ?: return null
      val id = match.groupValues[1].toLongOrNull() ?: return null
      val lens = PhotoLens.fromWire(match.groupValues[2]) ?: return null
      return id to lens
    }

    fun isExpired(photo: QueuedPhoto, nowMs: Long): Boolean =
      nowMs - photo.queuedAtMs > MAX_AGE_MS || photo.queuedAtMs - nowMs > MAX_AGE_MS

    /** 读不懂按空清单处理（文件由调用方按「清单里没有」清掉）。单条读不懂的跳过；超过 4 张只留最新的。 */
    fun fromJson(json: String?): PhotoQueue {
      if (json == null) return EMPTY
      val array = try {
        JSONObject(json).optJSONArray("photos")
      } catch (error: JSONException) {
        null
      } ?: return EMPTY
      var queue = EMPTY
      for (index in 0 until array.length()) {
        val item = array.optJSONObject(index) ?: continue
        val commandId = item.optLong("commandId", -1)
        val lens = PhotoLens.fromWire(item.optString("lens")) ?: continue
        val capturedAt = item.optLong("capturedAtMs", -1)
        val queuedAt = item.optLong("queuedAtMs", -1)
        if (commandId < 1 || capturedAt <= 0 || queuedAt <= 0) continue
        queue = queue.added(QueuedPhoto(commandId, lens, capturedAt, item.optBoolean("dark", false), queuedAt)).first
      }
      return queue
    }
  }
}

// ---------------------------------------------------------------- 上传

/** 一次上传的结局怎么处理（约定第 3 节）。 */
enum class PhotoUploadVerdict {
  /** 2xx：删本机文件。 */
  DONE,
  /** 网络错误 / 401 / 408 / 429 / 5xx：留着，下一轮同步再试。 */
  RETRY,
  /** 其它 4xx（400、404、409、413、415……）：永久失败，删本机文件不再重试。 */
  DROP,
}

object PhotoUpload {
  const val CONTENT_TYPE = "image/jpeg"
  const val HEADER_CAPTURED_AT = "X-Photo-Captured-At-Ms"
  const val HEADER_DARK = "X-Photo-Dark"

  /** `PUT /api/device-agent/photos/{commandId}/{lens}`，走主后台（与心跳同一个基址）。 */
  fun path(commandId: Long, lens: PhotoLens): String = "/api/device-agent/photos/$commandId/${lens.wire}"

  /** [status] 为 null 表示连不上或读写中断。约定没提到的（1xx、3xx）按「留着重试」，24 小时后自然放弃。 */
  fun classify(status: Int?): PhotoUploadVerdict = when {
    status == null -> PhotoUploadVerdict.RETRY
    status in 200..299 -> PhotoUploadVerdict.DONE
    status == 401 || status == 408 || status == 429 -> PhotoUploadVerdict.RETRY
    status in 500..599 -> PhotoUploadVerdict.RETRY
    status in 400..499 -> PhotoUploadVerdict.DROP
    else -> PhotoUploadVerdict.RETRY
  }
}

// ---------------------------------------------------------------- 心跳与提示

/** 心跳 `camera.permission`。 */
enum class CameraPermissionState {
  GRANTED,
  DENIED,
  /** 开通时选了不允许管理员代授传感器权限（`canAdminGrantSensorsPermissions()` 为 false）。 */
  NOT_ADMIN_GRANTABLE,
  ;

  companion object {
    /**
     * 实际已授就是 GRANTED（能拍才是主后台要的）；没授时，系统明确说管理员授不了的是 NOT_ADMIN_GRANTABLE，其余 DENIED。
     * [adminCanGrant] 读不到为 null，按实际授权状态报。
     */
    fun of(granted: Boolean, adminCanGrant: Boolean?): CameraPermissionState = when {
      granted -> GRANTED
      adminCanGrant == false -> NOT_ADMIN_GRANTABLE
      else -> DENIED
    }
  }
}

/** 最近一次真正开始拍的远程拍照（前置检查没过、宿主没起来的不算）。存在本机，随心跳 `camera.lastCapture` 上报。 */
data class PhotoCaptureRecord(val commandId: Long, val atMs: Long, val front: LensStatus, val back: LensStatus) {
  fun toJson(): JSONObject = JSONObject()
    .put("commandId", commandId)
    .put("atMs", atMs)
    .put("front", front.name)
    .put("back", back.name)

  companion object {
    /** 读不懂按从没拍过处理。 */
    fun fromJson(json: String?): PhotoCaptureRecord? {
      if (json == null) return null
      return try {
        val root = JSONObject(json)
        val commandId = root.optLong("commandId", -1)
        val atMs = root.optLong("atMs", -1)
        val front = LensStatus.entries.firstOrNull { it.name == root.optString("front") }
        val back = LensStatus.entries.firstOrNull { it.name == root.optString("back") }
        if (commandId < 1 || atMs <= 0 || front == null || back == null) null else PhotoCaptureRecord(commandId, atMs, front, back)
      } catch (error: JSONException) {
        null
      }
    }
  }
}

/** 心跳里的 `camera` 一节（约定第 4 节）。只在 findDevice.enabled && photo.enabled && 已解锁时带。 */
data class CameraStatus(
  val permission: CameraPermissionState,
  val lenses: LensAvailability,
  /** `DevicePolicyManager.getCameraDisabled(null)`：有管理员停用了相机。 */
  val disabledByPolicy: Boolean,
  /** 「相机访问」开关已被锁住（DISALLOW_CAMERA_TOGGLE 已加上）。 */
  val toggleLocked: Boolean,
  /** 本机还没传上去的照片张数。 */
  val pendingUploads: Int,
  /** 从没拍过为 null。 */
  val lastCapture: PhotoCaptureRecord?,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("permission", permission.name)
    .put("lenses", JSONObject().put("front", lenses.front).put("back", lenses.back))
    .put("disabledByPolicy", disabledByPolicy)
    .put("toggleLocked", toggleLocked)
    .put("pendingUploads", pendingUploads.coerceAtLeast(0))
    .put("lastCapture", lastCapture?.toJson() ?: JSONObject.NULL)
}

/** 拍完提示页的措辞：按实际拍到了几只镜头。 */
enum class PhotoNoticeVariant {
  BOTH,
  FRONT_ONLY,
  BACK_ONLY,
  ;

  companion object {
    /** 一张都没拍到不提示（返回 null）。 */
    fun of(front: LensStatus, back: LensStatus): PhotoNoticeVariant? = when {
      front == LensStatus.OK && back == LensStatus.OK -> BOTH
      front == LensStatus.OK -> FRONT_ONLY
      back == LensStatus.OK -> BACK_ONLY
      else -> null
    }

    /** 策略要求拍完提示、并且至少拍到一张时才弹（拍板第 1 条：拍完立刻弹，不事先提示）。 */
    fun toShow(noticeAfterCapture: Boolean, front: LensStatus, back: LensStatus): PhotoNoticeVariant? =
      if (noticeAfterCapture) of(front, back) else null
  }
}
