export interface ScanLookupPayload {
  barcode: string;
  storeCode?: string;
  acceptCaseCode?: true;
}

export function buildScanLookupPayload(
  barcode: string,
  storeCode?: string | null,
  options: { acceptCaseCode?: boolean } = {}
): ScanLookupPayload {
  const normalizedStoreCode = storeCode?.trim();

  return {
    barcode,
    ...(normalizedStoreCode ? { storeCode: normalizedStoreCode } : {}),
    // 声明「扫到外箱箱码会先问一箱几件」，后端才把箱码认成商品（matchType=caseCode）。
    ...(options.acceptCaseCode ? { acceptCaseCode: true as const } : {}),
  };
}
