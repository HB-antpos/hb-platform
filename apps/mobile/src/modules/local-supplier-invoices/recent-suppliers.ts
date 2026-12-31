import { AppAsyncStorage } from "@/shared/storage/async-storage";
import { addRecentSupplierCode } from "./list-view";

const STORAGE_KEY = "@local-supplier-invoices/recent-suppliers/v1";

/** 最近选过的供应商只存在本机，读写失败都不影响筛选本身。 */
export async function loadRecentSupplierCodes(): Promise<string[]> {
  try {
    const stored = await AppAsyncStorage.getObject<unknown>(STORAGE_KEY);
    return Array.isArray(stored) ? stored.filter((code): code is string => typeof code === "string") : [];
  } catch {
    return [];
  }
}

export async function rememberRecentSupplierCode(supplierCode: string): Promise<void> {
  try {
    await AppAsyncStorage.setObject(STORAGE_KEY, addRecentSupplierCode(await loadRecentSupplierCodes(), supplierCode));
  } catch {
    // 存不下就不记，下次照常从完整列表里选。
  }
}
