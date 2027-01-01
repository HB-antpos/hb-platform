import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { CartLine } from "@hb/pos-domain/core/contracts/cart";
import type {
  CatalogSetCodeKey,
  SetSaleMark,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";
import {
  setSaleText,
  type SetSaleLocale,
} from "@hb/pos-domain/features/catalog/set-sale-copy";
import { posColors } from "@/ui/theme";

type SetSaleTagProps = Readonly<{
  locale: SetSaleLocale;
  mark: SetSaleMark;
  testID: string;
}>;

/** 商品名下面那一行：卖的是套装的哪个子项还是整套。只显示，不能点。 */
export function SetSaleTag({ locale, mark, testID }: SetSaleTagProps) {
  const { detail, tag } = setSaleText(locale, mark);
  const isChild = mark.kind === "child";
  return (
    <View style={styles.row} testID={testID}>
      <Text
        numberOfLines={1}
        style={[
          styles.tag,
          isChild && styles.tagChild,
          mark.kind === "unknown" && styles.tagUnknown,
        ]}
      >
        {tag}
      </Text>
      {detail ? (
        <Text
          numberOfLines={2}
          style={[
            styles.detail,
            isChild && styles.itemNumber,
          ]}
        >
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

/** 购物车行：商品名先出来，查到是套装再补这一行；不是套装、查不到、出错都不显示。 */
export function CartLineSetSale({
  line,
  resolve,
  ...tag
}: Omit<SetSaleTagProps, "mark"> &
  Readonly<{
    line: CartLine;
    resolve(line: CatalogSetCodeKey): Promise<SetSaleMark | null>;
  }>) {
  const [mark, setMark] = useState<SetSaleMark | null>(null);
  const { lookupCode, productCode } = line;
  const referenceCode = line.syncProvenance?.referenceCode ?? null;
  const manualPrice = line.priceSource === "manual";

  useEffect(() => {
    setMark(null);
    let active = true;
    void resolve({ lookupCode, productCode, referenceCode, manualPrice })
      .then((resolved) => {
        if (active) setMark(resolved);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [lookupCode, productCode, referenceCode, manualPrice, resolve]);

  return mark ? <SetSaleTag {...tag} mark={mark} /> : null;
}

const styles = StyleSheet.create({
  // 一行放不下就把货号换到标签下面，不截断：货号是用来找货的，缺几位就没用了。
  row: {
    alignItems: "center",
    columnGap: 6,
    flexDirection: "row",
    flexWrap: "wrap",
    marginVertical: 2,
    rowGap: 2,
  },
  // 形状同「清仓」标签；底色是「整套」的灰，子项和没分出来的各自换色。
  tag: {
    backgroundColor: posColors.canvas,
    borderColor: posColors.border,
    borderRadius: 5,
    borderWidth: 1,
    color: posColors.mutedInk,
    flexShrink: 0,
    fontSize: 12,
    fontWeight: "800",
    lineHeight: 16,
    // iOS 的 Text 要裁切溢出，圆角才会作用到底色上。
    overflow: "hidden",
    paddingHorizontal: 6,
  },
  tagChild: {
    backgroundColor: posColors.blueSoft,
    borderColor: posColors.blue,
    color: posColors.blue,
  },
  tagUnknown: {
    backgroundColor: posColors.yellowSoft,
    borderColor: posColors.yellowBorder,
    color: posColors.yellowInk,
  },
  detail: {
    color: posColors.mutedInk,
    flexShrink: 1,
    fontSize: 12,
  },
  itemNumber: {
    color: posColors.ink,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
});
