import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { playScanFeedbackSound } from "@/modules/scanner/scan-sound";
import { useHidBarcodeScanner } from "@/modules/scanner/use-hid-barcode-scanner";
import { ProductThumb } from "@/modules/warehouse-picking/components/ProductThumb";
import { MONO_FONT, PICK_COLORS } from "@/modules/warehouse-picking/components/pick-theme";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { fetchCasePieces, rememberCasePieces } from "./api";
import { createQuantityPadState, pressQuantityPadKey, quantityPadValue, type QuantityPadKey } from "./quantity-pad";

export type QuantityPadMode = "add" | "replace";

const MAX_PIECES = 100000;
const NOTICE_MS = 2500;
/** 小屏扫码机：按键和间距收紧，键盘和确认按钮要在一屏里放得下。 */
const COMPACT_HEIGHT = 720;
const KEY_ROWS: readonly (readonly QuantityPadKey[])[] = [
  ["1", "2", "3"],
  ["4", "5", "6"],
  ["7", "8", "9"],
  ["clear", "0", "backspace"],
];

export interface QuantityPadSheetProps {
  title: string;
  product: { name: string; codes?: string | null; image?: string | null; note?: string | null };
  /** 扫到的外箱箱码；有值时自动填上次记住的件数，并可勾选记住这次的。 */
  caseCode?: string | null;
  /** 已经有几件；0 = 没有，不显示「已有 + 本次 =」。 */
  existing: number;
  /** 预填的本次件数；null = 必须自己输（箱码上没有件数，不能当成 1 件）。 */
  initialQuantity: number | null;
  labels: { existing: string; quantity: string; total: string };
  /** 传了才显示累加 / 覆盖切换；扫箱码时不传，箱码只能是往上加。 */
  modes?: { label: string; add: string; replace: string; replaceTotal: string; initial: QuantityPadMode };
  /** 商品下面、算式上面多放一块内容（装箱时选套装的子项）；不传就什么都不多画。 */
  extra?: ReactNode;
  confirmLabel: (value: { quantity: number; total: number; mode: QuantityPadMode }) => string;
  saving?: boolean;
  errorMessage?: string | null;
  onDismiss: () => void;
  onConfirm: (value: { quantity: number; mode: QuantityPadMode }) => void;
}

/**
 * 扫码后输件数：数字键盘直接画在弹层里，不用点输入框，也不会弹出系统键盘。
 * 装箱、拣货、订货共用。每次打开都要重新挂载（调用方按扫码换 key），输入状态不跨商品保留。
 */
