package com.hbweb.deviceagent.provisioning

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.ImageFormat
import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import android.view.Surface
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.hbweb.deviceagent.core.PhotoLens
import com.hbweb.deviceagent.core.PhotoOrientation
import com.hbweb.deviceagent.core.PixelSize
import com.hbweb.deviceagent.core.ScanSizing
import com.hbweb.deviceagent.core.ScanZoom
import com.hbweb.deviceagent.finddevice.CameraShooter
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit

/** 从一帧画面的亮度里找二维码。只用 ZXing 的二维码部分，别的码制不编进包里。 */
internal class QrReader {
  private val reader = QRCodeReader()
  private val hints = mapOf(DecodeHintType.TRY_HARDER to true)

  /**
   * [luma] 每行 [stride] 字节（行尾可能有填充）。没有或解不出来返回 null。
   * 先把取景框那一块放大一倍再认，认不到再看整幅：开通二维码有 80 多个点宽，离得稍远一个点只剩两三个像素，
   * 原样认时灵时不灵（离线试 12 张只认出 4～9 张），放大后都认得出。
   */
  fun read(luma: ByteArray, stride: Int, width: Int, height: Int): String? {
    val zoom = ScanZoom.centre(luma, stride, width, height)
    return decode(zoom.luma, zoom.side, zoom.side, zoom.side) ?: decode(luma, stride, width, height)
  }

  private fun decode(luma: ByteArray, stride: Int, width: Int, height: Int): String? = try {
    reader.decode(BinaryBitmap(HybridBinarizer(PlanarYUVLuminanceSource(luma, stride, height, 0, 0, width, height, false))), hints).text
  } catch (error: ReaderException) {
    null
  }
}

/**
 * 扫码用的相机（Camera2）：画面一路给页面预览，一路给 [QrReader] 认码。画面只在内存里过，不存、不上传。
 * [onText]、[onFailed] 都在主线程回调；[stop] 之后不再回调。
 */
