package com.hbweb.deviceagent.battery

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import com.hbweb.deviceagent.core.BatteryBuffer
import com.hbweb.deviceagent.core.BatteryPolicy
import com.hbweb.deviceagent.core.StateOfHealthCache

/**
 * 电池监控的本机状态：样本缓冲、下一个 seq、丢弃计数、采样间隔、采样闹钟、健康百分比的试读结果。
 *
 * 和 AgentStore 一样放在设备加密存储区（开机未解锁也能读写），但用单独的文件：
 * 样本缓冲最多几十 KB，不和凭据、策略挤在一个文件里每 5 分钟整体重写一次。
 * 写入一律 commit（同步落盘），一次写入的几项在同一个 commit 里，要么全写上要么全没写。
 *
 * 闹钟接收器与同步线程会同时读写，所有「读—改—写」都要包在 [locked] 里（进程内一把锁）。
 */
@SuppressLint("ApplySharedPref")
internal class BatteryStore(context: Context) {
  private val prefs: SharedPreferences = context.applicationContext
    .createDeviceProtectedStorageContext()
    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun <T> locked(block: () -> T): T = synchronized(LOCK, block)

  /** 读缓冲。样本数组读坏了按空缓冲处理；序号与丢弃计数各存一个键，不受影响。 */
  fun loadBuffer(): BatteryBuffer =
    BatteryBuffer.restore(prefs.getString(KEY_SAMPLES, null), prefs.getLong(KEY_NEXT_SEQ, 1), prefs.getLong(KEY_DROPPED, 0))

  fun saveBuffer(buffer: BatteryBuffer) {
    prefs.edit()
      .putString(KEY_SAMPLES, buffer.samplesJson())
      .putLong(KEY_NEXT_SEQ, buffer.nextSeq)
      .putLong(KEY_DROPPED, buffer.dropped)
      .commit()
  }

  /** 策略里的采样间隔（分钟）；还没拿到过策略时按默认 5。 */
  var sampleIntervalMinutes: Int
    get() = prefs.getInt(KEY_INTERVAL, BatteryPolicy.DEFAULT_INTERVAL_MINUTES)
    set(value) {
      prefs.edit().putInt(KEY_INTERVAL, value).commit()
    }

  /** 排着的采样闹钟在开机以来第几毫秒响；没排为 null。只用来判断「还排着没有」，不代表系统一定会准点叫。 */
  var alarmDueAtElapsedMs: Long?
    get() = prefs.getLong(KEY_ALARM_DUE, -1).takeIf { it > 0 }
    set(value) {
      val editor = prefs.edit()
      if (value == null) editor.remove(KEY_ALARM_DUE) else editor.putLong(KEY_ALARM_DUE, value)
      editor.commit()
    }

  /** 健康百分比最近一次试读的结果；没试过或读不懂为 null。 */
  var stateOfHealth: StateOfHealthCache?
    get() = StateOfHealthCache.fromJson(prefs.getString(KEY_STATE_OF_HEALTH, null))
    set(value) {
      val editor = prefs.edit()
      if (value == null) editor.remove(KEY_STATE_OF_HEALTH) else editor.putString(KEY_STATE_OF_HEALTH, value.toJson())
      editor.commit()
    }

  private companion object {
    const val PREFS_NAME = "battery"
    val LOCK = Any()

    const val KEY_SAMPLES = "samples"
    const val KEY_NEXT_SEQ = "nextSeq"
    const val KEY_DROPPED = "dropped"
    const val KEY_INTERVAL = "sampleIntervalMinutes"
    const val KEY_ALARM_DUE = "alarmDueAtElapsedMs"
    const val KEY_STATE_OF_HEALTH = "stateOfHealth"
  }
}
