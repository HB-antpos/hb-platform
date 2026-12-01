package expo.modules.hbexternaldisplay

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.SurfaceTexture
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import android.widget.ImageView
import com.facebook.react.ReactApplication
import com.facebook.react.interfaces.fabric.ReactSurface
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.roundToInt

/** WPF 客显配色（PosTheme.xaml 的 PosCustomerDisplay*），与 React 面板、iOS UIKit 层一致。 */
internal object HBExternalDisplayPalette {
  val BACKGROUND: Int = Color.rgb(9, 17, 31)
  val SURFACE: Int = Color.rgb(16, 27, 45)

  /** 白色 12% 透明度分隔线。 */
  val DIVIDER: Int = Color.argb(31, 255, 255, 255)
}

/** 与 JS AppRegistry.registerComponent("HBExternalDisplay") 同名。 */
internal const val HB_EXTERNAL_DISPLAY_SURFACE_MODULE_NAME = "HBExternalDisplay"

private const val FILL = ViewGroup.LayoutParams.MATCH_PARENT
private const val VIDEO_STARTUP_TIMEOUT_MS = 5_000L
private const val VIDEO_RETRY_DELAY_MS = 750L

/** 广告图解码放后台单线程：大图解码不能占用主线程（主线程同时在画收银主界面）。 */
private val advertImageDecoder: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
  Thread(runnable, "HBExternalDisplayImageDecode").apply { isDaemon = true }
}

/**
 * 外屏内容根视图（安卓版的 HBExternalDisplayViewController）。
 *
 * 分两层：
 * - 底层是原生广告媒体区（图片 / 静音循环视频），位置按 HBExternalDisplayLayoutMetrics 算，
 *   与 React 层透明“广告窗口”同一套公式；空闲且无商品时铺满全屏；
 * - 上层是第二个 React Native surface（购物车、汇总、状态卡全部由它画），广告区域透明。
 *
 * 与 iOS 的差异：React surface 就绪前只显示深色底（不做 UIKit 那套交易兜底画面），
 * 渲染失败时状态报 failed，由设置页提示。
 */
