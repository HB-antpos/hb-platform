package com.hbweb.deviceagent.lostmode

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import com.hbweb.deviceagent.core.LocationReport
import com.hbweb.deviceagent.core.LostLocationQueue
import com.hbweb.deviceagent.core.LostQueueStore

/**
 * 丢失模式高频定位的本机队列，写法照 BatteryStore：放设备加密存储区（重启后没解锁时同步也能补传），
 * 用单独的文件（积满 2000 条有几百 KB，不和凭据、策略挤在一起每 2 分钟整体重写），写入一律 commit。
 * 点与下一个 seq 各存一个键：点读坏了只丢点，seq 不倒退。
 */
@SuppressLint("ApplySharedPref")
internal class LostLocationStore(context: Context) : LostQueueStore {
  private val prefs: SharedPreferences = context.applicationContext
    .createDeviceProtectedStorageContext()
    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  override fun load(): LostLocationQueue =
    LostLocationQueue.restore(prefs.getString(KEY_POINTS, null), prefs.getLong(KEY_NEXT_SEQ, 1))

  override fun update(transform: (LostLocationQueue) -> LostLocationQueue): LostLocationQueue = synchronized(LOCK) {
    val current = load()
    val next = transform(current)
    if (next != current) editorFor(next).commit()
    next
  }

  /** 记一个点；取到了新位置（不是系统缓存的旧位置）的话，同一次写入里记下本案最近一次取到的时刻。 */
  fun record(caseId: Long, report: LocationReport, attemptAtMs: Long) {
    synchronized(LOCK) {
      val editor = editorFor(load().appended(caseId, report, attemptAtMs))
      if (report.fix != null && !report.stale) editor.putLong(KEY_LAST_FIX_CASE, caseId).putLong(KEY_LAST_FIX_AT, attemptAtMs)
      editor.commit()
    }
  }

  /** [caseId] 这个案件最近一次取到新位置的时刻；还没取到过为 null。 */
  fun lastFixAtMs(caseId: Long?): Long? =
    if (caseId == null || prefs.getLong(KEY_LAST_FIX_CASE, 0) != caseId) null else prefs.getLong(KEY_LAST_FIX_AT, 0).takeIf { it > 0 }

  private fun editorFor(queue: LostLocationQueue): SharedPreferences.Editor =
    prefs.edit().putString(KEY_POINTS, queue.pointsJson()).putLong(KEY_NEXT_SEQ, queue.nextSeq)

  private companion object {
    const val PREFS_NAME = "lost_locations"
    val LOCK = Any()

    const val KEY_POINTS = "points"
    const val KEY_NEXT_SEQ = "nextSeq"
    const val KEY_LAST_FIX_CASE = "lastFixCaseId"
    const val KEY_LAST_FIX_AT = "lastFixAtMs"
  }
}
