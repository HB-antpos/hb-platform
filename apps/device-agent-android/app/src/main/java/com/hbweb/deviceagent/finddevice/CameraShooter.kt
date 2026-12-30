package com.hbweb.deviceagent.finddevice

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureFailure
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.CaptureResult
import android.hardware.camera2.TotalCaptureResult
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.hardware.display.DisplayManager
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import android.util.Size
import android.view.Display
import android.view.Surface
import com.hbweb.deviceagent.core.JpegExif
import com.hbweb.deviceagent.core.LensAvailability
import com.hbweb.deviceagent.core.LensStatus
import com.hbweb.deviceagent.core.PhotoBrightness
import com.hbweb.deviceagent.core.PhotoLens
import com.hbweb.deviceagent.core.PhotoOrientation
import com.hbweb.deviceagent.core.PhotoSizing
import com.hbweb.deviceagent.core.PhotoTiming
import com.hbweb.deviceagent.core.PixelSize
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * 远程拍照的拍照核心（Camera2，不引入 CameraX），主路线（前台服务）和备用路线（全屏页）共用。
 *
 * 一只镜头：开相机 → 小尺寸 YUV 流预热约 1 秒（等自动曝光 / 对焦 / 白平衡收敛，最多 1.5 秒；顺带用最后一帧判黑）
 * → 对 JPEG ImageReader 拍一张 → 关相机。不开闪光灯、不写 GPS 标签、不要缩略图。
 * 相机被占用（收银 App 在扫码）记 CAMERA_IN_USE，不重试、不抢。
 * 进程必须已经处在能用相机的状态（camera 类型前台服务已转前台，或管家自己的页面在最上层），否则系统给黑画面或报错。
 * 只在后台线程调用（会阻塞到这只镜头拍完或超时）；相机回调跑在自己的 HandlerThread 上。
 */
internal class CameraShooter(context: Context) {
  private val context: Context = context.applicationContext
  private val manager: CameraManager = this.context.getSystemService(CameraManager::class.java)

  /** 一只镜头拍的结果。拍到时 [jpeg]、[size] 非空。 */
  class Shot(
    val status: LensStatus,
    val jpeg: ByteArray? = null,
    /** 请求的 JPEG 尺寸（相机按 JPEG_ORIENTATION 转了像素时宽高会对调，长边不变）。 */
    val size: PixelSize? = null,
    val dark: Boolean = false,
    val capturedAtMs: Long = 0,
  )

  /**
   * 拍一只镜头。[budgetMs] 是这只镜头最多能用的时间（见 PhotoTiming.lensBudgetMs）；不到 2 秒直接记 TIMEOUT。
   */
  fun capture(lens: PhotoLens, budgetMs: Long): Shot {
    val cameraId = try {
      cameraIdFor(manager, lens)
    } catch (error: CameraAccessException) {
      return Shot(LensStatus.fromAccessReason(error.reason))
    } catch (error: RuntimeException) {
      return Shot(LensStatus.CAMERA_ERROR)
    } ?: return Shot(LensStatus.NO_CAMERA)
    if (budgetMs < PhotoTiming.MIN_LENS_BUDGET_MS) return Shot(LensStatus.TIMEOUT)
    // 前置检查核过一次；真正开相机前再核一次（中间可能被收回），没有就不去碰 openCamera。
    if (context.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
      return Shot(LensStatus.CAMERA_ERROR)
    }
    val setup = try {
      LensSetup.of(manager, cameraId, lens, displayRotationDegrees())
    } catch (error: CameraAccessException) {
      return Shot(LensStatus.fromAccessReason(error.reason))
    } catch (error: RuntimeException) {
      Log.w(TAG, "远程拍照：读不出 ${lens.wire} 镜头的参数", error)
      return Shot(LensStatus.CAMERA_ERROR)
    } ?: return Shot(LensStatus.CAMERA_ERROR)

    val thread = HandlerThread("find-device-camera").apply { start() }
    val session = LensSession(manager, setup, Handler(thread.looper))
    try {
      return session.run(budgetMs)
    } finally {
      if (session.close()) {
        thread.quitSafely()
      } else {
        // 相机还没关上（多半是还在打开中）：线程先留着，好让迟到的回调把相机关掉，免得一直占着相机挡住收银扫码。
        Handler(thread.looper).postDelayed({ thread.quitSafely() }, LATE_CLOSE_GRACE_MS)
      }
    }
  }

