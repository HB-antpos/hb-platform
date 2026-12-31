import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Text } from "react-native-paper";
import { useQueryClient } from "@tanstack/react-query";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { newClientRequestId } from "@/modules/warehouse-picking/api";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { copyCarton, reportLabelsPrinted } from "../api";
import { createRequestIdReuse, runLabelQueue } from "../batch-logic";
import { usePackPreferences } from "../pack-preferences";
import { printCartonLabel } from "../pack-print";
import { packingErrorMessage, printErrorDetail } from "../packing-errors";
import { clampCopies, clampCopyCount, newUnitDestinationForm, sameCode, toDestinationRequest } from "../packing-logic";
import {
  WAREHOUSE_OWNER_CODE,
  type DestinationFormValue,
  type PackCartonDetail,
  type PackCartonSummary,
  type PackCopyResult,
} from "../types";
import { DestinationSheet } from "./DestinationSheet";
import { CartonItemsCard } from "./ProductViews";
import { destinationText } from "./destination-text";
import { InlineAction, KeyValueRow, PACK_COLORS, Stepper, Tag, packStyles } from "./pack-ui";

/** 去向单独占一层：iOS 不能同时弹出两个并列的弹层，选去向时先收起复制弹层，选完再回来。 */
type Stage = "form" | "destination" | "result";
/** none 选了「只复制不打印」；waiting 排队等前面的打完；failed 没打出来。 */
type LabelState = "none" | "waiting" | "printing" | "printed" | "failed";

/**
 * 复制箱：照这只已封箱的箱，建几只商品和数量一样的新箱（新箱号，直接已封箱），并逐只打标签。
 * 去向每次都从默认的「本店存放」开始，不跟原箱。箱建好和标签打出来是两回事：标签没打出来箱也已经建好，结果里单独补打。
 */
