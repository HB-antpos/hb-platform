package com.hbweb.deviceagent.finddevice

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.CancellationSignal
import com.hbweb.deviceagent.core.BatterySnapshot
import com.hbweb.deviceagent.core.LocationError
import com.hbweb.deviceagent.core.LocationFix
import com.hbweb.deviceagent.core.LocationPlanning
import com.hbweb.deviceagent.core.LocationReport
import com.hbweb.deviceagent.core.WifiSnapshot
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicReference

/**
 * 取一次位置，连同当前 Wi-Fi 与电量，拼成心跳里的 `location` 一节（丢失模式的高频定位也用它，结果进自己的队列）。
 *
 * 只用系统自带的 LocationManager（管家不引入谷歌 Play 服务库）：依次 getCurrentLocation（fused → network → gps，
 * 总共最多等 30 秒），都拿不到时退回各提供者缓存的旧位置并标 stale。不扫描周边 Wi-Fi，只读当前连着的那个。
 * 只在后台线程调用（会阻塞最多 30 秒）。同步线程与丢失模式的定位线程可能同时调：各等各的结果，互不影响，
 * 共用的只有「上一次尝试」（丢失模式刚取到的位置，周期上报直接复用）。
 */
internal class LocationCollector(context: Context) {
  private val context: Context = context.applicationContext
  private val locationManager = this.context.getSystemService(LocationManager::class.java)

  /**
   * @param reason `periodic`、`locate` 或 `lost`。只有 `periodic` 在 2 分钟内取过时复用，其余一律重新取（见 [LocationPlanning.mayReuse]）。
   * @param cancelled 变成 true 就不再等（半秒内放开，也不试后面的提供者），退回系统缓存的旧位置。
   * @param waitForFix 为 false 时不等新定位，只用刚取过的或系统缓存的旧位置：这一轮的心跳、或者接着去听下一条指令，
   *   比一个新位置要紧。
   */
  fun capture(reason: String, cancelled: () -> Boolean, waitForFix: Boolean = true): LocationReport {
    val wifi = readWifi()
    val battery = readBattery()
    fun report(fix: LocationFix?, stale: Boolean, error: LocationError?) = LocationReport(reason, fix, stale, error, wifi, battery)

    if (!hasPermission()) return report(null, false, LocationError.PERMISSION_DENIED)
    if (!isLocationEnabled()) return report(null, false, LocationError.LOCATION_OFF)

    val now = System.currentTimeMillis()
    val previous = lastAttempt
    if (LocationPlanning.mayReuse(previous?.atMs, now, reason)) {
      previous?.fix?.let { return report(it, false, null) }
      // 2 分钟内刚试过、没取到：不再等 30 秒，只看系统缓存的旧位置。
      return fallback(::report)
    }
    if (!waitForFix) return fallback(::report)

    val fix = freshFix(cancelled)
    lastAttempt = Attempt(now, fix)
    return if (fix != null) report(fix, false, null) else fallback(::report)
  }

  /** 新位置拿不到时：各提供者缓存的旧位置里取最新的，标 stale；一个都没有就是 NO_FIX。 */
  private fun fallback(report: (LocationFix?, Boolean, LocationError?) -> LocationReport): LocationReport {
    val now = System.currentTimeMillis()
    val cached = LocationPlanning.PROVIDER_ORDER.mapNotNull { provider -> lastKnown(provider)?.let { toFix(it, now) } }
    val newest = LocationPlanning.newest(cached) ?: return report(null, false, LocationError.NO_FIX)
    return report(newest, true, null)
  }

