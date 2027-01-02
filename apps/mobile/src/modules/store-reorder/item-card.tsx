// 供应商明细里的一个商品：库存、预计日均、还能卖几天，以及这次订几个。
import { memo } from "react";
import { Pressable, View } from "react-native";
import { Text } from "react-native-paper";
import { Chevron, packStyles, Tag } from "@/modules/packing/components/pack-ui";
import { formatQuantity } from "@/modules/store-inventory/logic";
import { Mark } from "@/modules/store-inventory/ui";
import {
  inCartLabel,
  itemCoverLabel,
  itemLine,
  lastYearLabel,
  onOrderLabel,
  outOfStockChildrenLabel,
  productTitle,
  stockLine,
  stockSourceLabel,
  whyLabel,
} from "./labels";
import { stepQuantity } from "./logic";
import type { ReorderItem } from "./types";
import { CardLine, QuantityStepper, reorderStyles, useReorderText } from "./ui";

export const ReorderItemCard = memo(function ReorderItemCard({ item, today, quantity, inCart, disabled, onChange, onWhy }: {
  item: ReorderItem;
  today: string;
  /** 这次订几个（改过的，或默认的） */
  quantity: number;
  /** 订货购物车里已经有几个；不是仓库的货、或用不了购物车的为 0 */
  inCart: number;
  /** 正在提交：先别改数量 */
  disabled: boolean;
  onChange: (productCode: string, quantity: number) => void;
  onWhy: (item: ReorderItem) => void;
}) {
  const { t } = useReorderText();
  const name = productTitle(item);
  const cover = itemCoverLabel(item, t);
  const source = stockSourceLabel(item, today, t);
  const childrenOut = outOfStockChildrenLabel(item, t);
  const cartNote = inCartLabel(inCart, t);
  const lastYear = lastYearLabel(item, t);
  const onOrder = onOrderLabel(item, today, t);
  // 库存没数的算不出该订多少：不给数量，也没有「为什么」。
  const hasQuantity = item.status !== "no-stock";

  return (
    <View style={[packStyles.card, reorderStyles.cardBody]}>
      <View style={reorderStyles.titleRow}>
        <Text numberOfLines={2} style={reorderStyles.title}>{name}</Text>
        {item.status === "ordered" ? <Tag tone="green" label={t("item.ordered")} /> : null}
      </View>
      <CardLine>{itemLine(item, t)}</CardLine>
      <Text style={reorderStyles.figures}>
        {stockLine(item, t)}
        {cover ? <Text style={cover.isLow ? reorderStyles.low : null}>{` · ${cover.text}`}</Text> : null}
      </Text>
      {source || childrenOut || cartNote ? (
        <View style={reorderStyles.marks}>
          {source ? <Mark tone={item.stockSource} label={source} /> : null}
          {childrenOut ? <Mark tone="danger" label={childrenOut} /> : null}
          {cartNote ? <Tag tone="blue" icon="cart-outline" label={cartNote} /> : null}
        </View>
      ) : null}
      {lastYear ? <CardLine>{lastYear}</CardLine> : null}
      {onOrder ? <CardLine>{onOrder}</CardLine> : null}
      {hasQuantity ? (
        <View style={reorderStyles.footRow}>
          <Pressable
            accessibilityRole="button"
            onPress={() => onWhy(item)}
            style={({ pressed }) => [reorderStyles.link, pressed ? reorderStyles.pressed : null]}
          >
            <Text numberOfLines={1} style={reorderStyles.linkText}>{whyLabel(item, t)}</Text>
            <Chevron />
          </Pressable>
          <QuantityStepper
            value={formatQuantity(quantity)}
            canDecrease={quantity > 0}
            disabled={disabled}
            onDecrease={() => onChange(item.productCode, stepQuantity(quantity, item.minOrderQuantity, -1))}
            onIncrease={() => onChange(item.productCode, stepQuantity(quantity, item.minOrderQuantity, 1))}
            decreaseLabel={t("item.decrease", { name })}
            increaseLabel={t("item.increase", { name })}
            valueLabel={t("item.quantity", { name, quantity: formatQuantity(quantity) })}
          />
        </View>
      ) : null}
    </View>
  );
});
