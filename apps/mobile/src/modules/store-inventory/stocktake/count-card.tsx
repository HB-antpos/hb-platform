// 正在录的那个商品：货架上几件（人数）、存放的箱（自动）、合计。这一页不能出现系统里的库存数，提交前才给看差异。
import type { ReactNode } from "react";
import { Image, StyleSheet, View } from "react-native";
import { IconButton, Text } from "react-native-paper";
import { InlineAction, packStyles, PACK_COLORS, Segmented, Tag } from "@/modules/packing/components/pack-ui";
import { ProductThumb } from "@/modules/warehouse-picking/components/ProductThumb";
import { productThumbnailUri } from "@/shared/utils/product-image";
import { formatQuantity, timeOf } from "../logic";
import { countFormOf, type CountInput, type CountTarget } from "./count-input";
import type { DraftLine } from "./draft";
import { slotCode, slotName } from "./labels";
import { useStocktakeText } from "./text";
import type { SalesToday } from "./types";

export function CountCard({ target, line, input, salesToday, onChange, onClose }: {
  target: CountTarget;
  /** 这张单里已经录过的同一格 */
  line: DraftLine | undefined;
  input: CountInput;
  salesToday: SalesToday | undefined;
  onChange: (input: CountInput) => void;
  onClose: () => void;
}) {
  const { t, tr } = useStocktakeText();
  const { slot, code } = target;
  const form = countFormOf(target, line, input);
  const boxesHint = form.cartons > 0 ? t("count.boxesHint", { count: form.cartons }) : t("count.boxesKept");

  return (
    <View style={packStyles.card}>
      <CardHead
        image={slot?.productImage}
        title={slot ? slotName(slot) : (code ?? "")}
        subtitle={slot && slotCode(slot, tr)}
        onClose={onClose}
      >
        {target.isCaseCode ? <CaseCodeNote /> : null}
      </CardHead>
      {/* 又扫到同一个就不再说一遍：下面多了「再加 / 重数」，窄屏上要把数字框留在键盘上面。 */}
      {slot || form.recorded !== null ? null : <Text style={[styles.warning, styles.unrecognised]}>{t("count.unrecognised")}</Text>}

      {form.recorded !== null ? (
        <View style={styles.recorded}>
          <Text style={styles.recordedText}>{t("count.recorded", { quantity: formatQuantity(form.recorded) })}</Text>
          <Segmented
            label={t("count.modeLabel")}
            options={[{ key: "add" as const, label: t("count.add") }, { key: "set" as const, label: t("count.recount") }]}
            value={input.mode}
            onChange={(mode) => onChange({ ...input, mode })}
          />
        </View>
      ) : null}

      <Row label={t("count.shelf")} hint={t("count.shelfHint")} isStrong>
        <NumberBox label={t("count.shelf")} value={input.shelf} />
      </Row>

      {form.boxes > 0 ? (
        <Row label={t("count.boxes")} hint={form.isUnpacked ? t("count.unpacked") : boxesHint}>
          {/* 本店封好的箱后来拆开上了架，打包记录里还是「存放」，不说一声就会算两遍。 */}
          <View style={styles.action}>
            <InlineAction
              icon={form.isUnpacked ? "undo-variant" : "package-variant"}
              label={form.isUnpacked ? t("count.restore") : t("count.unpack")}
              onPress={() => onChange({ ...input, isUnpacked: !form.isUnpacked })}
            />
          </View>
          <Text style={[styles.boxes, form.isUnpacked ? styles.boxesUnpacked : null]}>{formatQuantity(form.boxes)}</Text>
        </Row>
      ) : null}

      <Row label={t("count.total")} hint={t("count.totalHint")}>
        <Text style={styles.total}>{formatQuantity(form.total)}</Text>
      </Row>

      {salesToday?.lastSoldAt && salesToday.quantity > 0 ? (
        <Text style={styles.foot}>
          {t("count.soldToday", {
            count: salesToday.quantity,
            time: timeOf(salesToday.lastSoldAt),
            quantity: formatQuantity(salesToday.quantity),
          })}
        </Text>
      ) : null}
    </View>
  );
}

