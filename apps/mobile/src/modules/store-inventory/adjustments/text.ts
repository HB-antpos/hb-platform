import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import type { Tr } from "../labels";
import { useInventoryText } from "../ui";

/** t 是登记页自己的文案（storeStockAdjust），tr 是库存各页共用的（storeInventory）。 */
export function useAdjustText() {
  const { t } = useAppTranslation("storeStockAdjust");
  const { t: tr, errorText } = useInventoryText();
  return { t: t as unknown as Tr, tr, errorText };
}
