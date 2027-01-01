import type {
  CatalogSetCode,
  CatalogSetCodeList,
  CatalogSetCodeRemotePort,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";
import { printableItemNumber } from "@hb/pos-domain/core/contracts/product-display-name";

import { HbposApiError, unwrapHbposEnvelope, type HbposEnvelope, type HbposTransport } from "../../transport";
import type { components } from "../../openapi";

type GeneratedList = components["schemas"]["CatalogSetCodesResponse"];
type GeneratedCode = components["schemas"]["CatalogSetCodeDto"];

/** 整份近万行，门店网慢时通用的超时不够。 */
const TIMEOUT_MS = 60_000;

/** 一家店的套装码清单。门店对不上、字段类型不对就整份不要，由调用方留着本机原来的。 */
export class HbposCatalogSetCodesApi implements CatalogSetCodeRemotePort {
  public constructor(private readonly transport: HbposTransport) {}

  public async getSetCodes(
    input: Parameters<CatalogSetCodeRemotePort["getSetCodes"]>[0],
  ): Promise<CatalogSetCodeList> {
    const response = await this.transport.request<HbposEnvelope<GeneratedList>>({
      method: "GET",
      url: "/api/v1/catalog/sellable-items/set-codes",
      params: {
        storeCode: input.storeCode,
        ...(input.knownVersion === null
          ? {}
          : { knownVersion: input.knownVersion }),
      },
      timeoutMs: TIMEOUT_MS,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return normalizeList(unwrapHbposEnvelope(response.data), input.storeCode);
  }
}

function normalizeList(
  source: GeneratedList,
  requestedStoreCode: string,
): CatalogSetCodeList {
  const storeCode = requiredText(source.storeCode, "storeCode");
  if (storeCode !== requestedStoreCode) throw invalid("storeCode");
  if (typeof source.changed !== "boolean") throw invalid("changed");
  if (!Array.isArray(source.items)) throw invalid("items");
  return {
    storeCode,
    version: requiredText(source.version, "version"),
    changed: source.changed,
    items: source.items.map(normalizeCode),
  };
}

function normalizeCode(source: GeneratedCode): CatalogSetCode {
  const setChildCount = source.setChildCount ?? null;
  if (
    setChildCount !== null &&
    (!Number.isSafeInteger(setChildCount) || setChildCount <= 0)
  ) {
    throw invalid("setChildCount");
  }
  return {
    lookupCode: requiredText(source.lookupCode, "lookupCode"),
    productCode: requiredText(source.productCode, "productCode"),
    referenceCode: optionalText(source.referenceCode, "referenceCode"),
    setCodeId: optionalText(source.setCodeId, "setCodeId"),
    setItemNumber: optionalText(
      printableItemNumber(source.setItemNumber),
      "setItemNumber",
    ),
    setChildCount,
  };
}

function requiredText(value: unknown, field: string): string {
  const text = optionalText(value, field);
  if (text === null) throw invalid(field);
  return text;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalid(field);
  return value.trim() || null;
}

function invalid(field: string): HbposApiError {
  return new HbposApiError(
    `Catalog set codes response field is invalid: ${field}.`,
    { kind: "envelope", code: "CATALOG_SET_CODES_RESPONSE_INVALID" },
  );
}
