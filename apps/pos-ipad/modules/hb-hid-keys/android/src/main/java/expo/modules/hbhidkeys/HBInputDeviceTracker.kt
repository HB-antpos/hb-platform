package expo.modules.hbhidkeys

/**
 * 一个输入设备在某一时刻可记录的属性。只放排查「扫码枪是不是掉线了」用得上的字段，不含任何按键内容。
 */
internal data class HBInputDeviceSnapshot(
  val deviceId: Int,
  val name: String,
  val vendorId: Int,
  val productId: Int,
  /** 系统给的稳定标识：插拔后 deviceId 会变，它不变，用来认出是不是同一把枪。 */
  val descriptor: String,
  val sources: Int,
  /** 带字母区的键盘类设备；键盘模式（HID）扫码枪即此类。 */
  val keyboard: Boolean,
  /** 系统认定的外接设备；Android 10 以下系统不提供，为 null。 */
  val external: Boolean?,
  /** 系统自带的虚拟输入设备。 */
  val virtual: Boolean,
) {
  /**
   * 只记外接设备和键盘类设备。内置触摸屏、音量键和虚拟键盘与扫码枪掉线无关，只会刷屏。
   * 键盘类即使没被系统标成外接也记，避免个别机型把 USB 枪认成内置后整段漏记。
   */
  val relevant: Boolean
    get() = !virtual && (external == true || keyboard)
}

/**
 * 记住当前在场的设备。设备移除后系统已经查不到它的名字和厂商号，只能用移除前记下的那份。
 * 只在主线程读写，不做加锁。
 */
internal class HBInputDeviceTracker {
  private val known = LinkedHashMap<Int, HBInputDeviceSnapshot>()

  fun reset(devices: List<HBInputDeviceSnapshot>) {
    known.clear()
    devices.filter { it.relevant }.forEach { known[it.deviceId] = it }
  }

  /** 返回要上报的设备；不相关或已经查不到时返回 null。 */
  fun added(device: HBInputDeviceSnapshot?): HBInputDeviceSnapshot? = remember(device)

  fun changed(device: HBInputDeviceSnapshot?): HBInputDeviceSnapshot? = remember(device)

  /** 返回移除前记下的设备；从没记过（不相关的设备）返回 null。 */
  fun removed(deviceId: Int): HBInputDeviceSnapshot? = known.remove(deviceId)

  private fun remember(device: HBInputDeviceSnapshot?): HBInputDeviceSnapshot? {
    if (device == null || !device.relevant) return null
    known[device.deviceId] = device
    return device
  }
}
