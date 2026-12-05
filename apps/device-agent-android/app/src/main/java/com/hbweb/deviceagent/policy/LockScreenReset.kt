package com.hbweb.deviceagent.policy

import android.app.KeyguardManager
import android.app.admin.DevicePolicyManager
import android.content.Context
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.LockResetStatus
import java.security.SecureRandom

/**
 * 远程重置锁屏密码（店员忘记密码时用）。
 *
 * 靠的是安卓给设备所有者的「重置令牌」：管家事先向系统登记一个随机令牌，之后凭它就能清空密码，
 * 不需要知道旧密码。令牌只存在本机、不上传——总部只能说「重置」，手里没有能重置的东西。
 *
 * 三星 SM-X820（安卓 16）实测：重启后还没解锁时就能凭令牌清空密码，清空后系统自动转为已解锁。
 */
internal class LockScreenReset(context: Context, private val store: AgentStore) {
  private val manager = context.getSystemService(DevicePolicyManager::class.java)
  private val keyguard = context.getSystemService(KeyguardManager::class.java)
  private val admin = AdminReceiver.component(context)

  /**
   * 确保登记过令牌。平板还没设密码时登记立即生效，所以开通要排在设密码之前；
   * 已经有密码的平板，登记后要等有人用旧密码解锁一次才生效。
   * 只在平板解锁后调用：未解锁时本机状态可能还没从旧位置搬过来，此时登记会把已生效的令牌顶掉。
   */
  fun ensureToken() {
    if (store.resetToken != null) {
      // 本机有令牌、系统却不认，而平板又没有密码：系统那边的登记丢了。没有密码时重新登记立即生效，补上。
      if (isActive() || keyguard.isDeviceSecure) return
    }
    val token = ByteArray(TOKEN_BYTES).also { SecureRandom().nextBytes(it) }
    val registered = try {
      manager.setResetPasswordToken(admin, token)
    } catch (error: SecurityException) {
      false
    } catch (error: IllegalStateException) {
      false
    }
    // 系统收下了才落盘：反过来的话，本机会留着一个系统不认的令牌。
    if (registered) store.resetToken = token
  }

  fun status(): LockResetStatus = LockResetStatus(tokenRegistered = store.resetToken != null, tokenActive = isActive())

  /** 清空锁屏密码。@return 失败原因；成功为 null。 */
  fun clearPassword(): String? {
    val token = store.resetToken ?: return "NO_TOKEN"
    if (!isActive()) return "TOKEN_NOT_ACTIVE"
    return try {
      // 空字符串 = 不设密码。
      if (manager.resetPasswordWithToken(admin, "", token, 0)) null else "REJECTED_BY_SYSTEM"
    } catch (error: SecurityException) {
      "SECURITY_EXCEPTION"
    } catch (error: IllegalStateException) {
      "ILLEGAL_STATE"
    } catch (error: IllegalArgumentException) {
      "ILLEGAL_ARGUMENT"
    }
  }

  private fun isActive(): Boolean = try {
    manager.isResetPasswordTokenActive(admin)
  } catch (error: SecurityException) {
    false
  } catch (error: IllegalStateException) {
    false
  }

  private companion object {
    const val TOKEN_BYTES = 32
  }
}
