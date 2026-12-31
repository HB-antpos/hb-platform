package com.hbweb.deviceagent.provisioning

import android.app.Activity
import android.app.admin.DevicePolicyManager
import android.content.Intent
import android.os.Bundle
import com.hbweb.deviceagent.AdminReceiver

/**
 * 开机向导问「要哪种管理方式」时被调起：回答「整机受管」（设备所有者）。
 * 此时管家还不是设备所有者，什么都不能做，立刻返回。
 */
class ProvisioningModeActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val answer = Intent().putExtra(
      DevicePolicyManager.EXTRA_PROVISIONING_MODE,
      DevicePolicyManager.PROVISIONING_MODE_FULLY_MANAGED_DEVICE,
    )
    // 二维码附加参数（开通令牌、门店号）必须原样带回，后面的合规页才能再拿到。
    AdminReceiver.provisioningExtras(intent)?.let {
      answer.putExtra(DevicePolicyManager.EXTRA_PROVISIONING_ADMIN_EXTRAS_BUNDLE, it)
    }
    setResult(RESULT_OK, answer)
    finish()
  }
}
