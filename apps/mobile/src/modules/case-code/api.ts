import { apiClient } from "@/shared/api/client";
import { normalizeCasePieces } from "./normalize-case-pieces";

const caseCodeUrl = (caseCode: string) => `/react/v1/product-case-codes/${encodeURIComponent(caseCode)}`;

/** 这个外箱箱码上次记住的件数；没记过、或读取失败都返回 null，由人输入，不挡住扫码。 */
export async function fetchCasePieces(caseCode: string, signal?: AbortSignal): Promise<number | null> {
  try {
    const response = await apiClient.get(caseCodeUrl(caseCode), { signal });
    return normalizeCasePieces(response.data);
  } catch {
    return null;
  }
}

/** 记住一箱几件，全公司共用；记不上不影响本次操作，下次扫到再输一次即可。 */
export async function rememberCasePieces(caseCode: string, piecesPerCase: number): Promise<void> {
  try {
    await apiClient.put(caseCodeUrl(caseCode), { piecesPerCase });
  } catch (error) {
    console.warn("[case-code] failed to remember pieces per case", error);
  }
}
