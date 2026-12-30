import { useLocalSearchParams } from "expo-router";
import { LocateScreen } from "@/modules/packing";

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value ?? "";
}

export default function PackingLocateRoute() {
  const params = useLocalSearchParams();
  // 首页扫到商品条码 / 箱码或输入货号时带着 code 进来；一码多品已经选过的再带 productCode。
  const code = firstParam(params.code);
  const productCode = firstParam(params.productCode);
  return <LocateScreen key={`${code}|${productCode}`} initialCode={code} initialProductCode={productCode} />;
}