export function CopyCartonSheet({
  visible,
  carton,
  onDismiss,
  onOpenCarton,
}: {
  visible: boolean;
  carton: PackCartonDetail;
  onDismiss: () => void;
  onOpenCarton: (cartonGuid: string) => void;
}) {
  const { t, language } = useAppTranslation("packing");
  const queryClient = useQueryClient();
  const smallLabel = usePackPreferences((state) => state.smallLabel);
  const ownerIsWarehouse = sameCode(carton.ownerCode, WAREHOUSE_OWNER_CODE);
  const [stage, setStage] = useState<Stage>("form");
  const [destination, setDestination] = useState<DestinationFormValue>(() => newUnitDestinationForm(ownerIsWarehouse));
  const [count, setCount] = useState(1);
  const [copies, setCopies] = useState(1);
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PackCopyResult | null>(null);
  const [labels, setLabels] = useState<Record<string, LabelState>>({});
  // 请求超时后再点一次沿用同一个号，服务端把已建好的那几只还回来，不会多建。
  const requestIds = useRef(createRequestIdReuse(newClientRequestId)).current;

  const startOver = () => {
    setStage("form");
    setDestination(newUnitDestinationForm(ownerIsWarehouse));
    setCount(1);
    setCopies(1);
    setError("");
    setResult(null);
    setLabels({});
  };
  useEffect(() => {
    if (visible) startOver();
    // 只在打开的那一刻重置；关掉再开从头填，不保留上次的只数和去向。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const markLabels = (cartons: readonly PackCartonSummary[], state: LabelState) =>
    setLabels((current) => ({ ...current, ...Object.fromEntries(cartons.map((item) => [item.cartonGuid, state])) }));

  /** 逐只打印；中途失败就停下（多半是打印机断了），这一只和后面没轮到的都标成没打出来。 */
  const printLabels = async (cartons: readonly PackCartonSummary[]) => {
    if (printing || cartons.length === 0) return;
    setPrinting(true);
    setError("");
    markLabels(cartons, "waiting");
    try {
      const queue = await runLabelQueue(cartons, {
        print: (item) => printCartonLabel(item, copies, smallLabel),
        report: (guids) => reportLabelsPrinted(guids),
        onStart: (item) => markLabels([item], "printing"),
        onPrinted: (item) => markLabels([item], "printed"),
      });
      if (queue.failed) {
        markLabels(cartons.slice(queue.printed.length), "failed");
        setError(t("print.failed", { detail: printErrorDetail(queue.failed.error) }));
      }
    } finally {
      setPrinting(false);
    }
  };

  const submit = async (print: boolean) => {
    if (saving) return;
    setSaving(true);
    setError("");
    const request = toDestinationRequest(destination);
    // 原箱改过（开箱又封箱）也算新的一次复制，不能拿回按旧数量建的那几只。
    const key = [
      carton.cartonGuid,
      carton.updatedAtUtc,
      count,
      request.destinationType,
      request.destinationCode ?? "",
      request.carrierGuid ?? "",
    ].join("|");
    let copied: PackCopyResult;
    try {
      copied = await copyCarton(carton.cartonGuid, { ...request, count, clientRequestId: requestIds.get(key) });
      requestIds.reset();
    } catch (cause) {
      setError(packingErrorMessage(cause, t, language));
      return;
    } finally {
      setSaving(false);
    }
    void queryClient.invalidateQueries({ queryKey: ["packing", "cartons"] });
    setResult(copied);
    markLabels(copied.cartons, "none");
    setStage("result");
    if (print) await printLabels(copied.cartons);
  };

  const summary = t("copy.contents", { sku: carton.skuCount, pieces: carton.pieceCount });
  const failed = result?.cartons.filter((item) => labels[item.cartonGuid] === "failed") ?? [];

  return (
    <>
      <BusinessSheet
        visible={visible && stage === "form"}
        title={t("copy.title")}
        subtitle={t("copy.subtitle", { cartonNo: carton.cartonNo })}
        onDismiss={onDismiss}
        dismissable={!saving}
        footer={
          <View style={packStyles.buttons}>
            <Button
              mode="outlined"
              disabled={saving}
              onPress={() => void submit(false)}
              style={[packStyles.button, packStyles.flexSmall]}
              labelStyle={styles.buttonLabel}
              contentStyle={packStyles.buttonContent}
            >
              {t("copy.copyOnly")}
            </Button>
            <Button
              mode="contained"
              icon="printer"
              loading={saving}
              disabled={saving}
              onPress={() => void submit(true)}
              style={[packStyles.button, packStyles.flex]}
              labelStyle={styles.iconButtonLabel}
              contentStyle={packStyles.buttonContent}
            >
              {t("copy.copyAndPrint", { count: count * copies })}
            </Button>
          </View>
        }
      >
        <View style={packStyles.sheetBody}>
          <CartonItemsCard items={carton.items} />
          <View style={packStyles.cardList}>
            <KeyValueRow
              first
              label={t("fields.destination")}
              value={destinationText(destination, t, carton.ownerCode)}
              onPress={saving ? undefined : () => setStage("destination")}
            />
            <KeyValueRow label={t("copy.count")}>
              <Stepper
                compact
                disabled={saving}
                value={count}
                onDecrease={() => setCount((current) => clampCopyCount(current - 1))}
                onIncrease={() => setCount((current) => clampCopyCount(current + 1))}
                decreaseLabel={t("copy.countDecrease")}
                increaseLabel={t("copy.countIncrease")}
                valueLabel={t("copy.countValue", { count })}
              />
            </KeyValueRow>
            <KeyValueRow label={t("copy.labelsEach")}>
              <Stepper
                compact
                disabled={saving}
                value={copies}
                onDecrease={() => setCopies((current) => clampCopies(current - 1))}
                onIncrease={() => setCopies((current) => clampCopies(current + 1))}
                decreaseLabel={t("seal.copiesDecrease")}
                increaseLabel={t("seal.copiesIncrease")}
                valueLabel={t("seal.copiesValue", { count: copies })}
              />
            </KeyValueRow>
          </View>
          <Text style={packStyles.muted}>{carton.weightKg == null ? t("copy.note") : t("copy.noteWithWeight")}</Text>
          {error ? <Text style={packStyles.errorText}>{error}</Text> : null}
        </View>
      </BusinessSheet>

      <DestinationSheet
        visible={visible && stage === "destination"}
        kind="carton"
        ownerCode={carton.ownerCode}
        title={t("copy.destinationTitle")}
        subtitle={ownerIsWarehouse ? undefined : t("destination.defaultLocalHint")}
        confirmLabel={t("actions.confirm")}
        initial={destination}
        saving={false}
        onDismiss={() => setStage("form")}
        onConfirm={(value) => {
          setDestination(value);
          setStage("form");
        }}
      />

      <BusinessSheet
        visible={visible && stage === "result" && result !== null}
        title={t("copy.doneTitle", { count: result?.cartons.length ?? 0 })}
        subtitle={t("copy.doneSubtitle", { contents: summary })}
        onDismiss={onDismiss}
        // 打印中不能关：关掉就看不到哪几张没打出来。
        dismissable={!printing}
        footer={
          <View style={packStyles.buttons}>
            <Button
              mode="outlined"
              icon="content-copy"
              disabled={printing}
              onPress={startOver}
              style={[packStyles.button, packStyles.flexSmall]}
              labelStyle={styles.iconButtonLabel}
              contentStyle={packStyles.buttonContent}
            >
              {t("copy.again")}
            </Button>
            <Button
              mode="contained"
              disabled={printing}
              onPress={onDismiss}
              style={[packStyles.button, packStyles.flex]}
              contentStyle={packStyles.buttonContent}
            >
              {t("copy.done")}
            </Button>
          </View>
        }
      >
        <View style={packStyles.sheetBody}>
          {result?.duplicate ? <Text style={packStyles.muted}>{t("copy.duplicate")}</Text> : null}
          <View style={packStyles.cardList}>
            {(result?.cartons ?? []).map((item, index) => (
              <CopiedRow
                key={item.cartonGuid}
                carton={item}
                divider={index > 0}
                state={labels[item.cartonGuid] ?? "none"}
                contents={summary}
                busy={printing}
                onOpen={() => onOpenCarton(item.cartonGuid)}
                onPrint={() => void printLabels([item])}
              />
            ))}
          </View>
          {error ? <Text style={packStyles.errorText}>{error}</Text> : null}
          {failed.length > 1 && !printing ? (
            // 打印机断开时后面几张都没打：接好以后一次补完，不用一只一只点。
            <InlineAction icon="printer" label={t("copy.reprintAll", { count: failed.length })} onPress={() => void printLabels(failed)} />
          ) : null}
        </View>
      </BusinessSheet>
    </>
  );
}

function CopiedRow({
  carton,
  divider,
  state,
  contents,
  busy,
  onOpen,
  onPrint,
}: {
  carton: PackCartonSummary;
  divider: boolean;
  state: LabelState;
  contents: string;
  busy: boolean;
  onOpen: () => void;
  onPrint: () => void;
}) {
  const { t } = useAppTranslation("packing");
  const failed = state === "failed";
  return (
    <View style={[styles.row, divider ? styles.rowDivider : null]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={carton.cartonNo}
        disabled={busy}
        onPress={onOpen}
        style={styles.rowMain}
      >
        <View style={[styles.icon, { backgroundColor: failed ? PACK_COLORS.warningBg : PACK_COLORS.successBg }]}>
          <MaterialCommunityIcons
            name="package-variant-closed"
            size={20}
            color={failed ? PACK_COLORS.warning : PACK_COLORS.success}
          />
        </View>
        <View style={styles.rowMid}>
          <Text numberOfLines={1} style={[packStyles.mono, styles.cartonNo]}>
            {carton.cartonNo}
          </Text>
          <Text numberOfLines={2} style={packStyles.muted}>
            {failed ? t("copy.labelFailed") : t("copy.rowSealed", { contents })}
          </Text>
        </View>
      </Pressable>
      {state === "printed" ? (
        <Tag tone="green" icon="check" label={t("copy.labelPrinted")} />
      ) : state === "printing" ? (
        <ActivityIndicator size={18} />
      ) : state === "waiting" ? (
        <Tag tone="gray" label={t("copy.labelWaiting")} />
      ) : (
        <Button compact mode="outlined" icon="printer" disabled={busy} onPress={onPrint} style={packStyles.button}>
          {failed ? t("copy.reprint") : t("copy.printLabel")}
        </Button>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  buttonLabel: { marginHorizontal: 10 },
  // Paper 按钮的图标自带 -16 的右边距，要靠文字左边距撑开；左边也收成 10 图标会压在字上。
  iconButtonLabel: { marginLeft: 22, marginRight: 10 },
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 8 },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  rowMain: { flex: 1, minWidth: 0, minHeight: 48, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  icon: { width: 36, height: 36, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  rowMid: { flex: 1, minWidth: 0 },
  cartonNo: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink },
});
