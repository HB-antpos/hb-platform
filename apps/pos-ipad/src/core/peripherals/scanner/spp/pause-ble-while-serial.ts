/**
 * 双模扫码枪切到经典蓝牙串口（SPP）后，原来的低功耗蓝牙记录仍会在后台一直重连，
 * 白占蓝牙、BLE 卡片也一直显示重连中。这里在两条记录指向同一把枪时停掉 BLE 链路。
 *
 * 只停不删：两边保存的记录都不改，在串口卡片点「忘记」后自动恢复 BLE 连接。
 * BLE 控制器的「断开」只在内存里生效、回到前台又会重试，所以要订阅状态持续生效。
 * 纯 TS；与员工 App 共享的 BLE 实现不改。
 */
import type { BleScannerStatus } from "../ble/ble-scanner-controller";
import type { SavedBleScanner } from "../ble/ble-scanner-core";

export interface PausableScanner {
  getStatus(): Pick<BleScannerStatus, "saved" | "state">;
  subscribeStatus(listener: () => void): () => void;
  disconnect(): Promise<void>;
  reconnect(): Promise<void>;
}

/** 正在连、连着或在等着重连的状态；蓝牙关闭 / 未授权等保持原样，别盖掉那些提示。 */
const ACTIVE_STATES: ReadonlySet<BleScannerStatus["state"]> = new Set([
  "connecting",
  "learning",
  "ready",
  "sleeping",
  "reconnecting",
]);

const MAC_ADDRESS = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/u;
/** 地址后四段的字符数，如 `97:2F:18:30`。 */
const MAC_TAIL_LENGTH = 11;

/**
 * 两条记录是不是同一把双模扫码枪。两种链路的地址不一定相同：EY-016Z 实测低功耗为
 * AA:FC:97:2F:18:30、经典蓝牙为 AA:FD:97:2F:18:30。后四段一致即认同一把；同批次的另一把差在后几段。
 * 别的型号若差在末段只是不停用 BLE。非 MAC 的外设 ID（iOS 的 UUID）只认整串相同。
 */
export function isSameScanner(
  ble: SavedBleScanner | null,
  serial: SavedBleScanner | null,
): boolean {
  if (ble === null || serial === null) return false;
  const left = ble.peripheralId.toUpperCase();
  const right = serial.peripheralId.toUpperCase();
  if (left === right) return true;
  return (
    MAC_ADDRESS.test(left) &&
    MAC_ADDRESS.test(right) &&
    left.slice(-MAC_TAIL_LENGTH) === right.slice(-MAC_TAIL_LENGTH)
  );
}

/** 当前由这里停掉的 BLE 服务；扫码枪卡片出现在多个页面，各自查询，不必逐层传串口服务。 */
const pausedServices = new WeakSet<object>();

/** 这个 BLE 服务是否因为同一把枪正在走串口而停用。随 BLE 状态变化一起读取即可。 */
export function isPausedForSerial(ble: object): boolean {
  return pausedServices.has(ble);
}

/** 返回退订函数。任一服务不存在（iPad、旧原生包）时什么都不做。 */
export function pauseBleWhileSerial(
  ble: PausableScanner | null,
  serial: PausableScanner | null,
): () => void {
  if (!ble || !serial) return () => undefined;
  /** 由这里停掉的 BLE 记录地址；只恢复自己停过的，不碰收银员手动断开的。 */
  let pausedId: string | null = null;
  const sync = (): void => {
    const { saved, state } = ble.getStatus();
    if (saved && isSameScanner(saved, serial.getStatus().saved)) {
      if (!ACTIVE_STATES.has(state)) return;
      pausedId = saved.peripheralId;
      // 先记标记再断开：断开会推状态，卡片重渲染时要能读到。
      pausedServices.add(ble);
      void ble.disconnect().catch(() => undefined);
      return;
    }
    if (pausedId === null) return;
    // 先清标记再重连：reconnect 会同步推状态，避免重复进入。
    const restore = saved?.peripheralId === pausedId;
    pausedId = null;
    pausedServices.delete(ble);
    if (restore) void ble.reconnect().catch(() => undefined);
  };
  const unsubscribes = [ble.subscribeStatus(sync), serial.subscribeStatus(sync)];
  sync();
  return () => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
    pausedServices.delete(ble);
  };
}
