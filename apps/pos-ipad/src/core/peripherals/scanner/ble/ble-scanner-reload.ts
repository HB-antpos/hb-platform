/**
 * 应用内重载（Updates.reloadAsync）前先释放蓝牙扫码枪。
 *
 * 中文注释：
 * 1. 安卓的 ble-plx 原生模块不会随 JS 重载释放连接（含休眠时挂起的系统连接请求）。
 *    不先断开，每重载一次就在同一支扫码枪上多叠一条 GATT 连接，直到进程被杀。
 * 2. 断开只是尽力而为：出错或迟迟不返回都不能挡住重载（支付配置切换、OTA 重启都走这里）。
 * 3. 重载失败时旧界面还在继续收银，要把扫码枪接回来。
 * 4. 用户手动断开的保持断开，重载后仍按保存的配置决定是否自动重连。
 */
import type { BleScannerStatus } from "./ble-scanner-controller";

export const BLE_RELEASE_BEFORE_RELOAD_TIMEOUT_MS = 2_000;

export type BleScannerReloadPort = Readonly<{
  getStatus(): Pick<BleScannerStatus, "saved" | "state">;
  disconnect(): Promise<void>;
  reconnect(): Promise<void>;
}>;

export async function reloadWithBleScannerReleased(
  scanner: BleScannerReloadPort | null,
  reload: () => Promise<void>,
  timeoutMs = BLE_RELEASE_BEFORE_RELOAD_TIMEOUT_MS,
): Promise<void> {
  const held = scanner !== null && holdsConnection(scanner) ? scanner : null;
  if (held) await settleWithin(held.disconnect(), timeoutMs);
  try {
    await reload();
  } catch (error) {
    if (held) void held.reconnect().catch(() => undefined);
    throw error;
  }
}

function holdsConnection(scanner: BleScannerReloadPort): boolean {
  const status = scanner.getStatus();
  return status.saved !== null && status.state !== "disconnected";
}

/** 等 operation 结束（成功或失败都算），最多等 timeoutMs。 */
function settleWithin(operation: Promise<unknown>, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    operation.then(done, done);
  });
}
