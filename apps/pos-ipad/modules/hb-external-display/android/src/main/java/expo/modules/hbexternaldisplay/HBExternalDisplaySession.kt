package expo.modules.hbexternaldisplay

internal typealias HBExternalDisplayEventSink = (Map<String, Any?>) -> Unit

internal data class HBExternalDisplayMetrics(
  val widthPixels: Int,
  val heightPixels: Int,
  val scale: Double,
) {
  companion object {
    val NONE = HBExternalDisplayMetrics(0, 0, 0.0)
  }
}

/**
 * 一块外接屏（安卓上是一个 Presentation）。状态机只通过这个接口驱动外屏，
 * 不直接碰安卓窗口 API，所以握手、revision 门槛等逻辑可以在 JVM 单测里验证。
 */
internal interface HBExternalDisplayEndpoint {
  val endpointId: String

  /** Presentation 被系统收起（外屏拔掉、分辨率变化）后为 false。 */
  val isAlive: Boolean
  val metrics: HBExternalDisplayMetrics

  /** 当前挂着的第二个 React surface 的握手标识；未挂载时为 null。 */
  val reactSurfaceId: String?
  val hasReactSurface: Boolean
    get() = reactSurfaceId != null

  /** false = 客显关闭：整屏黑底，不显示任何交易内容（也不让系统回落到镜像主屏）。 */
  fun setContentVisible(visible: Boolean)

  /** 返回非 null 表示渲染失败原因（如广告文件不可用）。 */
  fun render(snapshot: HBExternalDisplaySnapshot): String?
  fun showWaitingState()
  fun stopMedia()
  fun installReactSurface(surfaceId: String, initialProperties: Map<String, Any?>): String?
  fun removeReactSurface()
  fun dismiss()
}

/**
 * 客显状态机：与 iOS HBExternalDisplayCoordinator 同一套语义。
 * - producer session：每个 JS runtime（含 OTA / reload 之后的新 runtime）一个 epoch，旧交易快照不跨 epoch 重放；
 * - revision 单调递增，旧 revision 直接拒收；
 * - ready 只在 JS 注册完成（markReactSurfaceReady）且每块外屏的 React root 都真正画出首帧
 *   （markReactSurfaceRendered）之后才报告，之前一律 connecting。
 * 所有方法只在主线程调用（由模块统一切到主线程），这里不再加锁。
 */
internal class HBExternalDisplaySession {
  private class Slot(val endpoint: HBExternalDisplayEndpoint) {
    var reactSurfaceRendered = false
  }

  private val slots = LinkedHashMap<String, Slot>()
  private var enabled = false
  private var latestRevision = -1L
  private var latestSnapshot: HBExternalDisplaySnapshot? = null
  private var lastFailure: String? = null
  private var reactSurfaceReady = false
  private var activeProducerSessionId: String? = null
  private var statusEventSink: HBExternalDisplayEventSink? = null
  private var snapshotEventSink: HBExternalDisplayEventSink? = null
  private var surfaceGeneration = 0L

  val isEnabled: Boolean
    get() = enabled

  fun beginProducerSession(
    producerSessionId: String,
    statusEventSink: HBExternalDisplayEventSink,
    snapshotEventSink: HBExternalDisplayEventSink,
  ) {
    if (producerSessionId.isEmpty()) return

    val isNewProducerSession = producerSessionId != activeProducerSessionId
    activeProducerSessionId = producerSessionId
    lastFailure = null
    this.statusEventSink = statusEventSink
    this.snapshotEventSink = snapshotEventSink

    if (isNewProducerSession) {
      // OTA / JS reload 后进入新 producer epoch；旧交易快照不能跨 runtime 重放。
      resetProducerEpoch()
    }

    val state = currentState()
    val event = when (state) {
      "ready" -> "ready"
      "failed" -> "failed"
      else -> if (slots.isEmpty()) "disconnected" else "connected"
    }
    emit(event, "event-sink-attached", state)
  }

  fun endProducerSession(producerSessionId: String) {
    if (producerSessionId != activeProducerSessionId) return

    activeProducerSessionId = null
    statusEventSink = null
    snapshotEventSink = null
    resetProducerEpoch()
  }

  private fun resetProducerEpoch() {
    latestRevision = -1
    latestSnapshot = null
    reactSurfaceReady = false
    lastFailure = null

    for (slot in slots.values) {
      slot.reactSurfaceRendered = false
      slot.endpoint.stopMedia()
      slot.endpoint.removeReactSurface()
      slot.endpoint.showWaitingState()
    }
  }

