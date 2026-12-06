// 设备管家 · 平板详情：顶栏写「门店 · 厂商」和「序列号 · 在线状态」，下面五个页签：查找设备 / 状态 / 电池 / 锁机 / 指令记录。
// 默认打开「查找设备」；可选参数 tab 指定打开时停在哪个页签（收件箱「远程拍照已传回照片」、丢失模式三种通知 → 查找设备，「电池告警」→ 电池），不传或不认识的按默认页签。
// 主后台没有单台查询接口：详情从列表缓存里按设备编号取，刷新就是重读列表（和位置记录）。
import { useState, type ReactNode } from "react";
import { RefreshControl, ScrollView } from "react-native";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { Snackbar } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { BatteryTab } from "./battery-tab";
import { CommandsTab } from "./commands-tab";
import { FindDeviceTab } from "./find-device-tab";
import { useDeviceAgentAccess, useDeviceAgentDevices, useDeviceAgentPolicyVersion, useMinuteClock } from "./hooks";
import { LockTab } from "./lock-tab";
import { formatDeviceAgentTitle, getDeviceAgentConnectivityTag } from "./presentation";
import { DEVICE_AGENT_DETAIL_TABS, DEVICE_AGENT_ROUTES, deviceAgentKeys, firstParam, parseDeviceAgentDetailTab, type DeviceAgentDetailTab } from "./routes";
import { StatusTab } from "./status-tab";
import { DeviceAgentHeader, DeviceAgentLoading, DeviceAgentMessage, UnderlineTabs, deviceAgentStyles } from "./ui";

type DetailTab = DeviceAgentDetailTab;
const TABS: readonly DetailTab[] = DEVICE_AGENT_DETAIL_TABS;

export function DeviceAgentDetailScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t } = useAppTranslation("deviceAgent");
  const params = useLocalSearchParams<{ deviceId?: string | string[]; tab?: string | string[] }>();
  const deviceId = firstParam(params.deviceId);
  const access = useDeviceAgentAccess();
  const devicesQuery = useDeviceAgentDevices(access.canView);
  const policyQuery = useDeviceAgentPolicyVersion(access.canView);
  const now = useMinuteClock();
  // 只取进入时的 tab 参数作初始页签；之后切页签只改本地状态，不回写路由参数。
  const [tab, setTab] = useState<DetailTab>(() => parseDeviceAgentDetailTab(firstParam(params.tab)));
  const [message, setMessage] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(DEVICE_AGENT_ROUTES.home as Href);
  };

  // 刷新：设备行（指令状态、响铃 / 拍照状态、锁机状态）和这台的位置记录、远程照片列表、丢失案件与轨迹一起重读。
  // 立即定位、拍照后由人手动刷新，不自动轮询（与网页端一致）。
  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        devicesQuery.refetch(),
        policyQuery.refetch(),
        queryClient.invalidateQueries({ queryKey: [...deviceAgentKeys.all, "locations", deviceId] }),
        queryClient.invalidateQueries({ queryKey: [...deviceAgentKeys.all, "photos", deviceId] }),
        queryClient.invalidateQueries({ queryKey: [...deviceAgentKeys.all, "lost", deviceId] }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const device = devicesQuery.data?.find((item) => item.deviceId === deviceId) ?? null;

  const frame = (title: string, body: ReactNode, subtitle?: string | null) => (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
      <DeviceAgentHeader
        title={title}
        subtitle={subtitle}
        onBack={goBack}
        onRefresh={access.canView ? () => void refresh() : undefined}
        refreshing={refreshing || devicesQuery.isFetching}
      />
      {body}
      <Snackbar visible={message !== null} onDismiss={() => setMessage(null)} duration={4000}>
        {message ?? ""}
      </Snackbar>
    </SafeAreaView>
  );

  if (!access.canView) return frame(t("title"), <DeviceAgentMessage text={t("states.notAllowed")} />);
  if (devicesQuery.isLoading) return frame(t("title"), <DeviceAgentLoading />);
  if (!device) {
    return frame(
      t("title"),
      <DeviceAgentMessage
        text={devicesQuery.isError ? t("states.loadFailed") : t("states.notFound")}
        actionLabel={t("actions.refresh")}
        onAction={() => void refresh()}
      />,
    );
  }

  const connectivity = getDeviceAgentConnectivityTag(device, t, now);
  const subtitle = [device.serialNumber, connectivity.label].filter(Boolean).join(" · ");

  return frame(
    formatDeviceAgentTitle(device),
    <>
      <UnderlineTabs tabs={TABS.map((value) => ({ value, label: t(`tabs.${value}`) }))} value={tab} onChange={setTab} />
      <ScrollView
        contentContainerStyle={deviceAgentStyles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      >
        {tab === "find" ? <FindDeviceTab device={device} access={access} now={now} t={t} onMessage={setMessage} /> : null}
        {tab === "status" ? <StatusTab device={device} policyVersion={policyQuery.data ?? null} now={now} t={t} /> : null}
        {tab === "battery" ? <BatteryTab device={device} now={now} t={t} /> : null}
        {tab === "lock" ? <LockTab device={device} access={access} t={t} onMessage={setMessage} /> : null}
        {tab === "commands" ? <CommandsTab device={device} t={t} /> : null}
      </ScrollView>
    </>,
    subtitle,
  );
}
