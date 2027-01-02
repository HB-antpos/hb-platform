import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { PACK_COLORS } from "@/modules/packing/components/pack-ui";
import { ProductThumb } from "@/modules/warehouse-picking/components/ProductThumb";
import { productThumbnailUri } from "@/shared/utils/product-image";
import type { CountSlot } from "./draft";
import { slotCode, slotName } from "./labels";
import { useStocktakeText } from "./text";

/** 盘点各处列商品的一行：名称、货号、几句说明，右边放数字或按钮。没认出来的只有条码。 */
export function SlotRow({ slot, code, showImage = false, notes = [], warning, right, below, onPress, accessibilityState }: {
  slot?: Partial<Pick<CountSlot, "productName" | "productImage" | "itemNumber" | "childItemNumber">>;
  code?: string;
  /** 要照着图去货架上找的才带图；刚录过的那几行不带，一屏能多看几个 */
  showImage?: boolean;
  notes?: readonly (string | null | undefined | false)[];
  /** 红字，要人留意的 */
  warning?: string | null;
  right?: ReactNode;
  /** 这一行下面的按钮 */
  below?: ReactNode;
  onPress?: () => void;
  accessibilityState?: { expanded?: boolean; checked?: boolean };
}) {
  const { tr } = useStocktakeText();
  const detail = slot && slotCode(slot, tr);
  const content = (
    <View style={styles.main}>
      {showImage ? <ProductThumb uri={productThumbnailUri(slot?.productImage, 96)} size={40} /> : null}
      <View style={styles.text}>
        <Text numberOfLines={2} style={styles.name}>{slot ? slotName(slot) : code}</Text>
        {/* 不限行数：截掉的正好是最后那几位，就看不出是哪个子项了。 */}
        {detail ? <Text style={styles.note}>{detail}</Text> : null}
        {notes.map((note, index) => (note ? <Text key={index} style={styles.note}>{note}</Text> : null))}
        {warning ? <Text style={[styles.note, styles.warning]}>{warning}</Text> : null}
      </View>
      {right}
    </View>
  );
  return (
    <View style={styles.row}>
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={accessibilityState}
          onPress={onPress}
          style={({ pressed }) => (pressed ? styles.pressed : null)}
        >
          {content}
        </Pressable>
      ) : content}
      {below}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: PACK_COLORS.outlineMuted },
  main: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  pressed: { opacity: 0.6 },
  text: { flex: 1, minWidth: 0 },
  name: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: PACK_COLORS.ink },
  note: { fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  warning: { color: PACK_COLORS.danger },
});
