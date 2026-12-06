package com.hbweb.deviceagent.battery

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.HardwarePropertiesManager
import android.os.PowerManager
import android.util.Log
import com.hbweb.deviceagent.core.BatteryNormalize
import com.hbweb.deviceagent.core.BatteryProbe
import com.hbweb.deviceagent.core.BatteryReading
import com.hbweb.deviceagent.core.BatteryUnavailable
import com.hbweb.deviceagent.core.StateOfHealthCache

/**
 * 读一次电池状态。不常驻监听：系统几秒就发一次电池广播，管家只在采样时读一下粘性广播的最新内容。
 *
 * 来源：
 * - 粘性广播 ACTION_BATTERY_CHANGED（registerReceiver 传 null，不注册接收器、不需要权限）：
 *   电量、充电状态、插电类型、健康、温度、电压、电池技术、在位；安卓 14 起循环次数、充电状态，安卓 16 起容量等级。
 * - BatteryManager.getIntProperty：充电计数、瞬时电流；健康百分比用数值 10 试读（每 24 小时最多一次，见 [stateOfHealth]）。
 * - PowerManager.getCurrentThermalStatus：系统温控级别。
 * - HardwarePropertiesManager：机身表面温度（只有设备所有者能调，管家正好是）。
 *
 * 每一项单独 try/catch：一项出错不影响其它项（能力类字段报 ERROR，普通字段为 null）。未解锁时也能读。
 */
internal class BatteryReader(context: Context, private val store: BatteryStore) {
  private val context: Context = context.applicationContext

  /** 读一次。只在后台线程调用；调用方已持有 [BatteryStore.locked]（健康百分比的缓存要读写）。 */
  fun read(nowMs: Long = System.currentTimeMillis()): BatteryReading {
    val sticky = stickyBattery()
    val sdk = Build.VERSION.SDK_INT
    val manager = attempt { context.getSystemService(BatteryManager::class.java) }
    return BatteryReading(
      atMs = nowMs,
      level = sticky?.let { BatteryNormalize.level(it.int(BatteryManager.EXTRA_LEVEL), it.int(BatteryManager.EXTRA_SCALE)) },
      status = sticky?.int(BatteryManager.EXTRA_STATUS),
      plugged = sticky?.int(BatteryManager.EXTRA_PLUGGED),
      health = sticky?.int(BatteryManager.EXTRA_HEALTH),
      temperatureDeciC = sticky?.int(BatteryManager.EXTRA_TEMPERATURE),
      voltageMv = sticky?.int(BatteryManager.EXTRA_VOLTAGE),
      technology = sticky?.let { attempt { it.getStringExtra(BatteryManager.EXTRA_TECHNOLOGY)?.trim()?.ifEmpty { null } } },
      present = sticky?.let { attempt { if (it.hasExtra(BatteryManager.EXTRA_PRESENT)) it.getBooleanExtra(BatteryManager.EXTRA_PRESENT, false) else null } },
      // 系统版本不够时不去读这几个键，规整时直接报 UNSUPPORTED_SDK（版本门槛与 BatteryNormalize 一致）。
      cycleCount = probe {
        val raw = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) sticky?.int(BatteryManager.EXTRA_CYCLE_COUNT) else null
        BatteryNormalize.cycleCount(sdk, raw)
      },
      chargingState = probe {
        val raw = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) sticky?.int(BatteryManager.EXTRA_CHARGING_STATUS) else null
        BatteryNormalize.chargingState(sdk, raw)
      },
      capacityLevel = probe {
        val raw = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) sticky?.int(BatteryManager.EXTRA_CAPACITY_LEVEL) else null
        BatteryNormalize.capacityLevel(sdk, raw)
      },
      chargeCounterUah = probe {
        manager?.let { BatteryNormalize.chargeCounter(it.getIntProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)) }
          ?: BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
      },
      currentNowUa = probe {
        manager?.let { BatteryNormalize.currentNow(it.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW)) }
          ?: BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
      },
      thermalStatus = attempt { context.getSystemService(PowerManager::class.java)?.currentThermalStatus },
      skinTemperatureC = probe {
        val hardware = context.getSystemService(HardwarePropertiesManager::class.java)
        BatteryNormalize.skinTemperature(
          hardware?.getDeviceTemperatures(
            HardwarePropertiesManager.DEVICE_TEMPERATURE_SKIN,
            HardwarePropertiesManager.TEMPERATURE_CURRENT,
          ),
        )
      },
      stateOfHealthPercent = stateOfHealth(manager, nowMs),
    )
  }

  /** 只看插没插电（排闹钟用）。读不到为 null。 */
  fun pluggedIn(): Boolean? = stickyBattery()?.int(BatteryManager.EXTRA_PLUGGED)?.let { it != 0 }

  /**
   * 健康百分比：数值 10 就是 SDK 里还没公开的 BATTERY_PROPERTY_STATE_OF_HEALTH（安卓 14–16 上是系统接口，
   * 要 BATTERY_STATS 权限，第三方 App 多半拿到 SecurityException）。每 24 小时最多试一次，结果（值或原因）缓存在本机；
   * 哪天系统放开了，不用改管家。
   */
  private fun stateOfHealth(manager: BatteryManager?, nowMs: Long): BatteryProbe<Int> {
    val cached = store.stateOfHealth
    if (cached != null && !cached.isDue(nowMs)) return cached.result
    val result: BatteryProbe<Int> = when {
      manager == null -> BatteryProbe.Unavailable(BatteryUnavailable.NOT_REPORTED)
      else -> probe { BatteryNormalize.stateOfHealth(manager.getIntProperty(PROPERTY_STATE_OF_HEALTH)) }
    }
    store.stateOfHealth = StateOfHealthCache(nowMs, result)
    return result
  }

  /** 粘性广播的最新内容。传 null 接收器只是取一次，不注册、不常驻。读不到为 null。 */
  private fun stickyBattery(): Intent? = attempt {
    context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
  }

  /** 广播里的整数；没有这个键为 null（不用 getIntExtra 的默认值冒充读数）。 */
  private fun Intent.int(key: String): Int? = attempt {
    if (hasExtra(key)) getIntExtra(key, Int.MIN_VALUE).takeIf { it != Int.MIN_VALUE } else null
  }

  /** 普通字段：出错为 null。 */
  private inline fun <T> attempt(read: () -> T?): T? = try {
    read()
  } catch (error: RuntimeException) {
    Log.w(TAG, "读电池状态出错", error)
    null
  }

  /** 能力类字段：没权限报 PERMISSION_DENIED，其它异常报 ERROR。 */
  private inline fun <T : Any> probe(read: () -> BatteryProbe<T>): BatteryProbe<T> = try {
    read()
  } catch (error: SecurityException) {
    BatteryProbe.Unavailable(BatteryUnavailable.PERMISSION_DENIED)
  } catch (error: RuntimeException) {
    Log.w(TAG, "读电池状态出错", error)
    BatteryProbe.Unavailable(BatteryUnavailable.ERROR)
  }

  private companion object {
    const val TAG = "DeviceAgent"
    /** BATTERY_PROPERTY_STATE_OF_HEALTH：SDK 36 的 android.jar 里还没有这个常量，按 AOSP 源码的值写死。 */
    const val PROPERTY_STATE_OF_HEALTH = 10
  }
}
