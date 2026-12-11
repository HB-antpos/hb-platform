import { useSyncExternalStore } from "react";

/**
 * 收银端的联网状态。「离线」要分两种，能用的支付方式不一样：
 * - online：我们的服务器（POS API）实测可达；
 * - server-unreachable：设备有网络，但连不上我们的服务器——直连支付方的刷卡（Zeller、Square 直连）还能用；
 * - no-network：设备本身没有网络——只剩现金和手动刷卡；
 * - checking：还没探测出结果，不据此禁用任何方式。
 */
export type PosLinkState =
  | "checking"
  | "online"
  | "server-unreachable"
  | "no-network";

export type DeviceReachability = Readonly<{
  isConnected?: boolean | null;
  isInternetReachable?: boolean | null;
}>;

/**
 * 设备有没有网络。与付款链路发起刷卡前的检查（ExpoNetworkStatus.isOnline）用同一条规则，
 * 界面上「刷卡不可用」和实际发起时的结论才不会对不上。读不到系统网络状态时按没有网络算。
 */
export function deviceHasNetwork(device: DeviceReachability | null): boolean {
  return device?.isConnected === true && device.isInternetReachable !== false;
}

/**
 * 把设备网络状态和服务器探测结果合成联网状态。
 *
 * - 服务器实测可达 → 在线（即使系统网络状态误报）；
 * - 服务器实测不可达 → 设备有网络算「服务器断开」，否则算「没有网络」；
 * - 还没探测完 → 系统已明确断网才算「没有网络」，其余显示检查中。
 */
export function resolvePosLinkState(
  device: DeviceReachability | null,
  backendReachable: boolean | null,
): PosLinkState {
  if (backendReachable === true) return "online";
  if (backendReachable === false) {
    return deviceHasNetwork(device) ? "server-unreachable" : "no-network";
  }
  const deviceOffline =
    device?.isConnected === false ||
    (device?.isConnected !== true && device?.isInternetReachable === false);
  return deviceOffline ? "no-network" : "checking";
}

/** 经我们服务器的功能（购物券、分期、Linkly 等）此刻能不能用；检查中不拦。 */
export function isPosServerReachable(link: PosLinkState): boolean {
  return link === "online" || link === "checking";
}

/**
 * 进程内唯一的联网状态。界面层的 NetworkStatusBridge 负责写入，
 * 运行时（支付方式可用性、分期、退款）和界面都从这里读，避免各判各的。
 */
class PosLinkStateStore {
  private state: PosLinkState = "checking";
  private readonly listeners = new Set<() => void>();

  public readonly get = (): PosLinkState => this.state;

  public set(next: PosLinkState): void {
    if (next === this.state) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export const posLinkStateStore = new PosLinkStateStore();

export function usePosLinkState(): PosLinkState {
  return useSyncExternalStore(
    posLinkStateStore.subscribe,
    posLinkStateStore.get,
    posLinkStateStore.get,
  );
}
