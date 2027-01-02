import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import type { Tr } from "../labels";
import { useInventoryText } from "../ui";

/** t 是盘点自己的文案（storeStocktake），tr 是库存各页共用的（storeInventory）。 */
export function useStocktakeText() {
  const { t } = useAppTranslation("storeStocktake");
  const { t: tr, errorText } = useInventoryText();
  return { t: t as unknown as Tr, tr, errorText };
}
