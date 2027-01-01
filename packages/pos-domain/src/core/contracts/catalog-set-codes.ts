/**
 * 套装码清单：套装（2 个及以上子项的商品）的每个售卖码，卖的是哪个子项还是整套。
 *
 * 只用来显示子项货号、上传订单时带上子项编号，和商品目录、取价、订单落库都没有关系。
 * 没有清单（旧服务端、还没拉到、本机读不出来）就什么都不显示，收银照常。
 */
export type CatalogSetCode = Readonly<{
  lookupCode: string;
  productCode: string;
  /** 平时是 null；同一个码、同一个商品有两种卖法时才有（主条码同时是某个子项的条码，价格又不同）。 */
  referenceCode: string | null;
  /** 有值 = 卖的是这个子项。 */
  setCodeId: string | null;
  /** 档案里没录货号的子项，这里是它的条码。 */
  setItemNumber: string | null;
  /** 有值 = 卖的是整套，每个子项各 1 件。和 setCodeId 都没有 = 分不出是哪个子项。 */
  setChildCount: number | null;
}>;

export type CatalogSetCodeList = Readonly<{
  storeCode: string;
  version: string;
  /** false = 和本机那份一样，items 为空，留着原来的。 */
  changed: boolean;
  items: readonly CatalogSetCode[];
}>;

/** 查清单用的，购物车行和订单行上本来就有。 */
export type CatalogSetCodeKey = Pick<
  CatalogSetCode,
  "lookupCode" | "productCode" | "referenceCode"
> &
  Readonly<{
    /**
     * 收银员改过价。清单是按原价算的，改了价就可能是在卖同一个码的另一种卖法（另一个子项，或者整套），
     * 只有这个码本来就只属于一个子项的才还认得准，其余当查不到。
     */
    manualPrice: boolean;
  }>;

/** 界面上的套装标记。unknown 只来自服务端认过的小票：几个子项的码或价格一样，没分出来。 */
export type SetSaleMark =
  | Readonly<{ kind: "child"; itemNumber: string | null }>
  | Readonly<{ kind: "whole-set"; childCount: number | null }>
  | Readonly<{ kind: "unknown" }>;

export interface CatalogSetCodeRemotePort {
  getSetCodes(
    input: Readonly<{
      storeCode: string;
      /** 本机那份的版本；null = 本机没有，要整份。 */
      knownVersion: string | null;
      signal?: AbortSignal;
    }>,
  ): Promise<CatalogSetCodeList>;
}

/** 清单里的一条换成界面标记；不是套装、分不出是哪个子项的都不显示。 */
export function setSaleMarkOf(code: CatalogSetCode | null): SetSaleMark | null {
  if (code === null) return null;
  if (code.setCodeId !== null) {
    return { kind: "child", itemNumber: code.setItemNumber };
  }
  return code.setChildCount === null
    ? null
    : { kind: "whole-set", childCount: code.setChildCount };
}
