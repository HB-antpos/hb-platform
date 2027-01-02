// 登记页正在填的那个商品：现在有几件、登记几件、为什么、备注和照片、提交之后还剩几件。
import { ActivityIndicator, Image, Pressable, StyleSheet, TextInput, View } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { ProductThumb } from "@/modules/warehouse-picking/components/ProductThumb";
import { productThumbnailUri } from "@/shared/utils/product-image";
import { adjustReasonLabel, itemLine } from "../labels";
import { ADJUSTMENT_REASONS, formatStock } from "../logic";
import type { PhotoSource } from "../photos";
import { CaseCodeNote } from "../stocktake/count-card";
import { slotName } from "../stocktake/labels";
import type { AdjustmentKind, StockItem } from "../types";
import { ChoiceChips, SourceMark, StockNumber, type IconName } from "../ui";
import { MAX_PHOTOS, signOf, stepped, stockAfter, unitsOf, type AdjustDraft, type AdjustUnit, type DraftPhoto } from "./form";
import { QuantityField } from "./quantity-field";
import { useAdjustText } from "./text";

const MAX_NOTE_LENGTH = 300;

export function AdjustCard({ product, draft, kind, today, isCaseCode, isBusy, onChange, onTyping, onAddPhotos, onPhoto }: {
  product: StockItem;
  draft: AdjustDraft;
  kind: AdjustmentKind;
  today: string;
  isCaseCode: boolean;
  isBusy: boolean;
  onChange: (draft: AdjustDraft) => void;
  /** 人在不在打字：打字时扫码枪的隐藏输入框要让开 */
  onTyping: (isTyping: boolean) => void;
  onAddPhotos: (source: PhotoSource) => void;
  onPhoto: (photo: DraftPhoto, index: number) => void;
}) {
  const { t, tr } = useAdjustText();
  const units = unitsOf(product);
  return (
    // 提交在途不能再改：交上去的是刚才那一份。
    <View pointerEvents={isBusy ? "none" : "auto"} style={packStyles.card}>
      <View style={styles.head}>
        <ProductThumb uri={productThumbnailUri(product.productImage, 96)} size={48} />
        <View style={styles.headText}>
          <Text numberOfLines={2} style={styles.name}>{slotName(product)}</Text>
          <Text numberOfLines={1} style={packStyles.muted}>{itemLine(product, tr)}</Text>
        </View>
        <View style={styles.stock}>
          <StockNumber figures={product} size="row" />
          <SourceMark figures={product} today={today} />
        </View>
      </View>
      {isCaseCode ? <CaseCodeNote /> : null}

      {units.map((unit) => {
        const text = draft.quantities[unit.setCodeId];
        const label = unit.name ? t("quantityOf", { item: unit.name }) : t("quantity");
        return (
          <View key={unit.setCodeId} style={styles.row}>
            {unit.name ? (
              <View style={packStyles.flex}>
                {/* 不限行数：几个子项的货号只差最后几位，截掉就分不出谁是谁。 */}
                <Text style={styles.unitName}>{unit.name}</Text>
                <StockChange unit={unit} text={text} kind={kind} />
              </View>
            ) : <Text style={styles.label}>{label}</Text>}
            <View style={unit.name ? styles.unitStepper : packStyles.flex}>
              <QuantityField
                label={label}
                text={text ?? ""}
                onChangeText={(next) => onChange({ ...draft, quantities: { ...draft.quantities, [unit.setCodeId]: next } })}
                onStep={(change) => onChange(stepped(draft, unit.setCodeId, change))}
                onTyping={onTyping}
              />
            </View>
          </View>
        );
      })}

      <View style={[styles.row, styles.rowTop]}>
        <Text style={[styles.label, styles.labelTop]}>{t("reason")}</Text>
        <View style={packStyles.flex}>
          <ChoiceChips
            label={t("reason")}
            options={ADJUSTMENT_REASONS[kind].map((key) => ({ key, label: adjustReasonLabel(key, tr) }))}
            value={draft.reason}
            onChange={(reason) => onChange({ ...draft, reason })}
          />
        </View>
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>{t("note")}</Text>
        <TextInput
          accessibilityLabel={t("note")}
          placeholder={t("notePlaceholder")}
          placeholderTextColor={PACK_COLORS.textSecondary}
          value={draft.note}
          onChangeText={(note) => onChange({ ...draft, note })}
          maxLength={MAX_NOTE_LENGTH}
          onFocus={() => onTyping(true)}
          onBlur={() => onTyping(false)}
          style={[packStyles.textInput, packStyles.flex]}
        />
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>{t("photos")}</Text>
        <View style={styles.photos}>
          {draft.photos.map((photo, index) => (
            <Pressable
              key={photo.uri}
              accessibilityRole="button"
              accessibilityLabel={t("photo", { index: index + 1 })}
              onPress={() => onPhoto(photo, index)}
              style={[styles.photo, photo.isFailed ? styles.photoFailed : null]}
            >
              <Image source={{ uri: photo.uri }} style={styles.image} />
              {photo.photoKey ? null : (
                <View style={styles.photoCover}>
                  {photo.isFailed
                    ? <MaterialCommunityIcons name="alert-circle" size={22} color={PACK_COLORS.white} />
                    : <ActivityIndicator size="small" color={PACK_COLORS.white} />}
                </View>
              )}
            </Pressable>
          ))}
          {draft.photos.length < MAX_PHOTOS ? (
            <>
              <AddPhoto icon="camera-plus-outline" label={t("camera")} onPress={() => onAddPhotos("camera")} />
              <AddPhoto icon="image-plus" label={t("library")} onPress={() => onAddPhotos("library")} />
            </>
          ) : null}
          {draft.photos.length === 0 ? <Text style={[packStyles.muted, packStyles.flex]}>{t("photosHint", { total: MAX_PHOTOS })}</Text> : null}
        </View>
      </View>

      {product.children.length === 0 ? (
        <View style={styles.row}><StockChange unit={units[0]} text={draft.quantities[""]} kind={kind} isProminent /></View>
      ) : null}
    </View>
  );
}

