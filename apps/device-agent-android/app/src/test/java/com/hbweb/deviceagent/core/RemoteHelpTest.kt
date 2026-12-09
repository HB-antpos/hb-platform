package com.hbweb.deviceagent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteHelpTest {
  private val ready = RemoteClientStatus(
    configReady = true,
    id = "318604527",
    screenCaptureReady = true,
    inputEnabled = true,
    canStartOnBoot = true,
    permanentPasswordSet = true,
  )

  private fun facts(status: RemoteClientStatus? = ready, accessibility: Boolean? = true, error: String? = null, installed: Boolean = true) =
    RemoteHelpFacts(installed, if (installed) accessibility else null, status, error)

  @Test
  fun `全部好了_就绪_装上与开机自启算管家办的`() {
    val summary = RemoteHelp.summarize(facts())
    assertEquals(RemoteVerdict.READY, summary.verdict)
    assertEquals(RemoteRowState.AUTO, summary.state(RemoteStep.INSTALL))
    assertEquals(RemoteRowState.AUTO, summary.state(RemoteStep.BOOT))
    assertEquals(RemoteRowState.OK, summary.state(RemoteStep.REGISTER))
    assertEquals(emptyList<RemoteStep>(), summary.tapSteps)
    assertNull(RemoteHelp.nextSetupStep(summary))
  }

  @Test
  fun `设计图那种_远程控制和屏幕共享没开_还差2步_先做远程控制`() {
    val summary = RemoteHelp.summarize(facts(ready.copy(inputEnabled = false, screenCaptureReady = false), accessibility = false))
    assertEquals(RemoteVerdict.STEPS_LEFT, summary.verdict)
    assertEquals(listOf(RemoteStep.INPUT, RemoteStep.SHARE), summary.tapSteps)
    assertEquals(RemoteStep.INPUT, RemoteHelp.nextSetupStep(summary))
  }

  @Test
  fun `悬浮窗没开时排在最前_录屏要靠它从后台拉起授权框`() {
    val summary = RemoteHelp.summarize(facts(ready.copy(canStartOnBoot = false, inputEnabled = false, screenCaptureReady = false), accessibility = false))
    assertEquals(listOf(RemoteStep.OVERLAY, RemoteStep.INPUT, RemoteStep.SHARE), summary.tapSteps)
    assertEquals(RemoteStep.OVERLAY, RemoteHelp.nextSetupStep(summary))
  }

  @Test
  fun `无障碍开关刚打开_RustDesk还没报已连上_也算好了`() {
    val summary = RemoteHelp.summarize(facts(ready.copy(inputEnabled = false), accessibility = true))
    assertEquals(RemoteRowState.OK, summary.state(RemoteStep.INPUT))
    assertEquals(RemoteVerdict.READY, summary.verdict)
  }

  @Test
  fun `开关都好了只差登记_等收银员登录_不算要店员点`() {
    val summary = RemoteHelp.summarize(facts(ready.copy(permanentPasswordSet = false)))
    assertEquals(RemoteVerdict.WAIT_REGISTER, summary.verdict)
    assertEquals(RemoteRowState.WAIT, summary.state(RemoteStep.REGISTER))
    assertEquals(emptyList<RemoteStep>(), summary.tapSteps)
  }

  @Test
  fun `旧版RustDesk不肯回答管家_要更新_只剩无障碍读得到`() {
    val summary = RemoteHelp.summarize(facts(status = null, accessibility = false, error = "CALLER_REJECTED"))
    assertEquals(RemoteVerdict.NEEDS_UPDATE, summary.verdict)
    assertEquals(RemoteRowState.UNKNOWN, summary.state(RemoteStep.SHARE))
    assertEquals(RemoteRowState.TAP, summary.state(RemoteStep.INPUT))
  }

  @Test
  fun `还没读完_正在查看_没装就是没装`() {
    assertEquals(RemoteVerdict.LOADING, RemoteHelp.summarize(facts(status = null)).verdict)
    val missing = RemoteHelp.summarize(facts(status = null, installed = false))
    assertEquals(RemoteVerdict.NOT_INSTALLED, missing.verdict)
    assertEquals(emptyList<RemoteStep>(), missing.tapSteps)
  }

  @Test
  fun `远程号从右往左3位一组_与RustDesk显示一致`() {
    assertEquals(listOf("318", "604", "527"), RemoteHelp.groupId("318604527"))
    assertEquals(listOf("1", "234", "567", "890"), RemoteHelp.groupId("1234567890"))
    assertEquals(listOf("abc-1"), RemoteHelp.groupId("abc-1"))
  }
}
