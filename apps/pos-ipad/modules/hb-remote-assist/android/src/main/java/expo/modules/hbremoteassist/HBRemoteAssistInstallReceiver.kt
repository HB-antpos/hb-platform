package expo.modules.hbremoteassist

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log

private const val TAG = "HBRemoteAssist"

/**
 * PackageInstaller 会话安装的结果回调。
 *
 * 中文注释：需要店员确认时（STATUS_PENDING_USER_ACTION）系统把确认框的 Intent 放在 EXTRA_INTENT 里交回来，
 * 由我们拉起；其余状态只记日志——装没装上，界面回到前台后会重新读已装版本来判断。
 * 本接收器不导出，只有我们提交会话时给的 PendingIntent 能投递到这里，所以拉起 EXTRA_INTENT 是安全的。
 */
class HBRemoteAssistInstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    when (status) {
      PackageInstaller.STATUS_PENDING_USER_ACTION -> {
        val confirm = confirmIntent(intent)
        if (confirm == null) {
          Log.w(TAG, "install session needs user action but carried no confirm intent")
          return
        }
        runCatching { context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
          .onFailure { Log.w(TAG, "failed to show install confirmation", it) }
      }
      PackageInstaller.STATUS_SUCCESS -> Log.i(TAG, "RustDesk install session succeeded")
      else -> Log.w(
        TAG,
        "RustDesk install session ended with status $status: " +
          intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty(),
      )
    }
  }

  private fun confirmIntent(intent: Intent): Intent? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(Intent.EXTRA_INTENT)
    }
}