/** 提交后库存 14 → 12；还没填数量时只写现在几件。没有库存数据的：入库的从这批货开始就有数了，其余的只进统计。 */
function StockChange({ unit, text, kind, isProminent = false }: {
  unit: AdjustUnit;
  text: string | undefined;
  kind: AdjustmentKind;
  isProminent?: boolean;
}) {
  const { t } = useAdjustText();
  const { source, quantity } = unit.figures;
  const after = stockAfter(unit.figures, text, kind);
  const labelStyle = isProminent ? styles.changeLabel : packStyles.muted;
  if (after === null) return <Text style={labelStyle}>{signOf(kind) > 0 ? t("startsStock") : t("statsOnly")}</Text>;
  const isChanged = after !== quantity;
  const valueStyle = isProminent ? styles.changeValue : styles.changeValueSmall;
  return (
    <View style={[styles.change, isProminent ? packStyles.flex : null]}>
      <Text style={[labelStyle, isProminent ? packStyles.flex : null]}>{isChanged ? t("after") : t("stockNow")}</Text>
      <Text style={valueStyle}>{formatStock(source, quantity)}</Text>
      {isChanged ? (
        <>
          <MaterialCommunityIcons name="arrow-right" size={isProminent ? 18 : 14} color={PACK_COLORS.textSecondary} />
          <Text style={[valueStyle, after < (quantity ?? 0) ? styles.less : styles.more]}>{formatStock(source, after)}</Text>
        </>
      ) : null}
    </View>
  );
}

function AddPhoto({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={[styles.photo, styles.addPhoto]}>
      <MaterialCommunityIcons name={icon} size={22} color={PACK_COLORS.action} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  headText: { flex: 1, minWidth: 0 },
  name: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink },
  stock: { maxWidth: "42%", alignItems: "flex-end", gap: 3 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PACK_COLORS.outlineMuted,
  },
  rowTop: { alignItems: "flex-start" },
  label: { minWidth: 44, fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  // 和第一排胶囊（一排占 44 高）的字对齐。
  labelTop: { paddingTop: 13 },
  unitName: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: PACK_COLORS.ink },
  unitStepper: { width: 184 },
  change: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 },
  changeLabel: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary },
  changeValue: { fontSize: 18, lineHeight: 24, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  changeValueSmall: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  less: { color: PACK_COLORS.danger },
  more: { color: PACK_COLORS.success },
  photos: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  photo: { width: 52, height: 52, borderRadius: 8, overflow: "hidden", borderWidth: 1, borderColor: PACK_COLORS.outline },
  photoFailed: { borderColor: PACK_COLORS.danger },
  image: { width: "100%", height: "100%" },
  photoCover: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(16, 24, 40, 0.45)" },
  addPhoto: { alignItems: "center", justifyContent: "center", borderStyle: "dashed", borderColor: PACK_COLORS.action },
});
