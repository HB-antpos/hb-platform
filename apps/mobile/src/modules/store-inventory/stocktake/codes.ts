// 断网、或者等不到服务器的时候，用手机上已经有的商品认码。只认得这几个：和别的商品共用条码的，联网才知道。
// 顺序和后端 StockCodeFinder 一致：主码 → 子项和多码的码 → 外箱箱码；前两种各试原样和前导 0 的另一种写法。
import { getCaseCodeItemBarcode, getLeadingZeroBarcodeVariant } from "@/modules/scanner/barcode-variants";
import type { CountLookup, CountProduct } from "./types";

/** 一个码认到的商品。setCodeId 为 null = 套装，但分不出是哪个子项，要人选。 */
interface CodeMatch {
  product: CountProduct;
  setCodeId: string | null;
}

const normalize = (value: string | undefined) => (value ?? "").trim().toLowerCase();

/** 原样在前；前导 0 的另一种写法只在原样认不出时才试（两种写法可能分属两个商品）。 */
function spellingsOf(code: string): string[] {
  const variant = getLeadingZeroBarcodeVariant(code);
  return variant ? [code, variant] : [code];
}

/** 主条码、货号、商品编码。套装的主码分不出是哪个子项。 */
function matchMain(products: readonly CountProduct[], code: string): CodeMatch[] {
  return products
    .filter((product) => [product.barcode, product.itemNumber, product.productCode].some((value) => normalize(value) === code))
    .map((product) => ({ product, setCodeId: product.children.length > 0 ? null : "" }));
}

/** 多码商品哪个码都归到同一个库存；套装的认到那个子项，几个子项同一个码的由人选。 */
function matchSub(products: readonly CountProduct[], code: string): CodeMatch[] {
  const has = (codes: readonly string[]) => codes.some((value) => normalize(value) === code);
  return products.flatMap((product): CodeMatch[] => {
    if (product.children.length === 0) return has(product.codes) ? [{ product, setCodeId: "" }] : [];
    const children = product.children.filter((child) => has(child.codes));
    if (children.length === 0) return [];
    return [{ product, setCodeId: children.length === 1 ? children[0].setCodeId : null }];
  });
}

/** 箱码只比条码，不比货号，免得纯数字的货号误撞。 */
function matchCaseCode(products: readonly CountProduct[], code: string): CodeMatch[] {
  const itemBarcode = getCaseCodeItemBarcode(code);
  if (!itemBarcode) return [];
  const barcodes = spellingsOf(itemBarcode);
  return products
    .filter((product) => barcodes.includes(normalize(product.barcode)))
    .map((product) => ({ product, setCodeId: product.children.length > 0 ? null : "" }));
}

/** 用手机上已经有的商品认一个码；认不出返回空。 */
export function lookupKnownCode(products: readonly CountProduct[], scanned: string): CountLookup | null {
  const code = normalize(scanned);
  if (!code) return null;
  for (const match of [matchMain, matchSub]) {
    for (const spelling of spellingsOf(code)) {
      const matches = match(products, spelling);
      if (matches.length > 0) return toLookup(matches, false);
    }
  }
  const cases = matchCaseCode(products, code);
  return cases.length > 0 ? toLookup(cases, true) : null;
}

function toLookup(matches: readonly CodeMatch[], isCaseCode: boolean): CountLookup {
  if (matches.length > 1) {
    return { status: "choose-product", isCaseCode, candidates: matches.map((match) => match.product) };
  }
  const [{ product, setCodeId }] = matches;
  return setCodeId === null
    ? { status: "choose-child", product, isCaseCode, candidates: [] }
    : { status: "found", product, setCodeId, isCaseCode, candidates: [] };
}
