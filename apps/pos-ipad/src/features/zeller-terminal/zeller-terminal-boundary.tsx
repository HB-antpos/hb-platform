import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { View } from "react-native";

import type { ZellerHideSdkUiControl } from "./zeller-hide-sdk-ui";
import { createReconnectingZellerTerminal } from "./zeller-terminal-reconnect";

import type { ZellerProbeTerminal } from "@/features/zeller-probe/zeller-probe-runner";
import {
  ZellerSdkHost,
  type ZellerSdkHostState,
  type ZellerSdkVendor,
} from "@/features/zeller-probe/zeller-sdk-host";
import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

/**
 * 给一整个页面提供 Zeller 终端：页面里任何位置的组件都可以用 useZellerTerminalBoundary() 取到 SDK 客户端。
 *
 * 中文注释：为什么不能把 SDK 的 Provider 直接包在用到它的那张卡片外面——
 * 1. SDK 的登录 / 刷卡窗口是 Provider 自己渲染的绝对定位弹层，铺满 Provider 所在的容器。
 *    包在卡片外面，窗口就会被挤在卡片（还在滚动区）里；所以 Provider 必须挂在整页的根上。
 * 2. 又不能在 SDK 加载好之后才把页面「包进」Provider：那会改变组件树结构，整页重新挂载，页面状态全丢。
 *    所以这里让 SDK 作为页面的「兄弟节点」挂在同一个根容器里，页面本身的位置始终不变。
 * 3. SDK 只在有组件调用 activate() 之后才加载（它的入口会替换全局 URL，还会触碰 5 个原生库），
 *    不打开 Zeller 页签的人完全不受影响。
 */

export type ZellerTerminalBoundaryState = ZellerSdkHostState | Readonly<{ status: "idle" }>;

export type ZellerTerminalBoundaryValue = Readonly<{
  state: ZellerTerminalBoundaryState;
  /** 开始加载 SDK；重复调用无副作用。 */
  activate(): void;
  /** 打开网络检测页；页面没有提供时为 undefined。 */
  onOpenNetworkCheck?: () => void;
  /** 设置页是否显示 Zeller 页签（配对与启用）。正式构建暂不显示。 */
  settingsTabAvailable: boolean;
  /** 「收款时不弹出 Zeller 窗口」开关；界面测试直接提供上下文时可以不给。 */
  hideSdkUi?: ZellerHideSdkUiControl;
}>;

/** 重新加载 SDK 时等新客户端就绪的上限；正常只要一次渲染。到点也放行，不能让收款一直占着 SDK。 */
const RELOAD_WAIT_MS = 3_000;

const ZellerTerminalContext = createContext<ZellerTerminalBoundaryValue | null>(null);

/**
 * 直接提供一个现成的 Zeller 终端状态，不加载 SDK。给界面测试用；
 * 正式代码一律用 ZellerTerminalBoundary。
 */
export const ZellerTerminalBoundaryContext = ZellerTerminalContext;

/** 不在 ZellerTerminalBoundary 之内时返回 null：调用方据此隐藏 Zeller 相关界面。 */
export function useZellerTerminalBoundary(): ZellerTerminalBoundaryValue | null {
  return useContext(ZellerTerminalContext);
}

export type ZellerTerminalBoundaryProps = Readonly<{
  vendor: ZellerSdkVendor;
  onOpenNetworkCheck?: () => void;
  settingsTabAvailable: boolean;
  hideSdkUi?: ZellerHideSdkUiControl;
  children: ReactNode;
}>;

export function ZellerTerminalBoundary({
  vendor,
  onOpenNetworkCheck,
  settingsTabAvailable,
  hideSdkUi,
  children,
}: ZellerTerminalBoundaryProps) {
  usePosThemeVersion();
  const [active, setActive] = useState(false);
  const [state, setState] = useState<ZellerTerminalBoundaryState>({ status: "idle" });
  const activate = useCallback(() => setActive(true), []);
  // 换一代就重建 SDK 的 Provider；页面是它的兄弟节点，不会跟着重新挂载。
  const [generation, setGeneration] = useState(0);
  const client = useRef<ZellerProbeTerminal | null>(null);
  const clientMounted = useRef<(() => void) | null>(null);

  // 中文注释：SDK 的 useTerminal() 每次渲染都可能返回新对象，重新加载后更是换了一个。
  // 所以对外只给一个身份不变的代理，方法调用时再转给当前最新的客户端。
  const terminal = useMemo(
    () =>
      createReconnectingZellerTerminal({
        current: () => {
          if (client.current === null) throw new Error("Zeller SDK is not ready");
          return client.current;
        },
        reload: () =>
          new Promise<void>((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              clientMounted.current = null;
              resolve();
            };
            const timer = setTimeout(finish, RELOAD_WAIT_MS);
            clientMounted.current = finish;
            setGeneration((value) => value + 1);
          }),
      }),
    [],
  );
  const onClient = useCallback((next: ZellerProbeTerminal) => {
    client.current = next;
  }, []);
  const onClientMounted = useCallback(() => clientMounted.current?.(), []);

  const value = useMemo<ZellerTerminalBoundaryValue>(
    () => ({
      state,
      activate,
      settingsTabAvailable,
      ...(onOpenNetworkCheck ? { onOpenNetworkCheck } : {}),
      ...(hideSdkUi ? { hideSdkUi } : {}),
    }),
    [activate, hideSdkUi, onOpenNetworkCheck, settingsTabAvailable, state],
  );

  return (
    <ZellerTerminalContext.Provider value={value}>
      <View style={styles.root}>
        {children}
        {active ? (
          <ZellerSdkHost generation={generation} vendor={vendor}>
            {(hostState) => (
              <PublishHostState
                onChange={setState}
                onClient={onClient}
                onClientMounted={onClientMounted}
                state={hostState}
                terminal={terminal}
              />
            )}
          </ZellerSdkHost>
        ) : null}
      </View>
    </ZellerTerminalContext.Provider>
  );
}

/**
 * 把 SDK 的状态和当前客户端上报给 boundary。
 *
 * 中文注释：对外上报的是 boundary 给的固定代理，不是 SDK 每次渲染返回的新对象；原样上报的话，
 * 「上报 → boundary 重新渲染 → 又拿到新对象 → 再上报」会死循环。
 */
function PublishHostState({
  state,
  terminal,
  onChange,
  onClient,
  onClientMounted,
}: Readonly<{
  state: ZellerSdkHostState;
  terminal: ZellerProbeTerminal;
  onChange: (state: ZellerTerminalBoundaryState) => void;
  onClient: (client: ZellerProbeTerminal) => void;
  /** SDK 的 Provider 每重建一次，就绪后调用一次。 */
  onClientMounted: () => void;
}>) {
  const client = state.status === "ready" ? state.terminal : null;
  // 用 layout effect：必须早于下面的「就绪」上报，等待重新加载的调用拿到的才是新客户端。
  useLayoutEffect(() => {
    if (client) onClient(client);
  }, [client, onClient]);

  const status = state.status;
  const reason = state.status === "failed" ? state.reason : null;
  useEffect(() => {
    if (status === "ready") {
      onChange({ status: "ready", terminal });
      onClientMounted();
    } else if (status === "failed") onChange({ status: "failed", reason: reason ?? "" });
    else onChange({ status: "loading" });
  }, [onChange, onClientMounted, reason, status, terminal]);

  return null;
}

const styles = createPosStyles((colors) => ({
  root: { flex: 1 },
}));
