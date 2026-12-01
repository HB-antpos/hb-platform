package expo.modules.hbremoteassist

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
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * 与公司版 RustDesk 的登记服务通信一次：绑定 → 发 Messenger 请求 → 收回复 → 解绑。
 *
 * RustDesk 端按调用方 uid 核对收银 App 的包名与签名；本端在调用前核对 RustDesk 的签名（见模块）。
 * 旧版 RustDesk（hb4 及以前）没有这个服务，绑定失败时报 PROVISIONING_UNAVAILABLE。
 */
internal object HBRemoteAssistProvisioningClient {
  suspend fun request(context: Context, what: Int, data: Bundle): Bundle =
    withTimeoutOrNull(PROVISIONING_TIMEOUT_MS) { exchange(context, what, data) }
      ?: throw RemoteAssistException("REMOTE_ASSIST_PROVISIONING_TIMEOUT", "公司版 RustDesk 没有响应。")

  private suspend fun exchange(context: Context, what: Int, data: Bundle): Bundle =
    suspendCancellableCoroutine { continuation ->
      var bound = false
      lateinit var connection: ServiceConnection
      fun unbind() {
        if (!bound) return
        bound = false
        runCatching { context.unbindService(connection) }
      }
      fun fail(message: String) {
        unbind()
        continuation.failIfActive(
          RemoteAssistException("REMOTE_ASSIST_PROVISIONING_UNAVAILABLE", message),
        )
      }
      val replyMessenger = Messenger(object : Handler(Looper.getMainLooper()) {
        override fun handleMessage(message: Message) {
          if (message.what != what) return
          val reply = Bundle(message.data)
          unbind()
          if (continuation.isActive) continuation.resume(reply)
        }
      })
      connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
          try {
            val message = Message.obtain(null, what)
            message.replyTo = replyMessenger
            message.data = data
            Messenger(service).send(message)
          } catch (_: RemoteException) {
            fail("公司版 RustDesk 登记服务已断开。")
          }
        }

        override fun onServiceDisconnected(name: ComponentName?) = fail("公司版 RustDesk 登记服务已断开。")

        override fun onNullBinding(name: ComponentName?) = fail("公司版 RustDesk 登记服务不可用。")

        override fun onBindingDied(name: ComponentName?) = fail("公司版 RustDesk 登记服务已断开。")
      }
      val intent = Intent().setClassName(MANAGED_CLIENT_PACKAGE, PROVISIONING_SERVICE_CLASS)
      // 按文档：bindService 返回 false 时也要 unbind，所以先记为已绑定。
      bound = true
      val accepted = try {
        context.bindService(intent, connection, Context.BIND_AUTO_CREATE)
      } catch (_: SecurityException) {
        false
      }
      if (!accepted) fail("已装的公司版 RustDesk 版本过旧，没有登记服务。")
      continuation.invokeOnCancellation { unbind() }
    }

  private fun CancellableContinuation<Bundle>.failIfActive(error: Throwable) {
    if (isActive) resumeWithException(error)
  }
}
