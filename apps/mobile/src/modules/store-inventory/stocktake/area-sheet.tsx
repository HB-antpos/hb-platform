// 区域管理：加区域、改名、换顺序、停用和删除。停用和删除各会怎么样写在按钮旁边，不再另外弹确认。
import { useState } from "react";
import { StyleSheet, Pressable, TextInput, View } from "react-native";
import { Button, IconButton, Text } from "react-native-paper";
import { useQueryClient } from "@tanstack/react-query";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { Chevron, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { storeInventoryKeys } from "../query-keys";
import { NoteCard } from "../ui";
import { createArea, deleteArea, sortAreas, updateArea } from "./api";
import { movedOrder } from "./logic";
import { useStocktakeText } from "./text";
import type { StockArea } from "./types";

const MAX_NAME_LENGTH = 50;

export function AreaSheet({ storeCode, areas, startWithAdd, onClose }: {
  storeCode: string;
  areas: readonly StockArea[];
  /** 一打开就是「新增区域」 */
  startWithAdd: boolean;
  onClose: () => void;
}) {
  const { t, tr, errorText } = useStocktakeText();
  const queryClient = useQueryClient();
  const { busy, run } = useSubmitLock();
  const [isAdding, setAdding] = useState(startWithAdd);
  const [editedGuid, setEditedGuid] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const edited = areas.find((area) => area.areaGuid === editedGuid);
  const active = areas.filter((area) => area.isActive);
  const isList = !isAdding && !edited;

  const open = (area: StockArea | null) => {
    setAdding(area === null);
    setEditedGuid(area?.areaGuid ?? "");
    setName(area?.name ?? "");
    setNote("");
    setError("");
  };
  const backToList = () => {
    setAdding(false);
    setEditedGuid("");
    setError("");
  };

  /** 改一样东西：成了就把区域重新取一份，回到列表。task 可以返回一句要告诉人的话。 */
  const change = (task: () => Promise<string | void>) => run(async () => {
    setError("");
    setNote("");
    try {
      const result = await task();
      await queryClient.invalidateQueries({ queryKey: storeInventoryKeys.overview(storeCode) });
      setNote(result || "");
      backToList();
    } catch (changeError) {
      setError(errorText(changeError));
    }
  });
  const move = (area: StockArea, step: -1 | 1) => {
    const order = movedOrder(areas, area.areaGuid, step);
    if (order) void change(() => sortAreas(storeCode, order));
  };
  const trimmed = name.trim();

  return (
    <BusinessSheet
      visible
      keepBelowStatusBar
      title={isAdding ? t("manage.add") : edited?.name ?? t("manage.title")}
      onBack={isList ? undefined : backToList}
      dismissable={!busy}
      onDismiss={onClose}
      footer={isList ? (
        <Button mode="contained" icon="plus" onPress={() => open(null)} style={packStyles.button} contentStyle={packStyles.buttonContent}>
          {t("manage.add")}
        </Button>
      ) : null}
    >
      {note ? <NoteCard>{note}</NoteCard> : null}
      {error ? <Text accessibilityLiveRegion="polite" style={packStyles.errorText}>{error}</Text> : null}

      {isList ? (
        <View>
          {areas.map((area) => (
            <View key={area.areaGuid} style={styles.row}>
              <Pressable accessibilityRole="button" onPress={() => open(area)} style={styles.name}>
                <Text numberOfLines={2} style={[styles.nameText, area.isActive ? null : styles.inactive]}>{area.name}</Text>
                {area.isActive ? null : <Text style={packStyles.muted}>{t("manage.inactive")}</Text>}
              </Pressable>
              {area.isActive ? (
                <>
                  <IconButton
                    icon="arrow-up"
                    size={20}
                    disabled={busy || area === active[0]}
                    accessibilityLabel={t("manage.moveUp", { area: area.name })}
                    onPress={() => move(area, -1)}
                    style={styles.icon}
                  />
                  <IconButton
                    icon="arrow-down"
                    size={20}
                    disabled={busy || area === active[active.length - 1]}
                    accessibilityLabel={t("manage.moveDown", { area: area.name })}
                    onPress={() => move(area, 1)}
                    style={styles.icon}
                  />
                </>
              ) : null}
              <Chevron />
            </View>
          ))}
        </View>
      ) : (
        <>
          <Text style={packStyles.muted}>{t("manage.name")}</Text>
          <TextInput
            accessibilityLabel={t("manage.name")}
            placeholder={t("manage.namePlaceholder")}
            placeholderTextColor={PACK_COLORS.textSecondary}
            value={name}
            onChangeText={setName}
            maxLength={MAX_NAME_LENGTH}
            editable={!busy}
            autoFocus={isAdding}
            style={packStyles.textInput}
          />
          <Button
            mode="contained"
            loading={busy}
            disabled={busy || !trimmed || trimmed === edited?.name}
            onPress={() => void change(async () => {
              if (edited) await updateArea(edited.areaGuid, { name: trimmed });
              else await createArea(storeCode, trimmed);
            })}
            style={packStyles.button}
            contentStyle={packStyles.buttonContent}
          >
            {edited ? t("manage.rename") : t("manage.addConfirm")}
          </Button>
        </>
      )}

      {edited ? (
        <>
          <Choice
            hint={edited.isActive ? t("manage.deactivateHint") : t("manage.reactivateHint")}
            label={edited.isActive ? t("manage.deactivate") : t("manage.reactivate")}
            disabled={busy}
            onPress={() => void change(async () => {
              await updateArea(edited.areaGuid, { isActive: !edited.isActive });
            })}
          />
          {/* 停用了又盘过的删不掉，再删一次也还是停用。 */}
          {edited.isActive || !edited.lastCountedAt ? (
            <Choice
              danger
              hint={t("manage.removeHint")}
              label={t("manage.remove")}
              disabled={busy}
              onPress={() => void change(async () => {
                const { deleted } = await deleteArea(edited.areaGuid);
                return deleted ? undefined : t("manage.keptInactive", { area: edited.name });
              })}
            />
          ) : null}
        </>
      ) : null}
      {isList && areas.length === 0 ? <Text style={packStyles.muted}>{t("areas.empty")}</Text> : null}
      {isList ? null : (
        <Button mode="text" disabled={busy} onPress={backToList} style={packStyles.button} contentStyle={packStyles.buttonContent}>
          {tr("common:actions.cancel")}
        </Button>
      )}
    </BusinessSheet>
  );
}

function Choice({ hint, label, danger = false, disabled, onPress }: {
  hint: string;
  label: string;
  danger?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <View style={styles.choice}>
      <Text style={[packStyles.muted, packStyles.flex]}>{hint}</Text>
      <Button
        mode="outlined"
        compact
        disabled={disabled}
        textColor={danger ? PACK_COLORS.danger : PACK_COLORS.action}
        onPress={onPress}
        style={packStyles.button}
        contentStyle={packStyles.buttonContent}
      >
        {label}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: PACK_COLORS.outlineMuted,
  },
  name: { flex: 1, minWidth: 0, minHeight: 52, justifyContent: "center" },
  nameText: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: PACK_COLORS.ink },
  inactive: { color: PACK_COLORS.textSecondary },
  icon: { width: 44, height: 44, margin: 0 },
  choice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PACK_COLORS.outlineMuted,
  },
});
