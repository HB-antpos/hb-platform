import { QuantityPadSheet } from "@/modules/case-code/QuantityPadSheet";
import type { ScanCasePrompt } from "@/modules/scanner/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";

/** 订货扫到外箱箱码：先问一箱几件再加购；按起订量加会把一整箱当成一份。订货页和购物车共用。 */
export function ScanCaseQuantitySheet({
  prompt,
  onDismiss,
  onConfirm,
}: {
  prompt: ScanCasePrompt | null;
  onDismiss: () => void;
  onConfirm: (quantity: number) => void;
}) {
  const { t } = useAppTranslation("common");
  if (!prompt) return null;
  const { product, cartQuantity } = prompt;
  return (
    <QuantityPadSheet
      key={prompt.id}
      title={cartQuantity > 0 ? t("scanner.caseTitleExisting", { count: cartQuantity }) : t("scanner.caseTitle")}
      product={{
        name: product.productName || product.productCode,
        codes: [product.itemNumber, product.barcode].filter(Boolean).join(" · ") || product.productCode,
        image: product.productImage,
        note: product.minOrderQuantity > 1 ? t("orderRow.minOrder", { quantity: product.minOrderQuantity }) : null,
      }}
      caseCode={prompt.barcode}
      existing={cartQuantity}
      initialQuantity={null}
      labels={{ existing: t("scanner.caseInCart"), quantity: t("scanner.caseThis"), total: t("scanner.caseAfter") }}
      confirmLabel={({ quantity }) => t("scanner.caseConfirm", { count: quantity })}
      onDismiss={onDismiss}
      onConfirm={({ quantity }) => onConfirm(quantity)}
    />
  );
}