  /** 按顺序试各提供者，剩下的时间平分给还没试的（见 [LocationPlanning.sliceMs]）。 */
  private fun freshFix(cancelled: () -> Boolean): LocationFix? {
    val enabled = try {
      locationManager.getProviders(true)
    } catch (error: RuntimeException) {
      emptyList()
    }
    val providers = LocationPlanning.providersToTry(enabled)
    val deadline = System.currentTimeMillis() + LocationPlanning.CAPTURE_BUDGET_MS
    for ((index, provider) in providers.withIndex()) {
      if (cancelled()) return null
      val slice = LocationPlanning.sliceMs(deadline - System.currentTimeMillis(), providers.size - index)
      if (slice <= 0) return null
      val location = currentLocation(provider, slice, cancelled) ?: continue
      toFix(location, System.currentTimeMillis())?.let { return it }
    }
    return null
  }

  /** 单个提供者取一次当前位置，最多等 [timeoutMs]；超时或被叫停就取消请求。 */
  @SuppressLint("MissingPermission") // 调用前已在 capture() 里核过定位权限。
  private fun currentLocation(provider: String, timeoutMs: Long, cancelled: () -> Boolean): Location? {
    val result = AtomicReference<Location?>()
    val done = CountDownLatch(1)
    val signal = CancellationSignal()
    try {
      locationManager.getCurrentLocation(provider, signal, DIRECT) { location ->
        result.set(location)
        done.countDown()
      }
    } catch (error: RuntimeException) {
      // 提供者不存在（IllegalArgumentException）、权限刚被收回（SecurityException）：当这一个拿不到。
      return null
    }
    try {
      if (!LocationPlanning.awaitFix(done, timeoutMs, cancelled)) signal.cancel()
    } catch (error: InterruptedException) {
      signal.cancel()
      Thread.currentThread().interrupt()
    }
    return result.get()
  }

  @SuppressLint("MissingPermission") // 调用前已在 capture() 里核过定位权限。
  private fun lastKnown(provider: String): Location? = try {
    locationManager.getLastKnownLocation(provider)
  } catch (error: RuntimeException) {
    null
  }

  private fun toFix(location: Location, now: Long): LocationFix? = LocationFix.of(
    latitude = location.latitude,
    longitude = location.longitude,
    accuracyMeters = if (location.hasAccuracy()) location.accuracy.toDouble() else null,
    provider = location.provider,
    capturedAtMs = location.time,
    fallbackAtMs = now,
  )

  /** 系统定位开着。 */
  fun isLocationEnabled(): Boolean = locationManager.isLocationEnabled

  /**
   * 前台定位（精确或大概）加后台定位都要有：管家取位置时总在后台（定时任务、唤醒通道），
   * 只有前台定位的话系统不给位置。三项都由设备所有者自己授（见 BaselineApplier）。
   */
  fun hasPermission(): Boolean {
    fun granted(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
    val foreground = granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)
    return foreground && granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
  }

  /**
   * 当前连着的 Wi-Fi。安卓 12 起没有不过时的同步读法（新接口要注册网络回调才给名称），这里用老接口；
   * 名称和 BSSID 要有定位权限且定位开着才读得到，读不到时安卓给占位值，由 [WifiSnapshot.normalize] 规整成 null。
   */
  @Suppress("DEPRECATION")
  private fun readWifi(): WifiSnapshot? = try {
    val info = context.getSystemService(WifiManager::class.java)?.connectionInfo
    // networkId 为 -1：没连任何 Wi-Fi。
    if (info == null || info.networkId == -1) null else WifiSnapshot.normalize(info.ssid, info.bssid)
  } catch (error: RuntimeException) {
    null
  }

  private fun readBattery(): BatterySnapshot? = try {
    val battery = context.getSystemService(BatteryManager::class.java)
    BatterySnapshot.of(battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY), battery.isCharging)
  } catch (error: RuntimeException) {
    null
  }

  /** 上一次「试着取新位置」的时刻与结果（没取到时 [fix] 为 null）。只放在内存里：进程重来就重新取。 */
  private data class Attempt(val atMs: Long, val fix: LocationFix?)

  private companion object {
    @Volatile
    var lastAttempt: Attempt? = null

    /** 回调直接在系统投递的线程上跑：只是把结果放下、放开等待，不做别的。 */
    val DIRECT = Executor { it.run() }
  }
}
