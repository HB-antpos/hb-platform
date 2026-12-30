import {
  SPECIAL_PRODUCT_CATEGORY_ALL,
  SPECIAL_PRODUCT_CATEGORY_UNCATEGORIZED,
  type SpecialProductCategory,
  type SpecialProductCategoryAssignment,
  type SpecialProductCategorySelection,
} from "@hb/pos-domain/core/contracts/special-product-categories";

import type { SpecialProductItem } from "@/core/contracts";

/** 分类栏上各行的数量；byCategory 以分类 id 为键。 */
export type SpecialProductCategoryCounts = Readonly<{
  all: number;
  uncategorized: number;
  byCategory: Readonly<Record<string, number>>;
}>;

export type SpecialProductsCategoryView = Readonly<{
  /** 实际生效的选中项（已处理「分类被删除 / 未分类为空 / 没有分类」的回退）。 */
  selectedCategoryId: SpecialProductCategorySelection;
  /** 页面网格要显示的商品：先看「已在购物车」与搜索，都没有时按选中分类。 */
  visibleItems: readonly SpecialProductItem[];
  counts: SpecialProductCategoryCounts;
  /** 特殊商品里当前已在购物车的种数（「已在购物车」标签上的数字）。 */
  inCartCount: number;
  /** 实际生效的「只看已在购物车」：购物车里没有任何特殊商品时自动失效。 */
  inCartOnly: boolean;
}>;

/** 空购物车：没有接入购物车读取时的默认值。 */
export const EMPTY_SPECIAL_PRODUCT_CART_QUANTITIES: ReadonlyMap<string, number> =
  new Map();

export const EMPTY_SPECIAL_PRODUCT_CATEGORY_COUNTS: SpecialProductCategoryCounts =
  Object.freeze({ all: 0, uncategorized: 0, byCategory: Object.freeze({}) });

/**
 * 由「本机全部特殊商品 + 分类快照 + 选中项 + 搜索词」派生页面视图（纯函数，便于单测）。
 *
 * 规则（与产品约定一致）：
 * - 归属只在「商品当前仍是本机特殊商品」时才算（取消标记不删归属行，重新标记回到原分类）；
 * - 没有任何分类 → 一切与分类功能上线前完全一致：选中项恒为全部、列表 = 本机顺序；
 * - 「只看已在购物车」开启 → 在「全部」特殊商品里取已在购物车的（跨分类，与 WPF 一致）；
 * - 搜索词非空 → 始终在「全部」特殊商品里过滤，不受当前分类限制，顺序沿用本机顺序；
 *   与「只看已在购物车」同时开启时两者取交集；
 * - 选中真实分类 → 该分类的商品，按服务器分类内顺序（sortOrder，再按商品编码稳定排序）；
 * - 选中「全部」「未分类」 → 本机顺序（不提供服务器排序）。
 */
