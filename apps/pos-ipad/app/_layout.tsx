import { useKeepAwake } from "expo-keep-awake";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";

import { AppProviders } from "@/app-providers";
import "@/core/peripherals/customer-display/native";
import { PosNavigationBridge } from "@/features/navigation/pos-navigation-bridge";
import { OrderingIdleGuard } from "@/features/ordering/ordering-idle-guard";
import { ZellerAppBoundary } from "@/features/zeller-terminal/zeller-app-boundary";
import { ScannerRouteProvider } from "@/ui/scanner/scanner-route-bridge";
import {
  SystemTaskbarProvider,
  useSystemTaskbarHidden,
} from "@/ui/shell/system-taskbar";
import { usePosThemeVersion } from "@/ui/theme";

// 外接客显会创建第二个 React surface；主路由加载后显式移除启动遮罩，
// 避免原生自动隐藏通知被第二个 surface 消费后留下白色覆盖层。
void SplashScreen.hideAsync().catch(() => undefined);

export default function RootLayout() {
  usePosThemeVersion();
  // POS 在前台运行时保持屏幕常亮，避免闲置触发 iPadOS 自动锁屏。
  useKeepAwake();

  return (
    <AppProviders>
      {/* 设备管家管理的安卓平板：藏起底部系统任务栏，同时让页面下边距保持不变。 */}
      <SystemTaskbarProvider>
        <ScannerRouteProvider>
          {/* 全 App 唯一的 Zeller SDK 挂载点：默认不加载，设置里用到或运行时需要时才加载。 */}
          <ZellerAppBoundary>
            {/* 侧栏 / 面板导航桥：收银页 push，其他页 replace。 */}
            <PosNavigationBridge>
              <RootStack />
              {/* 订货账号离开订货页后接着算闲置时间，到点自动退出（不跳转页面）。 */}
              <OrderingIdleGuard />
            </PosNavigationBridge>
          </ZellerAppBoundary>
        </ScannerRouteProvider>
      </SystemTaskbarProvider>
    </AppProviders>
  );
}

/**
 * 带左侧栏的功能页在 app/(pos) 分组里共用常驻外壳，组内切页只淡入淡出内容区；
 * 根路由栈只在分组与付款、登录、注册等子流程之间切换，保留默认滑入。
 */
function RootStack() {
  const navigationBarHidden = useSystemTaskbarHidden();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        // 不藏时不传这一项（不是传 false）：react-native-screens 只要收到过值，就会在每次切页时改写系统导航栏。
        // 分组里的内层路由栈没设这一项，原生侧会沿用这里的值。
        ...(navigationBarHidden ? { navigationBarHidden } : {}),
      }}
    />
  );
}
