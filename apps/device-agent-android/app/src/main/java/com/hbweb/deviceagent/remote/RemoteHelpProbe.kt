package com.hbweb.deviceagent.remote

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.RemoteException
import android.view.accessibility.AccessibilityManager
import com.hbweb.deviceagent.BuildConfig
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.RemoteClientStatus
import com.hbweb.deviceagent.core.RemoteHelp
import com.hbweb.deviceagent.core.RemoteHelpFacts
import com.hbweb.deviceagent.core.SignerRule
import com.hbweb.deviceagent.install.PackageInspector

/**
 * 问公司版 RustDesk 的登记服务（hb9 起肯回答管家）：远程号、各项开关好了没有；以及请它启动屏幕共享。
 *
 * - 每次绑定 → 发一条 Messenger 请求 → 收回复 → 解绑，与收银 App 的做法一样（见 hb-remote-assist 模块）；
 * - 调用前核对 RustDesk 的签名在受管名单里，免得把同名的别的包当成公司版；
 * - 旧版（hb8 及以前）会回 CALLER_REJECTED，读不到就按「要更新」显示，不影响别的功能。
 *
 * 只在主线程调用，回调也在主线程。最近一次结果留在 [last]，页面重建、桌面页刷新时先拿它画，免得闪一下。
 */
internal object RemoteHelpProbe {
  private const val SERVICE_CLASS = "com.carriez.flutter_hbb.HbProvisioningService"
  /** RustDesk 自己的一键设置页：受管平板上直接跳到它的悬浮窗开关（电池优化 hb8 起免掉）。 */
  const val SETUP_ACTIVITY_CLASS = "com.carriez.flutter_hbb.HbSetupActivity"
  private const val MSG_STATUS = 1
  private const val MSG_START_SERVICE = 3
  private const val TIMEOUT_MS = 5_000L

  @Volatile
  var last: RemoteHelpFacts? = null
    private set

  /**
   * 只有调试包认：模拟器上没有公司版 RustDesk，用它看各种状态下的页面。
   * adb shell am start -n com.hbweb.deviceagent/.StatusActivity --es remoteHelpDemo steps|ready|wait|old|off
   */
  @Volatile
  private var demo: RemoteHelpFacts? = null

  fun setDemo(kind: String) {
    if (!BuildConfig.ALLOW_SERVER_OVERRIDE) return
    val base = RemoteClientStatus(
      configReady = true,
      id = "318604527",
      screenCaptureReady = true,
      inputEnabled = true,
      canStartOnBoot = true,
      permanentPasswordSet = true,
    )
    demo = when (kind) {
      "steps" -> RemoteHelpFacts(true, false, base.copy(screenCaptureReady = false, inputEnabled = false), null)
      "ready" -> RemoteHelpFacts(true, true, base, null)
      "wait" -> RemoteHelpFacts(true, true, base.copy(permanentPasswordSet = false), null)
      "old" -> RemoteHelpFacts(true, false, null, "CALLER_REJECTED")
      else -> null
    }
    last = demo
  }

  /** 读一遍全部事实。没装就不去绑定。 */
  fun read(context: Context, done: (RemoteHelpFacts) -> Unit) {
    demo?.let {
      finish(it, done)
      return
    }
    val app = context.applicationContext
    if (!isInstalled(app)) {
      finish(RemoteHelpFacts(installed = false, accessibilityOn = null, status = null, statusError = null), done)
      return
    }
    val accessibility = accessibilityOn(app)
    request(app, MSG_STATUS) { reply, error ->
      val status = reply?.let(::parse)
      finish(RemoteHelpFacts(true, accessibility, status, if (status == null) error ?: "BAD_REPLY" else null), done)
    }
  }

  /** 请 RustDesk 启动远程服务并弹录屏授权框（店员本人点「开始」）。回调给错误代号，成功为 null。 */
  fun startService(context: Context, done: (String?) -> Unit) {
    if (demo != null) {
      done(null)
      return
    }
    request(context.applicationContext, MSG_START_SERVICE) { _, error -> done(error) }
  }

