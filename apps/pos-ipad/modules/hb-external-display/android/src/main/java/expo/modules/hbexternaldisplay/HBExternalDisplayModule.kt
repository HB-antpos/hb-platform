package expo.modules.hbexternaldisplay

import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.launch
import java.util.UUID

private const val STATUS_EVENT = "onStatusChanged"
private const val SNAPSHOT_EVENT = "onSnapshotChanged"

/**
 * 安卓平板客显模块：与 iOS HBExternalDisplayModule 同名、同函数、同事件、同返回结构，
 * JS（external-display-bridge.ts / external-display-react-surface.tsx）两端共用，不分平台。
 */
class HBExternalDisplayModule : Module() {
  /** 每个 JS runtime 一个 producer session；OTA / reload 后的新模块实例是新 epoch。 */
  private val producerSessionId = UUID.randomUUID().toString()
  private val mainHandler = Handler(Looper.getMainLooper())

  private val session: HBExternalDisplaySession
    get() = HBExternalDisplayCoordinator.session

  override fun definition() = ModuleDefinition {
    Name("HBExternalDisplay")
    Events(STATUS_EVENT, SNAPSHOT_EVENT)

    OnCreate {
      val reactContext = appContext.reactContext
      val activity = appContext.currentActivity
      // 必须与下面 Queues.MAIN 的异步函数走同一个调度器（Dispatchers.Main，先进先出）：
      // 这样 producer epoch 一定先于 JS 随后的 markReactSurfaceReady / setEnabled / publish 建立。
      // 不能用普通 Handler.post：同步消息会被界面绘制的同步屏障挡住，反而排到 JS 调用后面。
      appContext.mainQueue.launch {
        HBExternalDisplayCoordinator.install(reactContext)
        session.beginProducerSession(
          producerSessionId,
          statusEventSink = { payload -> sendEvent(STATUS_EVENT, payload) },
          snapshotEventSink = { payload -> sendEvent(SNAPSHOT_EVENT, payload) },
        )
        HBExternalDisplayCoordinator.attachActivity(activity)
      }
    }

    OnDestroy {
      // AppContext 销毁时 mainQueue 已取消，这里改用主线程 Handler 收尾。
      val producerSessionId = producerSessionId
      mainHandler.post { session.endProducerSession(producerSessionId) }
    }

    OnActivityEntersForeground {
      val activity = appContext.currentActivity
      mainHandler.post { HBExternalDisplayCoordinator.attachActivity(activity) }
    }

    AsyncFunction("getStatus") {
      session.statusPayload()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setEnabled") { enabled: Boolean ->
      session.setEnabled(enabled, producerSessionId)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("forceBlank") {
      session.forceBlank(producerSessionId)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("markReactSurfaceReady") {
      session.setReactSurfaceReady(true, producerSessionId)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("markReactSurfaceRendered") { surfaceId: String ->
      session.markReactSurfaceRendered(surfaceId, producerSessionId)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("publishSnapshot") { record: Map<String, Any?> ->
      val snapshot = try {
        HBExternalDisplaySnapshotParser.parse(record)
      } catch (error: HBExternalDisplayValidationException) {
        throw CodedException("EXTERNAL_DISPLAY_INVALID_SNAPSHOT", error.message, error)
      }
      session.publish(snapshot, producerSessionId)
    }.runOnQueue(Queues.MAIN)
  }
}
