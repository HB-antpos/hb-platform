import { View } from "react-native";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { sameCode } from "../packing-logic";
import type { PackProductCandidate } from "../types";
import { PackProductRow } from "./ProductViews";
import { Chevron, packStyles } from "./pack-ui";

/** 一个码对应多个商品时的标题：不同商品用了同一个货号最常见，这时直接说「货号」。 */
export function usePickTexts(code: string, candidates: readonly PackProductCandidate[]) {
  const { t } = useAppTranslation("packing");
  const byItemNumber = candidates.length > 0 && candidates.every((item) => sameCode(item.itemNumber, code));
  return {
    title: t(byItemNumber ? "locate.pickItemTitle" : "locate.pickCodeTitle", { count: candidates.length }),
    subtitle: t(byItemNumber ? "locate.pickItemHint" : "locate.pickCodeHint", { code }),
  };
}

/** 候选商品列表，点一行就按它查。 */
export function ProductPickList({
  candidates,
  onSelect,
}: {
  candidates: readonly PackProductCandidate[];
  onSelect: (product: PackProductCandidate) => void;
}) {
  return (
    <View style={packStyles.cardList}>
      {candidates.map((product, index) => (
        <PackProductRow
          key={product.productCode}
          product={product}
          divider={index > 0}
          right={<Chevron />}
          onPress={() => onSelect(product)}
        />
      ))}
    </View>
  );
}

/** 首页扫到 / 输入的码对应多个商品：先选是哪一个，再去商品位置页。 */
export function ProductPickSheet({
  code,
  candidates,
  onDismiss,
  onSelect,
}: {
  code: string;
  candidates: readonly PackProductCandidate[];
  onDismiss: () => void;
  onSelect: (product: PackProductCandidate) => void;
}) {
  const texts = usePickTexts(code, candidates);
  return (
    <BusinessSheet visible={candidates.length > 0} title={texts.title} subtitle={texts.subtitle} onDismiss={onDismiss}>
      <ProductPickList candidates={candidates} onSelect={onSelect} />
    </BusinessSheet>
  );
}