  private fun finish(facts: RemoteHelpFacts, done: (RemoteHelpFacts) -> Unit) {
    last = facts
    done(facts)
  }

  private fun parse(reply: Bundle): RemoteClientStatus? {
    if (reply.getInt("protocol", 0) < RemoteHelp.MIN_PROTOCOL) return null
    return RemoteClientStatus(
      configReady = reply.getBoolean("configReady", false),
      id = reply.getString("id")?.trim()?.takeIf { it.isNotEmpty() },
      screenCaptureReady = reply.getBoolean("screenCaptureReady", false),
      inputEnabled = reply.getBoolean("inputEnabled", false),
      canStartOnBoot = reply.getBoolean("canStartOnBoot", false),
      permanentPasswordSet = reply.getBoolean("permanentPasswordSet", false),
    )
  }

  /**
   * 发一条请求。[done] 只调一次：成功给回复（ok=true 的 Bundle），失败给错误代号
   * （RustDesk 回的 error、UNTRUSTED / UNAVAILABLE / DISCONNECTED / TIMEOUT）。
   */
  private fun request(context: Context, what: Int, done: (Bundle?, String?) -> Unit) {
    if (!trusted(context)) {
      done(null, "UNTRUSTED")
      return
    }
    val main = Handler(Looper.getMainLooper())
    var finished = false
    var bound = false
    lateinit var connection: ServiceConnection
    lateinit var timeout: Runnable
    fun complete(reply: Bundle?, error: String?) {
      if (finished) return
      finished = true
      main.removeCallbacks(timeout)
      if (bound) {
        bound = false
        runCatching { context.unbindService(connection) }
      }
      done(reply, error)
    }
    timeout = Runnable { complete(null, "TIMEOUT") }
    val replies = Messenger(object : Handler(Looper.getMainLooper()) {
      override fun handleMessage(message: Message) {
        if (message.what != what) return
        val reply = Bundle(message.data)
        if (reply.getBoolean("ok", false)) complete(reply, null) else complete(null, reply.getString("error") ?: "FAILED")
      }
    })
    connection = object : ServiceConnection {
      override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
        try {
          Messenger(service).send(Message.obtain(null, what).apply { replyTo = replies })
        } catch (error: RemoteException) {
          complete(null, "DISCONNECTED")
        }
      }

      override fun onServiceDisconnected(name: ComponentName?) = complete(null, "DISCONNECTED")

      override fun onNullBinding(name: ComponentName?) = complete(null, "UNAVAILABLE")

      override fun onBindingDied(name: ComponentName?) = complete(null, "DISCONNECTED")
    }
    // 按文档：bindService 返回 false 时也要 unbind，所以先记为已绑定。
    bound = true
    val accepted = try {
      context.bindService(Intent().setClassName(ManagedPackages.RUSTDESK, SERVICE_CLASS), connection, Context.BIND_AUTO_CREATE)
    } catch (error: SecurityException) {
      false
    }
    if (!accepted) {
      // 旧版（hb4 及以前）没有登记服务。
      complete(null, "UNAVAILABLE")
      return
    }
    main.postDelayed(timeout, TIMEOUT_MS)
  }

  private fun isInstalled(context: Context): Boolean = PackageInspector(context).installed(ManagedPackages.RUSTDESK) != null

  /** 装着的 RustDesk 签名在受管名单里（与管家装它时核对的是同一张表）。 */
  private fun trusted(context: Context): Boolean {
    val signer = PackageInspector(context).installed(ManagedPackages.RUSTDESK)?.signerSha256 ?: return false
    val rule = ManagedPackages.find(ManagedPackages.RUSTDESK)?.signer as? SignerRule.Pinned ?: return false
    return signer in rule.sha256
  }

  fun accessibilityOn(context: Context): Boolean {
    val accessibility = context.getSystemService(AccessibilityManager::class.java)
    return accessibility.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
      .any { it.resolveInfo?.serviceInfo?.packageName == ManagedPackages.RUSTDESK }
  }
}
