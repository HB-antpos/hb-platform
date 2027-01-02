// 「为什么建议订 N」：把建议量是怎么一步步算出来的列出来。数字都是接口给的，这里不重算。
import { StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useRouter, type Href } from "expo-router";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { PACK_COLORS } from "@/modules/packing/components/pack-ui";
import { formatQuantity } from "@/modules/store-inventory/logic";
import { productHref } from "@/modules/store-inventory/routes";
import { NoteCard } from "@/modules/store-inventory/ui";
import { useHasInventoryMenu } from "@/modules/store-inventory/use-store-inventory";
import { productTitle, whySteps } from "./labels";
import type { ReorderItem, ReorderSupplier } from "./types";
import { useReorderText } from "./ui";

export function WhySheet({ item, supplier, storeCode, today, onClose }: {
  item: ReorderItem;
  supplier: ReorderSupplier;
  storeCode: string;
  today: string;
  onClose: () => void;
}) {
  const { t } = useReorderText();
  const router = useRouter();
  // 「库存管理」是另一个菜单：没有它的账号（比如只管订货的）点过去会被挡住，所以不给这个链接。
  const hasInventoryMenu = useHasInventoryMenu();
  const steps = whySteps(item, supplier, today, t);

  const openStock = () => {
    // 先收起弹层再跳：弹层是原生的一层，留着会盖在库存页上面。
    onClose();
    router.push(productHref(storeCode, item.productCode) as Href);
  };

  return (
    <BusinessSheet
      visible
      title={item.suggestedQuantity > 0 ? t("why.title", { quantity: formatQuantity(item.suggestedQuantity) }) : t("why.titleNone")}
      subtitle={productTitle(item)}
      onDismiss={onClose}
    >
      <View>
        {steps.map((step, index) => (
          <View key={step.key} style={[styles.step, index > 0 ? styles.divider : null]}>
            <View style={styles.head}>
              <Text style={[styles.title, step.key === "result" ? styles.result : null]}>{step.title}</Text>
              <Text style={[styles.value, step.key === "result" ? styles.result : null]}>{step.value}</Text>
            </View>
            {step.notes.map((note) => <Text key={note} style={styles.note}>{note}</Text>)}
          </View>
        ))}
      </View>
      {item.status === "wait" ? <NoteCard>{t("why.waitNote")}</NoteCard> : null}
      {item.stockSource === "predicted" ? (
        <>
          <NoteCard tone="warning">{t("why.estimated")}</NoteCard>
          {hasInventoryMenu ? <Button mode="text" icon="chevron-right" contentStyle={styles.linkContent} onPress={openStock}>{t("why.viewStock")}</Button> : null}
        </>
      ) : null}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  step: { paddingVertical: 10, gap: 2 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  head: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
  title: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: PACK_COLORS.ink },
  value: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  result: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: PACK_COLORS.action },
  note: { fontSize: 12.5, lineHeight: 18, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  linkContent: { minHeight: 44, flexDirection: "row-reverse" },
});