  /** 当前屏幕方向（度）。读不到按 0。 */
  private fun displayRotationDegrees(): Int = try {
    val display = context.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
    PhotoOrientation.surfaceRotationDegrees(display?.rotation ?: Surface.ROTATION_0)
  } catch (error: RuntimeException) {
    0
  }

  /** 一只镜头这一次要用的参数。 */
  private class LensSetup(
    val cameraId: String,
    val jpegSize: PixelSize,
    val analysisSize: PixelSize,
    val jpegOrientation: Int,
    /** 能自动对焦（不是定焦）：预热时开连续对焦，并等它稳定。 */
    val continuousAf: Boolean,
  ) {
    companion object {
      fun of(manager: CameraManager, cameraId: String, lens: PhotoLens, displayDegrees: Int): LensSetup? {
        val characteristics = manager.getCameraCharacteristics(cameraId)
        val map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP) ?: return null
        fun sizes(format: Int) = map.getOutputSizes(format).orEmpty().map { PixelSize(it.width, it.height) }
        val jpeg = PhotoSizing.chooseJpegSize(sizes(ImageFormat.JPEG)) ?: return null
        val analysis = PhotoSizing.chooseAnalysisSize(sizes(ImageFormat.YUV_420_888)) ?: return null
        val sensor = characteristics.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 0
        val afModes = characteristics.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES) ?: IntArray(0)
        val minFocus = characteristics.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f
        return LensSetup(
          cameraId = cameraId,
          jpegSize = jpeg,
          analysisSize = analysis,
          jpegOrientation = PhotoOrientation.jpegOrientation(sensor, displayDegrees, lens == PhotoLens.FRONT),
          continuousAf = CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE in afModes && minFocus > 0f,
        )
      }
    }
  }

  /**
   * 一只镜头的一次拍摄。相机回调全在 [handler] 的线程上，下面的可变字段只在那个线程上读写；
   * 调用线程只通过 [run] 等结果、通过 [close] 收尾。结果只认第一次（成功、出错、超时谁先到算谁）。
   */
  private class LensSession(
    private val manager: CameraManager,
    private val setup: LensSetup,
    private val handler: Handler,
  ) {
    private val result = AtomicReference<Shot?>(null)
    private val finished = CountDownLatch(1)
    private val closed = CountDownLatch(1)

    private var device: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var analysisReader: ImageReader? = null
    private var jpegReader: ImageReader? = null
    /** openCamera 已经发出、还没有回调。收尾时要等它回来再关，不然相机会一直开着。 */
    private var opening = false
    private var warmupStartedAt = 0L
    private var stillRequested = false
    private var lastLuma: Double? = null
    private var dark = false
    private var capturedAtMs = 0L
    private val forceStill = Runnable { takeStill() }

    /** 阻塞到拍完、出错或 [budgetMs] 用完（记 TIMEOUT）。 */
    fun run(budgetMs: Long): Shot {
      handler.post { open() }
      try {
        if (!finished.await(budgetMs, TimeUnit.MILLISECONDS)) finish(Shot(LensStatus.TIMEOUT))
      } catch (error: InterruptedException) {
        Thread.currentThread().interrupt()
        finish(Shot(LensStatus.TIMEOUT))
      }
      return result.get() ?: Shot(LensStatus.TIMEOUT)
    }

    /**
     * 关会话、关相机、关两个 ImageReader，等相机真正关上（最多 [CLOSE_WAIT_MS]），这样下一只镜头才打得开
     * （很多平板同时只能开一只相机）。@return 相机已经关上（或者根本没开）。
     */
    fun close(): Boolean {
      handler.post {
        handler.removeCallbacks(forceStill)
        try {
          session?.close()
        } catch (error: RuntimeException) {
          // 相机已经断开，会话随之作废。
        }
        val camera = device
        when {
          camera != null -> try {
            camera.close()
          } catch (error: RuntimeException) {
            closed.countDown()
          }
          // 还在打开中：等 onOpened / onError 回来再关（结果已定，回调里会直接关）。
          opening -> Unit
          else -> closed.countDown()
        }
        analysisReader?.close()
        jpegReader?.close()
      }
      return try {
        closed.await(CLOSE_WAIT_MS, TimeUnit.MILLISECONDS)
      } catch (error: InterruptedException) {
        Thread.currentThread().interrupt()
        false
      }
    }

    private fun finish(shot: Shot) {
      if (result.compareAndSet(null, shot)) finished.countDown()
    }

    private val done: Boolean get() = result.get() != null

    // 调用方已经核过 CAMERA 权限（CameraShooter.capture 开相机前再核一次）。
    @SuppressLint("MissingPermission")
    private fun open() {
      try {
        opening = true
        manager.openCamera(setup.cameraId, deviceCallback, handler)
      } catch (error: CameraAccessException) {
        opening = false
        finish(Shot(LensStatus.fromAccessReason(error.reason)))
      } catch (error: RuntimeException) {
        // SecurityException（权限被收回）、IllegalArgumentException（编号失效）等。
        opening = false
        Log.w(TAG, "远程拍照：开相机失败", error)
        finish(Shot(LensStatus.CAMERA_ERROR))
      }
    }

    private val deviceCallback = object : CameraDevice.StateCallback() {
      override fun onOpened(camera: CameraDevice) {
        opening = false
        device = camera
        // 打开得太慢、调用方已经按超时收尾了：直接关掉。
        if (done) {
          camera.close()
          return
        }
        configure(camera)
      }

      override fun onDisconnected(camera: CameraDevice) {
        opening = false
        device = camera
        // 打开后被断开，文档原因之一是更高优先级的客户端（前台的收银 App）要用这只相机。
        finish(Shot(LensStatus.CAMERA_IN_USE))
        camera.close()
      }

      override fun onError(camera: CameraDevice, error: Int) {
        opening = false
        device = camera
        finish(Shot(LensStatus.fromDeviceError(error)))
        camera.close()
      }

      override fun onClosed(camera: CameraDevice) {
        closed.countDown()
      }
    }

    private fun configure(camera: CameraDevice) {
      try {
        val analysis = ImageReader.newInstance(setup.analysisSize.width, setup.analysisSize.height, ImageFormat.YUV_420_888, 2)
        analysisReader = analysis
        val jpeg = ImageReader.newInstance(setup.jpegSize.width, setup.jpegSize.height, ImageFormat.JPEG, 1)
        jpegReader = jpeg
        analysis.setOnImageAvailableListener({ onAnalysisFrame(it) }, handler)
        jpeg.setOnImageAvailableListener({ onJpeg(it) }, handler)
        // YUV（≤ 预览尺寸）+ JPEG 是所有硬件等级都保证支持的组合，不要求预览界面。
        val outputs = listOf(OutputConfiguration(analysis.surface), OutputConfiguration(jpeg.surface))
        camera.createCaptureSession(
          SessionConfiguration(SessionConfiguration.SESSION_REGULAR, outputs, Executor { handler.post(it) }, sessionCallback),
        )
      } catch (error: CameraAccessException) {
        finish(Shot(LensStatus.fromAccessReason(error.reason)))
      } catch (error: RuntimeException) {
        Log.w(TAG, "远程拍照：建拍摄会话失败", error)
        finish(Shot(LensStatus.CAMERA_ERROR))
      }
    }

    private val sessionCallback = object : CameraCaptureSession.StateCallback() {
      override fun onConfigured(configured: CameraCaptureSession) {
        session = configured
        val camera = device
        val analysis = analysisReader
        if (done || camera == null || analysis == null) return
        try {
          val request = baseRequest(camera, CameraDevice.TEMPLATE_PREVIEW).apply { addTarget(analysis.surface) }.build()
          warmupStartedAt = SystemClock.elapsedRealtime()
          configured.setRepeatingRequest(request, warmupCallback, handler)
          // 收不到预热结果（有的 HAL 不回状态）也不干等：到 1.5 秒上限照样拍。
          handler.postDelayed(forceStill, PhotoTiming.WARMUP_MAX_MS)
        } catch (error: CameraAccessException) {
          finish(Shot(LensStatus.fromAccessReason(error.reason)))
        } catch (error: RuntimeException) {
          finish(Shot(LensStatus.CAMERA_ERROR))
        }
      }

      override fun onConfigureFailed(failed: CameraCaptureSession) {
        session = failed
        finish(Shot(LensStatus.CAMERA_ERROR))
      }
    }

    /** 预热：每帧结果看一次收敛没有，够了就拍。 */
    private val warmupCallback = object : CameraCaptureSession.CaptureCallback() {
      override fun onCaptureCompleted(session: CameraCaptureSession, request: CaptureRequest, result: TotalCaptureResult) {
        if (stillRequested || done) return
        val elapsed = SystemClock.elapsedRealtime() - warmupStartedAt
        if (PhotoTiming.warmupDone(elapsed, converged(result))) takeStill()
      }
    }

    private val stillCallback = object : CameraCaptureSession.CaptureCallback() {
      override fun onCaptureFailed(session: CameraCaptureSession, request: CaptureRequest, failure: CaptureFailure) {
        finish(Shot(LensStatus.CAMERA_ERROR))
      }
    }

    /** 自动曝光、白平衡收敛了，能自动对焦的话对焦也稳定了。HAL 不报某项状态（null）时当作已收敛。 */
    private fun converged(result: CaptureResult): Boolean {
      val ae = result.get(CaptureResult.CONTROL_AE_STATE)
      val aeOk = ae == null || ae == CameraMetadata.CONTROL_AE_STATE_CONVERGED ||
        ae == CameraMetadata.CONTROL_AE_STATE_LOCKED ||
        // 「需要闪光」说明光线暗，但曝光已经调到头了；不开闪光灯，照样当收敛。
        ae == CameraMetadata.CONTROL_AE_STATE_FLASH_REQUIRED
      val awb = result.get(CaptureResult.CONTROL_AWB_STATE)
      val awbOk = awb == null || awb == CameraMetadata.CONTROL_AWB_STATE_CONVERGED || awb == CameraMetadata.CONTROL_AWB_STATE_LOCKED
      val af = result.get(CaptureResult.CONTROL_AF_STATE)
      val afOk = !setup.continuousAf || af == null ||
        af == CameraMetadata.CONTROL_AF_STATE_PASSIVE_FOCUSED ||
        af == CameraMetadata.CONTROL_AF_STATE_PASSIVE_UNFOCUSED ||
        af == CameraMetadata.CONTROL_AF_STATE_FOCUSED_LOCKED ||
        af == CameraMetadata.CONTROL_AF_STATE_NOT_FOCUSED_LOCKED
      return aeOk && awbOk && afOk
    }

    /** 预热和拍照共用的设置：全自动曝光（不带闪光）、自动白平衡、能对焦就连续对焦，闪光灯关。 */
    private fun baseRequest(camera: CameraDevice, template: Int): CaptureRequest.Builder =
      camera.createCaptureRequest(template).apply {
        set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO)
        set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
        set(CaptureRequest.CONTROL_AWB_MODE, CameraMetadata.CONTROL_AWB_MODE_AUTO)
        set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_OFF)
        if (setup.continuousAf) set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
      }

    /** 预热阶段的每一帧：算 Y 平面平均亮度，留最后一帧的给判黑用。 */
    private fun onAnalysisFrame(reader: ImageReader) {
      val image = try {
        reader.acquireLatestImage()
      } catch (error: IllegalStateException) {
        null
      } ?: return
      try {
        if (stillRequested) return
        val plane = image.planes[0]
        val buffer = plane.buffer
        val bytes = ByteArray(buffer.remaining())
        buffer.get(bytes)
        lastLuma = PhotoBrightness.meanLuma(bytes, image.width, image.height, plane.rowStride, plane.pixelStride)
      } finally {
        image.close()
      }
    }

    private fun takeStill() {
      if (stillRequested || done) return
      val camera = device ?: return
      val active = session ?: return
      val jpeg = jpegReader ?: return
      stillRequested = true
      handler.removeCallbacks(forceStill)
      dark = PhotoBrightness.isDark(lastLuma)
      try {
        val request = baseRequest(camera, CameraDevice.TEMPLATE_STILL_CAPTURE).apply {
          addTarget(jpeg.surface)
          set(CaptureRequest.JPEG_ORIENTATION, setup.jpegOrientation)
          set(CaptureRequest.JPEG_QUALITY, PhotoSizing.JPEG_QUALITY.toByte())
          // 不要缩略图（白占字节）。故意不设 JPEG_GPS_LOCATION：位置走查找设备的位置记录，不塞进照片。
          set(CaptureRequest.JPEG_THUMBNAIL_SIZE, Size(0, 0))
        }.build()
        capturedAtMs = System.currentTimeMillis()
        active.capture(request, stillCallback, handler)
      } catch (error: CameraAccessException) {
        finish(Shot(LensStatus.fromAccessReason(error.reason)))
      } catch (error: RuntimeException) {
        finish(Shot(LensStatus.CAMERA_ERROR))
      }
    }

    private fun onJpeg(reader: ImageReader) {
      val image = try {
        reader.acquireNextImage()
      } catch (error: IllegalStateException) {
        null
      } ?: return
      try {
        val buffer = image.planes[0].buffer
        val bytes = ByteArray(buffer.remaining())
        buffer.get(bytes)
        finish(Shot(LensStatus.OK, bytes, setup.jpegSize, dark, capturedAtMs))
      } finally {
        image.close()
      }
    }
  }

  companion object {
    private const val TAG = "DeviceAgent"
    /** 等相机真正关上的上限。 */
    private const val CLOSE_WAIT_MS = 3_000L
    /** 相机没按时关上时，相机线程再留这么久等迟到的回调。 */
    private const val LATE_CLOSE_GRACE_MS = 30_000L

    /** 这一朝向的第一只镜头（getCameraIdList 一般先列逻辑相机）；没有为 null。 */
    fun cameraIdFor(manager: CameraManager, lens: PhotoLens): String? {
      val facing = when (lens) {
        PhotoLens.FRONT -> CameraMetadata.LENS_FACING_FRONT
        PhotoLens.BACK -> CameraMetadata.LENS_FACING_BACK
      }
      return manager.cameraIdList.firstOrNull { id ->
        manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) == facing
      }
    }

    /** 这台平板有没有前 / 后摄（心跳 camera.lenses 与前置检查用）。相机服务读不出来时按都没有。 */
    fun lenses(context: Context): LensAvailability = try {
      val manager = context.getSystemService(CameraManager::class.java)
      LensAvailability(cameraIdFor(manager, PhotoLens.FRONT) != null, cameraIdFor(manager, PhotoLens.BACK) != null)
    } catch (error: CameraAccessException) {
      LensAvailability.NONE
    } catch (error: RuntimeException) {
      LensAvailability.NONE
    }
  }
}

