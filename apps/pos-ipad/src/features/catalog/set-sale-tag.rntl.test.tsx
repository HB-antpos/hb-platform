import { expect, jest, test } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { CartLineSetSale, SetSaleTag } from "./set-sale-tag";

import { createAud, type CartLine } from "@/core/contracts";
import { posColors } from "@/ui/theme";
import type {
  CatalogSetCodeKey,
  SetSaleMark,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";

const line: CartLine = {
  lineId: "line-1",
  productCode: "P-SET",
  itemNumber: "KI093120",
  lookupCode: "9300000004488",
  displayName: "WATER BOTTLE 3 COLOURS",
  quantity: "1",
  unitPrice: createAud(400),
  discount: createAud(0),
  actualAmount: createAud(400),
  priceSource: "catalog",
  syncProvenance: { referenceCode: "REF-2", priceSource: 1 },
  kind: "sale",
  returnSourceKey: null,
  originalOrderGuid: null,
  originalOrderDetailGuid: null,
};

test("子项带货号、整套带每个子项各几件、没分出来的说明原因，三种颜色不同", async () => {
  const cases = [
    [
      { kind: "child", itemNumber: "KI093120-02" },
      "子项",
      "KI093120-02",
      posColors.blueSoft,
    ],
    [
      { kind: "whole-set", childCount: 3 },
      "整套",
      "3 个子项各 1 件",
      posColors.surfaceAlt,
    ],
    [
      { kind: "unknown" },
      "没分出子项",
      "几个子项的码或价格一样",
      posColors.yellowSoft,
    ],
  ] as const;
  for (const [mark, tag, detail, backgroundColor] of cases) {
    const screen = await render(
      <SetSaleTag locale="zh" mark={mark} testID="tag" />,
    );
    expect(StyleSheet.flatten(screen.getByText(tag).props.style)).toMatchObject({
      backgroundColor,
    });
    expect(screen.getByText(detail)).toBeTruthy();
    await screen.unmount();
  }
});

test("购物车行按这一行的码、商品、引用号和改没改过价查；换了商品、改了价就丢掉旧结果，查不到、出错都不显示", async () => {
  const answers: ((mark: SetSaleMark | null) => void)[] = [];
  const failures: ((error: Error) => void)[] = [];
  const resolve = jest.fn(
    (_line: CatalogSetCodeKey) =>
      new Promise<SetSaleMark | null>((done, fail) => {
        answers.push(done);
        failures.push(fail);
      }),
  );
  const row = (item: CartLine) => (
    <CartLineSetSale line={item} locale="en" resolve={resolve} testID="tag" />
  );
  const screen = await render(row(line));
  expect(resolve).toHaveBeenLastCalledWith({
    lookupCode: "9300000004488",
    productCode: "P-SET",
    referenceCode: "REF-2",
    manualPrice: false,
  });
  expect(screen.queryByTestId("tag")).toBeNull();

  // 第一次的结果还没回来就换了码：迟到的旧结果不能贴到新商品上。
  const { syncProvenance: _dropped, ...withoutReference } = line;
  await screen.rerender(row({ ...withoutReference, lookupCode: "9300000004471" }));
  expect(resolve).toHaveBeenLastCalledWith({
    lookupCode: "9300000004471",
    productCode: "P-SET",
    referenceCode: null,
    manualPrice: false,
  });
  await act(async () => answers[0]?.({ kind: "child", itemNumber: "OLD" }));
  expect(screen.queryByTestId("tag")).toBeNull();
  await act(async () => answers[1]?.({ kind: "child", itemNumber: "KI093120-01" }));
  expect(screen.getByText("Set item")).toBeTruthy();
  expect(screen.getByText("KI093120-01")).toBeTruthy();

  // 新的还没查到，上一个商品的标签就要先收起来。
  await screen.rerender(row({ ...line, lookupCode: "PLAIN" }));
  expect(screen.queryByTestId("tag")).toBeNull();
  await act(async () => answers[2]?.(null));
  expect(screen.queryByTestId("tag")).toBeNull();

  await screen.rerender(row({ ...line, lookupCode: "BROKEN" }));
  await act(async () => failures[3]?.(new Error("db locked")));
  expect(screen.queryByTestId("tag")).toBeNull();

  await screen.rerender(row(line));
  await act(async () => answers[4]?.({ kind: "child", itemNumber: "KI093120-02" }));
  expect(screen.getByText("KI093120-02")).toBeTruthy();
  await screen.rerender(row({ ...line, priceSource: "manual" }));
  expect(resolve).toHaveBeenLastCalledWith(
    expect.objectContaining({ lookupCode: "9300000004488", manualPrice: true }),
  );
  expect(screen.queryByTestId("tag")).toBeNull();
});
