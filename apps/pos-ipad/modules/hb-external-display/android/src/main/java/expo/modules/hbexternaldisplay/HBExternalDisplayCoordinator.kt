package expo.modules.hbexternaldisplay

import android.app.Activity
import android.app.Application
import android.content.Context
import android.hardware.display.DisplayManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.view.WindowManager
import java.lang.ref.WeakReference

/**
 * 安卓外接屏发现与 Presentation 生命周期（iOS 由系统的 external display scene 负责，这里要自己做）：
 * - DisplayManager 监听带 FLAG_PRESENTATION 的屏幕（DISPLAY_CATEGORY_PRESENTATION），含热插拔与分辨率变化；
 * - 每块屏一个 Presentation，挂在当前 React Activity 的窗口令牌上；Activity 销毁前先收起，避免窗口泄漏；
 * - 业务状态全部交给 [session]（与 iOS 同语义的状态机）。
 * 所有方法都在主线程调用。
 */
internal object HBExternalDisplayCoordinator {
  val session = HBExternalDisplaySession()

  private const val REBUILD_WINDOW_MS = 30_000L
  private const val MAXIMUM_REBUILDS_PER_WINDOW = 5

  private val mainHandler = Handler(Looper.getMainLooper())
  private var application: Application? = null
  private var displayManager: DisplayManager? = null
  private var hostActivity: WeakReference<Activity>? = null
  private var refreshScheduled = false

  /** 系统自行收起 Presentation 后的自动重建次数：防止某块屏反复被收起时无限重建。 */
  private val rebuildHistory = HashMap<Int, MutableList<Long>>()

  private val displayListener = object : DisplayManager.DisplayListener {
    override fun onDisplayAdded(displayId: Int) {
      rebuildHistory.remove(displayId)
      refreshDisplays()
    }

    override fun onDisplayRemoved(displayId: Int) {
      rebuildHistory.remove(displayId)
      endpointForDisplay(displayId)?.let { session.detach(it.endpointId) }
    }

    override fun onDisplayChanged(displayId: Int) {
      if (displayId == Display.DEFAULT_DISPLAY) return
      handleDisplayChanged(displayId)
    }
  }

  private val activityCallbacks = object : Application.ActivityLifecycleCallbacks {
    // Activity.onDestroy 之前收起它名下的 Presentation，否则会报 WindowLeaked。
    override fun onActivityPreDestroyed(activity: Activity) = detachEndpointsOwnedBy(activity)

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
  }

  /** 进程内只注册一次显示器与 Activity 监听；JS reload 后新模块实例复用同一套。 */
  fun install(context: Context?) {
    if (application != null) return
    val app = context?.applicationContext as? Application ?: return
    application = app
    app.registerActivityLifecycleCallbacks(activityCallbacks)
    val manager = app.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager ?: return
    displayManager = manager
    manager.registerDisplayListener(displayListener, mainHandler)
  }

  fun attachActivity(activity: Activity?) {
    if (activity == null || activity.isFinishing || activity.isDestroyed) return
    hostActivity = WeakReference(activity)
    refreshDisplays()
  }

  /** 让 endpoint 与当前可用的 presentation 屏一一对应：多余的收起，缺的补建。 */
  fun refreshDisplays() {
    val manager = displayManager ?: return
    val activity = hostActivity?.get()?.takeUnless { it.isFinishing || it.isDestroyed }
    val displays = manager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
      .filter { it.displayId != Display.DEFAULT_DISPLAY && it.isValid }
    val displayIds = displays.map { it.displayId }.toSet()

    for (endpoint in presentationEndpoints()) {
      if (
        endpoint.displayId !in displayIds ||
        activity == null ||
        !endpoint.ownedBy(activity) ||
        !endpoint.isAlive
      ) {
        session.detach(endpoint.endpointId)
      }
    }
    if (activity == null) return

    for (display in displays) {
      if (endpointForDisplay(display.displayId) == null) {
        attachDisplay(display, activity)
      }
    }
  }

  private fun attachDisplay(display: Display, activity: Activity) {
    val endpointId = "android-display-${display.displayId}"
    val presentation = HBExternalDisplayPresentation(activity, display) { reason ->
      session.reportFailure(reason)
    }
    val endpoint = HBExternalDisplayPresentationEndpoint(endpointId, display.displayId, activity, presentation)
    presentation.setOnDismissListener { handlePresentationDismissed(endpoint) }
    try {
      presentation.show()
    } catch (_: WindowManager.InvalidDisplayException) {
      session.reportFailure("external-display-presentation-failed")
      return
    } catch (_: WindowManager.BadTokenException) {
      session.reportFailure("external-display-presentation-failed")
      return
    }
    endpoint.metrics = readMetrics(display, presentation)
    session.attach(endpoint)
  }

  /**
   * 系统会在外屏拔掉或分辨率变化时自行收起 Presentation（Presentation 不支持配置变化）。
   * 屏还在就在下一条主线程消息里按新参数重建；同一块屏 30 秒内被收起超过 5 次则停止重建并报失败。
   */
  private fun handlePresentationDismissed(endpoint: HBExternalDisplayPresentationEndpoint) {
    if (session.endpoint(endpoint.endpointId) !== endpoint) return
    session.detach(endpoint.endpointId)

    val now = SystemClock.elapsedRealtime()
    val history = rebuildHistory.getOrPut(endpoint.displayId) { mutableListOf() }
    history.removeAll { now - it > REBUILD_WINDOW_MS }
    if (history.size >= MAXIMUM_REBUILDS_PER_WINDOW) {
      session.reportFailure("external-display-presentation-unstable")
      return
    }
    history.add(now)
    scheduleRefresh()
  }

  private fun scheduleRefresh() {
    if (refreshScheduled) return
    refreshScheduled = true
    mainHandler.post {
      refreshScheduled = false
      refreshDisplays()
    }
  }

  private fun handleDisplayChanged(displayId: Int) {
    val endpoint = endpointForDisplay(displayId)
    if (endpoint == null) {
      // 屏幕状态变化后才变成可用的 presentation 屏（例如刚点亮）：补建。
      refreshDisplays()
      return
    }
    val display = displayManager?.getDisplay(displayId) ?: return
    val metrics = readMetrics(display, endpoint.presentation)
    if (metrics != endpoint.metrics) {
      endpoint.metrics = metrics
      session.reportResolutionChange(endpoint.endpointId)
    }
  }

  private fun detachEndpointsOwnedBy(activity: Activity) {
    for (endpoint in presentationEndpoints()) {
      if (endpoint.ownedBy(activity)) {
        session.detach(endpoint.endpointId)
      }
    }
    if (hostActivity?.get() === activity) {
      hostActivity = null
    }
  }

  private fun readMetrics(display: Display, presentation: HBExternalDisplayPresentation): HBExternalDisplayMetrics {
    val mode = display.mode
    return HBExternalDisplayMetrics(
      widthPixels = mode.physicalWidth,
      heightPixels = mode.physicalHeight,
      scale = presentation.context.resources.displayMetrics.density.toDouble(),
    )
  }

  private fun presentationEndpoints(): List<HBExternalDisplayPresentationEndpoint> =
    session.endpoints().filterIsInstance<HBExternalDisplayPresentationEndpoint>()

  private fun endpointForDisplay(displayId: Int): HBExternalDisplayPresentationEndpoint? =
    presentationEndpoints().firstOrNull { it.displayId == displayId }
}
