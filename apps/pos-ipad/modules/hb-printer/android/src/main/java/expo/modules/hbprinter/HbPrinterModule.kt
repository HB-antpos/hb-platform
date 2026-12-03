package expo.modules.hbprinter

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothSocket
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.location.LocationManager
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.charset.Charset
import java.util.LinkedHashMap
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

private const val BLE_PREFIX = "ble:"
private const val SPP_PREFIX = "spp:"
private const val USB_PREFIX = "usb:"
private const val MAX_REMEMBERED_OPERATION_IDS = 512
/**
 * USB 打印机标识用「VID-PID」（各 4 位大写十六进制，如 usb:0FE6-811E）：
 * 拔插或打印机断电重开后系统设备路径（/dev/bus/usb/…）会变，VID/PID 不变，保存的打印机才能一直认得。
 * 一台平板同时插两台同型号打印机时取第一台，门店收银台不会这样接。
 */
private val USB_ADDRESS_PATTERN = Regex("^[0-9A-F]{4}-[0-9A-F]{4}$")
/** 单次 bulkTransfer 的上限：Android 9 以前单次超过 16KB 会被系统截断，统一按 16KB 切。 */
private const val USB_BULK_CHUNK_BYTES = 16 * 1024
/** 单次批量传输等打印机收下的时限；缺纸、开盖导致打印机缓冲满时会一直不收，到时按 unknown 收口。 */
private const val USB_BULK_TIMEOUT_MS = 5_000
/** 首次连接要等店员点系统「允许 HB POS 访问 USB 设备」弹窗，至少给 30 秒。 */
private const val USB_PERMISSION_WAIT_MS = 30_000
private const val USB_PERMISSION_ACTION_SUFFIX = ".HB_PRINTER_USB_PERMISSION"
/**
 * BLE 分包：先申请大 MTU（与员工 App 安卓标签打印一致取 247），按协商结果「MTU − 3 字节 ATT 头」切包。
 * 安卓不会像 iOS 那样自动协商：不申请就停在默认 MTU 23，每包只有 20 字节，
 * 小票几 KB 要分几百包、每包等一个连接间隔，打印机收一点打一点，出纸一顿一顿（2026-11-30 Tab S10 FE 实测）。
 */
private const val DEFAULT_ATT_MTU = 23
private const val TARGET_ATT_MTU = 247
private const val ATT_HEADER_BYTES = 3
private const val MIN_BLE_CHUNK_BYTES = 20
private const val MAX_BLE_CHUNK_BYTES = 512
/** 部分打印机不回 onMtuChanged：等这么久没回音就按默认 MTU 继续发现服务，不卡住连接。 */
private const val BLE_MTU_WAIT_MS = 1_500L
/**
 * 无应答写入的「读屏障」：打印机只支持 WRITE_NO_RESPONSE 时，写命令没有 ACK，原先一律记 unknown
 *（2026-12-02 Kotara 平板：钱箱明明弹开、每次仍报 Unknown）。写完最后一包再读一次打印机的 GAP 设备名：
 * 同一条 ATT 通道上请求按序送达、按序处理，读回包回来就说明前面的写命令已被打印机的 BLE 协议栈收下，
 * 与有应答写入（WRITE_TYPE_DEFAULT）的 GATT 确认同一层级——它只证明「送达」，不证明纸已打出或钱箱已弹开。
 * 到时没回音按 unknown 收口并断开链路（避免一个悬空的读卡住后续 GATT 操作）。
 */
private const val BLE_READ_BARRIER_WAIT_MS = 1_500L
/**
 * GAP 服务（0x1800）与它必选的「设备名」特征（0x2A00）：蓝牙规范要求可读，所有合规 BLE 外设都有，
 * 读它没有副作用、也不需要加密配对。故意不去读厂商私有特征——读受保护的特征会触发系统配对弹窗。
 */
private val GAP_SERVICE_UUID: UUID =
  UUID.fromString("00001800-0000-1000-8000-00805F9B34FB")
private val GAP_DEVICE_NAME_UUID: UUID =
  UUID.fromString("00002A00-0000-1000-8000-00805F9B34FB")
private const val ACL_DISCONNECT_SETTLE_MS = 250L
private val SPP_UUID: UUID =
  UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")

private class PrinterException(
  code: String,
  message: String,
  cause: Throwable? = null,
) : CodedException(code, message, cause)

private enum class TransportKind(val tokenPrefix: String) {
  BLE(BLE_PREFIX),
  SPP(SPP_PREFIX),
  // USB Host 直连（打印机类接口的 bulk OUT 端点）：不走蓝牙，蓝牙关闭或未授权也能打印。
  USB(USB_PREFIX),
}

private enum class OperationKind(val wireValue: String) {
  PRINT("print"),
  DRAWER("drawer");

  companion object {
    fun fromWire(value: String): OperationKind? =
      entries.firstOrNull { it.wireValue == value }
  }
}

private data class PrinterToken(
  val transport: TransportKind,
  val address: String,
) {
  val value: String = transport.tokenPrefix + address
}

private data class DiscoveredPrinter(
  val token: PrinterToken,
  val name: String,
  val rssi: Int?,
  val isXprinter: Boolean,
  // 仅经典蓝牙有意义：SPP 必须先在系统设置配对；BLE 直接连接，恒为 null。
  val bonded: Boolean?,
) {
  fun payload(): Map<String, Any?> = mapOf(
    "id" to token.value,
    "name" to name,
    "rssi" to rssi,
    "isXprinter" to isXprinter,
    "bonded" to bonded,
  )
}

private data class PendingOperation(
  val id: String,
  val kind: OperationKind,
  val promise: Promise,
  val transport: TransportKind,
  val timeout: ScheduledFuture<*>,
)

/** 已插入 USB 设备上可写 ESC/POS 的接口与 bulk OUT 端点。 */
private data class UsbPrinterEndpoint(
  val device: UsbDevice,
  val usbInterface: UsbInterface,
  val endpointOut: UsbEndpoint,
  // true = 标准打印机类接口（芯烨等小票机）；false = 厂商自定义类，只在列出全部设备时出现。
  val printerClass: Boolean,
)

private data class BluetoothReadiness(
  val adapter: BluetoothAdapter?,
  val problem: PrinterException?,
)

/**
 * Android 打印桥只暴露统一 HbPrinter 合同。BLE GATT、已配对 SPP 与 USB Host 是三条显式通道；
 * 连接成功后通道即锁定，任何 operationId 都不会在另一条通道上重放。
 */
class HbPrinterModule : Module() {
  private val stateExecutor: ExecutorService = Executors.newSingleThreadExecutor()
  private val ioExecutor: ExecutorService = Executors.newCachedThreadPool()
  private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()
  private val destroyed = AtomicBoolean(false)

  private var scanPromise: Promise? = null
  private var scanIncludeAll = true
  private var scanTimeout: ScheduledFuture<*>? = null
  private var scanReceiverRegistered = false
  private var linkReceiverRegistered = false
  private var pendingSppLinkLoss: ScheduledFuture<*>? = null
  private var pendingSppLinkLossAddress: String? = null
  private var pendingSppLinkLossSocket: BluetoothSocket? = null
  private val discoveredDevices = linkedMapOf<String, DiscoveredPrinter>()

  private var connectPromise: Promise? = null
  private var connectTimeout: ScheduledFuture<*>? = null
  private var connectingToken: PrinterToken? = null
  private var connectionState = "disconnected"

  private var connectedTransport: TransportKind? = null
  private var connectedToken: PrinterToken? = null
  private var bluetoothGatt: BluetoothGatt? = null
  private var bleWriteCharacteristic: BluetoothGattCharacteristic? = null
  private var bleWriteType: Int? = null
  /** 无应答写入发完后用来对账的可读特征（连接时选好）；null = 没有可读的 GAP 设备名，维持 unknown。 */
  private var bleBarrierCharacteristic: BluetoothGattCharacteristic? = null
  /** 读屏障进行中：只有此时 onCharacteristicRead 才算数，迟到的回包一律忽略。 */
  private var bleReadBarrierPending = false
  private var bleReadBarrierTimer: ScheduledFuture<*>? = null
  /** 当前连接协商出的每包字节数；每次新连接从 20 起步，onMtuChanged 成功后放大。 */
  private var bleChunkSize = MIN_BLE_CHUNK_BYTES
  /** MTU 协商与兜底定时器都会触发服务发现，只允许发起一次。 */
  private var bleServiceDiscoveryRequested = false
  private var bleMtuWaitTimer: ScheduledFuture<*>? = null
  private var sppSocket: BluetoothSocket? = null
  private var connectingSppSocket: BluetoothSocket? = null
  /** 本次 SPP 连接里连续要不到状态回应的次数；换连接即清零。只在状态线程读写。 */
  private var sppStatusMisses = 0