export function deriveSpecialProductsCategoryView(
  input: Readonly<{
    items: readonly SpecialProductItem[];
    categories: readonly SpecialProductCategory[];
    assignments: readonly SpecialProductCategoryAssignment[];
    selection: SpecialProductCategorySelection;
    search: string;
    /** 购物车里各商品（销售行）的数量；不传 = 空购物车。 */
    cartQuantities?: ReadonlyMap<string, number>;
    /** 用户是否点开了「已在购物车」标签。 */
    inCartOnly?: boolean;
  }>,
): SpecialProductsCategoryView {
  const { items, categories, assignments, search } = input;
  const cartQuantities =
    input.cartQuantities ?? EMPTY_SPECIAL_PRODUCT_CART_QUANTITIES;
  const isInCart = (item: SpecialProductItem) =>
    (cartQuantities.get(item.productCode) ?? 0) > 0;
  const inCartCount = items.filter(isInCart).length;
  // 购物车里已经没有特殊商品时标签会隐藏，筛选也跟着失效，避免停在一张空列表上。
  const inCartOnly = input.inCartOnly === true && inCartCount > 0;
  const categoryIds = new Set(categories.map((category) => category.categoryId));
  const itemCodes = new Set(items.map((item) => item.productCode));

  // 只保留「指向存在的分类、且商品当前仍是特殊商品」的归属。
  const effective = assignments.filter(
    (assignment) =>
      categoryIds.has(assignment.categoryId) &&
      itemCodes.has(assignment.productCode),
  );
  const categoryByProduct = new Map<string, string>();
  const byCategory: Record<string, number> = {};
  for (const category of categories) byCategory[category.categoryId] = 0;
  for (const assignment of effective) {
    categoryByProduct.set(assignment.productCode, assignment.categoryId);
    byCategory[assignment.categoryId] =
      (byCategory[assignment.categoryId] ?? 0) + 1;
  }
  const counts: SpecialProductCategoryCounts = Object.freeze({
    all: items.length,
    uncategorized: items.length - categoryByProduct.size,
    byCategory: Object.freeze(byCategory),
  });

  // 选中项回退：没有分类 / 分类被删除 / 「未分类」已空（分类栏里该行会隐藏）→ 全部。
  let selectedCategoryId: SpecialProductCategorySelection =
    SPECIAL_PRODUCT_CATEGORY_ALL;
  if (categories.length > 0) {
    if (
      input.selection === SPECIAL_PRODUCT_CATEGORY_UNCATEGORIZED
        ? counts.uncategorized > 0
        : categoryIds.has(input.selection)
    ) {
      selectedCategoryId = input.selection;
    }
  }

  const tokens = searchTokens(search);
  if (inCartOnly || tokens.length > 0) {
    return Object.freeze({
      selectedCategoryId,
      visibleItems: Object.freeze(
        items.filter(
          (item) =>
            (!inCartOnly || isInCart(item)) &&
            (tokens.length === 0 || matchesSearch(item, tokens)),
        ),
      ),
      counts,
      inCartCount,
      inCartOnly,
    });
  }

  let visibleItems: readonly SpecialProductItem[];
  if (selectedCategoryId === SPECIAL_PRODUCT_CATEGORY_ALL) {
    visibleItems = items;
  } else if (selectedCategoryId === SPECIAL_PRODUCT_CATEGORY_UNCATEGORIZED) {
    visibleItems = items.filter(
      (item) => !categoryByProduct.has(item.productCode),
    );
  } else {
    const byCode = new Map(items.map((item) => [item.productCode, item]));
    visibleItems = effective
      .filter((assignment) => assignment.categoryId === selectedCategoryId)
      .sort(
        (left, right) =>
          left.sortOrder - right.sortOrder ||
          left.productCode.localeCompare(right.productCode),
      )
      .map((assignment) => byCode.get(assignment.productCode)!);
  }
  return Object.freeze({
    selectedCategoryId,
    // 「全部」直接复用 items 引用，避免每次状态变化都复制整张列表、让网格无谓重绘。
    visibleItems:
      visibleItems === items ? items : Object.freeze([...visibleItems]),
    counts,
    inCartCount,
    inCartOnly,
  });
}

/**
 * 某个分类在服务器快照里的完整顺序（sortOrder，再按商品编码稳定排序）。
 * 快照里的归属已经是服务器「当前仍是特殊商品」的全集，可能比本机列表多（本机还没下载到的商品）；
 * 分类内排序必须在这份完整顺序上挪动，发给服务器的才是它要求的「全部商品的一个排列」。
 */
export function specialProductCategoryServerOrder(
  assignments: readonly SpecialProductCategoryAssignment[],
  categoryId: string,
): string[] {
  return assignments
    .filter((assignment) => assignment.categoryId === categoryId)
    .sort(
      (left, right) =>
        left.sortOrder - right.sortOrder ||
        left.productCode.localeCompare(right.productCode),
    )
    .map((assignment) => assignment.productCode);
}

/** 商品编码 → 所在分类；只算指向现存分类的归属。整理模式的卡片用它显示「在哪个分类」。 */
export function mapSpecialProductCategoryByProduct(
  categories: readonly SpecialProductCategory[],
  assignments: readonly SpecialProductCategoryAssignment[],
): ReadonlyMap<string, SpecialProductCategory> {
  const byId = new Map(
    categories.map((category) => [category.categoryId, category]),
  );
  const result = new Map<string, SpecialProductCategory>();
  for (const assignment of assignments) {
    const category = byId.get(assignment.categoryId);
    if (category) result.set(assignment.productCode, category);
  }
  return result;
}

/** 搜索词按空白拆成多个关键词，要求全部命中（不区分大小写）。 */
function searchTokens(search: string): readonly string[] {
  return search
    .toLocaleLowerCase()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
}

/** 名称 / 货号 / 条码 / 商品编码（含卡片上显示的查找码、参考码）任一命中即算该关键词命中。 */
function matchesSearch(
  item: SpecialProductItem,
  tokens: readonly string[],
): boolean {
  const haystack = [
    item.displayName,
    item.itemNumber,
    item.barcode,
    item.productCode,
    item.lookupCode,
    item.referenceCode,
  ]
    .filter((value): value is string => typeof value === "string")
    .join("\n")
    .toLocaleLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/**
 * 把「视图子集」的新顺序写回完整顺序：子集成员依次填回它们在完整顺序里占的位置，
 * 非成员的相对位置不动。子集 = 完整列表时等价于直接用新顺序，所以「全部」视图的
 * 本机排序行为与分类功能上线前完全一致；「未分类」视图只重排未分类商品。
 */
export function applySubsetOrder(
  fullOrder: readonly string[],
  subsetNewOrder: readonly string[],
): string[] {
  const subset = new Set(subsetNewOrder);
  const queue = [...subsetNewOrder];
  return fullOrder.map((code) => (subset.has(code) ? queue.shift()! : code));
}
