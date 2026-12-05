import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Chip, Text } from "react-native-paper";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { appDownloadsApi } from "./api";
import { fmt, type Copy } from "./copy";
import { mergeDevicePages } from "./ota-assignments-logic";
import type { IpadOtaTargetDevice, PosOtaPlatform } from "./types";
import { LabeledInput, Pill, RadioCard, TextLink, ui } from "./ui";

const PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 300;

interface DeviceListState {
  items: IpadOtaTargetDevice[];
  total: number;
  page: number;
  loading: boolean;
  failed: boolean;
}

const EMPTY_STATE: DeviceListState = {
  items: [],
  total: 0,
  page: 0,
  loading: false,
  failed: false,
};

/**
 * 大屏收银设备候选（服务端分页搜索）：OTA 覆盖选目标设备、安卓平板原生策略选灰度设备共用。
 * 关键字防抖后重新从第 1 页取；用请求序号丢弃过期响应，避免慢请求覆盖新的搜索结果。
 */
export function useTargetDevices(
  platform: PosOtaPlatform,
  storeGuid: string | null,
  enabled: boolean,
) {
  const [keyword, setKeyword] = useState("");
  const [debounced, setDebounced] = useState("");
  const [state, setState] = useState<DeviceListState>(EMPTY_STATE);
  const sequence = useRef(0);

  useEffect(() => {
    const timer = setTimeout(
      () => setDebounced(keyword.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [keyword]);

  const load = useCallback(
    async (page: number, append: boolean) => {
      const current = ++sequence.current;
      setState((old) =>
        append
          ? { ...old, loading: true, failed: false }
          : { ...EMPTY_STATE, loading: true },
      );
      try {
        const result = await appDownloadsApi.getIpadOtaTargetDevices(platform, {
          storeGuid,
          keyword: debounced,
          page,
          pageSize: PAGE_SIZE,
        });
        if (current !== sequence.current) return;
        setState((old) => ({
          items: append
            ? mergeDevicePages(old.items, result.items)
            : result.items,
          total: result.total,
          page,
          loading: false,
          failed: false,
        }));
      } catch {
        if (current !== sequence.current) return;
        setState((old) => ({ ...old, loading: false, failed: true }));
      }
    },
    [platform, storeGuid, debounced],
  );

  useEffect(() => {
    if (enabled) void load(1, false);
    // 关闭（弹层收起 / 切走）时作废在途请求，并清掉旧列表和关键字，下次打开从头搜。
    else {
      sequence.current += 1;
      setState(EMPTY_STATE);
      setKeyword("");
    }
  }, [enabled, load]);

  return {
    keyword,
    setKeyword,
    ...state,
    hasMore: state.items.length < state.total,
    loadMore: () => void load(state.page + 1, true),
    // 翻页失败重试翻页；首屏失败从第 1 页重来。
    retry: () =>
      void (state.items.length ? load(state.page + 1, true) : load(1, false)),
  };
}

export type TargetDevices = ReturnType<typeof useTargetDevices>;

function deviceTitle(device: IpadOtaTargetDevice) {
  return [device.systemDeviceNumber, device.storeName ?? device.storeCode]
    .filter(Boolean)
    .join(" · ");
}

/**
 * 设备候选列表：搜索框 + 结果 + 加载更多。
 * 单选（OTA 覆盖）用单选卡片，带在线状态、备注和当前版本；多选（安卓平板灰度）用可勾选的芯片。
 */
export function TargetDeviceList({
  devices,
  multiple,
  isSelected,
  onPress,
  copy,
  disabled,
}: {
  devices: TargetDevices;
  multiple?: boolean;
  isSelected: (deviceRegistrationId: number) => boolean;
  onPress: (device: IpadOtaTargetDevice) => void;
  copy: Copy;
  disabled?: boolean;
}) {
  return (
    <View style={styles.group}>
      <LabeledInput
        label={copy.devicePicker.search}
        value={devices.keyword}
        onChangeText={devices.setKeyword}
      />
      {multiple ? (
        <View style={styles.chips}>
          {devices.items.map((device) => (
            <Chip
              key={device.deviceRegistrationId}
              selected={isSelected(device.deviceRegistrationId)}
              showSelectedCheck
              disabled={disabled}
              onPress={() => onPress(device)}
              style={styles.chip}
            >
              {[device.systemDeviceNumber, device.storeCode, device.remarks]
                .filter(Boolean)
                .join(" · ")}
            </Chip>
          ))}
        </View>
      ) : (
        <View accessibilityRole="radiogroup" style={styles.group}>
          {devices.items.map((device) => (
            <RadioCard
              key={device.deviceRegistrationId}
              selected={isSelected(device.deviceRegistrationId)}
              disabled={disabled}
              onPress={() => onPress(device)}
              title={deviceTitle(device)}
              meta={
                [
                  device.remarks,
                  device.appVersion
                    ? fmt(copy.devicePicker.version, {
                        version: device.appVersion,
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
              badge={
                <Pill
                  label={
                    device.isOnline
                      ? copy.devicePicker.online
                      : copy.devicePicker.offline
                  }
                  tone={device.isOnline ? "success" : "neutral"}
                />
              }
            />
          ))}
        </View>
      )}
      {devices.loading ? (
        <ActivityIndicator color={HB_COLORS.action} style={styles.loading} />
      ) : devices.failed ? (
        <View style={ui.headRow}>
          <Text style={[ui.error, ui.flexText]}>
            {copy.devicePicker.loadFailed}
          </Text>
          <TextLink label={copy.actions.retry} onPress={devices.retry} />
        </View>
      ) : !devices.items.length ? (
        <Text style={ui.muted}>{copy.devicePicker.empty}</Text>
      ) : devices.hasMore ? (
        <TextLink
          icon="chevron-down"
          label={fmt(copy.devicePicker.loadMore, {
            loaded: devices.items.length,
            total: devices.total,
          })}
          onPress={devices.loadMore}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: HB_SPACING.xs },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  chip: { backgroundColor: HB_COLORS.white },
  loading: { marginVertical: HB_SPACING.sm },
});
