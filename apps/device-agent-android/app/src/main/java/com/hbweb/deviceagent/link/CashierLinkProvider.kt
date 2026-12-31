package com.hbweb.deviceagent.link

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Bundle
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.core.CashierLinkDecision
import com.hbweb.deviceagent.core.CashierLinkRules
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.install.PackageInspector

/**
 * 收银 App 报门店号与设备号的本机接口（只有 call 一个入口，不提供任何数据查询）。
 *
 * 收银 App 注册成功后调用一次（之后定期重报），管家把它记在本机、随心跳带给总部。
 * 这个接口什么都不返回给调用方（除了成功与否），也不触发安装、同步等任何管理动作。
 */
class CashierLinkProvider : ContentProvider() {
  override fun onCreate(): Boolean = true

  override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
    if (method != CashierLinkRules.METHOD) return null
    val context = context ?: return null
    // callingPackage 由系统核对过确实属于调用方的 UID；核不上会抛 SecurityException，按拒绝处理。
    val caller = try {
      callingPackage
    } catch (error: SecurityException) {
      null
    }
    val signer = if (caller == ManagedPackages.CASHIER) {
      PackageInspector(context).installed(ManagedPackages.CASHIER)?.signerSha256.orEmpty()
    } else {
      ""
    }
    val decision = CashierLinkRules.decide(
      callerPackage = caller,
      callerSigner = signer,
      storeCode = extras?.getString(CashierLinkRules.KEY_STORE_CODE),
      deviceCode = extras?.getString(CashierLinkRules.KEY_DEVICE_CODE),
      nowMs = System.currentTimeMillis(),
    )
    return when (decision) {
      is CashierLinkDecision.Accepted -> {
        AgentStore(context).cashierLink = decision.link
        Bundle().apply { putBoolean("ok", true) }
      }
      is CashierLinkDecision.Rejected -> Bundle().apply {
        putBoolean("ok", false)
        putString("error", decision.code)
      }
    }
  }

  // 不是数据源：下面这些一律不支持。
  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null

  override fun getType(uri: Uri): String? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = null

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}
