import { QuantityPadSheet } from "@/modules/case-code/QuantityPadSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { middlePackOf } from "../packing-logic";
import type { ExistingItemMode, PackCartonLookup } from "../types";

export interface ScanConfirmRequest {
  /** 换了就重新挂载弹层：上一个商品输的数不能带到下一个。 */
  id: number;
  /** 查到的商品与箱内原有数量。 */
  lookup: PackCartonLookup;
  /** 扫到的外箱箱码；不是箱码为 null。 */
  caseCode: string | null;
  /** 本次数量的预填值；箱码不知道一箱几件，为 null。 */
  quantity: number | null;
  /** 有值 = 改「刚扫入」那次的件数，沿用卡片上已选的累加 / 覆盖。 */
  editing: { mode: ExistingItemMode } | null;
}

interface ScanConfirmSheetProps {
  request: ScanConfirmRequest | null;
  saving: boolean;
  errorMessage?: string | null;
  onDismiss: () => void;
  onConfirm: (choice: { mode: ExistingItemMode; quantity: number }) => void;
}

/** 装箱时输本次件数：关掉「自动添加」后扫到商品、扫到外箱箱码、或在卡片上点「输入本次数量」。 */
export function ScanConfirmSheet({ request, saving, errorMessage, onDismiss, onConfirm }: ScanConfirmSheetProps) {
  const { t } = useAppTranslation("packing");
  if (!request) return null;
  const { lookup, caseCode } = request;
  const { product, quantityInCarton: original } = lookup;
  const middlePack = middlePackOf(lookup);
  const title = caseCode
    ? original > 0
      ? t("scanConfirm.titleCaseExisting", { count: original })
      : t("scanConfirm.titleCase")
    : original > 0
      ? t("scanConfirm.titleExisting", { count: original })
      : t("scanConfirm.titleNew");
  return (
    <QuantityPadSheet
      key={request.id}
      title={title}
      product={{
        name: product.productName || product.productCode,
        codes: [product.itemNumber, product.barcode].filter(Boolean).join(" · ") || product.productCode,
        image: product.productImage,
        note: middlePack ? t("pack.packInfo", { count: middlePack }) : null,
      }}
      caseCode={caseCode}
      existing={original}
      initialQuantity={request.quantity}
      labels={{
        existing: t("scanConfirm.had"),
        quantity: caseCode ? t("scanConfirm.thisCase") : original > 0 ? t("scanConfirm.thisTime") : t("scanConfirm.quantityLabel"),
        total: t("scanConfirm.afterAdd"),
      }}
      // 默认累加：误点确认也不会把原来的数量冲掉。
      modes={
        original > 0 && !caseCode
          ? {
              label: t("pack.existingLabel"),
              add: t("scanConfirm.add"),
              replace: t("scanConfirm.replace"),
              replaceTotal: t("scanConfirm.afterReplace"),
              initial: request.editing?.mode ?? "add",
            }
          : undefined
      }
      confirmLabel={({ total, mode }) =>
        original === 0
          ? t("scanConfirm.packIn", { count: total })
          : mode === "add"
            ? t("pack.addTotal", { count: total })
            : t("pack.replaceTotal", { count: total })
      }
      saving={saving}
      errorMessage={errorMessage}
      onDismiss={onDismiss}
      onConfirm={onConfirm}
    />
  );
}
