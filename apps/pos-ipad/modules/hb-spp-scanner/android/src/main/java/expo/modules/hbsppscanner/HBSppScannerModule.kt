package expo.modules.hbsppscanner

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.concurrent.thread

internal const val SPP_DATA_EVENT = "onSppData"
internal const val SPP_DISCONNECTED_EVENT = "onSppDisconnected"

/** logcat 标签。只记连接与断开，不记任何扫码内容。 */
private const val LOG_TAG = "HBSppScanner"

private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")

private class SppScannerException(
  code: String,
  message: String,
  cause: Throwable? = null,
) : CodedException(code, message, cause)

/**
 * 安卓平板：串口（SPP）模式的经典蓝牙扫码枪。
 *
 * 只做四件事：列出系统里已配对的经典设备、主动连接、把收到的字节原样交给 JS、断开。
 * 配对在系统蓝牙设置里完成；拼帧、重连和投递页面都在 JS 侧。同一时刻只维持一条连接。
 * 连接用代次区分：断开或换设备后，旧连接的任何回调都不再上报。
 */
@SuppressLint("MissingPermission")
class HBSppScannerModule : Module() {
  private val connectExecutor = Executors.newSingleThreadExecutor()
  private val lock = Any()

  /** 以下两项只在 lock 内读写。socket 在连接中与已连接时都有值，便于随时打断。 */
  private var socket: BluetoothSocket? = null
  private var generation = 0

  override fun definition() = ModuleDefinition {
    Name("HBSppScanner")

    Events(SPP_DATA_EVENT, SPP_DISCONNECTED_EVENT)

    AsyncFunction("listPairedDevices") { promise: Promise ->
      val adapter = readyAdapter(promise) ?: return@AsyncFunction
      try {
        promise.resolve(
          adapter.bondedDevices.orEmpty()
            .filter { it.type != BluetoothDevice.DEVICE_TYPE_LE }
            .map { mapOf("address" to it.address.uppercase(Locale.US), "name" to (it.name ?: "")) },
        )
      } catch (error: SecurityException) {
        promise.reject(permissionRequired(error))
      }
    }

    AsyncFunction("connect") { address: String, promise: Promise ->
      connect(address.trim().uppercase(Locale.US), promise)
    }

    AsyncFunction("disconnect") { promise: Promise ->
      closeCurrent()
      promise.resolve(null)
    }

    // JS 重载时必须关掉连接：否则旧连接的数据会进到新一轮 JS，扫一次出两件。
    OnDestroy {
      closeCurrent()
      connectExecutor.shutdownNow()
    }
  }

  private fun connect(address: String, promise: Promise) {
    val adapter = readyAdapter(promise) ?: return
    if (!BluetoothAdapter.checkBluetoothAddress(address)) {
      promise.reject(SppScannerException("SPP_INVALID_ADDRESS", "扫码枪地址无效。"))
      return
    }
    val candidate: BluetoothSocket
    try {
      val device = adapter.getRemoteDevice(address)
      if (device.bondState != BluetoothDevice.BOND_BONDED) {
        promise.reject(SppScannerException("SPP_NOT_PAIRED", "请先在系统蓝牙设置中配对扫码枪。"))
        return
      }
      closeCurrent()
      candidate = device.createRfcommSocketToServiceRecord(SPP_UUID)
    } catch (error: SecurityException) {
      promise.reject(permissionRequired(error))
      return
    } catch (error: Exception) {
      promise.reject(SppScannerException("SPP_CONNECT_FAILED", "无法创建串口连接。", error))
      return
    }
    val mine = synchronized(lock) {
      socket = candidate
      generation
    }
    connectExecutor.execute {
      try {
        // 正在搜索附近设备时建立连接会很慢甚至失败；没有扫描权限时忽略即可。
        runCatching { adapter.cancelDiscovery() }
        candidate.connect()
      } catch (error: Exception) {
        runCatching { candidate.close() }
        promise.reject(SppScannerException("SPP_CONNECT_FAILED", "连接扫码枪失败。", error))
        return@execute
      }
      if (!isCurrent(mine)) {
        runCatching { candidate.close() }
        promise.reject(SppScannerException("SPP_CONNECT_CANCELLED", "连接已取消。"))
        return@execute
      }
      Log.i(LOG_TAG, "connected")
      startReader(candidate, address, mine)
      promise.resolve(null)
    }
  }

  private fun startReader(connected: BluetoothSocket, address: String, mine: Int) {
    thread(name = "hb-spp-scanner", isDaemon = true) {
      runCatching {
        HBSppStreamReader.readUntilClosed(connected.inputStream) { bytes ->
          if (isCurrent(mine)) {
            sendEvent(
              SPP_DATA_EVENT,
              mapOf(
                "address" to address,
                "bytes" to bytes,
                "receivedAtMs" to System.currentTimeMillis().toDouble(),
              ),
            )
          }
        }
      }
      // 只有当前连接自己断掉才上报；本端主动关闭时代次已经变了。
      val lost = synchronized(lock) {
        if (mine != generation) {
          false
        } else {
          generation += 1
          socket = null
          true
        }
      }
      runCatching { connected.close() }
      if (lost) {
        Log.i(LOG_TAG, "link lost")
        runCatching { sendEvent(SPP_DISCONNECTED_EVENT, mapOf("address" to address)) }
      }
    }
  }

  private fun isCurrent(mine: Int): Boolean = synchronized(lock) { mine == generation }

  private fun closeCurrent() {
    val closing = synchronized(lock) {
      generation += 1
      val current = socket
      socket = null
      current
    }
    runCatching { closing?.close() }
  }

  /** 蓝牙可用返回适配器；否则按原因拒绝并返回 null。 */
  private fun readyAdapter(promise: Promise): BluetoothAdapter? {
    val context = appContext.reactContext?.applicationContext
    val adapter = (context?.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
    if (context == null || adapter == null) {
      promise.reject(SppScannerException("SPP_UNSUPPORTED", "此设备不支持蓝牙。"))
      return null
    }
    if (
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      promise.reject(permissionRequired(null))
      return null
    }
    if (!runCatching { adapter.isEnabled }.getOrDefault(false)) {
      promise.reject(SppScannerException("SPP_BLUETOOTH_OFF", "蓝牙已关闭。"))
      return null
    }
    return adapter
  }

  private fun permissionRequired(cause: Throwable?) =
    SppScannerException("SPP_PERMISSION_REQUIRED", "缺少蓝牙连接权限。", cause)
}
