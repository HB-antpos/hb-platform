import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Image, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { ImagePreviewModal } from "@/components/ui/ImagePreviewModal";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { itemsByQuantity, productCodesText, setChildSummary, visibleItemCount } from "../packing-logic";
import type { PackCartonItem, PackProductCandidate } from "../types";
import { MONO_FONT, PACK_COLORS, packStyles } from "./pack-ui";

type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];

/**
 * 打包里的商品小图：完整显示不裁切（长条形的商品裁掉两头就认不出来了）。
 * 单款点开直接看大图，右下角是放大镜；传 gallery 表示一箱多款，点开看全部商品的图片，角标是款数。
 * 没有图片或加载失败时显示占位。
 */
export function PackThumb({
  uri,
  size,
  label,
  caption,
  gallery,
  interactive = true,
  placeholderIcon = "image-outline",
  placeholderColor = PACK_COLORS.inkMuted,
  placeholderBackground = PACK_COLORS.neutralChipBg,
  onLongPress,
  style,
}: {
  uri: string | null | undefined;
  size: number;
  /** 商品名：无障碍文案，也是大图底部的标题。 */
  label: string;
  /** 大图底部的副标题，例如「货号 · 条码 · 4 件」。 */
  caption?: string | null;
  gallery?: { count: number; onOpen: () => void };
  /** 只显示不能点：整行本身就是按钮（选商品），或列表正在多选。 */
  interactive?: boolean;
  placeholderIcon?: IconName;
  placeholderColor?: string;
  placeholderBackground?: string;
  onLongPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useAppTranslation(["packing", "common"]);
  const [failed, setFailed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  // 换了一张图就清掉上一张的失败标记。
  useEffect(() => setFailed(false), [uri]);

  const showImage = Boolean(uri) && !failed;
  const box = [
    styles.thumb,
    { width: size, height: size, borderRadius: size >= 48 ? 8 : 6 },
    showImage ? null : { backgroundColor: placeholderBackground },
    style,
  ];
  const content = showImage ? (
    <Image source={{ uri: uri as string }} style={styles.image} resizeMode="contain" onError={() => setFailed(true)} accessibilityIgnoresInvertColors />
  ) : (
    <MaterialCommunityIcons name={placeholderIcon} size={Math.round(size * 0.4)} color={placeholderColor} />
  );

  // 多款时就算封面这款没有图也能点：别的商品可能有图。
  if (!interactive || (!gallery && !showImage)) {
    return (
      <View style={box} accessible={false} importantForAccessibility="no-hide-descendants">
        {content}
      </View>
    );
  }

  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={gallery ? t("gallery.open", { count: gallery.count }) : t("common:imagePreview.open", { name: label })}
        // 小图把点击范围向外扩到至少 44。
        hitSlop={Math.max(0, Math.ceil((44 - size) / 2))}
        onPress={gallery ? gallery.onOpen : () => setPreviewing(true)}
        onLongPress={onLongPress}
        delayLongPress={350}
        style={box}
      >
        {content}
        <View style={[styles.badge, gallery ? styles.badgeWide : null]} pointerEvents="none">
          <MaterialCommunityIcons name={gallery ? "image-multiple-outline" : "magnify-plus-outline"} size={12} color={PACK_COLORS.white} />
          {gallery ? <Text style={styles.badgeText}>{gallery.count}</Text> : null}
        </View>
      </Pressable>
      {previewing && uri ? (
        <ImagePreviewModal uri={uri} title={label} subtitle={caption} onClose={() => setPreviewing(false)} />
      ) : null}
    </>
  );
}

/** 商品一行：图、品名（最多两行）、货号和条码、件数。传 onPress 时整行可点（选商品），图不再单独放大。 */
export function PackProductRow({
  product,
  quantity,
  note,
  divider = false,
  right,
  onPress,
}: {
  product: PackProductCandidate;
  quantity?: number;
  /** 套装分到各子项的件数（「A ×2 · B ×1 · 整套 ×3」）；不记子项的商品不传，这一行和原来一样。 */
  note?: string | null;
  divider?: boolean;
  right?: ReactNode;
  onPress?: () => void;
}) {
  const { t } = useAppTranslation("packing");
  const name = product.productName || product.productCode;
  const codes = productCodesText(product);
  const pieces = quantity == null ? null : t("counts.pieces", { count: quantity });
  const content = (
    <>
      <PackThumb
        uri={product.productImage}
        size={52}
        label={name}
        caption={[codes, pieces].filter(Boolean).join(" · ")}
        interactive={!onPress}
      />
      <View style={styles.rowMid}>
        <Text numberOfLines={2} style={styles.rowName}>
          {name}
        </Text>
        {/* 不限行数：窄屏（320）上条码要换行显示完整，截断了就没法核对。 */}
        <Text style={styles.rowCodes}>{codes}</Text>
        {note ? <Text style={styles.rowCodes}>{t("setChild.summary", { parts: note })}</Text> : null}
      </View>
      {quantity == null ? null : (
        <Text style={styles.rowQty}>
          {quantity}
          <Text style={styles.rowUnit}>{` ${t("counts.unitPcs")}`}</Text>
        </Text>
      )}
      {right}
    </>
  );
  const rowStyle = [styles.row, divider ? styles.rowDivider : null];
  return onPress ? (
    <Pressable accessibilityRole="button" accessibilityLabel={`${name} ${codes}`} onPress={onPress} style={rowStyle}>
      {content}
    </Pressable>
  ) : (
    <View style={rowStyle}>{content}</View>
  );
}

/** 箱内商品卡片：件数多的在前；5 款起先显示 3 款，其余点「展开」。 */
export function CartonItemsCard({ items }: { items: readonly PackCartonItem[] }) {
  const { t } = useAppTranslation("packing");
  const [expanded, setExpanded] = useState(false);
  const sorted = itemsByQuantity(items);
  const shown = visibleItemCount(sorted.length, expanded);
  const collapsible = visibleItemCount(sorted.length, false) < sorted.length;
  return (
    <View style={packStyles.cardList}>
      {sorted.slice(0, shown).map((item, index) => (
        <PackProductRow
          key={item.productCode}
          product={item}
          quantity={item.quantity}
          note={setChildSummary(item, t("setChild.whole"))}
          divider={index > 0}
        />
      ))}
      {collapsible ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((current) => !current)}
          style={[styles.expand, styles.rowDivider]}
        >
          <Text style={styles.expandText}>
            {expanded ? t("sealed.collapseItems") : t("sealed.expandItems", { count: sorted.length - shown })}
          </Text>
          <MaterialCommunityIcons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={PACK_COLORS.action} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  thumb: { alignItems: "center", justifyContent: "center", overflow: "hidden", backgroundColor: PACK_COLORS.white },
  image: { width: "100%", height: "100%" },
  badge: {
    position: "absolute",
    right: 2,
    bottom: 2,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    backgroundColor: "rgba(16,24,40,0.66)",
  },
  badgeWide: { paddingHorizontal: 6 },
  badgeText: { fontSize: 11, lineHeight: 14, fontWeight: "600", color: PACK_COLORS.white, fontVariant: ["tabular-nums"] },
  row: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  rowMid: { flex: 1, minWidth: 0 },
  rowName: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
  rowCodes: { fontFamily: MONO_FONT, fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary },
  rowQty: { fontSize: 17, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  rowUnit: { fontSize: 12, fontWeight: "400", color: PACK_COLORS.textSecondary },
  expand: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  expandText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.action },
});
