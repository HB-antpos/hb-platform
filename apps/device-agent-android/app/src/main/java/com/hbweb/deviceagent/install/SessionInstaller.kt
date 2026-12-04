package com.hbweb.deviceagent.install

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.content.pm.PackageInstaller
import com.hbweb.deviceagent.core.InstallOutcome
import com.hbweb.deviceagent.core.SessionOutcome
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** 一次安装 / 卸载的结局与系统给的说明。 */
internal data class InstallResult(val outcome: InstallOutcome, val detail: String?)

private data class SessionCallback(val status: Int, val legacyStatus: Int, val message: String?)

/** 等待中的请求：回调广播按请求号把结果交回给等它的线程。 */
private object PendingCallbacks {
  private val waiting = ConcurrentHashMap<Int, LinkedBlockingQueue<SessionCallback>>()

  fun expect(requestId: Int): LinkedBlockingQueue<SessionCallback> =
    LinkedBlockingQueue<SessionCallback>().also { waiting[requestId] = it }

  fun deliver(requestId: Int, callback: SessionCallback) {
    waiting[requestId]?.offer(callback)
  }

  fun forget(requestId: Int) {
    waiting.remove(requestId)
  }
}

/** 安装 / 卸载结果回调。只接收本应用自己发出的 PendingIntent（清单里不导出）。 */
class InstallResultReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val requestId = intent.getIntExtra(EXTRA_REQUEST_ID, 0)
    PendingCallbacks.deliver(
      requestId,
      SessionCallback(
        status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE),
        legacyStatus = intent.getIntExtra(EXTRA_LEGACY_STATUS, 0),
        message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE),
      ),
    )
  }

  internal companion object {
    const val EXTRA_REQUEST_ID = "com.hbweb.deviceagent.extra.REQUEST_ID"
    /** PackageInstaller.EXTRA_LEGACY_STATUS（系统隐藏常量）。 */
    const val EXTRA_LEGACY_STATUS = "android.content.pm.extra.LEGACY_STATUS"
  }
}

/**
 * 设备所有者的静默安装与卸载。只在后台线程调用。
 *
 * 两条不能破的规矩（第 0 步真机实测得出）：
 * 1. 不声明安装来源（不调 setPackageSource）——声明了「本地文件」来源，即使是设备所有者装的
 *    也会被「受限制的设置」限制，RustDesk 的无障碍开关就打不开。
 * 2. 系统要求用户确认、或一直没有回调时，绝不调起确认界面，也不重试，只如实返回结局。
 *    没有回调的典型原因是 Play 保护机制的拦截框没人点。
 */
internal class SessionInstaller(private val context: Context) {
  private val installer = context.packageManager.packageInstaller

  fun install(apk: File, packageName: String, timeoutMs: Long): InstallResult {
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
    params.setAppPackageName(packageName)
    params.setSize(apk.length())

    val sessionId = try {
      installer.createSession(params)
    } catch (error: Exception) {
      return InstallResult(InstallOutcome.INSTALL_FAILED, "createSession: ${error.message}")
    }
    val callbacks = PendingCallbacks.expect(sessionId)
    try {
      try {
        installer.openSession(sessionId).use { session ->
          session.openWrite("base.apk", 0, apk.length()).use { output ->
            apk.inputStream().use { input -> input.copyTo(output, 1 shl 16) }
            session.fsync(output)
          }
          session.commit(callbackSender(sessionId))
        }
      } catch (error: Exception) {
        abandon(sessionId)
        return InstallResult(InstallOutcome.INSTALL_FAILED, "write/commit: ${error.message}")
      }

      val callback = callbacks.poll(timeoutMs, TimeUnit.MILLISECONDS)
      if (callback == null) {
        abandon(sessionId)
        return InstallResult(InstallOutcome.TIMED_OUT, "${timeoutMs / 1000} 秒内没有收到安装结果")
      }
      val outcome = SessionOutcome.classify(callback.status, callback.legacyStatus, callback.message)
      if (outcome == InstallOutcome.NEEDS_USER_ACTION) abandon(sessionId)
      return InstallResult(outcome, "status=${callback.status} ${callback.message.orEmpty()}".trim())
    } finally {
      PendingCallbacks.forget(sessionId)
    }
  }

  /**
   * 静默卸载。只用于「先卸再装」，调用方负责先确认规则允许。
   * lint 要求申报 REQUEST_DELETE_PACKAGES；设备所有者不需要它（联想安卓 16 实测可卸），
   * 为了让权限申报保持最小，故意不申报。
   */
  @SuppressLint("MissingPermission")
  fun uninstall(packageName: String, timeoutMs: Long): InstallResult {
    val requestId = nextUninstallId.decrementAndGet()
    val callbacks = PendingCallbacks.expect(requestId)
    try {
      try {
        installer.uninstall(packageName, callbackSender(requestId))
      } catch (error: Exception) {
        return InstallResult(InstallOutcome.UNINSTALL_FAILED, "uninstall: ${error.message}")
      }
      val callback = callbacks.poll(timeoutMs, TimeUnit.MILLISECONDS)
        ?: return InstallResult(InstallOutcome.UNINSTALL_FAILED, "${timeoutMs / 1000} 秒内没有收到卸载结果")
      return if (callback.status == PackageInstaller.STATUS_SUCCESS) {
        InstallResult(InstallOutcome.SUCCESS, null)
      } else {
        InstallResult(InstallOutcome.UNINSTALL_FAILED, "status=${callback.status} ${callback.message.orEmpty()}".trim())
      }
    } finally {
      PendingCallbacks.forget(requestId)
    }
  }

  private fun callbackSender(requestId: Int): IntentSender {
    val intent = Intent(context, InstallResultReceiver::class.java)
      .putExtra(InstallResultReceiver.EXTRA_REQUEST_ID, requestId)
    // 系统要往里填结果，所以必须是可变的；目标组件写死为本应用的接收器。
    return PendingIntent.getBroadcast(
      context,
      requestId,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
    ).intentSender
  }

  private fun abandon(sessionId: Int) {
    try {
      installer.abandonSession(sessionId)
    } catch (error: Exception) {
      // 会话已经结束或不归我们了：没有可清理的。
    }
  }

  private companion object {
    /** 卸载没有会话号，用负数当请求号，避免与安装会话号（正数）撞上。 */
    val nextUninstallId = AtomicInteger(0)
  }
}
