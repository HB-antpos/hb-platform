package com.hbweb.deviceagent.lostmode

import android.app.KeyguardManager
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.os.PowerManager
import android.os.SystemClock
import android.os.UserManager
import android.util.Log
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.LostDevice
import com.hbweb.deviceagent.core.LostDirective
import com.hbweb.deviceagent.core.LostModeReconciler
import com.hbweb.deviceagent.core.LostModeStatus
import com.hbweb.deviceagent.core.LostReconcileResult
import com.hbweb.deviceagent.core.LostRuntime
import com.hbweb.deviceagent.core.LostRuntimeStore
import com.hbweb.deviceagent.kiosk.KioskController
import com.hbweb.deviceagent.net.AgentApi
import com.hbweb.deviceagent.policy.LockScreenReset

/**
 * 丢失模式在平板上的执行（方案见 docs/plans/2026-12-06-android-device-agent-lost-mode.md）。
 * 先后顺序、什么时候重做、解除失败怎么办都在 [LostModeReconciler] 里；这里只实现对系统的每一个动作，
 * 每一个都不往外抛异常——一步不成不能拖垮整轮同步，更不能让锁机的管家崩溃。
 * 高频定位在 [LostTracker]。只在同步线程调用（PolicySync 持锁串行）。
 */
internal class LostModeController(
  context: Context,
  private val store: AgentStore,
  private val lockReset: LockScreenReset,
  private val kiosk: KioskController,
) : LostDevice {
  private val context: Context = context.applicationContext
  private val manager = this.context.getSystemService(DevicePolicyManager::class.java)
  private val keyguard = this.context.getSystemService(KeyguardManager::class.java)
  private val admin = AdminReceiver.component(this.context)

  private val reconciler = LostModeReconciler(
    store = object : LostRuntimeStore {
      override fun load(): LostRuntime = store.lostRuntime
      override fun update(transform: (LostRuntime) -> LostRuntime): LostRuntime = store.updateLostRuntime(transform)
    },
    device = this,
    nowMs = System::currentTimeMillis,
  )

  /** 核对完再对一次丢失全屏页：刚进入的盖上来，改了文字的更新，解除的收起。 */
  fun reconcile(directive: LostDirective, fresh: Boolean): LostReconcileResult =
    reconciler.reconcile(directive, fresh).also { LostNotice.sync(context) }

  /** 总部的 `reset_lock_password` 刚把锁屏密码清掉：平板上已经没有 PIN 了，记录跟着改。 */
  fun onPasswordCleared() {
    store.updateLostRuntime { it.passwordCleared() }
  }

  /**
   * 套完基线之后再确保一次定位服务：第一次进入丢失模式时，定位权限和系统定位可能要等基线套完才有。
   * 启动是异步的，短等一下，让这一轮心跳就能报 RUNNING（或报出起不来的原因）。
   */
  fun ensureTracking() {
    LostTracker.ensure(context)
    LostTracker.awaitStarted(START_WAIT_MS)
  }

  /** 把没传完的点补传一批（解除之后剩下的、没解锁时定位服务不在跑的，都靠同步这一条）。 */
  fun uploadPending(api: AgentApi) = LostTracker.upload(context, api)

  fun status(): LostModeStatus {
    val runtime = store.lostRuntime
    val unlocked = context.getSystemService(UserManager::class.java).isUserUnlocked
    if (!runtime.active) return LostModeStatus(runtime, unlocked)
    val locations = LostLocationStore(context)
    val queue = locations.load()
    return LostModeStatus(
      runtime = runtime,
      userUnlocked = unlocked,
      keyguardInLockTask = kiosk.keyguardInLockTask(),
      service = LostTracker.state(context, runtime, unlocked),
      intervalSeconds = if (runtime.tracking) LostTracker.intervalSeconds(context, runtime) else null,
      queued = queue.points.size,
      oldestQueuedAtMs = queue.points.firstOrNull()?.capturedAtMs,
      lastFixAtMs = locations.lastFixAtMs(runtime.caseId),
    )
  }

  // ---------------------------------------------------------------- LostDevice

  override fun isDeviceSecure(): Boolean = keyguard.isDeviceSecure

  override fun setPin(pin: String): String? {
    val failure = attempt("设 PIN") { lockReset.setPassword(pin) }
    if (failure == null) {
      // 系统说设好了，锁屏状态可能要慢一点才跟上；等到了再往下走，后面「有密码才锁屏」才不会漏掉这一次。
      val deadline = SystemClock.elapsedRealtime() + SECURE_WAIT_MS
      while (!keyguard.isDeviceSecure && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(POLL_MS)
    }
    return failure
  }

  override fun clearPin(): String? = attempt("清 PIN") { lockReset.clearPassword() }

  /** LockScreenReset 自己接住了文档里写明的几种异常；厂商系统抛出别的也不能崩，按 ILLEGAL_STATE 报。日志里只有异常类名，不带内容。 */
  private inline fun attempt(what: String, block: () -> String?): String? = try {
    block()
  } catch (error: RuntimeException) {
    Log.w(TAG, "丢失模式：$what 出错 ${error.javaClass.simpleName}")
    "ILLEGAL_STATE"
  }

  override fun setLockScreenInfo(text: String?): Boolean = try {
    manager.setDeviceOwnerLockScreenInfo(admin, text)
    true
  } catch (error: RuntimeException) {
    Log.w(TAG, "丢失模式：设锁屏留言失败", error)
    false
  }

  override fun refreshLockTask() {
    // 系统异步套用锁定任务功能。刚加上「出锁屏」就 lockNow 的话，锁屏可能还是关着的，这一次就白锁了，所以真改了才歇一下。
    if (kiosk.refreshLockTaskFeatures()) SystemClock.sleep(LOCK_TASK_SETTLE_MS)
  }

  override fun syncTracking() = LostTracker.ensure(context)

  override fun lockNow(): Boolean = try {
    holdCpu()
    LostNotice.watch(context)
    manager.lockNow()
    true
  } catch (error: RuntimeException) {
    Log.w(TAG, "丢失模式：锁屏失败", error)
    false
  }

  /**
   * lockNow 会立刻熄屏。由唤醒通道触发的同步没有作业自带的唤醒锁，CPU 可能跟着睡下，「已锁」的心跳就发不出去了；
   * 拿一个到点自动放开的唤醒锁，撑到这一轮心跳发完。
   */
  private fun holdCpu() {
    try {
      heartbeatLock = context.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DeviceAgent:lost-lock")
        .apply { acquire(HEARTBEAT_WAKE_LOCK_MS) }
    } catch (error: RuntimeException) {
      Log.w(TAG, "丢失模式：拿唤醒锁失败", error)
    }
  }

  private companion object {
    const val TAG = "DeviceAgent"
    const val SECURE_WAIT_MS = 1_000L
    const val POLL_MS = 50L
    const val LOCK_TASK_SETTLE_MS = 500L
    const val START_WAIT_MS = 2_000L
    const val HEARTBEAT_WAKE_LOCK_MS = 60_000L

    /** 留住引用：没人引用的唤醒锁被回收时会提前放开。 */
    @Volatile
    var heartbeatLock: PowerManager.WakeLock? = null
  }
}
