package com.hbweb.deviceagent.kiosk

import java.time.Instant
import java.time.ZoneId

/** 锁机桌面页上不碰安卓界面的计算，单独放出来写单元测试。 */
object KioskHomeMath {
  /** 一排最多并排几块入口。 */
  const val MAX_VISIBLE_TILES = 4

  /** 自动进收银还剩几秒。向上取整：剩 0.2 秒也显示 1 秒，到点才显示 0。 */
  fun secondsLeft(nowMs: Long, dueAtMs: Long): Int =
    if (dueAtMs <= nowMs) 0 else ((dueAtMs - nowMs + 999) / 1000).toInt()

  /** 倒计时细条走了多少（千分比）：开始时 0，到点 1000。 */
  fun elapsedPermille(nowMs: Long, startMs: Long, dueAtMs: Long): Int {
    val total = dueAtMs - startMs
    if (total <= 0) return 1000
    return ((nowMs - startMs).coerceIn(0, total) * 1000 / total).toInt()
  }

  /**
   * 每块入口多宽。不超过 4 块时均分整排宽度；
   * 超过 4 块（维护模式临时多放了几个 App）时只排下 3 块半，露出半块提示店员能横着滑，
   * 块不会越挤越窄、把字挤坏。
   */
  fun tileWidth(viewportPx: Int, count: Int, gapPx: Int): Int {
    if (count <= 0 || viewportPx <= 0) return 0
    val width = if (count <= MAX_VISIBLE_TILES) {
      (viewportPx - gapPx * (count - 1)).toFloat() / count
    } else {
      (viewportPx - gapPx * (MAX_VISIBLE_TILES - 1)).toFloat() / (MAX_VISIBLE_TILES - 0.5f)
    }
    return width.toInt().coerceAtLeast(0)
  }

  /** 「上次同步」的时间格式：今天的只写时分，更早的带上月日。 */
  fun syncTimePattern(lastSyncMs: Long, nowMs: Long, zone: ZoneId): String {
    val last = Instant.ofEpochMilli(lastSyncMs).atZone(zone).toLocalDate()
    val today = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    return if (last == today) "HH:mm" else "MM-dd HH:mm"
  }
}
