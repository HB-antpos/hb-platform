package com.hbweb.deviceagent.sync

import java.util.concurrent.locks.ReentrantLock

/**
 * 同步的门：同一时刻只跑一轮，后到的不排队。
 *
 * 后到的进不来时会留个记号（[someoneWaiting]），正在跑的那一轮据此不再等新定位、早点收尾。没有这个记号，
 * 一次定时同步在室内等 GPS 就能把总部的响铃、停止响铃挡上半分钟（12-07 真机实测晚了 24 秒）。
 */
internal class SyncGate {
  private val lock = ReentrantLock()

  /** 正在跑的这一轮开始之后，有别的同步来过、没进来。 */
  @Volatile
  var someoneWaiting = false
    private set

  /** 门空着就跑 [round] 并返回它的结果；别的一轮正在跑时不等，留下记号、返回 null。 */
  fun <T : Any> enter(round: () -> T): T? {
    if (!lock.tryLock()) {
      someoneWaiting = true
      return null
    }
    try {
      // 在开始时清、不在结束时清：上一轮收尾那一刻才留下的记号，不能让这一轮也不等定位。
      someoneWaiting = false
      return round()
    } finally {
      lock.unlock()
    }
  }
}