@SuppressLint("ViewConstructor")
internal class HBExternalDisplayView(
  context: Context,
  private val reportFailure: (String) -> Unit,
) : FrameLayout(context) {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val advertContainer = FrameLayout(context)
  private val advertImageView = ImageView(context)
  private val advertBorder = GradientDrawable()
  private var advertCornerRadius = 0f
  private var appliedDecorationKey: String? = null

  private var videoTextureView: TextureView? = null
  private var videoPlayer: MediaPlayer? = null
  private var videoSurface: Surface? = null
  private var videoWidth = 0
  private var videoHeight = 0
  private var videoStartupTimeout: Runnable? = null
  private var videoRetry: Runnable? = null

  private var reactSurface: ReactSurface? = null

  /** 当前 React surface 的握手标识（含安装代数），由状态机生成并随 initialProps 传给 JS。 */
  var reactSurfaceId: String? = null
    private set

  private var currentAdvertIdentity: HBExternalDisplayAdvertIdentity? = null
  private var pendingVideoIdentity: HBExternalDisplayAdvertIdentity? = null
  private val videoRetryState = HBExternalDisplayVideoRetryState()
  private var isHandlingVideoFailure = false
  private var isShowingFullScreenAdvert = false
  private var contentVisible = false

  /** 每次 stopMedia 递增；旧播放器、旧解码任务晚到的回调凭它丢弃。 */
  private var mediaGeneration = 0L

  init {
    setBackgroundColor(Color.BLACK)
    isClickable = false
    isFocusable = false
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS

    advertImageView.scaleType = ImageView.ScaleType.FIT_CENTER
    advertImageView.visibility = GONE
    advertContainer.addView(advertImageView, LayoutParams(FILL, FILL))
    // 圆角裁切（含视频），边框画在 foreground 上，盖在媒体之上。
    advertContainer.setBackgroundColor(HBExternalDisplayPalette.SURFACE)
    advertContainer.clipToOutline = true
    advertContainer.outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: Outline) {
        outline.setRoundRect(0, 0, view.width, view.height, advertCornerRadius)
      }
    }
    advertBorder.setColor(Color.TRANSPARENT)
    advertContainer.foreground = advertBorder
    advertContainer.visibility = INVISIBLE
    addView(advertContainer, LayoutParams(FILL, FILL))
  }

  val hasReactSurface: Boolean
    get() = reactSurface != null

  // MARK: - 布局

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    val frame = advertFrame(measuredWidth, measuredHeight)
    advertContainer.measure(
      MeasureSpec.makeMeasureSpec(frame.width.roundToInt().coerceAtLeast(0), MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(frame.height.roundToInt().coerceAtLeast(0), MeasureSpec.EXACTLY),
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    val width = right - left
    val height = bottom - top
    val frame = advertFrame(width, height)
    val frameLeft = frame.x.roundToInt()
    val frameTop = frame.y.roundToInt()
    advertContainer.layout(
      frameLeft,
      frameTop,
      frameLeft + frame.width.roundToInt().coerceAtLeast(0),
      frameTop + frame.height.roundToInt().coerceAtLeast(0),
    )
    applyAdvertDecoration(HBExternalDisplayLayoutMetrics(width.toDouble(), height.toDouble()).scale)
    applyVideoTransform()
  }

  private fun advertFrame(width: Int, height: Int): HBExternalDisplayRect =
    if (isShowingFullScreenAdvert) {
      HBExternalDisplayRect(0.0, 0.0, width.toDouble(), height.toDouble())
    } else {
      HBExternalDisplayLayoutMetrics(width.toDouble(), height.toDouble()).advertFrame
    }

  /** 空闲全屏广告：无边距、无圆角、无边框、透明底；否则是带 18s 圆角和分隔线边框的广告面板。 */
  private fun applyAdvertDecoration(scale: Double) {
    val key = if (isShowingFullScreenAdvert) "full" else "panel:$scale"
    if (key == appliedDecorationKey) return
    appliedDecorationKey = key
    if (isShowingFullScreenAdvert) {
      advertCornerRadius = 0f
      advertContainer.setBackgroundColor(Color.TRANSPARENT)
      advertBorder.setStroke(0, Color.TRANSPARENT)
      advertBorder.cornerRadius = 0f
    } else {
      advertCornerRadius = (18.0 * scale).toFloat()
      advertContainer.setBackgroundColor(HBExternalDisplayPalette.SURFACE)
      advertBorder.setStroke(1, HBExternalDisplayPalette.DIVIDER)
      advertBorder.cornerRadius = advertCornerRadius
    }
    advertContainer.invalidateOutline()
  }

  private fun updateFallbackLayout(fullScreenAdvert: Boolean) {
    if (fullScreenAdvert == isShowingFullScreenAdvert) return
    isShowingFullScreenAdvert = fullScreenAdvert
    requestLayout()
  }

  /**
   * false = 客显关闭：整屏纯黑，不显示广告和交易（与 iOS 隐藏外屏窗口一致）。
   * 不用 dismiss Presentation：那样系统会回落到镜像主屏，把收银员画面投给顾客。
   */
  fun setContentVisible(visible: Boolean) {
    contentVisible = visible
    setBackgroundColor(if (visible) HBExternalDisplayPalette.BACKGROUND else Color.BLACK)
    val visibility = if (visible) VISIBLE else INVISIBLE
    advertContainer.visibility = visibility
    reactSurface?.view?.visibility = visibility
  }

  // MARK: - 状态

  fun showWaitingState() {
    videoRetryState.reset()
    updateFallbackLayout(fullScreenAdvert = false)
    clearAdvert()
  }

  /** 返回非 null 表示同步可判定的渲染失败；视频播放失败是异步的，经 reportFailure 上报。 */
  fun render(snapshot: HBExternalDisplaySnapshot): String? {
    updateFallbackLayout(
      fullScreenAdvert =
        snapshot.mode == HBExternalDisplayMode.IDLE &&
          snapshot.items.isEmpty() &&
          snapshot.advert != null,
    )
    return renderAdvert(snapshot.advert)
  }

  fun stopMedia() {
    mediaGeneration += 1
    cancelVideoStartupTimeout()
    cancelVideoRetry()
    releaseVideoPlayer()
    videoTextureView?.let { textureView ->
      textureView.surfaceTextureListener = null
      advertContainer.removeView(textureView)
    }
    videoTextureView = null
    videoWidth = 0
    videoHeight = 0
    pendingVideoIdentity = null
    currentAdvertIdentity = null
  }

  // MARK: - 第二个 React Native surface

  /**
   * 在主 React 实例上新建一个 Fabric surface 挂到外屏。
   *
   * - 只走 ReactHost.createSurface（与 iOS superView 同义）：复用已在运行的实例，不经过 ReactActivityDelegate，
   *   因此不会重新进入 expo-updates 的主 root 启动流程（iOS release 包闪退的同类问题）；
   * - 实例还没起来时不创建（那样会绕过 expo-updates 选定的 bundle）——JS 调用过 markReactSurfaceReady 才会走到这里；
   * - context 用主 Activity 而不是外屏 Presentation：RN 的 PixelUtil / 文字测量用的是主屏密度，
   *   surface 布局约束用的是 surface context 的密度，两者必须一致，否则外屏（HDMI 常为 1.0 密度）
   *   上文字会相对方框放大一倍。JS 层按 onLayout 实测尺寸等比排版，与密度无关。
   */
  fun installReactSurface(
    activity: Activity?,
    surfaceId: String,
    initialProperties: Map<String, Any?>,
  ): String? {
    if (reactSurface != null) return null
    if (activity == null || activity.isFinishing || activity.isDestroyed) {
      return "react-host-activity-unavailable"
    }
    val reactHost = (activity.application as? ReactApplication)?.reactHost
      ?: return "react-host-unavailable"
    if (reactHost.currentReactContext == null) return "react-host-unavailable"

    return try {
      val surface = reactHost.createSurface(
        activity,
        HB_EXTERNAL_DISPLAY_SURFACE_MODULE_NAME,
        initialProperties.toReactBundle(),
      )
      val surfaceView = surface.view ?: return "react-surface-view-unavailable"
      surfaceView.setBackgroundColor(Color.TRANSPARENT)
      surfaceView.isClickable = false
      surfaceView.isFocusable = false
      surfaceView.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      surfaceView.visibility = if (contentVisible) VISIBLE else INVISIBLE
      addView(surfaceView, LayoutParams(FILL, FILL))
      reactSurface = surface
      reactSurfaceId = surfaceId
      surface.start()
      null
    } catch (_: Exception) {
      removeReactSurface()
      "react-surface-start-failed"
    }
  }

  fun removeReactSurface() {
    val surface = reactSurface ?: return
    reactSurface = null
    reactSurfaceId = null
    try {
      surface.stop()
    } catch (_: Exception) {
      // 实例已销毁（reload 中途）时 stop 会失败；视图照样摘掉。
    }
    surface.view?.let { view -> (view.parent as? ViewGroup)?.removeView(view) }
  }

  // MARK: - 广告媒体

  private fun renderAdvert(advert: HBExternalDisplayAdvert?): String? {
    if (advert == null) {
      videoRetryState.reset()
      clearAdvert()
      return null
    }

    val identity = advert.identity
    videoRetryState.prepare(identity)
    if (currentAdvertIdentity == identity) return null
    if (pendingVideoIdentity == identity) return null

    stopMedia()
    advertImageView.setImageDrawable(null)

    val file = File(advert.filePath)
    if (!file.isFile) {
      clearAdvert()
      return "advert-file-unavailable"
    }

    when (advert.kind) {
      HBExternalDisplayAdvertKind.IMAGE -> {
        // 只读文件头判断能否解码；整图解码放后台线程。
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
          clearAdvert()
          return "advert-image-unavailable"
        }
        advertImageView.visibility = VISIBLE
        currentAdvertIdentity = identity
        decodeAdvertImage(file, bounds.outWidth, bounds.outHeight, identity, mediaGeneration)
      }

      HBExternalDisplayAdvertKind.VIDEO -> {
        if (!videoRetryState.canAttempt(identity)) {
          clearAdvert()
          return "advert-video-retry-exhausted"
        }
        advertImageView.visibility = GONE
        startVideo(advert, identity)
      }
    }
    return null
  }

  private fun decodeAdvertImage(
    file: File,
    sourceWidth: Int,
    sourceHeight: Int,
    identity: HBExternalDisplayAdvertIdentity,
    generation: Long,
  ) {
    val metrics = resources.displayMetrics
    val targetWidth = max(metrics.widthPixels, 1)
    val targetHeight = max(metrics.heightPixels, 1)
    advertImageDecoder.execute {
      val bitmap: Bitmap? = try {
        val options = BitmapFactory.Options().apply {
          inSampleSize = HBExternalDisplayMediaMath.sampleSize(
            sourceWidth,
            sourceHeight,
            targetWidth,
            targetHeight,
          )
        }
        BitmapFactory.decodeFile(file.path, options)
      } catch (_: Exception) {
        null
      } catch (_: OutOfMemoryError) {
        null
      }
      mainHandler.post {
        if (generation != mediaGeneration || currentAdvertIdentity != identity) return@post
        if (bitmap == null) {
          clearAdvert()
          reportFailure("advert-image-unavailable")
        } else {
          advertImageView.setImageBitmap(bitmap)
          advertImageView.visibility = VISIBLE
        }
      }
    }
  }

  private fun startVideo(advert: HBExternalDisplayAdvert, identity: HBExternalDisplayAdvertIdentity) {
    pendingVideoIdentity = identity
    val generation = mediaGeneration
    val textureView = TextureView(context)
    textureView.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
      override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        // 这个回调发生在绘制过程中：挪到下一条主线程消息里再建播放器，失败时也不会在绘制中途增删视图。
        mainHandler.post {
          if (generation != mediaGeneration || videoTextureView !== textureView) return@post
          val texture = textureView.surfaceTexture ?: return@post
          openVideoPlayer(texture, advert, identity, generation)
        }
      }

      override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
        applyVideoTransform()
      }

      override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        if (generation == mediaGeneration) {
          // 外屏窗口被隐藏（主界面退到后台等）：先释放播放器；纹理重新可用时从头播放，不算失败。
          cancelVideoStartupTimeout()
          releaseVideoPlayer()
          if (currentAdvertIdentity == identity) {
            currentAdvertIdentity = null
            pendingVideoIdentity = identity
          }
        }
        return true
      }

      override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
    }
    advertContainer.addView(textureView, 0, LayoutParams(FILL, FILL))
    videoTextureView = textureView
  }

  private fun openVideoPlayer(
    texture: SurfaceTexture,
    advert: HBExternalDisplayAdvert,
    identity: HBExternalDisplayAdvertIdentity,
    generation: Long,
  ) {
    releaseVideoPlayer()
    val surface = Surface(texture)
    val player = MediaPlayer()
    videoSurface = surface
    videoPlayer = player
    try {
      player.setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
          .build(),
      )
      player.setSurface(surface)
      player.setDataSource(advert.filePath)
      // 客显广告一律静音循环播放，与 WPF 客显（IsMuted = true）及 iOS AVPlayerLooper 一致。
      player.setVolume(0f, 0f)
      player.isLooping = true
      player.setOnPreparedListener { prepared ->
        if (generation != mediaGeneration || videoPlayer !== prepared) return@setOnPreparedListener
        cancelVideoStartupTimeout()
        pendingVideoIdentity = null
        currentAdvertIdentity = identity
        prepared.start()
      }
      player.setOnVideoSizeChangedListener { sized, width, height ->
        if (videoPlayer !== sized) return@setOnVideoSizeChangedListener
        videoWidth = width
        videoHeight = height
        applyVideoTransform()
      }
      player.setOnErrorListener { failed, _, _ ->
        if (generation == mediaGeneration && videoPlayer === failed) {
          handleVideoPlaybackFailure(advert, identity)
        }
        true
      }
      scheduleVideoStartupTimeout(advert, identity, generation)
      player.prepareAsync()
    } catch (_: Exception) {
      handleVideoPlaybackFailure(advert, identity)
    }
  }

  /** TextureView 默认拉伸铺满；按视频宽高比缩放成等比完整显示（不裁切）。 */
  private fun applyVideoTransform() {
    val textureView = videoTextureView ?: return
    val (scaleX, scaleY) = HBExternalDisplayMediaMath.aspectFitScale(
      textureView.width,
      textureView.height,
      videoWidth,
      videoHeight,
    )
    val matrix = Matrix()
    matrix.setScale(scaleX, scaleY, textureView.width / 2f, textureView.height / 2f)
    textureView.setTransform(matrix)
  }

  private fun handleVideoPlaybackFailure(
    advert: HBExternalDisplayAdvert,
    identity: HBExternalDisplayAdvertIdentity,
  ) {
    if (isHandlingVideoFailure) return
    if (pendingVideoIdentity != identity && currentAdvertIdentity != identity) return

    isHandlingVideoFailure = true
    try {
      videoRetryState.recordFailure(identity)
      // 先撤销媒体再上报，避免播放器 teardown 再次触发失败回调。
      clearAdvert()
      reportFailure("advert-video-playback-failed")
      scheduleVideoRetry(advert, identity)
    } finally {
      isHandlingVideoFailure = false
    }
  }

  private fun scheduleVideoStartupTimeout(
    advert: HBExternalDisplayAdvert,
    identity: HBExternalDisplayAdvertIdentity,
    generation: Long,
  ) {
    cancelVideoStartupTimeout()
    val timeout = object : Runnable {
      override fun run() {
        if (videoStartupTimeout !== this) return
        videoStartupTimeout = null
        if (
          generation != mediaGeneration ||
          pendingVideoIdentity != identity ||
          videoRetryState.lastRequestedIdentity != identity
        ) {
          return
        }
        handleVideoPlaybackFailure(advert, identity)
      }
    }
    videoStartupTimeout = timeout
    mainHandler.postDelayed(timeout, VIDEO_STARTUP_TIMEOUT_MS)
  }

  private fun cancelVideoStartupTimeout() {
    videoStartupTimeout?.let { mainHandler.removeCallbacks(it) }
    videoStartupTimeout = null
  }

  private fun scheduleVideoRetry(advert: HBExternalDisplayAdvert, identity: HBExternalDisplayAdvertIdentity) {
    if (!videoRetryState.shouldRetry(identity)) return

    cancelVideoRetry()
    val retry = object : Runnable {
      override fun run() {
        if (videoRetry !== this) return
        videoRetry = null
        if (videoRetryState.lastRequestedIdentity != identity) return
        renderAdvert(advert)?.let(reportFailure)
      }
    }
    videoRetry = retry
    mainHandler.postDelayed(retry, VIDEO_RETRY_DELAY_MS)
  }

  private fun cancelVideoRetry() {
    videoRetry?.let { mainHandler.removeCallbacks(it) }
    videoRetry = null
  }

  private fun releaseVideoPlayer() {
    videoPlayer?.let { player ->
      player.setOnPreparedListener(null)
      player.setOnErrorListener(null)
      player.setOnVideoSizeChangedListener(null)
      try {
        player.reset()
      } catch (_: Exception) {
        // reset 失败不影响 release。
      }
      player.release()
    }
    videoPlayer = null
    videoSurface?.release()
    videoSurface = null
  }

  private fun clearAdvert() {
    stopMedia()
    advertImageView.setImageDrawable(null)
    advertImageView.visibility = GONE
  }
}
