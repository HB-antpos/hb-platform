// 「别店好卖」里的一个商品：别的分店卖得好、这家店没有。定一个首批数量加入订货，或者点「不要」。
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { InlineAction, PACK_COLORS, packStyles, Tag } from "@/modules/packing/components/pack-ui";
import { formatQuantity } from "@/modules/store-inventory/logic";
import { inCartLabel, priceLine, productTitle, seasonLabel, sellingLine } from "./labels";
import { stepOf, stepQuantity, type OrderMode } from "./logic";
import type { ReorderOpportunity } from "./types";
import { CardLine, QuantityStepper, reorderStyles, useReorderText } from "./ui";

export const OpportunityCard = memo(function OpportunityCard({ opportunity, quantity, mode, inCart, busy, onChange, onAdd, onRemove, onDismiss }: {
  opportunity: ReorderOpportunity;
  /** 首批订几个（改过的，或首批建议量） */
  quantity: number;
  mode: OrderMode;
  /** 订货购物车里已经有几个 */
  inCart: number;
  /** 这个商品正在提交 */
  busy: boolean;
  onChange: (productCode: string, quantity: number) => void;
  onAdd: (opportunity: ReorderOpportunity, quantity: number) => void;
  onRemove: (opportunity: ReorderOpportunity) => void;
  onDismiss: (opportunity: ReorderOpportunity) => void;
}) {
  const { t } = useReorderText();
  const name = productTitle(opportunity);
  const season = seasonLabel(opportunity, t);
  const cartNote = inCartLabel(inCart, t);
  const minimum = stepOf(opportunity.minOrderQuantity);
  const isAdded = opportunity.status === "added";
  // 仓库的货标成已加入之后，又从购物车里拿掉了：不能还写「已加进购物车」，也不能卡在这里——
  // 给一个撤回，撤回后可以重新加，或者点「不要」。用不了购物车的账号读不到购物车，不算。
  const isGoneFromCart = isAdded && mode === "warehouse-cart" && inCart === 0;
  // 读得到购物车的写购物车里现在的数量（同事可能改过），读不到的写当时加的数量。
  const addedQuantity = formatQuantity(mode === "warehouse-cart" ? inCart : opportunity.addedQuantity ?? opportunity.firstOrderQuantity);

  return (
    <View style={[packStyles.card, reorderStyles.cardBody]}>
      <View style={reorderStyles.titleRow}>
        <Text numberOfLines={2} style={reorderStyles.title}>{name}</Text>
        {opportunity.isNewProduct ? <Tag tone="orange" label={t("opportunity.new")} /> : null}
      </View>
      {opportunity.itemNumber || opportunity.barcode ? <CardLine>{opportunity.itemNumber || opportunity.barcode || ""}</CardLine> : null}
      <Text style={reorderStyles.figures}>{sellingLine(opportunity, t)}</Text>
      {season ? <CardLine>{season}</CardLine> : null}
      <CardLine>{priceLine(opportunity, t)}</CardLine>
      {cartNote && !isAdded ? (
        <View style={reorderStyles.marks}>
          <Tag tone="blue" icon="cart-outline" label={cartNote} />
        </View>
      ) : null}

      {isAdded ? (
        <View style={reorderStyles.footRow}>
          {isGoneFromCart ? (
            <Tag tone="orange" icon="cart-off" label={t("opportunity.cartGone")} />
          ) : (
            <Tag
              tone="green"
              icon="check"
              label={mode === "local" ? t("opportunity.added", { quantity: addedQuantity }) : t("opportunity.inCart", { quantity: addedQuantity })}
            />
          )}
          {/* 仓库的货已经进了购物车，要改去购物车里改，这里不给撤回；购物车里已经没有了的才给。 */}
          {mode === "local" || isGoneFromCart ? (
            <InlineAction icon="undo-variant" label={t("opportunity.undo")} disabled={busy} onPress={() => onRemove(opportunity)} />
          ) : null}
        </View>
      ) : (
        <>
          {mode === "warehouse-copy" ? (
            <CardLine>{t("opportunity.cartUnavailable")}</CardLine>
          ) : (
            <View style={reorderStyles.footRow}>
              <Text style={styles.firstOrder}>{t("opportunity.firstOrder")}</Text>
              <QuantityStepper
                value={formatQuantity(quantity)}
                canDecrease={quantity > minimum}
                disabled={busy}
                onDecrease={() => onChange(opportunity.productCode, stepQuantity(quantity, opportunity.minOrderQuantity, -1, minimum))}
                onIncrease={() => onChange(opportunity.productCode, stepQuantity(quantity, opportunity.minOrderQuantity, 1, minimum))}
                decreaseLabel={t("item.decrease", { name })}
                increaseLabel={t("item.increase", { name })}
                valueLabel={t("item.quantity", { name, quantity: formatQuantity(quantity) })}
              />
            </View>
          )}
          <View style={packStyles.buttons}>
            <Button
              mode="outlined"
              disabled={busy}
              onPress={() => onDismiss(opportunity)}
              accessibilityLabel={t("opportunity.dismissLabel", { name })}
              style={[packStyles.button, packStyles.flex]}
              contentStyle={styles.buttonContent}
            >
              {t("opportunity.dismiss")}
            </Button>
            {mode === "warehouse-copy" ? null : (
              <Button
                mode="contained"
                loading={busy}
                disabled={busy}
                onPress={() => onAdd(opportunity, quantity)}
                accessibilityLabel={mode === "local" ? t("opportunity.addLabel", { name }) : t("opportunity.addToCartLabel", { name })}
                style={[packStyles.button, packStyles.flex]}
                contentStyle={styles.buttonContent}
              >
                {mode === "local" ? t("opportunity.add") : t("opportunity.addToCart")}
              </Button>
            )}
          </View>
        </>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  firstOrder: { fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  buttonContent: { minHeight: 44 },
});
