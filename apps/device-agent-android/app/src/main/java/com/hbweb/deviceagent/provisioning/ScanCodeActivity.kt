package com.hbweb.deviceagent.provisioning

import android.app.Activity
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.PhotoLens
import com.hbweb.deviceagent.core.PhotoOrientation
import com.hbweb.deviceagent.core.ScanSizing
import com.hbweb.deviceagent.core.SetupCode
import com.hbweb.deviceagent.finddevice.CameraShooter
import com.hbweb.deviceagent.ui.AgentUi
import com.hbweb.deviceagent.ui.AgentUi.ButtonKind
import kotlin.math.max
import kotlin.math.min

/**
 * 登记页的扫码页：对着总部网页「生成开通码」里的二维码，认出开通码就带回登记页。
 * 认到别的二维码只提示一句、接着扫。先用后摄，平板放在支架上转不过来时可以换前摄。
 * 打开前由登记页确认 CAMERA 已经授权。
 */
class ScanCodeActivity : Activity() {
  private lateinit var ui: AgentUi
  private lateinit var stage: FrameLayout
  private lateinit var message: TextView
  private val handler = Handler(Looper.getMainLooper())
  private val showAim = Runnable { showMessage(R.string.scan_aim, warning = false) }
  private var lens = PhotoLens.BACK
  private var preview: SurfaceView? = null
  private var camera: QrCamera? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    ui = AgentUi(this)
    ui.edgeToEdge(darkStatusIcons = false, darkNavigationIcons = false)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    val lenses = CameraShooter.lenses(this)
    // 转屏重建后接着用刚才那只镜头。
    val saved = savedInstanceState?.getString(KEY_LENS)
    lens = if (saved == PhotoLens.FRONT.name || !lenses.back) PhotoLens.FRONT else PhotoLens.BACK

