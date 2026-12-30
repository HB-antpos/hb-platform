import { Redirect, router, useNavigation, type Href } from "expo-router";
import { useTranslation } from "react-i18next";

import {
  isSalesShellMounted,
  OrderingLoginScreen,
  resolveOrderingLeaveHref,
  signInOrdering,
  useOrderingSessionStore,
} from "@/features/ordering";
import { useOrderingBleScanner } from "@/features/ordering/ordering-ble-scanner";
import { toggleAppLanguage } from "@/i18n";
import { usePosThemeVersion } from "@/ui/theme";

/**
 * 订货登录：员工 hotbargain.vip 账号；不看设备是否注册。登录前就能配对蓝牙扫码枪。
 *
 * 中文注释：从首页进来的点「返回」回首页；从收银页「更多 › 订货」进来的回到下面那个收银页。
 */
export default function OrderingLoginRoute() {
  usePosThemeVersion();
  const { i18n } = useTranslation();
  const user = useOrderingSessionStore((state) => state.user);
  const signIn = useOrderingSessionStore((state) => state.signIn);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const bleScanner = useOrderingBleScanner(language);
  const navigation = useNavigation();

  if (user) return <Redirect href={"/ordering" as Href} />;

  return (
    <>
      <OrderingLoginScreen
        language={language}
        onBack={() =>
          router.dismissTo(
            (resolveOrderingLeaveHref({
              intent: "back",
              salesShellMounted: isSalesShellMounted(navigation.getState()),
              cashierRoute: null,
            }) ?? "/") as Href,
          )
        }
        {...(bleScanner.openPanel ? { onOpenBleScanner: bleScanner.openPanel } : {})}
        onSignedIn={(signedIn) => {
          signIn(signedIn);
          router.replace("/ordering" as Href);
        }}
        onSwitchLanguage={() => void toggleAppLanguage()}
        signIn={(credentials) => signInOrdering(credentials)}
      />
      {bleScanner.panel}
    </>
  );
}
