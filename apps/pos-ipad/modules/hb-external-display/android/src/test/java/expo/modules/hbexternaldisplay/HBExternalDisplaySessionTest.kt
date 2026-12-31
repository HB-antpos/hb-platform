package expo.modules.hbexternaldisplay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HBExternalDisplaySessionTest {
  private class FakeEndpoint(override val endpointId: String) : HBExternalDisplayEndpoint {
    override var isAlive = true
    override val metrics = HBExternalDisplayMetrics(1920, 1080, 1.0)
    override var reactSurfaceId: String? = null
    var contentVisible: Boolean? = null
    var renderFailure: String? = null
    var installFailure: String? = null
    val renderedRevisions = mutableListOf<Long>()
    val installedProperties = mutableListOf<Map<String, Any?>>()
    var waitingCount = 0
    var stopMediaCount = 0
    var removedSurfaceCount = 0
    var dismissed = false

    override fun setContentVisible(visible: Boolean) {
      contentVisible = visible
    }

    override fun render(snapshot: HBExternalDisplaySnapshot): String? {
      renderedRevisions += snapshot.revision
      return renderFailure
    }

    override fun showWaitingState() {
      waitingCount += 1
    }

    override fun stopMedia() {
      stopMediaCount += 1
    }

    override fun installReactSurface(surfaceId: String, initialProperties: Map<String, Any?>): String? {
      installFailure?.let { return it }
      reactSurfaceId = surfaceId
      installedProperties += initialProperties
      return null
    }

    override fun removeReactSurface() {
      if (reactSurfaceId != null) removedSurfaceCount += 1
      reactSurfaceId = null
    }

    override fun dismiss() {
      dismissed = true
    }
  }

  private val statusEvents = mutableListOf<Map<String, Any?>>()
  private val snapshotEvents = mutableListOf<Map<String, Any?>>()
  private val session = HBExternalDisplaySession()

  private fun begin(producer: String = "producer-1") {
    session.beginProducerSession(
      producer,
      statusEventSink = { statusEvents += it },
      snapshotEventSink = { snapshotEvents += it },
    )
  }

  private fun snapshot(revision: Long) = HBExternalDisplaySnapshot(
    revision = revision,
    mode = HBExternalDisplayMode.CART,
    items = emptyList(),
    visibleItemStart = null,
    summary = null,
    gst = HBExternalDisplayMoney(0),
    discount = HBExternalDisplayMoney(0),
    total = HBExternalDisplayMoney(revision * 100),
    change = HBExternalDisplayMoney(0),
    advert = null,
  )

  private fun lastStatus() = statusEvents.last()

  @Test
  fun readyRequiresRegistrationAndARenderedHandshakeAndReplaysTheLatestSnapshot() {
    begin()
    val endpoint = FakeEndpoint("android-display-2")
    session.attach(endpoint)
    assertEquals(false, endpoint.contentVisible)
    assertEquals("disconnected", session.statusPayload()["state"])

    session.setEnabled(true, "producer-1")
    assertEquals(true, endpoint.contentVisible)
    assertEquals("connecting", session.statusPayload()["state"])
    assertNull("未注册前不能挂 React surface", endpoint.reactSurfaceId)

    assertEquals(true, session.publish(snapshot(1), "producer-1")["accepted"])
    session.setReactSurfaceReady(true, "producer-1")
    val surfaceId = endpoint.reactSurfaceId!!
    assertTrue(surfaceId.startsWith("android-display-2#"))
    assertEquals(surfaceId, endpoint.installedProperties.single()["surfaceId"])
    @Suppress("UNCHECKED_CAST")
    assertEquals(1L, (endpoint.installedProperties.single()["snapshot"] as Map<String, Any?>)["revision"])
    assertEquals("connecting", session.statusPayload()["state"])

    snapshotEvents.clear()
    session.markReactSurfaceRendered(surfaceId, "producer-1")
    assertEquals("ready", session.statusPayload()["state"])
    assertEquals("ready", lastStatus()["event"])
    assertEquals(1L, snapshotEvents.single()["revision"])
  }

  @Test
  fun staleRevisionsAndExpiredProducersAreRejected() {
    begin()
    session.setEnabled(true, "producer-1")

    assertEquals(true, session.publish(snapshot(5), "producer-1")["accepted"])
    val stale = session.publish(snapshot(5), "producer-1")
    assertEquals(false, stale["accepted"])
    assertEquals("stale-revision", stale["reason"])
    assertEquals(5L, stale["latestRevision"])

    val expired = session.publish(snapshot(6), "old-producer")
    assertEquals("producer-session-expired", expired["reason"])
    assertEquals("producer-session-expired", session.setEnabled(false, "old-producer")["reason"])
    assertEquals(true, session.isEnabled)
  }

  @Test
  fun aNewProducerSessionResetsTheEpochAndDropsTheOldSurface() {
    begin()
    val endpoint = FakeEndpoint("android-display-2")
    session.attach(endpoint)
    session.setEnabled(true, "producer-1")
    session.setReactSurfaceReady(true, "producer-1")
    session.publish(snapshot(9), "producer-1")
    val oldSurface = endpoint.reactSurfaceId!!

    begin("producer-2")
    assertNull(endpoint.reactSurfaceId)
    assertTrue(endpoint.waitingCount > 0)
    // 新 runtime 的 revision 从头开始，不能被旧 epoch 的 9 挡住。
    assertEquals(true, session.publish(snapshot(1), "producer-2")["accepted"])
    // 旧 runtime 迟到的握手不能把新 epoch 标成 ready。
    session.markReactSurfaceRendered(oldSurface, "producer-1")
    session.markReactSurfaceRendered(oldSurface, "producer-2")
    assertEquals("connecting", session.statusPayload()["state"])
  }

  @Test
  fun aReinstalledSurfaceIgnoresTheHandshakeOfItsPredecessor() {
    begin()
    val endpoint = FakeEndpoint("android-display-2")
    session.attach(endpoint)
    session.setEnabled(true, "producer-1")
    session.setReactSurfaceReady(true, "producer-1")
    val first = endpoint.reactSurfaceId!!

    session.forceBlank("producer-1")
    session.publish(snapshot(1), "producer-1")
    val second = endpoint.reactSurfaceId!!
    assertTrue(first != second)

    session.markReactSurfaceRendered(first, "producer-1")
    assertEquals("connecting", session.statusPayload()["state"])
    session.markReactSurfaceRendered(second, "producer-1")
    assertEquals("ready", session.statusPayload()["state"])
  }

  @Test
  fun disablingBlanksTheDisplayAndReportsEnabledFalse() {
    begin()
    val endpoint = FakeEndpoint("android-display-2")
    session.attach(endpoint)
    session.setEnabled(true, "producer-1")
    val stopsBefore = endpoint.stopMediaCount

    val payload = session.setEnabled(false, "producer-1")
    assertEquals(false, payload["enabled"])
    assertEquals("disconnected", payload["state"])
    assertEquals(false, endpoint.contentVisible)
    assertTrue(endpoint.stopMediaCount > stopsBefore)
    assertEquals("enabledChanged", lastStatus()["event"])
  }

  @Test
  fun forceBlankRemovesTheSurfaceAndReturnsTheSensitiveContentReason() {
    begin()
    val endpoint = FakeEndpoint("android-display-2")
    session.attach(endpoint)
    session.setEnabled(true, "producer-1")
    session.setReactSurfaceReady(true, "producer-1")
    session.publish(snapshot(1), "producer-1")

    val payload = session.forceBlank("producer-1")
    assertEquals("sensitive-content-reset", payload["reason"])
    assertNull(endpoint.reactSurfaceId)
    assertEquals(1, endpoint.removedSurfaceCount)
    assertEquals("connected", lastStatus()["event"])
  }

  @Test
  fun renderingFailuresAreReportedAsFailed() {
    begin()
    val endpoint = FakeEndpoint("android-display-2")
    endpoint.renderFailure = "advert-file-unavailable"
    session.attach(endpoint)
    session.setEnabled(true, "producer-1")
    session.publish(snapshot(1), "producer-1")

    assertEquals("failed", session.statusPayload()["state"])
    assertEquals("advert-file-unavailable", session.statusPayload()["reason"])

    endpoint.installFailure = "react-host-unavailable"
    session.setReactSurfaceReady(true, "producer-1")
    assertEquals("react-host-unavailable", lastStatus()["reason"])
  }

  @Test
  fun detachingAndReleasedEndpointsReturnToDisconnected() {
    begin()
    val endpoint = FakeEndpoint("android-display-2")
    session.attach(endpoint)
    session.setEnabled(true, "producer-1")
    session.setReactSurfaceReady(true, "producer-1")

    assertTrue(session.detach("android-display-2"))
    assertTrue(endpoint.dismissed)
    assertNull(endpoint.reactSurfaceId)
    assertEquals("disconnected", lastStatus()["event"])
    assertEquals(false, session.statusPayload()["connected"])
    assertFalse(session.detach("android-display-2"))

    val released = FakeEndpoint("android-display-3")
    session.attach(released)
    assertEquals(1920, session.statusPayload()["widthPixels"])
    released.isAlive = false
    assertEquals("disconnected", session.statusPayload()["state"])
    assertEquals(0, session.statusPayload()["widthPixels"])
  }

  @Test
  fun endingTheProducerSessionStopsEventsAndResetsEndpoints() {
    begin()
    val endpoint = FakeEndpoint("android-display-2")
    session.attach(endpoint)
    session.setEnabled(true, "producer-1")
    session.setReactSurfaceReady(true, "producer-1")

    session.endProducerSession("other")
    assertTrue(endpoint.reactSurfaceId != null)
    session.endProducerSession("producer-1")
    assertNull(endpoint.reactSurfaceId)
    val eventCount = statusEvents.size
    session.reportFailure("late")
    assertEquals(eventCount, statusEvents.size)
  }
}
