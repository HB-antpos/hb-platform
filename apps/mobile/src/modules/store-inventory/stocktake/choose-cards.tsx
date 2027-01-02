// 扫到的码还定不下来是哪个：套装的主码要选子项，几个商品同一个码的要选商品。画在页面里不弹窗，扫码枪一直能用。
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { Chevron, PACK_COLORS, packStyles, Tag } from "@/modules/packing/components/pack-ui";
import { formatQuantity } from "../logic";
import { CardHead, CaseCodeNote } from "./count-card";
import { slotKey, slotOf, type CountSlot, type DraftLine } from "./draft";
import { slotCode, slotName } from "./labels";
import { SlotRow } from "./slot-row";
import { useStocktakeText } from "./text";
import type { CountProduct } from "./types";

export function ChooseChildCard({ product, isCaseCode = false, lines, onChoose, onClose }: {
  product: CountProduct;
  isCaseCode?: boolean;
  lines: readonly DraftLine[];
  onChoose: (slot: CountSlot) => void;
  onClose: () => void;
}) {
  const { t, tr } = useStocktakeText();
  return (
    <View style={packStyles.card}>
      <CardHead image={product.productImage} title={slotName(product)} subtitle={slotCode(product, tr)} onClose={onClose}>
        {isCaseCode ? <CaseCodeNote /> : null}
      </CardHead>
      <Text style={styles.question}>{t("count.chooseChild")}</Text>
      {product.children.map((child) => {
        const slot = slotOf(product, child.setCodeId);
        const line = lines.find((item) => item.key === slotKey(slot));
        return (
          <SlotRow
            key={child.setCodeId}
            slot={{ productName: slot.childItemNumber }}
            right={(
              <>
                {line ? <Tag tone="green" label={t("count.alreadyCounted", { quantity: formatQuantity(line.shelfQuantity + line.boxQuantity) })} /> : null}
                <Chevron />
              </>
            )}
            onPress={() => onChoose(slot)}
          />
        );
      })}
    </View>
  );
}

/** 盘点和登记共用，两边的商品只有这几个字段一样。 */
export function ChooseProductCard<T extends Pick<CountProduct, "productCode" | "itemNumber" | "productName" | "productImage">>({
  code,
  products,
  onChoose,
  onClose,
}: {
  code: string;
  products: readonly T[];
  onChoose: (product: T) => void;
  onClose: () => void;
}) {
  const { t } = useStocktakeText();
  return (
    <View style={packStyles.card}>
      <CardHead title={code} onClose={onClose} />
      <Text style={styles.question}>{t("count.chooseProduct")}</Text>
      {products.map((product) => (
        <SlotRow key={product.productCode} showImage slot={product} right={<Chevron />} onPress={() => onChoose(product)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  question: { marginTop: 8, fontSize: 13.5, lineHeight: 19, fontWeight: "700", color: PACK_COLORS.ink },
});