internal class QrCamera(
  context: Context,
  private val plan: Plan,
  private val onText: (String) -> Unit,
  private val onFailed: () -> Unit,
) {
  /** 用哪只镜头、多大的画面、画面相对屏幕转了多少度。 */
  class Plan(val cameraId: String, val size: PixelSize, val rotationDegrees: Int, val continuousAf: Boolean)

  private val manager: CameraManager = context.getSystemService(CameraManager::class.java)
  private val main = Handler(Looper.getMainLooper())
  private val thread = HandlerThread("setup-code-scan").apply { start() }
  private val handler = Handler(thread.looper)
  private val qr = QrReader()
  private val closed = CountDownLatch(1)

  /** 只在主线程读写。 */
  private var stopped = false

  // 以下只在相机线程上读写。
  private var device: CameraDevice? = null
  private var frames: ImageReader? = null
  private var opening = false
  private var closing = false

  fun start(preview: Surface) {
    handler.post { open(preview) }
  }

  /** 等相机真正关上再返回（最多 [CLOSE_WAIT_MS]）：预览的画布马上要收走，换镜头时另一只也要等这只关了才打得开。 */
  fun stop() {
    if (stopped) return
    stopped = true
    handler.post { close() }
    try {
      closed.await(CLOSE_WAIT_MS, TimeUnit.MILLISECONDS)
    } catch (error: InterruptedException) {
      Thread.currentThread().interrupt()
    }
    // 打开得慢的相机可能这时才回来：线程多留一会儿，让迟到的回调把它关掉，不能一直占着相机。
    handler.postDelayed({ thread.quitSafely() }, LATE_CLOSE_GRACE_MS)
  }

  private fun close() {
    closing = true
    val camera = device
    when {
      // 关相机会一并停掉会话；关好后走 onClosed。
      camera != null -> camera.close()
      opening -> Unit
      else -> closed.countDown()
    }
    frames?.close()
    frames = null
  }

  private fun fail(error: Throwable?) {
    if (closing) return
    Log.w(TAG, "扫开通码：相机用不了", error)
    main.post { if (!stopped) onFailed() }
  }

  // 页面打开相机前已经核过 CAMERA 权限。
  @SuppressLint("MissingPermission")
  private fun open(preview: Surface) {
    if (closing) return
    try {
      opening = true
      manager.openCamera(
        plan.cameraId,
        object : CameraDevice.StateCallback() {
          override fun onOpened(camera: CameraDevice) {
            opening = false
            device = camera
            if (closing) camera.close() else configure(camera, preview)
          }

          override fun onDisconnected(camera: CameraDevice) {
            opening = false
            device = camera
            fail(null)
            camera.close()
          }

          override fun onError(camera: CameraDevice, error: Int) {
            opening = false
            device = camera
            fail(CameraAccessException(CameraAccessException.CAMERA_ERROR, "错误码 $error"))
            camera.close()
          }

          override fun onClosed(camera: CameraDevice) = closed.countDown()
        },
        handler,
      )
    } catch (error: CameraAccessException) {
      opening = false
      fail(error)
    } catch (error: RuntimeException) {
      // SecurityException（权限被收回）、IllegalArgumentException（编号失效）等。
      opening = false
      fail(error)
    }
  }

  private fun configure(camera: CameraDevice, preview: Surface) {
    try {
      val reader = ImageReader.newInstance(plan.size.width, plan.size.height, ImageFormat.YUV_420_888, 2)
      frames = reader
      reader.setOnImageAvailableListener({ readFrame(it) }, handler)
      val request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
        addTarget(preview)
        addTarget(reader.surface)
        if (plan.continuousAf) set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
      }.build()
      val callback = object : CameraCaptureSession.StateCallback() {
        override fun onConfigured(session: CameraCaptureSession) {
          if (closing) return
          try {
            session.setRepeatingRequest(request, null, handler)
          } catch (error: CameraAccessException) {
            fail(error)
          } catch (error: RuntimeException) {
            // 会话刚建好相机就被断开、画布被收走。
            fail(error)
          }
        }

        override fun onConfigureFailed(session: CameraCaptureSession) = fail(null)
      }
      camera.createCaptureSession(
        SessionConfiguration(
          SessionConfiguration.SESSION_REGULAR,
          listOf(OutputConfiguration(preview), OutputConfiguration(reader.surface)),
          Executor { handler.post(it) },
          callback,
        ),
      )
    } catch (error: CameraAccessException) {
      fail(error)
    } catch (error: RuntimeException) {
      fail(error)
    }
  }

  /** 在相机线程上解，解一帧的工夫里来的新帧直接丢，总是认最新的画面。 */
  private fun readFrame(reader: ImageReader) {
    val image = try {
      reader.acquireLatestImage()
    } catch (error: IllegalStateException) {
      null
    } ?: return
    val text = try {
      if (closing) return
      val plane = image.planes[0]
      val luma = ByteArray(plane.buffer.remaining())
      plane.buffer.get(luma)
      qr.read(luma, plane.rowStride, image.width, image.height)
    } finally {
      image.close()
    } ?: return
    main.post { if (!stopped) onText(text) }
  }

  companion object {
    private const val TAG = "DeviceAgent"
    private const val CLOSE_WAIT_MS = 1_500L
    private const val LATE_CLOSE_GRACE_MS = 30_000L

    /** 这只镜头怎么开；没有这只镜头、读不出参数或没有合适的尺寸返回 null。 */
    fun plan(context: Context, lens: PhotoLens, displayDegrees: Int): Plan? = try {
      val manager = context.getSystemService(CameraManager::class.java)
      val id = CameraShooter.cameraIdFor(manager, lens)
      val facts = id?.let { manager.getCameraCharacteristics(it) }
      val sizes = facts?.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
        ?.getOutputSizes(ImageFormat.YUV_420_888).orEmpty().map { PixelSize(it.width, it.height) }
      ScanSizing.choose(sizes)?.let { size ->
        val sensor = facts?.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 0
        val afModes = facts?.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES) ?: IntArray(0)
        Plan(
          cameraId = id!!,
          size = size,
          rotationDegrees = PhotoOrientation.jpegOrientation(sensor, displayDegrees, lens == PhotoLens.FRONT),
          continuousAf = CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE in afModes,
        )
      }
    } catch (error: CameraAccessException) {
      null
    } catch (error: RuntimeException) {
      null
    }
  }
}
