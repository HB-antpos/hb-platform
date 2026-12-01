package expo.modules.hbexternaldisplay

import android.app.Activity
import android.app.Presentation
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.view.Display
import android.view.ViewGroup
import android.view.WindowManager
import java.lang.ref.WeakReference

/**
 * 外接屏上的非交互窗口（安卓版 UIWindowSceneSessionRoleExternalDisplayNonInteractive）。
 * Presentation 挂在主 Activity 的窗口令牌上，显示时系统自动停止把主屏镜像到这块屏。
 */
internal class HBExternalDisplayPresentation(
  hostActivity: Activity,
  display: Display,
  reportFailure: (String) -> Unit,
) : Presentation(hostActivity, display, android.R.style.Theme_Black_NoTitleBar_Fullscreen) {
  val displayView = HBExternalDisplayView(context, reportFailure)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setCancelable(false)
    setCanceledOnTouchOutside(false)
    window?.let { window ->
      // 客显只给顾客看：不抢焦点（扫码枪按键、输入法继续留在主屏）、不接收触摸。
      window.addFlags(
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
          WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
      )
      window.setBackgroundDrawable(ColorDrawable(Color.BLACK))
    }
    setContentView(
      displayView,
      ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )
  }
}

/** 把一个 Presentation 适配成状态机的 endpoint。 */
internal class HBExternalDisplayPresentationEndpoint(
  override val endpointId: String,
  val displayId: Int,
  activity: Activity,
  val presentation: HBExternalDisplayPresentation,
) : HBExternalDisplayEndpoint {
  private val activityRef = WeakReference(activity)

  override var metrics: HBExternalDisplayMetrics = HBExternalDisplayMetrics.NONE

  fun ownedBy(activity: Activity): Boolean = activityRef.get() === activity

  override val isAlive: Boolean
    get() = presentation.isShowing && activityRef.get()?.isDestroyed == false

  override val reactSurfaceId: String?
    get() = presentation.displayView.reactSurfaceId

  override fun setContentVisible(visible: Boolean) = presentation.displayView.setContentVisible(visible)

  override fun render(snapshot: HBExternalDisplaySnapshot): String? = presentation.displayView.render(snapshot)

  override fun showWaitingState() = presentation.displayView.showWaitingState()

  override fun stopMedia() = presentation.displayView.stopMedia()

  override fun installReactSurface(surfaceId: String, initialProperties: Map<String, Any?>): String? =
    presentation.displayView.installReactSurface(activityRef.get(), surfaceId, initialProperties)

  override fun removeReactSurface() = presentation.displayView.removeReactSurface()

  override fun dismiss() {
    if (!presentation.isShowing) return
    try {
      presentation.dismiss()
    } catch (_: Exception) {
      // 外屏已拔掉或 Activity 正在销毁时窗口可能已不存在。
    }
  }
}