  private var usbReceiverRegistered = false
  private var usbConnection: UsbDeviceConnection? = null
  private var usbClaimedInterface: UsbInterface? = null
  private var usbEndpointOut: UsbEndpoint? = null
  /** 当前 USB 会话对应的系统设备路径；拔出广播按它认领，避免误清另一台设备的会话。 */
  private var usbDeviceName: String? = null
  /** 正在等系统授权弹窗的设备路径；授权结果与拔出广播都按它核对。 */
  private var usbPermissionDeviceName: String? = null

  private var pendingOperation: PendingOperation? = null
  private val pendingBleChunks = ArrayDeque<ByteArray>()
  private val operationTransportById = object :
    LinkedHashMap<String, TransportKind>(MAX_REMEMBERED_OPERATION_IDS + 1, 0.75f, false) {
    override fun removeEldestEntry(
      eldest: MutableMap.MutableEntry<String, TransportKind>?,
    ): Boolean = size > MAX_REMEMBERED_OPERATION_IDS
  }

  private val bluetoothAdapter: BluetoothAdapter?
    get() {
      val context = appContext.reactContext?.applicationContext ?: return null
      return (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
    }

  private val usbManager: UsbManager?
    get() {
      val context = appContext.reactContext?.applicationContext ?: return null
      return context.getSystemService(Context.USB_SERVICE) as? UsbManager
    }

  private val bleScanCallback = object : ScanCallback() {
    @SuppressLint("MissingPermission")
    override fun onScanResult(callbackType: Int, result: ScanResult) {
      postState {
        if (scanPromise == null) return@postState
        val device = result.device ?: return@postState
        addDiscoveredDevice(
          device = device,
          transport = TransportKind.BLE,
          rssi = result.rssi,
          advertisedName = result.scanRecord?.deviceName,
        )
      }
    }

    override fun onBatchScanResults(results: MutableList<ScanResult>) {
      results.forEach { onScanResult(0, it) }
    }

    override fun onScanFailed(errorCode: Int) {
      postState {
        failScan(
          "PRINTER_BLE_SCAN_FAILED",
          "BLE 扫描失败，系统错误码：$errorCode。",
        )
      }
    }
  }

  private val classicScanReceiver = object : BroadcastReceiver() {
    @SuppressLint("MissingPermission")
    override fun onReceive(context: Context?, intent: Intent?) {
      postState {
        if (scanPromise == null) return@postState
        when (intent?.action) {
          BluetoothDevice.ACTION_FOUND -> {
            val device = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
              intent.getParcelableExtra(
                BluetoothDevice.EXTRA_DEVICE,
                BluetoothDevice::class.java,
              )
            } else {
              @Suppress("DEPRECATION")
              intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
            } ?: return@postState
            if (!isClassicCapable(device)) return@postState
            val rssi = intent.getShortExtra(BluetoothDevice.EXTRA_RSSI, Short.MIN_VALUE)
              .takeUnless { it == Short.MIN_VALUE }
              ?.toInt()
            addDiscoveredDevice(device, TransportKind.SPP, rssi, null)
          }

          BluetoothAdapter.ACTION_DISCOVERY_FINISHED -> {
            // BLE 仍按调用方时限继续；统一由 scanTimeout 收口两条扫描通道。
          }
        }
      }
    }
  }

