package com.hbweb.deviceagent.core

/*
 * 「检查这台平板」页的判断：先给店员一句结论，再给每一项一个对 / 等 / 错。
 * 事实由安卓层读好传进来，这里不碰安卓接口。
 */

/** 一个受管应用对店员来说是什么情况。 */
enum class AppCheck {
  READY,
  NOT_INSTALLED,
  /** 有新版，等到升级时间段再装，不打断收银。 */
  UPDATE_LATER,
  /** 该装了：下一轮同步就动手，或者这会儿正在装。 */
  UPDATE_DUE,
  /** 上次没装上，管家隔一阵再试；已装的旧版照常能用。 */
  UPDATE_FAILED,
}

enum class CheckLevel { GOOD, WAIT, BAD }

/** 页面最上面那一句，只说最要紧的一件事。 */
enum class CheckVerdict { NOT_MANAGED, NO_INTERNET, POS_MISSING, NO_CONTACT, LOCK_PROBLEM, BATTERY_LOW, OK }

data class TabletFacts(
  val managed: Boolean,
  val online: Boolean,
  /** 上次联系上总部的时刻；0 = 从没联系上。 */
  val lastContactAtMs: Long,
  val nowMs: Long,
  val pos: AppCheck,
  val batteryPercent: Int?,
  val pluggedIn: Boolean?,
  val kiosk: KioskState,
)

object TabletCheck {
  /** 同步最慢约 30 分钟一轮，一小时没联系上才算有问题，免得正常的间隔也变黄。 */
  const val CONTACT_STALE_MS = 60 * 60 * 1000L
  const val LOW_BATTERY_PERCENT = 15

  fun verdict(facts: TabletFacts): CheckVerdict = when {
    !facts.managed -> CheckVerdict.NOT_MANAGED
    // 没网排在前面：后面几样（联系不上总部、收银没装好）多半就是它引起的，先解决它。
    !facts.online -> CheckVerdict.NO_INTERNET
    facts.pos == AppCheck.NOT_INSTALLED -> CheckVerdict.POS_MISSING
    !contactFresh(facts.lastContactAtMs, facts.nowMs) -> CheckVerdict.NO_CONTACT
    facts.kiosk in KIOSK_PROBLEMS -> CheckVerdict.LOCK_PROBLEM
    batteryLow(facts.batteryPercent, facts.pluggedIn) -> CheckVerdict.BATTERY_LOW
    else -> CheckVerdict.OK
  }

  /** 时钟往回调过时差值是负的，不算过期。 */
  fun contactFresh(lastContactAtMs: Long, nowMs: Long): Boolean = lastContactAtMs > 0 && nowMs - lastContactAtMs <= CONTACT_STALE_MS

  fun batteryLow(percent: Int?, pluggedIn: Boolean?): Boolean = percent != null && percent <= LOW_BATTERY_PERCENT && pluggedIn == false

  /** @return 没装也不该装（策略里没有这个应用）时为 null。 */
  fun app(
    target: AppPolicy?,
    rule: ManagedPackage,
    installed: InstalledApp?,
    record: AttemptRecord?,
    minuteOfDay: Int,
    nowMs: Long,
  ): AppCheck? {
    if (installed == null) return if (target == null) null else AppCheck.NOT_INSTALLED
    if (target == null) return AppCheck.READY
    val decision = InstallPlanner.decide(target, rule, installed)
    return when {
      decision == InstallDecision.UpToDate || decision == InstallDecision.NewerInstalled -> AppCheck.READY
      InstallPlanner.mustWaitForWindow(target, decision, minuteOfDay) -> AppCheck.UPDATE_LATER
      !InstallBackoff.mayAttempt(record, target, nowMs) -> AppCheck.UPDATE_FAILED
      else -> AppCheck.UPDATE_DUE
    }
  }

  fun level(app: AppCheck): CheckLevel = when (app) {
    AppCheck.READY -> CheckLevel.GOOD
    AppCheck.NOT_INSTALLED -> CheckLevel.BAD
    AppCheck.UPDATE_LATER, AppCheck.UPDATE_DUE, AppCheck.UPDATE_FAILED -> CheckLevel.WAIT
  }

  private val KIOSK_PROBLEMS = setOf(KioskState.SELF_RELEASED, KioskState.BLOCKED, KioskState.FAILED)
}
