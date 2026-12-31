import { QuantityPadSheet } from "@/modules/case-code/QuantityPadSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { hasMinOrderQuantity } from "../pick-math";
import type { PickSheetLine } from "../types";

/** 扫到外箱箱码：问一箱几件，拣货算进已拣件数（pick），拣完后装箱算进当前箱（pack）。 */
export function CasePiecesSheet({
  kind,
  line,
  caseCode,
  existing,
  onDismiss,
  onConfirm,
}: {
  kind: "pick" | "pack";
  line: PickSheetLine;
  caseCode: string;
  /** 拣货：这一行已拣几件；装箱：当前箱里已有几件。 */
  existing: number;
  onDismiss: () => void;
  onConfirm: (pieces: number) => void;
}) {
  const { t } = useAppTranslation("warehousePicking");
  return (
    <QuantityPadSheet
      title={existing > 0 ? t(`caseCode.${kind}TitleExisting`, { count: existing }) : t("caseCode.title")}
      product={{
        name: line.productName || line.productCode,
        codes: [line.itemNumber, line.barcode].filter(Boolean).join(" · ") || line.productCode,
        image: line.productImage,
        note: hasMinOrderQuantity(line) ? t("picking.noteMinOrder", { count: line.minOrderQuantity }) : null,
      }}
      caseCode={caseCode}
      existing={existing}
      initialQuantity={null}
      labels={{ existing: t(`caseCode.${kind}Existing`), quantity: t("caseCode.thisCase"), total: t(`caseCode.${kind}After`) }}
      confirmLabel={({ quantity }) => t(`caseCode.${kind}Confirm`, { count: quantity })}
      onDismiss={onDismiss}
      onConfirm={({ quantity }) => onConfirm(quantity)}
    />
  );
}