export function QuantityPadSheet({
  title,
  product,
  caseCode = null,
  existing,
  initialQuantity,
  labels,
  modes,
  extra,
  confirmLabel,
  saving = false,
  errorMessage,
  onDismiss,
  onConfirm,
}: QuantityPadSheetProps) {
  const { t } = useAppTranslation("common");
  const compact = useWindowDimensions().height < COMPACT_HEIGHT;
  const [pad, setPad] = useState(() => createQuantityPadState(initialQuantity));
  const [pickedMode, setMode] = useState<QuantityPadMode>(modes?.initial ?? "add");
  // 没有累加 / 覆盖切换时一律按累加：弹层开着时切换可以消失（换到箱里还没有的子项），之前选的「覆盖」不能留着生效。
  const mode: QuantityPadMode = modes ? pickedMode : "add";
  const [remember, setRemember] = useState(true);
  const [remembered, setRemembered] = useState<number | null>(null);
  const [noticeVisible, setNoticeVisible] = useState(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 已经开始输了，晚到的「上次件数」就不能再盖掉他输的数。
  const touchedRef = useRef(false);

  useEffect(() => {
    if (!caseCode) return;
    const controller = new AbortController();
    void fetchCasePieces(caseCode, controller.signal).then((pieces) => {
      if (controller.signal.aborted || pieces == null) return;
      setRemembered(pieces);
      if (!touchedRef.current) setPad(createQuantityPadState(pieces));
    });
    return () => controller.abort();
  }, [caseCode]);

  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  // 没确认又扫了一枪：响一声提示，条码由隐藏输入框收走，不会混进数量，也不会触发按钮。
  const hid = useHidBarcodeScanner({
    textInputOnly: true,
    onScan: () => {
      playScanFeedbackSound("blocked");
      setNoticeVisible(true);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = setTimeout(() => setNoticeVisible(false), NOTICE_MS);
    },
  });

  const press = (key: QuantityPadKey) => {
    if (saving) return;
    touchedRef.current = true;
    setPad((current) => pressQuantityPadKey(current, key));
  };

  const quantity = quantityPadValue(pad);
  const total = quantity == null ? null : mode === "replace" ? quantity : existing + quantity;
  const valid = quantity != null && total != null && total <= MAX_PIECES;
  const replacing = mode === "replace";
  const submit = () => {
    if (!valid || quantity == null || saving) return;
    if (caseCode && remember && quantity !== remembered) void rememberCasePieces(caseCode, quantity);
    onConfirm({ quantity, mode });
  };

  const input = (
    <View style={styles.term}>
      <View
        accessible
        accessibilityLabel={`${replacing ? modes?.replaceTotal : labels.quantity} ${quantity ?? t("quantityPad.empty")}`}
        accessibilityLiveRegion="polite"
        style={[styles.input, compact ? styles.inputCompact : null]}
      >
        <Text numberOfLines={1} style={[styles.termValue, styles.inputText, pad.pristine ? styles.inputSelected : null]}>
          {pad.text}
        </Text>
        {pad.pristine ? null : <View style={styles.caret} />}
      </View>
      <Text numberOfLines={1} style={[styles.termLabel, styles.inputLabel]}>
        {replacing ? modes?.replaceTotal : labels.quantity}
      </Text>
    </View>
  );

  return (
    <BusinessSheet
      visible
      title={title}
      onDismiss={onDismiss}
      dismissable={!saving}
      footer={
        <View style={styles.buttons}>
          <Button mode="outlined" disabled={saving} onPress={onDismiss} style={[styles.button, styles.cancel]} contentStyle={styles.buttonContent}>
            {t("actions.cancel")}
          </Button>
          <Button
            mode="contained"
            loading={saving}
            disabled={!valid || saving}
            onPress={submit}
            style={[styles.button, styles.confirm]}
            contentStyle={styles.buttonContent}
          >
            {valid && quantity != null && total != null ? confirmLabel({ quantity, total, mode }) : t("quantityPad.enterFirst")}
          </Button>
        </View>
      }
    >
      <View style={[styles.body, compact ? styles.bodyCompact : null]}>
        <View style={styles.product}>
          <ProductThumb uri={product.image ?? null} size={compact ? 44 : 52} />
          <View style={styles.productMid}>
            <Text numberOfLines={compact ? 1 : 2} style={styles.productName}>
              {product.name}
            </Text>
            {product.codes ? (
              <Text numberOfLines={1} style={styles.productCodes}>
                {product.codes}
              </Text>
            ) : null}
            {product.note ? <Text style={styles.termLabel}>{product.note}</Text> : null}
          </View>
          {noticeVisible ? (
            // 盖在商品这一行上：不把下面的按键顶下去，免得正要按的键换了位置。
            <View accessibilityLiveRegion="assertive" style={styles.notice}>
              <MaterialCommunityIcons name="volume-high" size={20} color={PICK_COLORS.white} />
              <Text style={styles.noticeText}>{t("quantityPad.finishFirst")}</Text>
            </View>
          ) : null}
        </View>

        {caseCode ? (
          <View style={styles.caseChip}>
            <MaterialCommunityIcons name="barcode-scan" size={16} color={PICK_COLORS.warningText} />
            <Text numberOfLines={1} style={styles.caseChipText}>
              {t("quantityPad.caseCode", { code: caseCode })}
            </Text>
          </View>
        ) : null}

        {extra}

        {modes ? (
          <View accessibilityRole="tablist" accessibilityLabel={modes.label} style={styles.segment}>
            {(["add", "replace"] as const).map((option, index) => (
              <Pressable
                key={option}
                accessibilityRole="tab"
                accessibilityState={{ selected: mode === option }}
                disabled={saving}
                onPress={() => setMode(option)}
                style={[styles.segmentItem, index > 0 ? styles.segmentDivider : null, mode === option ? styles.segmentActive : null]}
              >
                <Text style={[styles.segmentText, mode === option ? styles.segmentTextActive : null]}>
                  {option === "add" ? modes.add : modes.replace}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        <View style={[styles.equation, compact ? styles.equationCompact : null]}>
          {existing > 0 ? (
            <>
              <View style={styles.term}>
                <Text numberOfLines={1} style={[styles.termValue, styles.termPlain, replacing ? styles.termStruck : null]}>
                  {existing}
                </Text>
                <Text numberOfLines={1} style={styles.termLabel}>
                  {labels.existing}
                </Text>
              </View>
              {replacing ? (
                <MaterialCommunityIcons name="arrow-right" size={20} color={PICK_COLORS.inkMuted} />
              ) : (
                <Text style={styles.operator}>+</Text>
              )}
              {input}
              {replacing ? null : (
                <>
                  <Text style={styles.operator}>=</Text>
                  <View style={styles.term}>
                    <Text numberOfLines={1} style={[styles.termValue, styles.termPlain, styles.termResult]}>
                      {total ?? "—"}
                    </Text>
                    <Text numberOfLines={1} style={styles.termLabel}>
                      {labels.total}
                    </Text>
                  </View>
                </>
              )}
            </>
          ) : (
            input
          )}
        </View>

        <View style={styles.keys}>
          {KEY_ROWS.map((row) => (
            <View key={row[0]} style={styles.keyRow}>
              {row.map((key) => (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityLabel={key === "clear" ? t("quantityPad.clear") : key === "backspace" ? t("quantityPad.backspace") : key}
                  disabled={saving}
                  onPress={() => press(key)}
                  style={({ pressed }) => [
                    styles.key,
                    compact ? styles.keyCompact : null,
                    key === "clear" || key === "backspace" ? styles.keyAction : null,
                    pressed ? styles.keyPressed : null,
                  ]}
                >
                  {key === "backspace" ? (
                    <MaterialCommunityIcons name="backspace-outline" size={22} color={PICK_COLORS.neutralChipText} />
                  ) : (
                    <Text style={key === "clear" ? styles.keyActionText : styles.keyText}>{key === "clear" ? t("quantityPad.clear") : key}</Text>
                  )}
                </Pressable>
              ))}
            </View>
          ))}
        </View>

        {caseCode ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: remember }}
            disabled={saving}
            onPress={() => setRemember((value) => !value)}
            style={styles.remember}
          >
            <MaterialCommunityIcons
              name={remember ? "checkbox-marked" : "checkbox-blank-outline"}
              size={22}
              color={remember ? PICK_COLORS.action : PICK_COLORS.textSecondary}
            />
            <Text style={styles.rememberText}>
              {quantity == null ? t("quantityPad.rememberPlain") : t("quantityPad.remember", { count: quantity })}
            </Text>
          </Pressable>
        ) : null}

        {quantity != null && !valid ? <Text style={styles.error}>{t("quantityPad.tooMany", { max: MAX_PIECES })}</Text> : null}
        {errorMessage ? (
          <Text accessibilityLiveRegion="polite" style={styles.error}>
            {errorMessage}
          </Text>
        ) : null}
      </View>
      {hid.textInputProps ? (
        <TextInput {...hid.textInputProps} style={styles.hiddenInput} accessible={false} importantForAccessibility="no-hide-descendants" />
      ) : null}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12 },
  bodyCompact: { gap: 8 },
  product: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 10 },
  productMid: { flex: 1, minWidth: 0 },
  productName: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PICK_COLORS.ink },
  productCodes: { fontFamily: MONO_FONT, fontSize: 12, lineHeight: 17, color: PICK_COLORS.textSecondary },
  notice: {
    ...StyleSheet.absoluteFill,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: PICK_COLORS.ink,
  },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: PICK_COLORS.white },
  caseChip: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: PICK_COLORS.warningBorder,
    backgroundColor: PICK_COLORS.warningBg,
  },
  caseChipText: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "600", color: PICK_COLORS.warningText, fontVariant: ["tabular-nums"] },
  segment: { flexDirection: "row", height: 44, borderRadius: 8, borderWidth: 1, borderColor: PICK_COLORS.outline, overflow: "hidden" },
  segmentItem: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: PICK_COLORS.white },
  segmentDivider: { borderLeftWidth: 1, borderLeftColor: PICK_COLORS.outline },
  segmentActive: { backgroundColor: PICK_COLORS.infoBg },
  segmentText: { fontSize: 14, fontWeight: "500", color: PICK_COLORS.neutralChipText },
  segmentTextActive: { fontWeight: "700", color: PICK_COLORS.action },
  equation: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: PICK_COLORS.outlineMuted,
    backgroundColor: PICK_COLORS.cellBg,
  },
  equationCompact: { paddingVertical: 6 },
  term: { minWidth: 56, flexShrink: 1, alignItems: "center", gap: 4 },
  termValue: { fontSize: 24, lineHeight: 30, fontWeight: "700", color: PICK_COLORS.ink, fontVariant: ["tabular-nums"] },
  termPlain: { paddingVertical: 6 },
  termStruck: { color: PICK_COLORS.inkMuted, textDecorationLine: "line-through" },
  termResult: { color: PICK_COLORS.action },
  termLabel: { fontSize: 12, lineHeight: 16, color: PICK_COLORS.textSecondary },
  operator: { fontSize: 18, lineHeight: 24, color: PICK_COLORS.inkMuted },
  input: {
    width: 116,
    height: 46,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    borderWidth: 2,
    borderColor: PICK_COLORS.action,
    backgroundColor: PICK_COLORS.white,
  },
  inputCompact: { width: 100, height: 42 },
  inputText: { paddingHorizontal: 2 },
  inputSelected: { backgroundColor: PICK_COLORS.infoBorder },
  inputLabel: { fontWeight: "700", color: PICK_COLORS.action },
  caret: { width: 2, height: 26, marginLeft: 1, backgroundColor: PICK_COLORS.action },
  keys: { gap: 8 },
  keyRow: { flexDirection: "row", gap: 8 },
  key: {
    flex: 1,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: PICK_COLORS.outline,
    backgroundColor: PICK_COLORS.white,
  },
  keyCompact: { height: 44 },
  keyAction: { backgroundColor: PICK_COLORS.neutralChipBg },
  keyPressed: { backgroundColor: PICK_COLORS.infoBg, borderColor: PICK_COLORS.action },
  keyText: { fontSize: 24, lineHeight: 30, fontWeight: "600", color: PICK_COLORS.ink },
  keyActionText: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: PICK_COLORS.neutralChipText },
  remember: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 },
  rememberText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", color: PICK_COLORS.ink },
  error: { fontSize: 13, lineHeight: 18, color: PICK_COLORS.danger },
  buttons: { flexDirection: "row", gap: 8 },
  button: { borderRadius: 8 },
  cancel: { flex: 0.6 },
  confirm: { flex: 1 },
  buttonContent: { minHeight: 48 },
  hiddenInput: { position: "absolute", width: 1, height: 1, opacity: 0, left: -100 },
});
