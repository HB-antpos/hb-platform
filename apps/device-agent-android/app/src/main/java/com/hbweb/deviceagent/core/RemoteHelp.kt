package com.hbweb.deviceagent.core

/**
 * 公司版 RustDesk 登记服务回给管家的状态（hb9 起、登记协议 3 才肯回给管家）。
 * 读 Bundle 在 remote/RemoteHelpProbe 里做，这里只放读出来的事实，方便单测。
 */
data class RemoteClientStatus(
  /** RustDesk 界面打开过、配置目录已经有了；没有时读不到远程号，也登记不了。 */
  val configReady: Boolean,
  /** 远程号（RustDesk ID），读不到为 null。 */
  val id: String?,
  /** 屏幕共享已经开始（录屏授权点过「开始」，服务在跑）。 */
  val screenCaptureReady: Boolean,
  /** RustDesk Input（无障碍）已连上。 */
  val inputEnabled: Boolean,
  /** 开机后能自己拉起（受管平板上 = 悬浮窗已允许）。 */
  val canStartOnBoot: Boolean,
  /** 设过固定密码 = 收银 App 已把它登记到总部地址簿（收银 App 先设密码再登记）。 */
  val permanentPasswordSet: Boolean,
)

/** 远程协助页上的六项，顺序就是页面上的顺序。 */
enum class RemoteStep { INSTALL, REGISTER, BOOT, OVERLAY, INPUT, SHARE }

/**
 * 一项的状态。
 * - AUTO：管家已经替店员办好；OK：已经好了；TAP：要店员本人点一下；WAIT：等别的事（装上、收银员登录）；
 * - UNKNOWN：读不到（RustDesk 版本旧，不肯把状态告诉管家）。
 */
enum class RemoteRowState { AUTO, OK, TAP, WAIT, UNKNOWN }

data class RemoteRow(val step: RemoteStep, val state: RemoteRowState)

/** 整页结论。 */
enum class RemoteVerdict {
  /** 还在读状态（第一次进来）。 */
  LOADING,
  NOT_INSTALLED,
  /** 装着旧版 RustDesk，管家读不到状态。 */
  NEEDS_UPDATE,
  /** 还有要店员点的开关。 */
  STEPS_LEFT,
  /** 开关都好了，只差收银员登录后自动登记。 */
  WAIT_REGISTER,
  READY,
}

/** 管家看到的全部事实。[status] 为 null 时看 [statusError]：null 表示还没读完。 */
data class RemoteHelpFacts(
  val installed: Boolean,
  /** 系统无障碍名单里 RustDesk Input 开着没有（管家自己就能读，不靠 RustDesk）；没装为 null。 */
  val accessibilityOn: Boolean?,
  val status: RemoteClientStatus?,
  val statusError: String?,
)

data class RemoteHelpSummary(val verdict: RemoteVerdict, val rows: List<RemoteRow>) {
  /** 一键配置要依次办的几项（都是要店员本人点的）。 */
  val tapSteps: List<RemoteStep> get() = rows.filter { it.state == RemoteRowState.TAP }.map { it.step }

  fun state(step: RemoteStep): RemoteRowState = rows.first { it.step == step }.state
}

object RemoteHelp {
  /** 管家能用的最低登记协议（hb9）。 */
  const val MIN_PROTOCOL = 3

  /** 一键配置的顺序：悬浮窗先于录屏（没有悬浮窗，RustDesk 从后台拉不起授权框），无障碍与录屏无先后。 */
  val SETUP_ORDER = listOf(RemoteStep.OVERLAY, RemoteStep.INPUT, RemoteStep.SHARE)

  fun summarize(facts: RemoteHelpFacts): RemoteHelpSummary {
    val rows = rows(facts)
    val status = facts.status
    val verdict = when {
      !facts.installed -> RemoteVerdict.NOT_INSTALLED
      status == null && facts.statusError == null -> RemoteVerdict.LOADING
      status == null -> RemoteVerdict.NEEDS_UPDATE
      rows.any { it.state == RemoteRowState.TAP } -> RemoteVerdict.STEPS_LEFT
      rows.any { it.state != RemoteRowState.OK && it.state != RemoteRowState.AUTO } -> RemoteVerdict.WAIT_REGISTER
      else -> RemoteVerdict.READY
    }
    return RemoteHelpSummary(verdict, rows)
  }

  private fun rows(facts: RemoteHelpFacts): List<RemoteRow> {
    val status = facts.status
    fun fromStatus(value: (RemoteClientStatus) -> Boolean, otherwise: RemoteRowState = RemoteRowState.TAP): RemoteRowState = when {
      !facts.installed -> RemoteRowState.WAIT
      status == null -> RemoteRowState.UNKNOWN
      value(status) -> RemoteRowState.OK
      else -> otherwise
    }
    // 远程控制：无障碍名单管家自己读得到，比 RustDesk 报的「已连上」更早变（打开开关那一刻就算）。
    val input = when {
      !facts.installed -> RemoteRowState.WAIT
      facts.accessibilityOn == true || status?.inputEnabled == true -> RemoteRowState.OK
      facts.accessibilityOn == false -> RemoteRowState.TAP
      else -> RemoteRowState.UNKNOWN
    }
    val installed = if (facts.installed) RemoteRowState.AUTO else RemoteRowState.WAIT
    return listOf(
      RemoteRow(RemoteStep.INSTALL, installed),
      // 登记只由收银 App 做（要收银员在线），管家只能等。
      RemoteRow(RemoteStep.REGISTER, fromStatus({ it.permanentPasswordSet }, otherwise = RemoteRowState.WAIT)),
      // 开机自启：受管平板上「忽略电池优化」由 hb8 免掉，管家这边的部分装上就办完了；悬浮窗单独一行。
      RemoteRow(RemoteStep.BOOT, installed),
      RemoteRow(RemoteStep.OVERLAY, fromStatus({ it.canStartOnBoot })),
      RemoteRow(RemoteStep.INPUT, input),
      RemoteRow(RemoteStep.SHARE, fromStatus({ it.screenCaptureReady })),
    )
  }

  /** 远程号从右往左 3 位一组（318 604 527、1 234 567 890，与 RustDesk 自己显示的一致）；不是纯数字的原样返回。 */
  fun groupId(id: String): List<String> {
    val digits = id.trim()
    if (digits.isEmpty() || !digits.all { it.isDigit() }) return listOf(digits)
    return digits.reversed().chunked(3).map { it.reversed() }.reversed()
  }

  /**
   * 一键配置做完一项回到页面后，下一项是谁：按 [SETUP_ORDER] 找第一项还要点的。
   * 都好了返回 null。
   */
  fun nextSetupStep(summary: RemoteHelpSummary): RemoteStep? =
    SETUP_ORDER.firstOrNull { summary.state(it) == RemoteRowState.TAP }
}
