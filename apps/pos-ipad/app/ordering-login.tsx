import { Redirect, router, type Href } from "expo-router";
import { useTranslation } from "react-i18next";

import {
  OrderingLoginScreen,
  signInOrdering,
  useOrderingSessionStore,
} from "@/features/ordering";
import { useOrderingBleScanner } from "@/features/ordering/ordering-ble-scanner";
import { toggleAppLanguage } from "@/i18n";
import { usePosThemeVersion } from "@/ui/theme";

/** 订货登录：员工 hotbargain.vip 账号；不看设备是否注册。登录前就能配对蓝牙扫码枪。 */
export default function OrderingLoginRoute() {
  usePosThemeVersion();
  const { i18n } = useTranslation();
  const user = useOrderingSessionStore((state) => state.user);
  const signIn = useOrderingSessionStore((state) => state.signIn);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const bleScanner = useOrderingBleScanner(language);

  if (user) return <Redirect href={"/ordering" as Href} />;

  return (
    <>
      <OrderingLoginScreen
        language={language}
        onBack={() => router.dismissTo("/" as Href)}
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