/**
 * 保证每张能上传：不超过 600 KB、长边不超过 1600。超了就用 Bitmap 解码、按 EXIF 方向把像素转正、缩到长边 1280、
 * 质量 80 重新压缩；还超就按 PhotoSizing.RECOMPRESS_STEPS 往下降（正常碰不到）。重新压出来的 JPEG 不带任何 EXIF。
 */
internal object PhotoJpeg {
  /** @return 能上传的字节；压不下来（或内存不够）为 null，这一只镜头按 CAMERA_ERROR 报。 */
  fun fit(jpeg: ByteArray, size: PixelSize): ByteArray? {
    if (!PhotoSizing.needsRecompress(jpeg.size, size)) return jpeg
    return try {
      recompress(jpeg)
    } catch (error: OutOfMemoryError) {
      null
    } catch (error: RuntimeException) {
      null
    }
  }

  private fun recompress(jpeg: ByteArray): ByteArray? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, bounds)
    val source = PixelSize(bounds.outWidth, bounds.outHeight)
    if (!source.valid) return null
    val options = BitmapFactory.Options().apply {
      inSampleSize = PhotoSizing.sampleSizeFor(source, PhotoSizing.RECOMPRESS_LONG_EDGE)
    }
    val decoded = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, options) ?: return null
    // Bitmap 解码不看 EXIF，新压的 JPEG 也不带 EXIF：相机只写了方向标记没转像素时，这里替它转正。
    val rotation = PhotoOrientation.rotationFromExif(JpegExif.orientation(jpeg))
    try {
      for ((longEdge, quality) in PhotoSizing.RECOMPRESS_STEPS) {
        val target = PhotoSizing.scaledTo(PixelSize(decoded.width, decoded.height), longEdge)
        val matrix = Matrix().apply {
          postScale(target.width.toFloat() / decoded.width, target.height.toFloat() / decoded.height)
          if (rotation != 0) postRotate(rotation.toFloat())
        }
        val transformed = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        try {
          val output = ByteArrayOutputStream()
          if (transformed.compress(Bitmap.CompressFormat.JPEG, quality, output) &&
            output.size() in 1..PhotoSizing.MAX_UPLOAD_BYTES
          ) {
            return output.toByteArray()
          }
        } finally {
          if (transformed !== decoded) transformed.recycle()
        }
      }
      return null
    } finally {
      decoded.recycle()
    }
  }
}