  fun setReactSurfaceReady(ready: Boolean, producerSessionId: String) {
    if (producerSessionId != activeProducerSessionId) return

    reactSurfaceReady = ready
    lastFailure = null

    if (!ready) {
      for (slot in slots.values) {
        slot.reactSurfaceRendered = false
        slot.endpoint.removeReactSurface()
      }
      return
    }

    if (enabled) {
      renderActiveEndpoints("react-surface-registration-ready")
    }
  }

  fun markReactSurfaceRendered(surfaceId: String, producerSessionId: String) {
    if (producerSessionId != activeProducerSessionId || !reactSurfaceReady) return
    // 按 surface 标识（含安装代数）找外屏：reload 前旧 surface 迟到的握手不能把新 surface 记成已渲染。
    val slot = slots.values.firstOrNull {
      it.endpoint.hasReactSurface && it.endpoint.reactSurfaceId == surfaceId
    } ?: return

    slot.reactSurfaceRendered = true
    latestSnapshot?.let {
      // JS 先订阅 onSnapshotChanged 再完成此握手，因此这里重放可闭合
      // “publish 发生在订阅之前”的竞态窗口。
      snapshotEventSink?.invoke(it.toPayload())
    }
    if (slots.values.all { it.reactSurfaceRendered }) {
      emit("ready", "react-surface-rendered", "ready")
    } else {
      emit("connected", "waiting-for-react-surface", "connecting")
    }
  }

  fun attach(endpoint: HBExternalDisplayEndpoint) {
    slots[endpoint.endpointId]?.let { existing ->
      if (existing.endpoint !== endpoint) detach(endpoint.endpointId)
    }
    slots[endpoint.endpointId] = Slot(endpoint)
    lastFailure = null
    emit("connected", "external-display-connected", "connecting")

    endpoint.setContentVisible(enabled)
    if (!enabled) return

    renderActiveEndpoints("external-display-connected")
  }

  fun detach(endpointId: String): Boolean {
    val slot = slots.remove(endpointId) ?: return false
    slot.endpoint.stopMedia()
    slot.endpoint.removeReactSurface()
    slot.endpoint.dismiss()
    removeReleasedEndpoints()
    if (slots.isEmpty()) {
      lastFailure = null
    }
    emit("disconnected", "external-display-disconnected")
    return true
  }

  fun endpoint(endpointId: String): HBExternalDisplayEndpoint? = slots[endpointId]?.endpoint

  fun endpoints(): List<HBExternalDisplayEndpoint> = slots.values.map { it.endpoint }

  fun reportResolutionChange(endpointId: String) {
    if (!slots.containsKey(endpointId)) return
    emit("resolutionChanged", "external-display-resolution-changed")
  }

  fun reportFailure(reason: String) {
    lastFailure = reason
    emit("failed", reason, "failed")
  }

  fun setEnabled(nextEnabled: Boolean, producerSessionId: String): Map<String, Any?> {
    if (producerSessionId != activeProducerSessionId) {
      return makePayload(currentState(), "producer-session-expired")
    }

    enabled = nextEnabled
    lastFailure = null
    removeReleasedEndpoints()

    for (slot in slots.values) {
      if (!nextEnabled) {
        slot.endpoint.stopMedia()
      }
      slot.endpoint.setContentVisible(nextEnabled)
    }

    emit(
      "enabledChanged",
      if (nextEnabled) "external-display-enabled" else "external-display-disabled",
    )
    if (nextEnabled) {
      renderActiveEndpoints("external-display-enabled")
    }
    return statusPayload()
  }

  fun forceBlank(producerSessionId: String): Map<String, Any?> {
    if (producerSessionId != activeProducerSessionId) {
      return makePayload(currentState(), "producer-session-expired")
    }

    // 发布桥失效时绕开 RN event/surface，原生同步撤掉上一位顾客的交易画面。
    latestSnapshot = null
    lastFailure = null
    for (slot in slots.values) {
      slot.reactSurfaceRendered = false
      slot.endpoint.stopMedia()
      slot.endpoint.removeReactSurface()
      slot.endpoint.showWaitingState()
    }

    val state = currentState()
    emit(
      if (state == "disconnected") "disconnected" else "connected",
      "sensitive-content-reset",
      state,
    )
    return makePayload(state, "sensitive-content-reset")
  }

