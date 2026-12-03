package expo.modules.hbhidkeys

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.input.InputManager
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.InputDevice
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal const val INPUT_DEVICE_EVENT_NAME = "onInputDeviceEvent"

/** logcat 标签。只记设备增删与编号，不记任何按键内容。 */
private const val INPUT_LOG_TAG = "HBInputDevices"

/**
 * 安卓平板：记录输入设备与 USB 设备的插拔，用来判断「扫码枪失效、要重新插拔」是不是链路自己掉了。
 *
 * 两路来源互为对照：
 * - InputManager：系统眼里的键盘类设备增删改，USB 和蓝牙键盘模式扫码枪都在内；
 * - USB 插拔广播：能看出是单把枪掉线还是整个扩展坞一起掉，扫码枪若以非键盘模式重新枚举也能看到。
 *
 * 只监听、只上报，不读按键、不改变任何输入行为；任何异常都在本模块内吞掉，不能影响收银。
 * 扫码拦截（HBHidKeysModule）是另一回事，两个模块互不依赖。
 */
class HBInputDevicesModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())

  /** 以下状态只在主线程读写。 */
  private val tracker = HBInputDeviceTracker()
  private var registeredContext: Context? = null

  /** JS 是否还要事件；注册动作排到主线程执行时据此决定还要不要做。 */
  @Volatile
  private var wanted = false

  private val deviceListener = object : InputManager.InputDeviceListener {
    override fun onInputDeviceAdded(deviceId: Int) {
      guarded { emitInputDevice("added", tracker.added(snapshotOf(deviceId))) }
    }

    override fun onInputDeviceChanged(deviceId: Int) {
      guarded { emitInputDevice("changed", tracker.changed(snapshotOf(deviceId))) }
    }

    override fun onInputDeviceRemoved(deviceId: Int) {
      guarded { emitInputDevice("removed", tracker.removed(deviceId)) }
    }
  }

  private val usbReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      guarded {
        val type = when (intent?.action) {
          UsbManager.ACTION_USB_DEVICE_ATTACHED -> "usb-attached"
          UsbManager.ACTION_USB_DEVICE_DETACHED -> "usb-detached"
          else -> return@guarded
        }
        val device = usbDeviceFrom(intent) ?: return@guarded
        emitUsbDevice(type, device)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("HBInputDevices")

    Events(INPUT_DEVICE_EVENT_NAME)

    // 当前在场的设备清单；与是否已开始监听无关。
    Function("getInputDevices") {
      currentDevices().filter { it.relevant }.map { devicePayload(it) }
    }

    // 全部 USB 设备（含打印机、集线器）：扫码枪和打印机同时消失就指向共用的扩展坞或供电。
    Function("getUsbDevices") {
      currentUsbDevices().map { usbPayload(it) }
    }

    OnStartObserving {
      wanted = true
      mainHandler.post { guarded { startObserving() } }
    }

    OnStopObserving {
      wanted = false
      mainHandler.post { guarded { stopObserving() } }
    }

    // JS 重载时必须拆掉监听，否则旧实例的监听会一直叠着。
    OnDestroy {
      wanted = false
      mainHandler.post { guarded { stopObserving() } }
    }
  }

  private fun startObserving() {
    if (!wanted || registeredContext != null) return
    val context = appContext.reactContext?.applicationContext ?: return
    val inputManager = context.getSystemService(Context.INPUT_SERVICE) as? InputManager ?: return

    tracker.reset(currentDevices())
    inputManager.registerInputDeviceListener(deviceListener, mainHandler)
    registeredContext = context

    val filter = IntentFilter().apply {
      addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
      addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
    }
    // 两个都是系统广播，NOT_EXPORTED 仍收得到，且不接受其他 App 伪造。
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(usbReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("DEPRECATION")
      context.registerReceiver(usbReceiver, filter)
    }
  }

  private fun stopObserving() {
    val context = registeredContext ?: return
    registeredContext = null
    (context.getSystemService(Context.INPUT_SERVICE) as? InputManager)
      ?.unregisterInputDeviceListener(deviceListener)
    // USB 广播可能没注册成功，反注册会抛异常，单独兜住。
    runCatching { context.unregisterReceiver(usbReceiver) }
  }

  private fun currentDevices(): List<HBInputDeviceSnapshot> =
    InputDevice.getDeviceIds().toList().mapNotNull(::snapshotOf)

  private fun snapshotOf(deviceId: Int): HBInputDeviceSnapshot? {
    val device = InputDevice.getDevice(deviceId) ?: return null
    return HBInputDeviceSnapshot(
      deviceId = device.id,
      name = device.name.orEmpty(),
      vendorId = device.vendorId,
      productId = device.productId,
      descriptor = device.descriptor.orEmpty(),
      sources = device.sources,
      keyboard = device.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC,
      external = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) device.isExternal else null,
      virtual = device.isVirtual,
    )
  }

  private fun currentUsbDevices(): List<UsbDevice> {
    val context = appContext.reactContext?.applicationContext ?: return emptyList()
    val manager = context.getSystemService(Context.USB_SERVICE) as? UsbManager ?: return emptyList()
    // 列清单不需要 USB 授权。
    return manager.deviceList.values.toList()
  }

  private fun devicePayload(device: HBInputDeviceSnapshot): Map<String, Any?> = mapOf(
    "deviceId" to device.deviceId,
    "name" to device.name,
    "vendorId" to device.vendorId,
    "productId" to device.productId,
    "descriptor" to device.descriptor,
    "sources" to device.sources,
    "keyboard" to device.keyboard,
    "isExternal" to device.external,
  )

  private fun usbPayload(device: UsbDevice): Map<String, Any?> = mapOf(
    // productName 不需要 USB 授权；序列号需要授权，这里不读。
    "name" to (device.productName ?: ""),
    "vendorId" to device.vendorId,
    "productId" to device.productId,
    "deviceName" to device.deviceName,
    "deviceClass" to device.deviceClass,
    // 接口类别：3 = 键盘类（HID）、7 = 打印机、2 / 10 = 串口类、9 = 集线器。
    "interfaceClasses" to (0 until device.interfaceCount).map { device.getInterface(it).interfaceClass },
  )

  private fun emitInputDevice(type: String, device: HBInputDeviceSnapshot?) {
    if (device == null) return
    Log.i(INPUT_LOG_TAG, "$type deviceId=${device.deviceId} vid=${device.vendorId} pid=${device.productId}")
    emit(type, devicePayload(device))
  }

  private fun emitUsbDevice(type: String, device: UsbDevice) {
    Log.i(INPUT_LOG_TAG, "$type path=${device.deviceName} vid=${device.vendorId} pid=${device.productId}")
    emit(type, usbPayload(device))
  }

  private fun emit(type: String, fields: Map<String, Any?>) {
    sendEvent(
      INPUT_DEVICE_EVENT_NAME,
      fields + mapOf("type" to type, "occurredAtMs" to System.currentTimeMillis().toDouble()),
    )
  }

  private fun usbDeviceFrom(intent: Intent): UsbDevice? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
    }

  /** 诊断旁路：这里抛出的任何异常都不能带崩主线程。 */
  private inline fun guarded(block: () -> Unit) {
    try {
      block()
    } catch (error: Throwable) {
      Log.w(INPUT_LOG_TAG, "input device monitor failed: ${error.javaClass.simpleName}")
    }
  }
}
