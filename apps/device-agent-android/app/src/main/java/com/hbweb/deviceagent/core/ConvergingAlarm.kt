package com.hbweb.deviceagent.core

/**
 * 不申请精确闹钟权限，也让闹钟落在目标时刻附近。
 *
 * 安卓对不精确的闹钟允许延后：最多延后「距现在时长的 75%」；距现在不到 10 秒的不延后。
 * 所以不直接把闹钟定在目标时刻（那样 15 分钟的维护最晚会拖到 26 分钟），而是定在
 * 「剩余时长 ÷ 1.75」处——它最晚恰好在目标时刻响。每响一次按新的剩余时长再排，
 * 剩余不到 10 秒时直接定在目标时刻。15 分钟约 6 步、4 小时约 9 步收敛。
 *
 * 用它而不用 JobScheduler：平板温控升到 2 级时系统不让后台任务跑（联想上实测温控状态还会卡住不降），
 * 闹钟不受这个限制。
 */
object ConvergingAlarm {
  /** 距现在不到这么久的闹钟，系统不延后。 */
  const val EXACT_BELOW_MS = 10_000L

  /** 系统允许延后的比例：最多延后「距现在时长」的这么多倍。 */
  private const val LATE_FACTOR = 0.75

  /**
   * 距目标时刻还有 [remainingMs] 时，下一个闹钟应该定在多久之后。
   * 返回 0 表示已经到点，不用再排。
   */
  fun nextDelayMs(remainingMs: Long): Long = when {
    remainingMs <= 0 -> 0
    remainingMs < EXACT_BELOW_MS -> remainingMs
    else -> (remainingMs / (1 + LATE_FACTOR)).toLong().coerceAtLeast(1)
  }

  /** [delayMs] 之后的闹钟最晚什么时候响（距现在）。只给测试和注释里的推算用。 */
  fun latestFireMs(delayMs: Long): Long =
    if (delayMs < EXACT_BELOW_MS) delayMs else delayMs + (delayMs * LATE_FACTOR).toLong()
}
