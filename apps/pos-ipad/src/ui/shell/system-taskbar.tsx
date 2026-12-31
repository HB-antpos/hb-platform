import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  SafeAreaInsetsContext,
  type Edge,
  type Edges,
} from "react-native-safe-area-context";

import { loadRemoteAssistNativeModule } from "@/features/remote-assist/remote-assist-native";

/**
 * 设备管家管理的安卓平板：收银界面请求隐藏底部系统导航栏，连带收走压在上面的系统任务栏（底部那排图标）。
 *
 * 中文注释：
 * 1. 任务栏是原厂桌面画的，在系统里登记成「导航栏」，由前台窗口决定藏不藏。锁机时从别处上滑会把它带出来，
 *    联想的在这个状态下不会自己收，切到收银后就一直压着底部按钮；设备管家管不到收银的窗口，只能收银自己藏。
 * 2. 代价（12-07 用户已同意）：react-native-screens 藏栏用的是「滑动临时显示」，离开收银要滑两下——
 *    第一下只露出手势条，约 2 秒内再滑一下才回桌面 / 开最近任务 / 侧滑返回。
 * 3. 只在受管平板上藏：没锁机的平板任务栏几秒后自己收，而且第一次藏栏系统会弹「正在全屏查看」盖住收银
 *    （锁机状态下系统不弹）。收银读得到「由设备管家管理」，读不到「此刻是否锁着」，所以临时解锁期间也照样藏。
 * 4. 三键导航不藏：返回、主屏、最近任务按钮就在这条栏上。
 */

/**
 * 手势条与三键栏的高度分界（dp）。JS 读不到系统的导航方式，只能看这条栏占多高：
 * 手势导航联想 15、安卓 16 平板模拟器 32；三键导航手机 48、平板 56。
 */
const GESTURE_BAR_MAX_HEIGHT = 40;

/** 本机是否由设备管家管理。iPad 没有这个模块；vc22 以前的安卓包不回这个字段，都按不受管处理，一切照旧。 */
async function readManagedByDeviceAgent(): Promise<boolean> {
  const status = await loadRemoteAssistNativeModule()?.getClientStatus();
  return status?.managedByDeviceAgent === true;
}

const HiddenContext = createContext(false);
const ReservedBottomContext = createContext(0);

export type SystemTaskbarProviderProps = Readonly<{
  children: ReactNode;
  /** 可注入；默认问原生模块。读失败按不受管处理。 */
  readManaged?: () => Promise<boolean>;
}>;

export function SystemTaskbarProvider({
  children,
  readManaged = readManagedByDeviceAgent,
}: SystemTaskbarProviderProps) {
  const insets = useContext(SafeAreaInsetsContext);
  const bottom = insets?.bottom ?? 0;
  const [managed, setManaged] = useState(false);
  // 栏藏着时系统报 0，所以记住最近一次看得见时的高度；切后台、弹软键盘时系统会再报一次真实高度，
  // 店员中途改成三键导航也是靠这个发现的。
  const [barHeight, setBarHeight] = useState(bottom);
  if (bottom > 0 && bottom !== barHeight) setBarHeight(bottom);

  useEffect(() => {
    let active = true;
    readManaged().then(
      (value) => {
        if (active && value) setManaged(true);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [readManaged]);

  const hidden = managed && barHeight <= GESTURE_BAR_MAX_HEIGHT;
  // 藏着时照样留出它的位置：切后台、弹软键盘时这条栏会短暂回来，不留的话底部按钮每次都上下跳一下。
  const reservedBottom = hidden ? barHeight : 0;
  const stableInsets = useMemo(
    () =>
      insets && insets.bottom < reservedBottom
        ? { ...insets, bottom: reservedBottom }
        : insets,
    [insets, reservedBottom],
  );

  return (
    <HiddenContext.Provider value={hidden}>
      <ReservedBottomContext.Provider value={reservedBottom}>
        <SafeAreaInsetsContext.Provider value={stableInsets}>
          {children}
        </SafeAreaInsetsContext.Provider>
      </ReservedBottomContext.Provider>
    </HiddenContext.Provider>
  );
}

/** 根路由栈用：true 时请求隐藏系统导航栏。 */
export function useSystemTaskbarHidden(): boolean {
  return useContext(HiddenContext);
}

/**
 * 页面最外层 SafeAreaView 用。原生 SafeAreaView 直接读窗口、不看上面覆盖过的安全区，
 * 所以藏栏时另给它一个固定下边距，并改成「取较大值」，栏藏着、露着都是同一个高度。
 * 不藏时原样返回传入的边，iPad 和其他安卓平板不受影响。
 */
export function useStableSafeAreaProps(edges: readonly Edge[]): Readonly<{
  edges: Edges;
  reservedStyle: Readonly<{ paddingBottom: number }> | null;
}> {
  const reservedBottom = useContext(ReservedBottomContext);
  return useMemo(() => {
    if (reservedBottom <= 0) return { edges, reservedStyle: null };
    return {
      edges: {
        ...Object.fromEntries(edges.map((edge) => [edge, "additive"])),
        bottom: "maximum",
      } satisfies Edges,
      reservedStyle: { paddingBottom: reservedBottom },
    };
  }, [edges, reservedBottom]);
}