  fun publish(snapshot: HBExternalDisplaySnapshot, producerSessionId: String): Map<String, Any?> {
    if (producerSessionId != activeProducerSessionId) {
      return linkedMapOf(
        "accepted" to false,
        "revision" to snapshot.revision,
        "latestRevision" to maxOf(latestRevision, 0L),
        "reason" to "producer-session-expired",
      )
    }

    if (snapshot.revision <= latestRevision) {
      return linkedMapOf(
        "accepted" to false,
        "revision" to snapshot.revision,
        "latestRevision" to maxOf(latestRevision, 0L),
        "reason" to "stale-revision",
      )
    }

    latestRevision = snapshot.revision
    latestSnapshot = snapshot
    lastFailure = null
    if (enabled) {
      renderActiveEndpoints("snapshot-rendered")
    }
    snapshotEventSink?.invoke(snapshot.toPayload())

    return linkedMapOf(
      "accepted" to true,
      "revision" to snapshot.revision,
      "latestRevision" to latestRevision,
      "reason" to "accepted",
    )
  }

  fun statusPayload(): Map<String, Any?> = makePayload(currentState(), currentReason())

  private fun renderActiveEndpoints(reason: String) {
    removeReleasedEndpoints()
    if (!enabled || slots.isEmpty()) return

    var renderingFailure: String? = null
    for (slot in slots.values) {
      val endpoint = slot.endpoint
      val snapshot = latestSnapshot
      if (snapshot != null) {
        endpoint.render(snapshot)?.let { renderingFailure = it }
      } else {
        endpoint.showWaitingState()
      }

      if (reactSurfaceReady && !endpoint.hasReactSurface) {
        slot.reactSurfaceRendered = false
        surfaceGeneration += 1
        val initialProperties = linkedMapOf<String, Any?>(
          "surfaceId" to "${endpoint.endpointId}#$surfaceGeneration",
          "snapshot" to snapshot?.toPayload(),
        )
        endpoint.installReactSurface(
          initialProperties["surfaceId"] as String,
          initialProperties,
        )?.let { renderingFailure = it }
      }
    }

    val failure = renderingFailure
    if (failure != null) {
      lastFailure = failure
      emit("failed", failure, "failed")
    } else if (reactSurfaceReady && slots.values.all { it.reactSurfaceRendered }) {
      lastFailure = null
      emit("ready", reason, "ready")
    } else {
      lastFailure = null
      emit("connected", "waiting-for-react-surface", "connecting")
    }
  }

  private fun currentState(): String {
    removeReleasedEndpoints()
    if (!enabled || slots.isEmpty()) return "disconnected"
    if (lastFailure != null) return "failed"
    if (!reactSurfaceReady || !slots.values.all { it.reactSurfaceRendered }) return "connecting"
    return "ready"
  }

  private fun currentReason(): String {
    lastFailure?.let { return it }
    if (!enabled) return "external-display-disabled"
    if (slots.isEmpty()) return "no-external-display"
    if (!reactSurfaceReady) return "waiting-for-react-surface-registration"
    if (!slots.values.all { it.reactSurfaceRendered }) return "waiting-for-react-surface-render"
    return "external-display-ready"
  }

  private fun emit(event: String, reason: String, state: String? = null) {
    val sink = statusEventSink ?: return
    val payload = LinkedHashMap(makePayload(state ?: currentState(), reason))
    payload["event"] = event
    sink(payload)
  }

  private fun makePayload(state: String, reason: String): Map<String, Any?> {
    val metrics = slots.values.firstOrNull()?.endpoint?.metrics ?: HBExternalDisplayMetrics.NONE
    return linkedMapOf(
      "state" to state,
      "enabled" to enabled,
      "connected" to slots.isNotEmpty(),
      "revision" to maxOf(latestRevision, 0L),
      "widthPixels" to metrics.widthPixels,
      "heightPixels" to metrics.heightPixels,
      "scale" to metrics.scale,
      "reason" to reason,
    )
  }

  /** 系统已经收起的 Presentation 直接摘掉（对应 iOS 弱引用失效的 endpoint），顺手停掉它的媒体与 surface。 */
  private fun removeReleasedEndpoints() {
    val released = slots.values.filter { !it.endpoint.isAlive }
    for (slot in released) {
      slots.remove(slot.endpoint.endpointId)
      slot.endpoint.stopMedia()
      slot.endpoint.removeReactSurface()
    }
  }
}
