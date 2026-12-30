/** 商品位置查询的缓存键：首页查到以后先放进去，位置页打开时直接用。 */
export function locateKey(ownerCode: string, code: string, productCode: string | null, allStores: boolean) {
  return ["packing", "locate", ownerCode, code, productCode ?? "", allStores] as const;
}