    stage = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
    stage.addView(FinderView(ui), FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    val head = ui.row().apply {
      addView(
        FrameLayout(this@ScanCodeActivity).apply {
          contentDescription = ui.string(R.string.ui_back)
          addView(ui.icon(R.drawable.ic_ui_back, 28, Color.WHITE))
          ui.pressable(this, ui.rounded(PLATE, 12f), 12f, RIPPLE)
          ui.asButton(this)
          setOnClickListener { finish() }
        },
        ui.box(64, 60),
      )
      addView(ui.text(30f, Color.WHITE, 700).apply { setText(R.string.scan_title) }, ui.growWidth(start = 20))
      if (lenses.front && lenses.back) {
        addView(ui.button(ButtonKind.SECONDARY, ui.string(R.string.scan_switch), 60, 22f, R.drawable.ic_ui_camera) { switchLens() }, ui.wrap(start = 20))
      }
    }
    stage.addView(head, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP))
    message = ui.text(25f, Color.WHITE, 700).apply {
      gravity = Gravity.CENTER
      setLineSpacing(0f, 1.15f)
      ui.pad(this, 28, 16)
      // 提示换了要念出来：扫错码时看着取景框的人不一定看得到这一行。
      accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    val foot = FrameLayout(this).apply {
      addView(message, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    }
    stage.addView(foot, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    ui.onInsets(stage) { left, top, right, bottom ->
      head.setPadding(max(left, ui.px(28)), top + ui.px(14), max(right, ui.px(28)), 0)
      foot.setPadding(max(left, ui.px(28)), 0, max(right, ui.px(28)), bottom + ui.px(24))
    }
    setContentView(stage)
    showPreview()
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putString(KEY_LENS, lens.name)
  }

  override fun onDestroy() {
    handler.removeCallbacks(showAim)
    super.onDestroy()
  }

  private fun switchLens() {
    lens = if (lens == PhotoLens.BACK) PhotoLens.FRONT else PhotoLens.BACK
    showPreview()
  }

  /**
   * 装上当前镜头的预览。相机的开和关都跟着预览画布走：页面退到后台时系统收走画布，相机随即关掉；回来时重新给画布，相机再打开。
   * 换镜头时连预览控件一起换：两只镜头的画面大小不一样，旧画布上可能还留着上一只的画面。
   */
  private fun showPreview() {
    // 拿掉旧控件会收走它的画布，相机在那里关（见 surfaceDestroyed），关好才往下走。
    preview?.let(stage::removeView)
    preview = null
    @Suppress("DEPRECATION")
    val rotation = PhotoOrientation.surfaceRotationDegrees(windowManager.defaultDisplay.rotation)
    val plan = QrCamera.plan(this, lens, rotation)
    if (plan == null) {
      cameraFailed()
      return
    }
    showMessage(R.string.scan_aim, warning = false)
    val bounds = windowManager.currentWindowMetrics.bounds
    val size = ScanSizing.cover(plan.size, plan.rotationDegrees, bounds.width(), bounds.height())
    val view = SurfaceView(this)
    view.holder.setFixedSize(plan.size.width, plan.size.height)
    view.holder.addCallback(
      object : SurfaceHolder.Callback {
        override fun surfaceCreated(holder: SurfaceHolder) = Unit

        override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
          // 画布大小还没换成相机要的那一档就先等下一次通知。
          if (camera != null || width != plan.size.width || height != plan.size.height) return
          camera = QrCamera(this@ScanCodeActivity, plan, ::onText, ::cameraFailed).also { it.start(holder.surface) }
        }

        override fun surfaceDestroyed(holder: SurfaceHolder) {
          camera?.stop()
          camera = null
        }
      },
    )
    preview = view
    stage.addView(view, 0, FrameLayout.LayoutParams(size.width, size.height, Gravity.CENTER))
  }

  private fun onText(text: String) {
    if (isFinishing) return
    if (SetupCode.read(text) == null) {
      showMessage(R.string.scan_wrong, warning = true)
      handler.removeCallbacks(showAim)
      handler.postDelayed(showAim, WRONG_SHOWN_MS)
      return
    }
    setResult(RESULT_OK, Intent().putExtra(EXTRA_TEXT, text))
    finish()
  }

  private fun cameraFailed() {
    handler.removeCallbacks(showAim)
    showMessage(R.string.scan_camera_failed, warning = true)
  }

  private fun showMessage(text: Int, warning: Boolean) {
    message.setText(text)
    message.background = ui.rounded(if (warning) WARNING_PLATE else PLATE, 14f)
  }

  /** 取景框：框外压暗，四角画白色的角。只是告诉人往哪对，整个画面里的二维码都认。 */
  private class FinderView(private val ui: AgentUi) : View(ui.activity) {
    private val shade = Paint().apply { color = SHADE }
    private val corner = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      style = Paint.Style.STROKE
      strokeWidth = ui.px(7).toFloat()
      strokeCap = Paint.Cap.ROUND
    }
    private val outside = Path()
    private val corners = Path()

    init {
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
      val side = min(width, height) * FRAME_SHARE
      val frame = RectF((width - side) / 2, (height - side) / 2, (width + side) / 2, (height + side) / 2)
      val radius = ui.px(26).toFloat()
      val arm = side * 0.14f
      outside.reset()
      outside.fillType = Path.FillType.EVEN_ODD
      outside.addRect(0f, 0f, width.toFloat(), height.toFloat(), Path.Direction.CW)
      outside.addRoundRect(frame, radius, radius, Path.Direction.CW)
      corners.reset()
      for ((x, towardX) in listOf(frame.left to 1f, frame.right to -1f)) {
        for ((y, towardY) in listOf(frame.top to 1f, frame.bottom to -1f)) {
          corners.moveTo(x, y + towardY * arm)
          corners.lineTo(x, y + towardY * radius)
          corners.quadTo(x, y, x + towardX * radius, y)
          corners.lineTo(x + towardX * arm, y)
        }
      }
    }

    override fun onDraw(canvas: Canvas) {
      canvas.drawPath(outside, shade)
      canvas.drawPath(corners, corner)
    }
  }

  companion object {
    /** 扫到的原文，登记页自己再认一遍。 */
    const val EXTRA_TEXT = "text"
    private const val KEY_LENS = "lens"
    private const val WRONG_SHOWN_MS = 3_000L
    private const val FRAME_SHARE = 0.56f
    private const val SHADE = 0x80000000.toInt()
    private const val PLATE = 0xCC10253A.toInt()
    private const val WARNING_PLATE = 0xE6B73932.toInt()
    private const val RIPPLE = 0x33FFFFFF
  }
}
