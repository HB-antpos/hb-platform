import { useState } from "react";
import { QuantityPadSheet } from "@/modules/case-code/QuantityPadSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { defaultLookupPart, lookupPartQuantity, middlePackOf } from "../packing-logic";
import type { ExistingItemMode, PackCartonLookup } from "../types";
import { SetPartPicker } from "./SetChildViews";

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

export interface ScanConfirmChoice {
  mode: ExistingItemMode;
  quantity: number;
  /**
   * 这几件记在套装的哪个子项上：子项编号，或 null = 整套（不分子项）。
   * 不记子项的商品（绝大多数情况）没有这一项，是 undefined，装入的请求和原来一样。
   */
  setCodeId?: string | null;
}

interface ScanConfirmSheetProps {
  request: ScanConfirmRequest | null;
  saving: boolean;
  errorMessage?: string | null;
  onDismiss: () => void;
  onConfirm: (choice: ScanConfirmChoice) => void;
}

/** 装箱时输本次件数：关掉「自动添加」后扫到商品、扫到外箱箱码、或在卡片上点「输入本次数量」。 */
export function ScanConfirmSheet({ request, ...rest }: ScanConfirmSheetProps) {
  if (!request) return null;
  // 按请求重新挂载：上一个商品输的数、选的子项都不带到下一个。
  return <ScanConfirmBody key={request.id} request={request} {...rest} />;
}

function ScanConfirmBody({
  request,
  saving,
  errorMessage,
  onDismiss,
  onConfirm,
}: Omit<ScanConfirmSheetProps, "request"> & { request: ScanConfirmRequest }) {
  const { t } = useAppTranslation("packing");
  const { lookup, caseCode } = request;
  // 启用了库存的分店装套装：先选这几件记在哪个子项上，扫到的是子项自己的码就默认选它。其余情况没有子项，下面和原来一样。
  const tracked = lookup.children.length > 0 && !request.editing;
  const [part, setPart] = useState<string | null>(() => (tracked ? defaultLookupPart(lookup) : null));
  const { product, quantityInCarton: inCarton } = lookup;
  // 「已有」按选中的那一部分算；不记子项时只有整套这一种，就是箱里的合计。
  const original = tracked ? lookupPartQuantity(lookup, part) : inCarton;
  const middlePack = middlePackOf(lookup);
  const title = caseCode
    ? inCarton > 0
      ? t("scanConfirm.titleCaseExisting", { count: inCarton })
      : t("scanConfirm.titleCase")
    : inCarton > 0
      ? t("scanConfirm.titleExisting", { count: inCarton })
      : t("scanConfirm.titleNew");
  return (
    <QuantityPadSheet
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
        existing: tracked ? t("setChild.partHad") : t("scanConfirm.had"),
        quantity: caseCode ? t("scanConfirm.thisCase") : original > 0 ? t("scanConfirm.thisTime") : t("scanConfirm.quantityLabel"),
        total: t("scanConfirm.afterAdd"),
      }}
      extra={tracked ? <SetPartPicker lookup={lookup} value={part} onChange={setPart} disabled={saving} /> : undefined}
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
      onConfirm={(choice) => onConfirm(tracked ? { ...choice, setCodeId: part } : choice)}
    />
  );
}
