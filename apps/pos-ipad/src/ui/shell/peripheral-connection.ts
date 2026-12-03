/**
 * 顶栏外设胶囊的「连接方式」：设备图标后面紧跟一个小图标，表示它是怎么连上的。
 * 图标与设置页「外设」磁贴同一套（usb / bluetooth / bluetooth-transfer / keyboard-outline），
 * 店员在两处看到的一致。图标只随连接方式变，连没连上由色点和文字表示。
 */
export type PeripheralConnection = "usb" | "ble" | "spp";

/** 扫码胶囊额外的两种取法：键盘模式（USB 线枪 / 蓝牙键盘模式枪）与相机。 */
export type ScannerInputConnection = "hid" | "camera";

export type PeripheralConnectionIcon =
  | "usb"
  | "bluetooth"
  | "bluetooth-transfer"
  | "keyboard-outline"
  | "camera-outline";

export const PERIPHERAL_CONNECTION_ICON: Readonly<
  Record<PeripheralConnection | ScannerInputConnection, PeripheralConnectionIcon>
> = Object.freeze({
  usb: "usb",
  ble: "bluetooth",
  spp: "bluetooth-transfer",
  hid: "keyboard-outline",
  camera: "camera-outline",
});

/**
 * 由已保存的打印机设备 ID 推出连接方式：usb: 前缀是 USB，spp: 前缀是经典蓝牙，其余是低功耗蓝牙。
 * 只有安卓平板原生层会给出 usb: / spp:；其他设备只有低功耗蓝牙，不管 ID 写成什么都按低功耗蓝牙算
 * （与设置页「打印机」磁贴的判断一致）。没保存打印机返回 null，顶栏只显示打印机图标。
 */
export function printerConnectionOfPeripheralId(
  peripheralId: string | null | undefined,
  androidTablet: boolean,
): PeripheralConnection | null {
  const id = peripheralId?.trim().toLowerCase() ?? "";
  if (!id) return null;
  if (!androidTablet) return "ble";
  if (id.startsWith("usb:")) return "usb";
  return id.startsWith("spp:") ? "spp" : "ble";
}
