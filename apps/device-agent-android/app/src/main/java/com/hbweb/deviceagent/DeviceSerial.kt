package com.hbweb.deviceagent

import android.annotation.SuppressLint
import android.os.Build

internal object DeviceSerial {
  /**
   * 硬件序列号，读不到为 null。lint 认为它需要系统特权权限，但设备所有者只要持有 READ_PHONE_STATE 就能读
   * （联想安卓 16 实测可读）。
   */
  @SuppressLint("MissingPermission", "HardwareIds")
  fun read(): String? = try {
    Build.getSerial().takeIf { it.isNotEmpty() && it != Build.UNKNOWN }
  } catch (error: SecurityException) {
    null
  }
}