/** 系统不认识的码：拍张照、填个数量先记下，不耽误往下数。 */
export function UnknownCard({ code, quantity, photo, onTakePhoto, onClose, children }: {
  code: string;
  /** 正在填的数字框，或者早就录好的数 */
  quantity: ReactNode;
  photo: string | null;
  onTakePhoto: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { t } = useStocktakeText();
  return (
    <View style={packStyles.card}>
      <CardHead title={code} onClose={onClose}>
        <Tag tone="orange" icon="help-circle-outline" label={t("unknown.title")} />
      </CardHead>
      <Text style={packStyles.muted}>{t("unknown.hint")}</Text>
      <Row label={t("unknown.quantity")} isStrong>{quantity}</Row>
      <Row label={t("unknown.photo")}>
        {photo ? <Image source={{ uri: photo }} accessibilityLabel={t("unknown.photo")} style={styles.photo} /> : null}
        <View style={styles.action}>
          <InlineAction
            icon="camera-outline"
            label={photo ? t("unknown.retakePhoto") : t("unknown.takePhoto")}
            onPress={onTakePhoto}
          />
        </View>
      </Row>
      {children}
    </View>
  );
}

/** 卡片最上面：是什么，和右上角的「不录这个」。children 是名称下面的小标。 */
export function CardHead({ image, title, subtitle, onClose, children }: {
  image?: string;
  title: string;
  subtitle?: string | null;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { t } = useStocktakeText();
  return (
    <View style={styles.head}>
      <ProductThumb uri={productThumbnailUri(image, 96)} size={44} />
      <View style={styles.headText}>
        <Text numberOfLines={2} style={styles.title}>{title}</Text>
        {/* 不限行数：截掉的正好是最后那几位，就看不出是哪个子项了。 */}
        {subtitle ? <Text style={packStyles.muted}>{subtitle}</Text> : null}
        {children}
      </View>
      <IconButton icon="close" size={20} accessibilityLabel={t("count.close")} onPress={onClose} style={styles.close} />
    </View>
  );
}

function Row({ label, hint, isStrong = false, children }: { label: string; hint?: string; isStrong?: boolean; children: ReactNode }) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, isStrong ? styles.rowLabelStrong : null]}>{label}</Text>
        {hint ? <Text style={packStyles.muted}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/** 扫到的是外箱的码：人手上数的是件，别填成几箱。 */
export function CaseCodeNote() {
  const { t } = useStocktakeText();
  return <Text style={styles.warning}>{t("count.caseCode")}</Text>;
}

/** 页面自己的键盘按进来的数，蓝框带光标：看得出现在按的数字会进到这里。 */
export function NumberBox({ label, value }: { label: string; value: string }) {
  return (
    <View accessible accessibilityLabel={`${label} ${value}`.trim()} style={styles.boxRing}>
      <View style={styles.box}>
        <Text numberOfLines={1} style={styles.boxText}>{value}</Text>
        <View style={styles.caret} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  headText: { flex: 1, minWidth: 0, gap: 2, alignItems: "flex-start" },
  title: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink },
  // 负边距抵掉按钮自己的留白：图标贴着卡片右上角，手指能按的地方还是 44。
  close: { width: 44, height: 44, margin: 0, marginTop: -10, marginRight: -10 },
  warning: { fontSize: 12.5, lineHeight: 18, color: PACK_COLORS.warning },
  unrecognised: { marginTop: 6 },
  recorded: { gap: 6, marginTop: 9 },
  recordedText: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 9,
    paddingTop: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PACK_COLORS.outlineMuted,
  },
  rowText: { flex: 1, minWidth: 0 },
  // 安卓上多收的触控区出不了外面这一层，这里给足 44。
  action: { minHeight: 44, justifyContent: "center" },
  rowLabel: { fontSize: 13.5, lineHeight: 19, color: PACK_COLORS.ink },
  rowLabelStrong: { fontSize: 15, lineHeight: 20, fontWeight: "700" },
  boxRing: { padding: 3, borderRadius: 13, backgroundColor: PACK_COLORS.infoBorder },
  box: {
    width: 112,
    height: 50,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 2,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: PACK_COLORS.action,
    backgroundColor: PACK_COLORS.white,
  },
  boxText: { flexShrink: 1, fontSize: 28, lineHeight: 34, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  caret: { width: 2, height: 26, borderRadius: 1, backgroundColor: PACK_COLORS.action },
  boxes: { minWidth: 34, textAlign: "right", fontSize: 18, lineHeight: 24, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  boxesUnpacked: { fontWeight: "400", color: PACK_COLORS.inkMuted, textDecorationLine: "line-through" },
  total: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  foot: { marginTop: 9, fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  photo: { width: 52, height: 52, borderRadius: 8 },
});
