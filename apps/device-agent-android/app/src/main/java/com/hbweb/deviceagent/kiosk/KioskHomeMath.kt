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

  /**
   * 「上次同步」的时间骨架（交给 DateFormat.getBestDateTimePattern 按语言排版）：
   * 今天的只写时分，更早的带上月日；跟系统的 12/24 小时制走，和上面的大时钟一致。
   * 月份用缩写（MMM）而不是数字：澳洲英文是「日/月」顺序，写成 12-05 店员会读成 5 月 12 日。
   */
  fun syncTimeSkeleton(lastSyncMs: Long, nowMs: Long, zone: ZoneId, use24Hour: Boolean): String {
    val last = Instant.ofEpochMilli(lastSyncMs).atZone(zone).toLocalDate()
    val today = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    val time = if (use24Hour) "Hm" else "hm"
    return if (last == today) time else "MMMd$time"
  }
}
