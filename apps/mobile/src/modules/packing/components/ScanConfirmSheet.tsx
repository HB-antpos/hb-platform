import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { ProductThumb } from "@/modules/warehouse-picking/components/ProductThumb";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { MAX_PIECES_PER_ITEM, middlePackOf, parseQuantityInput, scanSessionTotal } from "../packing-logic";
import type { ExistingItemMode, PackCartonLookup } from "../types";
import { MONO_FONT, PACK_COLORS, SectionTitle, Segmented, Stepper, packStyles } from "./pack-ui";

interface ScanConfirmSheetProps {
  /** 查到的商品与箱内现有数量；null = 不显示。 */
  lookup: PackCartonLookup | null;
  /** 本次数量的默认值：1 件，或一个中包。 */
  initialQuantity: number;
  saving: boolean;
  errorMessage?: string | null;
  onDismiss: () => void;
  onConfirm: (choice: { mode: ExistingItemMode; quantity: number }) => void;
}

/** 关掉「自动添加」后，扫到商品先弹这一层：看清箱里已有几件，选累加还是覆盖，点了才写入。 */
export function ScanConfirmSheet({ lookup, ...props }: ScanConfirmSheetProps) {
  return lookup ? <ScanConfirmContent lookup={lookup} {...props} /> : null;
}

function ScanConfirmContent({
  lookup,
  initialQuantity,
  saving,
  errorMessage,
  onDismiss,
  onConfirm,
}: Omit<ScanConfirmSheetProps, "lookup"> & { lookup: PackCartonLookup }) {
  const { t } = useAppTranslation("packing");
  const { product, quantityInCarton: original } = lookup;
  const existing = original > 0;
  // 默认累加：误点确认也不会把原来的数量冲掉。
  const [mode, setMode] = useState<ExistingItemMode>("add");
  const [text, setText] = useState(String(initialQuantity));
  const quantity = parseQuantityInput(text);
  const total = quantity == null ? null : scanSessionTotal({ original, added: quantity }, mode);
  const valid = total != null && total <= MAX_PIECES_PER_ITEM;
  const step = (delta: number) => setText(String(Math.max(1, (quantity ?? 0) + delta)));
  const submit = () => {
    if (valid && quantity != null && !saving) onConfirm({ mode, quantity });
  };

  const shown = total ?? 0;
  const confirmLabel = !existing
    ? t("scanConfirm.packIn", { count: shown })
    : mode === "add"
      ? t("pack.addTotal", { count: shown })
      : t("pack.replaceTotal", { count: shown });

  return (
    <BusinessSheet
      visible
      title={existing ? t("scanConfirm.titleExisting", { count: original }) : t("scanConfirm.titleNew")}
      onDismiss={onDismiss}
      dismissable={!saving}
      footer={
        <View style={packStyles.buttons}>
          <Button
            mode="outlined"
            disabled={saving}
            onPress={onDismiss}
            style={[packStyles.button, packStyles.flexSmall]}
            contentStyle={packStyles.buttonContent}
          >
            {t("actions.cancel")}
          </Button>
          <Button
            mode="contained"
            loading={saving}
            disabled={!valid || saving}
            onPress={submit}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {confirmLabel}
          </Button>
        </View>
      }
    >
      <View style={packStyles.sheetBody}>
        <View style={styles.product}>
          <ProductThumb uri={product.productImage} size={52} />
          <View style={styles.productMid}>
            <Text numberOfLines={2} style={styles.productName}>
              {product.productName || product.productCode}
            </Text>
            <Text numberOfLines={1} style={styles.productCodes}>
              {[product.itemNumber, product.barcode].filter(Boolean).join(" · ") || product.productCode}
            </Text>
            {middlePackOf(lookup) ? <Text style={packStyles.muted}>{t("pack.packInfo", { count: middlePackOf(lookup) })}</Text> : null}
          </View>
        </View>

        {existing ? (
          <Segmented
            label={t("pack.existingLabel")}
            value={mode}
            onChange={setMode}
            options={[
              { key: "add", label: t("scanConfirm.add") },
              { key: "replace", label: t("scanConfirm.replace") },
            ]}
          />
        ) : null}

        <SectionTitle title={t("scanConfirm.quantityLabel")} />
        <Stepper
          value={quantity ?? 0}
          input={{ text, onChangeText: (next) => setText(next.replace(/\D/g, "").slice(0, 6)), onSubmit: submit }}
          disabled={saving}
          onDecrease={() => step(-1)}
          onIncrease={() => step(1)}
          decreaseLabel={t("quantity.decrease")}
          increaseLabel={t("quantity.increase")}
          valueLabel={t("scanConfirm.quantityLabel")}
        />

        {existing ? (
          <View style={styles.equation}>
            <Term value={original} label={t("scanConfirm.had")} struck={mode === "replace"} />
            {mode === "add" ? (
              <>
                <Text style={styles.operator}>+</Text>
                <Term value={quantity} label={t("scanConfirm.thisTime")} />
                <Text style={styles.operator}>=</Text>
                <Term value={total} label={t("scanConfirm.afterAdd")} result />
              </>
            ) : (
              <>
                <MaterialCommunityIcons name="arrow-right" size={20} color={PACK_COLORS.inkMuted} />
                <Term value={total} label={t("scanConfirm.afterReplace")} result />
              </>
            )}
          </View>
        ) : null}
        {!valid && text ? <Text style={packStyles.errorText}>{t("quantity.invalid")}</Text> : null}
        {errorMessage ? <Text style={packStyles.errorText}>{errorMessage}</Text> : null}
      </View>
    </BusinessSheet>
  );
}

function Term({
  value,
  label,
  struck = false,
  result = false,
}: {
  value: number | null;
  label: string;
  struck?: boolean;
  result?: boolean;
}) {
  return (
    <View style={styles.term}>
      <Text numberOfLines={1} style={[styles.termValue, struck ? styles.termStruck : null, result ? styles.termResult : null]}>
        {value ?? "—"}
      </Text>
      <Text numberOfLines={1} style={packStyles.muted}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  product: { flexDirection: "row", alignItems: "center", gap: 10 },
  productMid: { flex: 1, minWidth: 0 },
  productName: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink },
  productCodes: { fontFamily: MONO_FONT, fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary },
  equation: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: PACK_COLORS.outlineMuted,
    backgroundColor: PACK_COLORS.cellBg,
  },
  term: { minWidth: 56, flexShrink: 1, alignItems: "center", gap: 2 },
  termValue: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  termStruck: { color: PACK_COLORS.inkMuted, textDecorationLine: "line-through" },
  termResult: { color: PACK_COLORS.action },
  operator: { fontSize: 18, lineHeight: 24, color: PACK_COLORS.inkMuted },
});