  /**
   * SPP 的 BluetoothSocket.isConnected 只反映本地状态，打印机关机/走出范围后仍是 true；
   * 不监听 ACL 断开，状态会一直停在 ready，下一张小票就写进死连接并变成 unknown。
   * 这里把链路断开和蓝牙关闭同步成 disconnected，下一次打印前的 connect() 才会真正重连。
   */
  private val linkStateReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent == null || isLeLinkEvent(intent)) return
      when (intent.action) {
        BluetoothDevice.ACTION_ACL_DISCONNECTED -> {
          val address = aclAddress(intent) ?: return
          postState { scheduleSppLinkLoss(address) }
        }

        BluetoothDevice.ACTION_ACL_CONNECTED -> {
          val address = aclAddress(intent) ?: return
          postState { cancelPendingSppLinkLoss(address) }
        }

        BluetoothAdapter.ACTION_STATE_CHANGED -> {
          val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
          if (state == BluetoothAdapter.STATE_TURNING_OFF || state == BluetoothAdapter.STATE_OFF) {
            postState { handleBluetoothTurnedOff() }
          }
        }
      }
    }
  }

  /**
   * USB 拔出（含打印机关机、数据线松动）与系统授权弹窗的结果。拔出必须同步成 disconnected：
   * 打印机重新上电后是新的系统设备、旧连接句柄已作废，下一次打印前的 connect() 才会重新打开。
   */
  private val usbStateReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val action = intent?.action ?: return
      val deviceName = usbDeviceFrom(intent)?.deviceName ?: return
      when {
        action == UsbManager.ACTION_USB_DEVICE_DETACHED ->
          postState { handleUsbDetached(deviceName) }

        context != null && action == usbPermissionAction(context) ->
          postState { handleUsbPermissionResult(deviceName) }
      }
    }
  }

  private val gattCallback = object : BluetoothGattCallback() {
    override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
      postState {
        val expected = bluetoothGatt === gatt
        if (!expected) {
          gatt.close()
          return@postState
        }
        if (status == BluetoothGatt.GATT_SUCCESS && newState == BluetoothProfile.STATE_CONNECTED) {
          // 申请高速连接参数：默认连接间隔约 30–50ms，带回执写入每个间隔才走一包；HIGH 约 7.5–15ms。
          runCatching { gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH) }
          bleChunkSize = MIN_BLE_CHUNK_BYTES
          bleServiceDiscoveryRequested = false
          // 先争取大 MTU 减少分包；部分打印机不回 onMtuChanged，到时限后直接发现服务。
          if (!gatt.requestMtu(TARGET_ATT_MTU)) {
            requestBleServiceDiscovery(gatt)
          } else {
            bleMtuWaitTimer?.cancel(false)
            bleMtuWaitTimer = scheduler.schedule(
              { postState { requestBleServiceDiscovery(gatt) } },
              BLE_MTU_WAIT_MS,
              TimeUnit.MILLISECONDS,
            )
          }
          return@postState
        }
        if (newState == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
          val wasConnecting = connectPromise != null
          if (wasConnecting) {
            failConnect(
              "PRINTER_CONNECT_FAILED",
              "BLE 打印机连接失败，GATT 状态：$status。",
            )
          } else {
            finishPendingOperation(
              state = "unknown",
              message = "BLE 打印机在操作期间断开，无法确认结果。",
            )
            clearConnectedTransport()
            connectionState = "disconnected"
            emitStatus("disconnected")
          }
        }
      }
    }

    override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
      postState {
        if (bluetoothGatt !== gatt) return@postState
        if (status == BluetoothGatt.GATT_SUCCESS && mtu > DEFAULT_ATT_MTU) {
          bleChunkSize = (mtu - ATT_HEADER_BYTES).coerceIn(MIN_BLE_CHUNK_BYTES, MAX_BLE_CHUNK_BYTES)
        }
        requestBleServiceDiscovery(gatt)
      }
    }

    override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
      postState {
        if (bluetoothGatt !== gatt || connectPromise == null) return@postState
        if (status != BluetoothGatt.GATT_SUCCESS) {
          failConnect(
            "PRINTER_SERVICE_DISCOVERY_FAILED",
            "BLE 服务发现失败，GATT 状态：$status。",
          )
          return@postState
        }
        val characteristic = findWritableCharacteristic(gatt.services)
        if (characteristic == null) {
          failConnect(
            "PRINTER_NO_WRITABLE_CHARACTERISTIC",
            "打印机没有公开可写 BLE characteristic。",
          )
          return@postState
        }
        bleWriteCharacteristic = characteristic
        bleWriteType = if (
          characteristic.properties and BluetoothGattCharacteristic.PROPERTY_WRITE != 0
        ) {
          BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
        } else {
          BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        }
        bleBarrierCharacteristic = findReadBarrierCharacteristic(gatt.services)
        connectedTransport = TransportKind.BLE
        connectedToken = connectingToken
        connectingToken = null
        connectionState = "ready"
        connectTimeout?.cancel(false)
        connectTimeout = null
        val promise = connectPromise
        connectPromise = null
        emitStatus("ready")
        promise?.resolve(statusPayload())
      }
    }

    /** Android 13+ 走带 value 的重载；读屏障只关心读成功与否，不看内容。 */
    override fun onCharacteristicRead(
      gatt: BluetoothGatt,
      characteristic: BluetoothGattCharacteristic,
      value: ByteArray,
      status: Int,
    ) {
      handleReadBarrierResult(gatt, characteristic, status)
    }

    /** Android 12 及以下只会回调这个旧重载。 */
    @Suppress("DEPRECATION")
    @Deprecated("Android 12 及以下的旧回调")
    override fun onCharacteristicRead(
      gatt: BluetoothGatt,
      characteristic: BluetoothGattCharacteristic,
      status: Int,
    ) {
      handleReadBarrierResult(gatt, characteristic, status)
    }

    @Suppress("DEPRECATION")
    override fun onCharacteristicWrite(
      gatt: BluetoothGatt,
      characteristic: BluetoothGattCharacteristic,
      status: Int,
    ) {
      postState {
        val operation = pendingOperation ?: return@postState
        if (
          bluetoothGatt !== gatt ||
          bleWriteCharacteristic?.uuid != characteristic.uuid ||
          operation.transport != TransportKind.BLE
        ) {
          return@postState
        }
        if (status != BluetoothGatt.GATT_SUCCESS) {
          finishPendingOperation(
            state = "unknown",
            message = "BLE 写入回调失败，无法确认打印或开箱结果。",
          )
          return@postState
        }
        sendNextBleChunk()
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("HbPrinter")
    Events("printerStatus", "printerOperation", "printerError")

    OnDestroy {
      if (!destroyed.compareAndSet(false, true)) return@OnDestroy
      try {
        stateExecutor.execute {
          cancelScan(
            "PRINTER_MODULE_DESTROYED",
            "打印模块已卸载，扫描未完成。",
          )
          rejectConnect(
            "PRINTER_MODULE_DESTROYED",
            "打印模块已卸载，连接未完成。",
          )
          finishPendingOperation(
            state = "unknown",
            message = "打印模块已卸载，无法确认打印或开箱结果。",
          )
          clearConnectedTransport()
          unregisterLinkStateReceiver()
          unregisterUsbReceiver()
          scheduler.shutdownNow()
          ioExecutor.shutdownNow()
          stateExecutor.shutdown()
        }
      } catch (_: RejectedExecutionException) {
      }
    }

    AsyncFunction("getStatus") { promise: Promise ->
      postState(promise) { promise.resolve(statusPayload()) }
    }

    AsyncFunction("scan") { durationMs: Int, includeAll: Boolean, promise: Promise ->
      postState(promise) { startScan(durationMs, includeAll, promise) }
    }

    AsyncFunction("connect") { peripheralId: String, timeoutMs: Int, promise: Promise ->
      postState(promise) { startConnect(peripheralId, timeoutMs, promise) }
    }

    AsyncFunction("disconnect") { promise: Promise ->
      postState(promise) {
        disconnectInternal("requested")
        promise.resolve(statusPayload())
      }
    }

    AsyncFunction("write") {
        operationId: String,
        bytes: List<Int>,
        timeoutMs: Int,
        kind: String,
        promise: Promise,
      ->
      postState(promise) {
        val operationKind = OperationKind.fromWire(kind)
        if (operationKind == null) {
          promise.reject(
            PrinterException("PRINTER_INVALID_OPERATION", "未知打印机操作类型。"),
          )
          return@postState
        }
        val data = toByteArray(bytes, promise) ?: return@postState
        startWrite(operationId, data, timeoutMs, operationKind, promise)
      }
    }

    AsyncFunction("printText") {
        operationId: String,
        text: String,
        encoding: String,
        appendLineFeed: Boolean,
        cutAfterPrint: Boolean,
        timeoutMs: Int,
        promise: Promise,
      ->
      postState(promise) {
        val encoded = try {
          encode(text, encoding)
        } catch (error: PrinterException) {
          promise.reject(error)
          return@postState
        }
        val suffix = buildList<Byte> {
          if (appendLineFeed) add(0x0A.toByte())
          if (cutAfterPrint) addAll(listOf(0x1D, 0x56, 0x00).map(Int::toByte))
        }.toByteArray()
        startWrite(
          operationId,
          encoded + suffix,
          timeoutMs,
          OperationKind.PRINT,
          promise,
        )
      }
    }

    AsyncFunction("openCashDrawer") {
        operationId: String,
        pin: Int,
        onTime: Int,
        offTime: Int,
        timeoutMs: Int,
        promise: Promise,
      ->
      postState(promise) {
        if (pin != 0 && pin != 1) {
          promise.reject(
            PrinterException(
              "PRINTER_DRAWER_PIN_INVALID",
              "钱箱针脚只能是 0 或 1。",
            ),
          )
          return@postState
        }
        val command = byteArrayOf(
          0x1B,
          0x70,
          pin.toByte(),
          onTime.coerceIn(1, 255).toByte(),
          offTime.coerceIn(1, 255).toByte(),
        )
        // 钱箱脉冲没有物理开箱 ACK；无确认时只返回 unknown，禁止自动重放。
        startWrite(
          operationId,
          command,
          timeoutMs,
          OperationKind.DRAWER,
          promise,
        )
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun startScan(durationMs: Int, includeAll: Boolean, promise: Promise) {
    if (scanPromise != null) {
      promise.reject(
        PrinterException("PRINTER_SCAN_IN_PROGRESS", "打印机扫描正在进行。"),
      )
      return
    }
    // USB 打印机不依赖蓝牙：先列出已插入的，蓝牙关闭或未授权时仍能把它们返回给设置页。
    val usbPrinters = attachedUsbPrinters().map(::usbDiscoveredPrinter)
    val bluetooth = checkBluetoothReady()
    val bluetoothProblem = bluetooth.problem ?: if (!isScanLocationServiceReady()) {
      // Android 10/11 定位总开关关闭时 BLE 扫描不报错、只返回空结果，这里提前明确拒绝。
      PrinterException(
        "PRINTER_BLUETOOTH_LOCATION_OFF",
        "定位服务已关闭；Android 10/11 需开启定位才能扫描蓝牙设备。",
      )
    } else {
      null
    }
    val adapter = bluetooth.adapter
    if (bluetoothProblem != null || adapter == null) {
      val usable = usbPrinters.filter { includeAll || it.isXprinter }
      if (usable.isNotEmpty()) {
        promise.resolve(usable.sortedWith(discoveredPrinterOrder).map(DiscoveredPrinter::payload))
      } else {
        promise.reject(
          bluetoothProblem
            ?: PrinterException("PRINTER_BLUETOOTH_UNSUPPORTED", "此 Android 设备不支持蓝牙。"),
        )
      }
      return
    }
    discoveredDevices.clear()
    usbPrinters.forEach { discoveredDevices[it.token.value] = it }
    scanPromise = promise
    scanIncludeAll = includeAll

    adapter.bondedDevices.orEmpty().forEach { device ->
      if (isClassicCapable(device)) addDiscoveredDevice(device, TransportKind.SPP, null, null)
    }

    val context = appContext.reactContext?.applicationContext
    if (context == null) {
      failScan("PRINTER_CONTEXT_UNAVAILABLE", "Android 应用上下文不可用。")
      return
    }
    try {
      val filter = IntentFilter().apply {
        addAction(BluetoothDevice.ACTION_FOUND)
        addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        // 必须导出才收得到蓝牙广播，原因见 ensureLinkStateReceiverRegistered。
        context.registerReceiver(
          classicScanReceiver,
          filter,
          Context.RECEIVER_EXPORTED,
        )
      } else {
        @Suppress("DEPRECATION")
        context.registerReceiver(classicScanReceiver, filter)
      }
      scanReceiverRegistered = true
      adapter.bluetoothLeScanner?.startScan(bleScanCallback)
      if (adapter.isDiscovering) adapter.cancelDiscovery()
      adapter.startDiscovery()
    } catch (error: SecurityException) {
      failScan(
        "PRINTER_BLUETOOTH_PERMISSION_REQUIRED",
        "缺少 Android 蓝牙扫描权限。",
        error,
      )
      return
    } catch (error: Exception) {
      failScan("PRINTER_SCAN_FAILED", "无法启动蓝牙打印机扫描。", error)
      return
    }

    val boundedDuration = durationMs.coerceIn(1_500, 30_000)
    scanTimeout = scheduler.schedule(
      { postState { finishScan() } },
      boundedDuration.toLong(),
      TimeUnit.MILLISECONDS,
    )
  }

  @SuppressLint("MissingPermission")
  private fun addDiscoveredDevice(
    device: BluetoothDevice,
    transport: TransportKind,
    rssi: Int?,
    advertisedName: String?,
  ) {
    val address = device.address?.uppercase(Locale.US) ?: return
    if (!BluetoothAdapter.checkBluetoothAddress(address)) return
    val name = sequenceOf(advertisedName, runCatching { device.name }.getOrNull())
      .mapNotNull { it?.trim()?.takeIf(String::isNotEmpty) }
      .firstOrNull()
      ?: "Bluetooth Printer"
    val token = PrinterToken(transport, address)
    discoveredDevices[token.value] = DiscoveredPrinter(
      token = token,
      name = name,
      rssi = rssi,
      isXprinter = isXprinter(name),
      bonded = if (transport == TransportKind.SPP) {
        runCatching { device.bondState == BluetoothDevice.BOND_BONDED }.getOrNull()
      } else {
        null
      },
    )
  }

  @SuppressLint("MissingPermission")
  private fun finishScan() {
    val promise = scanPromise ?: return
    stopScanTransport()
    scanPromise = null
    val devices = discoveredDevices.values
      .asSequence()
      .filter { scanIncludeAll || it.isXprinter }
      .sortedWith(discoveredPrinterOrder)
      .map(DiscoveredPrinter::payload)
      .toList()
    promise.resolve(devices)
  }

  /** 已插好的 USB 打印机排最前，其余按名称、标识稳定排序。 */
  private val discoveredPrinterOrder =
    compareBy<DiscoveredPrinter> { it.token.transport != TransportKind.USB }
      .thenBy { it.name }
      .thenBy { it.token.value }

  private fun failScan(code: String, message: String, cause: Throwable? = null) {
    val promise = scanPromise ?: return
    stopScanTransport()
    scanPromise = null
    sendEvent("printerError", mapOf("code" to code, "message" to message))
    promise.reject(PrinterException(code, message, cause))
  }

  private fun cancelScan(code: String, message: String) {
    failScan(code, message)
  }

  @SuppressLint("MissingPermission")
  private fun stopScanTransport() {
    scanTimeout?.cancel(false)
    scanTimeout = null
    val adapter = bluetoothAdapter
    runCatching { adapter?.bluetoothLeScanner?.stopScan(bleScanCallback) }
    runCatching { if (adapter?.isDiscovering == true) adapter.cancelDiscovery() }
    val context = appContext.reactContext?.applicationContext
    if (scanReceiverRegistered && context != null) {
      runCatching { context.unregisterReceiver(classicScanReceiver) }
    }
    scanReceiverRegistered = false
  }

  @SuppressLint("MissingPermission")
  private fun startConnect(peripheralId: String, timeoutMs: Int, promise: Promise) {
    if (connectPromise != null) {
      promise.reject(
        PrinterException(
          "PRINTER_CONNECT_IN_PROGRESS",
          "打印机连接正在进行。",
        ),
      )
      return
    }
    val token = parseToken(peripheralId)
    if (token == null) {
      promise.reject(
        PrinterException(
          "PRINTER_INVALID_ID",
          "Android 打印机标识必须是 ble:<address>、spp:<address> 或 usb:<VID>-<PID>。",
        ),
      )
      return
    }
    if (connectionState == "ready" && connectedToken == token) {
      promise.resolve(statusPayload())
      return
    }
    // USB 打印机不检查蓝牙权限与开关，走独立的授权与打开流程。
    if (token.transport == TransportKind.USB) {
      startUsbConnect(token, timeoutMs, promise)
      return
    }
    val adapter = requireBluetoothReady(promise) ?: return

    disconnectInternal("switch-printer")
    val device = try {
      adapter.getRemoteDevice(token.address)
    } catch (error: IllegalArgumentException) {
      promise.reject(
        PrinterException("PRINTER_INVALID_ID", "Android 打印机地址无效。", error),
      )
      return
    }

    if (token.transport == TransportKind.SPP && device.bondState != BluetoothDevice.BOND_BONDED) {
      promise.reject(
        PrinterException(
          "PRINTER_SPP_PAIRING_REQUIRED",
          "SPP 打印机必须先在 Android 系统设置中完成配对。",
        ),
      )
      return
    }

    ensureLinkStateReceiverRegistered()
    connectPromise = promise
    connectingToken = token
    connectionState = "connecting"
    emitStatus("connecting")
    val boundedTimeout = timeoutMs.coerceIn(3_000, 30_000)
    connectTimeout = scheduler.schedule(
      {
        postState {
          failConnect(
            "PRINTER_CONNECT_TIMEOUT",
            "连接蓝牙打印机超时。",
          )
        }
      },
      boundedTimeout.toLong(),
      TimeUnit.MILLISECONDS,
    )

    if (adapter.isDiscovering) adapter.cancelDiscovery()
    when (token.transport) {
      TransportKind.BLE -> {
        val context = appContext.reactContext?.applicationContext
        if (context == null) {
          failConnect("PRINTER_CONTEXT_UNAVAILABLE", "Android 应用上下文不可用。")
          return
        }
        bluetoothGatt = device.connectGatt(
          context,
          false,
          gattCallback,
          BluetoothDevice.TRANSPORT_LE,
        )
        if (bluetoothGatt == null) {
          failConnect("PRINTER_CONNECT_FAILED", "无法创建 BLE GATT 连接。")
        }
      }

      TransportKind.SPP -> startSppConnect(device, token)
      TransportKind.USB -> failConnect("PRINTER_INVALID_ID", "USB 打印机不能走蓝牙连接。")
    }
  }

  /**
   * USB 连接：按 VID-PID 找到已插入的打印机 → 有授权直接打开；没有就弹系统授权框，
   * 等授权广播回来再打开。授权结果以 UsbManager.hasPermission 为准，不信任广播附带的布尔值。
   */
  private fun startUsbConnect(token: PrinterToken, timeoutMs: Int, promise: Promise) {
    val context = appContext.reactContext?.applicationContext
    val manager = usbManager
    if (context == null || manager == null || !hasUsbHost(context)) {
      promise.reject(
        PrinterException("PRINTER_USB_UNSUPPORTED", "此 Android 设备不支持 USB 主机模式。"),
      )
      return
    }
    val printer = findAttachedUsbPrinter(token)
    if (printer == null) {
      promise.reject(
        PrinterException(
          "PRINTER_USB_NOT_FOUND",
          "未找到已插入的 USB 打印机 ${token.address}；请确认数据线已插好、打印机已开机。",
        ),
      )
      return
    }

    disconnectInternal("switch-printer")
    ensureUsbReceiverRegistered(context)
    connectPromise = promise
    connectingToken = token
    connectionState = "connecting"
    emitStatus("connecting")

    if (manager.hasPermission(printer.device)) {
      openUsbPrinter(manager, printer, token)
      return
    }

    usbPermissionDeviceName = printer.device.deviceName
    val boundedTimeout = timeoutMs.coerceIn(USB_PERMISSION_WAIT_MS, 60_000)
    connectTimeout = scheduler.schedule(
      {
        postState {
          failConnect(
            "PRINTER_USB_PERMISSION_TIMEOUT",
            "等待 USB 打印机访问授权超时；请重新连接并在系统弹窗中点「允许」。",
          )
        }
      },
      boundedTimeout.toLong(),
      TimeUnit.MILLISECONDS,
    )
    // Android 14 起可变 PendingIntent 必须是显式 Intent：限定本包；系统要回填 EXTRA_DEVICE，故需 FLAG_MUTABLE。
    val permissionIntent = Intent(usbPermissionAction(context)).setPackage(context.packageName)
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
    try {
      manager.requestPermission(
        printer.device,
        PendingIntent.getBroadcast(context, 0, permissionIntent, flags),
      )
    } catch (error: Exception) {
      failConnect("PRINTER_USB_PERMISSION_REQUEST_FAILED", "无法弹出 USB 打印机授权框。", error)
    }
  }

  private fun handleUsbPermissionResult(deviceName: String) {
    val token = connectingToken
    if (
      connectPromise == null ||
      token?.transport != TransportKind.USB ||
      usbPermissionDeviceName != deviceName
    ) {
      return
    }
    usbPermissionDeviceName = null
    val manager = usbManager
    val printer = findAttachedUsbPrinter(token)?.takeIf { it.device.deviceName == deviceName }
    if (manager == null || printer == null) {
      failConnect("PRINTER_USB_DETACHED", "USB 打印机在授权期间被拔出或断电。")
      return
    }
    // Android 12 以下这条广播可被其他应用伪造，故不读广播附带的授权布尔值，只认系统记录的授权。
    if (!manager.hasPermission(printer.device)) {
      failConnect(
        "PRINTER_USB_PERMISSION_DENIED",
        "未获得 USB 打印机访问授权；请重新连接并在系统弹窗中点「允许」。",
      )
      return
    }
    openUsbPrinter(manager, printer, token)
  }

  /** 打开设备并独占打印机接口；成功即进入 ready。只在状态线程调用。 */
  private fun openUsbPrinter(manager: UsbManager, printer: UsbPrinterEndpoint, token: PrinterToken) {
    val connection = try {
      manager.openDevice(printer.device)
    } catch (error: Exception) {
      failConnect("PRINTER_USB_OPEN_FAILED", "无法打开 USB 打印机。", error)
      return
    }
    if (connection == null) {
      failConnect("PRINTER_USB_OPEN_FAILED", "无法打开 USB 打印机。")
      return
    }
    if (!connection.claimInterface(printer.usbInterface, true)) {
      runCatching { connection.close() }
      failConnect("PRINTER_USB_CLAIM_FAILED", "USB 打印机接口被占用，无法独占。")
      return
    }
    usbConnection = connection
    usbClaimedInterface = printer.usbInterface
    usbEndpointOut = printer.endpointOut
    usbDeviceName = printer.device.deviceName
    connectedTransport = TransportKind.USB
    connectedToken = token
    connectingToken = null
    connectionState = "ready"
    connectTimeout?.cancel(false)
    connectTimeout = null
    val promise = connectPromise
    connectPromise = null
    emitStatus("ready")
    promise?.resolve(statusPayload())
  }

  private fun handleUsbDetached(deviceName: String) {
    if (
      connectPromise != null &&
      connectingToken?.transport == TransportKind.USB &&
      usbPermissionDeviceName == deviceName
    ) {
      failConnect("PRINTER_USB_DETACHED", "USB 打印机在连接期间被拔出或断电。")
      return
    }
    if (connectedTransport != TransportKind.USB || usbDeviceName != deviceName) return
    finishPendingOperation(
      state = "unknown",
      message = "USB 打印机在操作期间被拔出或断电，无法确认打印或开箱结果。",
    )
    clearConnectedTransport()
    connectionState = "disconnected"
    emitStatus("usb-detached")
  }

  private fun ensureUsbReceiverRegistered(context: Context) {
    if (usbReceiverRegistered) return
    val filter = IntentFilter().apply {
      addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
      addAction(usbPermissionAction(context))
    }
    // 拔出是系统受保护广播；授权结果经本应用自己的 PendingIntent 发出，两者 NOT_EXPORTED 都能收到。
    runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.registerReceiver(usbStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        @Suppress("DEPRECATION")
        context.registerReceiver(usbStateReceiver, filter)
      }
      usbReceiverRegistered = true
    }
  }

  private fun unregisterUsbReceiver() {
    if (!usbReceiverRegistered) return
    val context = appContext.reactContext?.applicationContext
    if (context != null) {
      runCatching { context.unregisterReceiver(usbStateReceiver) }
    }
    usbReceiverRegistered = false
  }

  private fun usbPermissionAction(context: Context): String =
    context.packageName + USB_PERMISSION_ACTION_SUFFIX

  private fun usbDeviceFrom(intent: Intent): UsbDevice? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
    }

  private fun hasUsbHost(context: Context): Boolean =
    context.packageManager.hasSystemFeature(PackageManager.FEATURE_USB_HOST)

  /** 枚举已插入、带 bulk OUT 端点的打印机接口；按系统设备路径稳定排序。 */
  private fun attachedUsbPrinters(): List<UsbPrinterEndpoint> {
    val manager = usbManager ?: return emptyList()
    val devices = runCatching { manager.deviceList.values.toList() }.getOrDefault(emptyList())
    return devices
      .mapNotNull(::usbPrinterEndpoint)
      .sortedBy { it.device.deviceName }
  }

  private fun findAttachedUsbPrinter(token: PrinterToken): UsbPrinterEndpoint? =
    attachedUsbPrinters().firstOrNull { usbToken(it.device) == token }

  /**
   * 优先标准打印机类接口（class 7，芯烨等 ESC/POS 小票机都是）；没有时才退到厂商自定义类接口，
   * 后者只在设置页列出全部设备时可选，由店员按设备名确认。HID 扫码枪没有 bulk OUT，不会被列出。
   */
  private fun usbPrinterEndpoint(device: UsbDevice): UsbPrinterEndpoint? {
    var vendorCandidate: UsbPrinterEndpoint? = null
    for (index in 0 until device.interfaceCount) {
      val usbInterface = device.getInterface(index)
      val endpointOut = (0 until usbInterface.endpointCount)
        .map(usbInterface::getEndpoint)
        .firstOrNull {
          it.type == UsbConstants.USB_ENDPOINT_XFER_BULK && it.direction == UsbConstants.USB_DIR_OUT
        }
        ?: continue
      when (usbInterface.interfaceClass) {
        UsbConstants.USB_CLASS_PRINTER ->
          return UsbPrinterEndpoint(device, usbInterface, endpointOut, printerClass = true)

        UsbConstants.USB_CLASS_VENDOR_SPEC ->
          if (vendorCandidate == null) {
            vendorCandidate = UsbPrinterEndpoint(device, usbInterface, endpointOut, printerClass = false)
          }
      }
    }
    return vendorCandidate
  }

  private fun usbToken(device: UsbDevice): PrinterToken =
    PrinterToken(
      TransportKind.USB,
      String.format(Locale.US, "%04X-%04X", device.vendorId, device.productId),
    )

  private fun usbDiscoveredPrinter(printer: UsbPrinterEndpoint): DiscoveredPrinter {
    val device = printer.device
    // 产品名 / 厂商名不需要设备授权即可读取（序列号才需要），读不到就用通用名。
    val name = sequenceOf(
      runCatching { device.productName }.getOrNull(),
      runCatching { device.manufacturerName }.getOrNull(),
    )
      .mapNotNull { it?.trim()?.takeIf(String::isNotEmpty) }
      .firstOrNull()
      ?: "USB Printer"
    return DiscoveredPrinter(
      token = usbToken(device),
      name = name,
      rssi = null,
      isXprinter = printer.printerClass || isXprinter(name),
      bonded = null,
    )
  }

  @SuppressLint("MissingPermission")
  private fun startSppConnect(device: BluetoothDevice, token: PrinterToken) {
    val socket = try {
      device.createRfcommSocketToServiceRecord(SPP_UUID)
    } catch (error: Exception) {
      failConnect("PRINTER_CONNECT_FAILED", "无法创建 SPP RFCOMM 连接。", error)
      return
    }
    connectingSppSocket = socket
    ioExecutor.execute {
      try {
        socket.connect()
        postState {
          if (connectPromise == null || connectingToken != token || connectingSppSocket !== socket) {
            runCatching { socket.close() }
            return@postState
          }
          connectingSppSocket = null
          sppSocket = socket
          connectedTransport = TransportKind.SPP
          connectedToken = token
          connectingToken = null
          connectionState = "ready"
          connectTimeout?.cancel(false)
          connectTimeout = null
          val promise = connectPromise
          connectPromise = null
          emitStatus("ready")
          promise?.resolve(statusPayload())
        }
      } catch (error: Exception) {
        postState {
          if (connectingSppSocket === socket && connectPromise != null) {
            failConnect(
              "PRINTER_CONNECT_FAILED",
              "无法连接已配对的 SPP 打印机。",
              error,
            )
          } else {
            runCatching { socket.close() }
          }
        }
      }
    }
  }

  private fun ensureLinkStateReceiverRegistered() {
    if (linkReceiverRegistered) return
    val context = appContext.reactContext?.applicationContext ?: return
    val filter = IntentFilter().apply {
      addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
      addAction(BluetoothDevice.ACTION_ACL_CONNECTED)
      addAction(BluetoothAdapter.ACTION_STATE_CHANGED)
    }
    // 蓝牙广播由蓝牙进程（不是系统进程）发出，安卓 13 起 NOT_EXPORTED 收不到，必须导出。
    // 这几个都是系统受保护广播，其他 App 无法伪造。
    runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.registerReceiver(linkStateReceiver, filter, Context.RECEIVER_EXPORTED)
      } else {
        @Suppress("DEPRECATION")
        context.registerReceiver(linkStateReceiver, filter)
      }
      linkReceiverRegistered = true
    }
  }

  private fun unregisterLinkStateReceiver() {
    if (!linkReceiverRegistered) return
    val context = appContext.reactContext?.applicationContext
    if (context != null) {
      runCatching { context.unregisterReceiver(linkStateReceiver) }
    }
    linkReceiverRegistered = false
  }

  /**
   * 双模打印机的低功耗链路也会发 ACL 广播，与串口（经典）连接无关：
   * 比如刚从低功耗蓝牙切到串口时，旧链路的断开不能把新连接清掉。
   * 安卓 13 以前没有这个字段，按经典链路处理。
   */
  private fun isLeLinkEvent(intent: Intent): Boolean =
    intent.getIntExtra(BluetoothDevice.EXTRA_TRANSPORT, BluetoothDevice.ERROR) ==
      BluetoothDevice.TRANSPORT_LE

  /** 能走经典蓝牙串口的设备：只排除纯低功耗设备，类型未知的保留。 */
  @SuppressLint("MissingPermission")
  private fun isClassicCapable(device: BluetoothDevice): Boolean {
    val type = runCatching { device.type }.getOrDefault(BluetoothDevice.DEVICE_TYPE_UNKNOWN)
    return type != BluetoothDevice.DEVICE_TYPE_LE
  }

  private fun aclAddress(intent: Intent): String? {
    val device = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
    }
    return device?.address?.uppercase(Locale.US)
  }

  /**
   * 只处理已就绪的 SPP 连接：BLE 由 GATT 回调权威判定断开，避免双模打印机另一条
   * ACL 的断开误伤当前 BLE 会话；连接中的 SPP 由 socket.connect 自身失败收口。
   * 与移动端一致先等 250ms：期间同设备 ACL_CONNECTED 到达就取消，并在到期时核对 socket
   * 身份，避免重连刚完成时迟到的旧断开广播把新连接清掉。
   */
  private fun scheduleSppLinkLoss(address: String) {
    if (!isReadySppConnection(address)) return
    val socket = sppSocket ?: return
    pendingSppLinkLoss?.cancel(false)
    pendingSppLinkLossAddress = address
    pendingSppLinkLossSocket = socket
    pendingSppLinkLoss = try {
      scheduler.schedule(
        { postState { handleSppLinkLost(address, socket) } },
        ACL_DISCONNECT_SETTLE_MS,
        TimeUnit.MILLISECONDS,
      )
    } catch (_: RejectedExecutionException) {
      null
    }
  }

  private fun cancelPendingSppLinkLoss(address: String) {
    if (pendingSppLinkLossAddress != address) return
    pendingSppLinkLoss?.cancel(false)
    clearPendingSppLinkLoss()
  }

  private fun clearPendingSppLinkLoss() {
    pendingSppLinkLoss = null
    pendingSppLinkLossAddress = null
    pendingSppLinkLossSocket = null
  }

  private fun isReadySppConnection(address: String): Boolean =
    connectedTransport == TransportKind.SPP &&
      connectionState == "ready" &&
      connectedToken?.address == address

  private fun handleSppLinkLost(address: String, socket: BluetoothSocket) {
    // 已被 ACL_CONNECTED 取消或被更新的断开替换时，pending socket 不再是这一次的 socket。
    if (pendingSppLinkLossSocket !== socket) return
    clearPendingSppLinkLoss()
    if (!isReadySppConnection(address) || sppSocket !== socket) return
    finishPendingOperation(
      state = "unknown",
      message = "SPP 打印机在操作期间断开，无法确认打印或开箱结果。",
    )
    clearConnectedTransport()
    connectionState = "disconnected"
    emitStatus("spp-link-lost")
  }

  private fun handleBluetoothTurnedOff() {
    // 关蓝牙与 USB 打印机无关，不能把它的连接或进行中的打印一起作废。
    if ((connectingToken?.transport ?: connectedTransport) == TransportKind.USB) return
    if (connectPromise != null) {
      failConnect(
        "PRINTER_BLUETOOTH_POWERED_OFF",
        "蓝牙已关闭，打印机连接未完成。",
      )
      return
    }
    if (connectedToken == null && connectionState != "ready") return
    finishPendingOperation(
      state = "unknown",
      message = "蓝牙已关闭，无法确认打印或开箱结果。",
    )
    clearConnectedTransport()
    connectionState = "disconnected"
    emitStatus("bluetooth-off")
  }

  private fun failConnect(code: String, message: String, cause: Throwable? = null) {
    if (connectPromise == null) return
    connectionState = "failed"
    emitStatus("connect-failed")
    rejectConnect(code, message, cause)
    clearConnectedTransport()
  }

  private fun rejectConnect(code: String, message: String, cause: Throwable? = null) {
    val promise = connectPromise ?: return
    connectPromise = null
    connectTimeout?.cancel(false)
    connectTimeout = null
    connectingToken = null
    usbPermissionDeviceName = null
    runCatching { connectingSppSocket?.close() }
    connectingSppSocket = null
    sendEvent("printerError", mapOf("code" to code, "message" to message))
    promise.reject(PrinterException(code, message, cause))
  }

  private fun disconnectInternal(reason: String) {
    rejectConnect(
      "PRINTER_CONNECT_CANCELLED",
      "打印机连接已取消。",
    )
    finishPendingOperation(
      state = "unknown",
      message = "打印机连接已取消或断开，无法确认打印或开箱结果。",
    )
    clearConnectedTransport()
    connectionState = "disconnected"
    emitStatus(reason)
  }

  /** MTU 协商结束（成功、失败或兜底超时）后发起服务发现；同一连接只发起一次。只在状态线程调用。 */
  @SuppressLint("MissingPermission")
  private fun requestBleServiceDiscovery(gatt: BluetoothGatt) {
    if (bluetoothGatt !== gatt || connectPromise == null || bleServiceDiscoveryRequested) return
    bleServiceDiscoveryRequested = true
    bleMtuWaitTimer?.cancel(false)
    bleMtuWaitTimer = null
    if (!gatt.discoverServices()) {
      failConnect(
        "PRINTER_SERVICE_DISCOVERY_FAILED",
        "无法启动 BLE 服务发现。",
      )
    }
  }

  private fun clearConnectedTransport() {
    val gatt = bluetoothGatt
    bluetoothGatt = null
    bleWriteCharacteristic = null
    bleWriteType = null
    bleBarrierCharacteristic = null
    bleReadBarrierTimer?.cancel(false)
    bleReadBarrierTimer = null
    bleReadBarrierPending = false
    bleMtuWaitTimer?.cancel(false)
    bleMtuWaitTimer = null
    bleServiceDiscoveryRequested = false
    bleChunkSize = MIN_BLE_CHUNK_BYTES
    runCatching { gatt?.disconnect() }
    runCatching { gatt?.close() }
    runCatching { sppSocket?.close() }
    sppSocket = null
    sppStatusMisses = 0
    runCatching { connectingSppSocket?.close() }
    connectingSppSocket = null
    val connection = usbConnection
    val claimed = usbClaimedInterface
    usbConnection = null
    usbClaimedInterface = null
    usbEndpointOut = null
    usbDeviceName = null
    // 先释放接口再关闭句柄；设备已被拔出时两步都会失败，忽略即可。
    if (connection != null && claimed != null) {
      runCatching { connection.releaseInterface(claimed) }
    }
    runCatching { connection?.close() }
    connectedTransport = null
    connectedToken = null
    pendingBleChunks.clear()
  }

  private fun startWrite(
    operationId: String,
    data: ByteArray,
    timeoutMs: Int,
    kind: OperationKind,
    promise: Promise,
  ) {
    val normalizedId = operationId.trim()
    if (normalizedId.isEmpty()) {
      promise.reject(
        PrinterException(
          "PRINTER_OPERATION_ID_REQUIRED",
          "打印操作必须带有可审计的 operationId。",
        ),
      )
      return
    }
    if (pendingOperation != null) {
      promise.reject(
        PrinterException(
          "PRINTER_OPERATION_IN_PROGRESS",
          "已有打印机操作进行中。",
        ),
      )
      return
    }
    if (operationTransportById.containsKey(normalizedId)) {
      promise.reject(
        PrinterException(
          "PRINTER_OPERATION_ALREADY_USED",
          "该 operationId 已执行过；为避免重复打印或开箱，原生层拒绝再次发送。",
        ),
      )
      return
    }
    val transport = connectedTransport
    if (connectionState != "ready" || connectedToken == null || transport == null) {
      promise.reject(
        PrinterException("PRINTER_NOT_CONNECTED", "未连接可写的打印机。"),
      )
      return
    }

    operationTransportById[normalizedId] = transport
    if (data.isEmpty()) {
      promise.resolve(
        resultPayload(normalizedId, "failed", "空打印命令被拒绝。"),
      )
      return
    }

    val boundedTimeout = timeoutMs.coerceIn(3_000, 120_000)
    lateinit var timeout: ScheduledFuture<*>
    timeout = scheduler.schedule(
      {
        postState {
          val operation = pendingOperation
          if (operation?.id != normalizedId) return@postState
          // 超时即停止后续 chunk，并断开当前通道；任何字节都不会被自动重发。
          finishPendingOperation(
            state = "unknown",
            message = "打印机写入超时，无法确认打印或开箱结果。",
          )
          clearConnectedTransport()
          connectionState = "disconnected"
          emitStatus("operation-timeout")
        }
      },
      boundedTimeout.toLong(),
      TimeUnit.MILLISECONDS,
    )
    pendingOperation = PendingOperation(
      id = normalizedId,
      kind = kind,
      promise = promise,
      transport = transport,
      timeout = timeout,
    )

    when (transport) {
      TransportKind.BLE -> startBleWrite(data)
      TransportKind.SPP -> startSppWrite(data, normalizedId)
      TransportKind.USB -> startUsbWrite(data, normalizedId)
    }
  }

  private fun startBleWrite(data: ByteArray) {
    pendingBleChunks.clear()
    data.asList()
      .chunked(bleChunkSize)
      .mapTo(pendingBleChunks) { chunk -> chunk.toByteArray() }
    sendNextBleChunk()
  }

  @SuppressLint("MissingPermission")
  private fun sendNextBleChunk() {
    val operation = pendingOperation ?: return
    val gatt = bluetoothGatt
    val characteristic = bleWriteCharacteristic
    val writeType = bleWriteType
    if (
      operation.transport != TransportKind.BLE ||
      connectedTransport != TransportKind.BLE ||
      gatt == null ||
      characteristic == null ||
      writeType == null
    ) {
      finishPendingOperation(
        state = "unknown",
        message = "BLE 连接在写入期间不可用，无法确认结果。",
      )
      return
    }
    if (pendingBleChunks.isEmpty()) {
      if (writeType == BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) {
        finishPendingOperation(
          state = "completed",
          message = "BLE 命令已收到 GATT 写入确认。",
        )
      } else {
        // 无应答写入没有 ACK：发读屏障对账，读成功才算送达，否则维持 unknown。
        startBleReadBarrier(gatt)
      }
      return
    }

    // 无响应写入同样逐包发送、等 onCharacteristicWrite 再发下一包：安卓同一时刻只允许一个未完成的
    // GATT 写，连续调用 writeCharacteristic 会返回 busy，原先的循环会在半张小票处失败。
    val chunk = pendingBleChunks.removeFirst()
    if (!enqueueGattWrite(gatt, characteristic, chunk, writeType)) {
      finishPendingOperation(
        state = "unknown",
        message = "BLE 写入未被系统接受，无法确认结果。",
      )
    }
  }

  /**
   * 无应答写入发完最后一包后读一次 GAP 设备名当「屏障」：读回包回来 = 前面的写命令已按序送达打印机。
   * 没有可读特征（旧固件罕见）、系统不接受读请求，一律维持 unknown，行为与加屏障之前完全一样。
   * 只在状态线程调用；此刻最后一次写的 onCharacteristicWrite 已回调，GATT 队列是空的。
   */
  @SuppressLint("MissingPermission")
  private fun startBleReadBarrier(gatt: BluetoothGatt) {
    val operation = pendingOperation ?: return
    val barrier = bleBarrierCharacteristic
    if (barrier == null) {
      finishPendingOperation(
        state = "unknown",
        message = "BLE 无响应写入已排队，但打印机没有返回确认，也没有可读特征可对账。",
      )
      return
    }
    bleReadBarrierPending = true
    val accepted = runCatching { gatt.readCharacteristic(barrier) }.getOrDefault(false)
    if (!accepted) {
      finishPendingOperation(
        state = "unknown",
        message = "BLE 无响应写入已排队，读屏障未被系统接受，无法确认结果。",
      )
      return
    }
    val operationId = operation.id
    bleReadBarrierTimer = scheduler.schedule(
      {
        postState {
          // 只认「同一次操作、仍在等读屏障」的超时；回包已处理或操作已结束的迟到定时器直接丢弃。
          if (pendingOperation?.id != operationId || !bleReadBarrierPending) return@postState
          finishPendingOperation(
            state = "unknown",
            message = "BLE 读屏障超时，无法确认打印或开箱结果。",
          )
          // 悬空的读可能卡住后续 GATT 操作：断开当前链路，下次操作前由 JS 重新连接。
          clearConnectedTransport()
          connectionState = "disconnected"
          emitStatus("read-barrier-timeout")
        }
      },
      BLE_READ_BARRIER_WAIT_MS,
      TimeUnit.MILLISECONDS,
    )
  }

  /** 读屏障回包：成功 = 前面的无应答写入已送达（completed）；失败维持 unknown，但不断开链路。 */
  private fun handleReadBarrierResult(
    gatt: BluetoothGatt,
    characteristic: BluetoothGattCharacteristic,
    status: Int,
  ) {
    postState {
      val operation = pendingOperation ?: return@postState
      if (
        !bleReadBarrierPending ||
        bluetoothGatt !== gatt ||
        bleBarrierCharacteristic?.uuid != characteristic.uuid ||
        operation.transport != TransportKind.BLE
      ) {
        return@postState
      }
      if (status == BluetoothGatt.GATT_SUCCESS) {
        finishPendingOperation(
          state = "completed",
          message = "BLE 无响应写入已发完，读屏障回包确认写入已按序送达打印机。",
        )
      } else {
        finishPendingOperation(
          state = "unknown",
          message = "BLE 读屏障失败（GATT 状态 $status），无法确认打印或开箱结果。",
        )
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun enqueueGattWrite(
    gatt: BluetoothGatt,
    characteristic: BluetoothGattCharacteristic,
    bytes: ByteArray,
    writeType: Int,
  ): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      gatt.writeCharacteristic(characteristic, bytes, writeType) ==
        BluetoothStatusCodes.SUCCESS
    } else {
      @Suppress("DEPRECATION")
      characteristic.writeType = writeType
      @Suppress("DEPRECATION")
      characteristic.value = bytes
      @Suppress("DEPRECATION")
      gatt.writeCharacteristic(characteristic)
    }
  }

  private fun startSppWrite(data: ByteArray, operationId: String) {
    val socket = sppSocket
    if (socket == null || !socket.isConnected) {
      finishPendingOperation(
        state = "unknown",
        message = "SPP 连接在写入前断开，无法确认结果。",
      )
      return
    }
    val queryStatus = sppStatusMisses < HbPrinterSppStatus.MISS_LIMIT
    ioExecutor.execute {
      try {
        val output = socket.outputStream
        if (queryStatus) HbPrinterSppStatus.discardPending(socket.inputStream)
        output.write(data)
        output.flush()
        // RFCOMM flush 仅表示字节交给系统；向打印机要一次状态回应来确认指令已送达。
        val confirmed = queryStatus && run {
          output.write(HbPrinterSppStatus.QUERY)
          output.flush()
          HbPrinterSppStatus.awaitReply(socket.inputStream, HbPrinterSppStatus.waitMs(data.size))
        }
        postState {
          val operation = pendingOperation
          if (
            operation?.id != operationId ||
            operation.transport != TransportKind.SPP ||
            connectedTransport != TransportKind.SPP
          ) {
            return@postState
          }
          if (confirmed) {
            sppStatusMisses = 0
            finishPendingOperation(
              state = "completed",
              message = "经典蓝牙打印机已回应状态查询，指令已送达。",
            )
            return@postState
          }
          if (queryStatus) sppStatusMisses += 1
          finishPendingOperation(
            state = "unknown",
            message = "SPP 命令已写入 RFCOMM，但打印机没有返回确认。",
          )
        }
      } catch (error: Exception) {
        postState {
          if (pendingOperation?.id == operationId) {
            finishPendingOperation(
              state = "unknown",
              message = "SPP 写入中断，无法确认打印或开箱结果。",
            )
            clearConnectedTransport()
            connectionState = "disconnected"
            emitStatus("spp-write-disconnected")
          }
        }
      }
    }
  }

  /**
   * USB 批量传输按 16KB 切块顺序写；每块返回成功表示打印机已在 USB 协议层收下这些字节
   * （与 BLE 有应答写入同级），全部写完记 completed。任一块失败时可能已送出部分字节，
   * 一律记 unknown 并断开，绝不自动补发。
   */
  private fun startUsbWrite(data: ByteArray, operationId: String) {
    val connection = usbConnection
    val endpoint = usbEndpointOut
    if (connection == null || endpoint == null) {
      finishPendingOperation(
        state = "unknown",
        message = "USB 连接在写入前断开，无法确认结果。",
      )
      return
    }
    ioExecutor.execute {
      var offset = 0
      var interrupted = false
      try {
        while (offset < data.size) {
          val length = minOf(USB_BULK_CHUNK_BYTES, data.size - offset)
          val sent = connection.bulkTransfer(endpoint, data, offset, length, USB_BULK_TIMEOUT_MS)
          // 返回 0 也按中断处理，避免死循环。
          if (sent <= 0) {
            interrupted = true
            break
          }
          offset += sent
        }
      } catch (_: Exception) {
        interrupted = true
      }
      val sentBytes = offset
      postState {
        val operation = pendingOperation
        if (
          operation?.id != operationId ||
          operation.transport != TransportKind.USB ||
          connectedTransport != TransportKind.USB ||
          usbConnection !== connection
        ) {
          return@postState
        }
        if (!interrupted) {
          finishPendingOperation(
            state = "completed",
            message = "USB 批量传输已被打印机收下。",
          )
          return@postState
        }
        finishPendingOperation(
          state = "unknown",
          message = "USB 写入中断（已送出 $sentBytes/${data.size} 字节），无法确认打印或开箱结果。",
        )
        clearConnectedTransport()
        connectionState = "disconnected"
        emitStatus("usb-write-interrupted")
      }
    }
  }

  private fun finishPendingOperation(state: String, message: String?) {
    val operation = pendingOperation ?: return
    pendingOperation = null
    operation.timeout.cancel(false)
    pendingBleChunks.clear()
    bleReadBarrierTimer?.cancel(false)
    bleReadBarrierTimer = null
    bleReadBarrierPending = false
    val result = resultPayload(operation.id, state, message)
    operation.promise.resolve(result)
    sendEvent(
      "printerOperation",
      result + mapOf("kind" to operation.kind.wireValue),
    )
  }

  /** 只选 GAP 设备名作读屏障；没有就返回 null（见 GAP_DEVICE_NAME_UUID 的说明）。 */
  private fun findReadBarrierCharacteristic(
    services: List<BluetoothGattService>?,
  ): BluetoothGattCharacteristic? =
    services.orEmpty()
      .firstOrNull { it.uuid == GAP_SERVICE_UUID }
      ?.getCharacteristic(GAP_DEVICE_NAME_UUID)
      ?.takeIf { it.properties and BluetoothGattCharacteristic.PROPERTY_READ != 0 }

  private fun findWritableCharacteristic(
    services: List<BluetoothGattService>?,
  ): BluetoothGattCharacteristic? {
    val characteristics = services.orEmpty().flatMap { it.characteristics.orEmpty() }
    return characteristics.firstOrNull {
      it.properties and BluetoothGattCharacteristic.PROPERTY_WRITE != 0
    } ?: characteristics.firstOrNull {
      it.properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE != 0
    }
  }

  private fun parseToken(value: String): PrinterToken? {
    val normalized = value.trim()
    val transport = when {
      normalized.startsWith(BLE_PREFIX, ignoreCase = true) -> TransportKind.BLE
      normalized.startsWith(SPP_PREFIX, ignoreCase = true) -> TransportKind.SPP
      normalized.startsWith(USB_PREFIX, ignoreCase = true) -> TransportKind.USB
      else -> return null
    }
    val address = normalized.substringAfter(':').uppercase(Locale.US)
    val valid = if (transport == TransportKind.USB) {
      USB_ADDRESS_PATTERN.matches(address)
    } else {
      BluetoothAdapter.checkBluetoothAddress(address)
    }
    if (!valid) return null
    return PrinterToken(transport, address)
  }

  private fun toByteArray(bytes: List<Int>, promise: Promise): ByteArray? {
    if (bytes.any { it !in 0..255 }) {
      promise.reject(
        PrinterException(
          "PRINTER_INVALID_BYTES",
          "打印字节必须位于 0 到 255。",
        ),
      )
      return null
    }
    return ByteArray(bytes.size) { bytes[it].toByte() }
  }

  private fun encode(text: String, encoding: String): ByteArray {
    val charset = when (encoding.lowercase(Locale.US)) {
      "utf8", "utf-8" -> Charsets.UTF_8
      "gb18030" -> Charset.forName("GB18030")
      "gbk", "gb2312" -> Charset.forName("GBK")
      else -> throw PrinterException(
        "PRINTER_ENCODING_UNSUPPORTED",
        "不支持的打印文本编码：$encoding。",
      )
    }
    return try {
      text.toByteArray(charset)
    } catch (error: Exception) {
      throw PrinterException(
        "PRINTER_ENCODING_FAILED",
        "打印文本编码失败。",
        error,
      )
    }
  }

  private fun isXprinter(name: String): Boolean {
    val normalized = name.trim().lowercase(Locale.US)
    return normalized == "printer001" ||
      normalized.contains("xprinter") ||
      normalized.contains("x-printer") ||
      normalized.contains("芯烨")
  }

  private fun requireBluetoothReady(promise: Promise): BluetoothAdapter? {
    val readiness = checkBluetoothReady()
    val problem = readiness.problem
    if (problem != null) {
      promise.reject(problem)
      return null
    }
    return readiness.adapter
  }

  /** 只检查不拒绝：扫描时蓝牙不可用仍要返回 USB 打印机，由调用方决定是否报错。 */
  private fun checkBluetoothReady(): BluetoothReadiness {
    val context = appContext.reactContext?.applicationContext
    val adapter = bluetoothAdapter
    if (context == null || adapter == null) {
      return BluetoothReadiness(
        null,
        PrinterException(
          "PRINTER_BLUETOOTH_UNSUPPORTED",
          "此 Android 设备不支持蓝牙。",
        ),
      )
    }
    val missing = requiredPermissions().filter {
      context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
    }
    if (missing.isNotEmpty()) {
      return BluetoothReadiness(
        adapter,
        PrinterException(
          "PRINTER_BLUETOOTH_PERMISSION_REQUIRED",
          "缺少 Android 蓝牙权限：${missing.joinToString()}。",
        ),
      )
    }
    val enabled = try {
      adapter.isEnabled
    } catch (error: SecurityException) {
      return BluetoothReadiness(
        adapter,
        PrinterException(
          "PRINTER_BLUETOOTH_PERMISSION_REQUIRED",
          "无法读取 Android 蓝牙状态。",
          error,
        ),
      )
    }
    if (!enabled) {
      return BluetoothReadiness(
        adapter,
        PrinterException(
          "PRINTER_BLUETOOTH_POWERED_OFF",
          "蓝牙已关闭；请开启蓝牙后重试。",
        ),
      )
    }
    return BluetoothReadiness(adapter, null)
  }

  /**
   * 仅 API 30 及以下需要定位服务；API 31+ 的 BLUETOOTH_SCAN 声明了 neverForLocation，不受定位开关影响。
   * 读不到 LocationManager 时放行，避免误拦截。
   */
  private fun isScanLocationServiceReady(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return true
    val context = appContext.reactContext?.applicationContext ?: return true
    val locationManager =
      context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return true
    return runCatching { locationManager.isLocationEnabled }.getOrDefault(true)
  }

  private fun requiredPermissions(): List<String> =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      listOf(
        Manifest.permission.BLUETOOTH_SCAN,
        Manifest.permission.BLUETOOTH_CONNECT,
      )
    } else {
      listOf(Manifest.permission.ACCESS_FINE_LOCATION)
    }

  private fun statusPayload(): Map<String, Any?> {
    val adapter = bluetoothAdapter
    val context = appContext.reactContext?.applicationContext
    val hasPermission = context != null && requiredPermissions().all {
      context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED
    }
    val bluetoothEnabled = if (adapter != null && hasPermission) {
      runCatching { adapter.isEnabled }.getOrDefault(false)
    } else {
      false
    }
    // JS 侧把 supported/enabled 为假折算成「不可用」：USB 会话中或已插着打印机类设备时，
    // 蓝牙关着也照样能打印，不能让顶栏显示不可用。
    val usbHost = context != null && hasUsbHost(context)
    val usbUsable = connectedTransport == TransportKind.USB ||
      connectingToken?.transport == TransportKind.USB ||
      (usbHost && attachedUsbPrinters().any { it.printerClass })
    val enabled = bluetoothEnabled || usbUsable
    val writeMode = when {
      connectedTransport != TransportKind.BLE -> null
      bleWriteType == BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT -> "withResponse"
      bleWriteType == BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE -> "withoutResponse"
      else -> null
    }
    return mapOf(
      "supported" to (adapter != null || usbHost),
      "enabled" to enabled,
      "connection" to connectionState,
      "peripheralId" to (connectedToken ?: connectingToken)?.value,
      "writeMode" to writeMode,
    )
  }

  private fun resultPayload(
    operationId: String,
    state: String,
    message: String?,
  ): Map<String, Any?> = mapOf(
    "operationId" to operationId,
    "state" to state,
    "message" to message,
  )

  private fun emitStatus(reason: String) {
    sendEvent("printerStatus", statusPayload() + mapOf("reason" to reason))
  }

  private fun postState(promise: Promise? = null, block: () -> Unit) {
    if (destroyed.get()) {
      promise?.reject(
        PrinterException("PRINTER_MODULE_DESTROYED", "打印模块已卸载。"),
      )
      return
    }
    try {
      stateExecutor.execute {
        if (destroyed.get()) {
          promise?.reject(
            PrinterException("PRINTER_MODULE_DESTROYED", "打印模块已卸载。"),
          )
        } else {
          block()
        }
      }
    } catch (error: RejectedExecutionException) {
      promise?.reject(
        PrinterException("PRINTER_MODULE_DESTROYED", "打印模块已卸载。", error),
      )
    }
  }
}
