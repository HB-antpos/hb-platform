import type { SetSaleMark } from "../../core/contracts/catalog-set-codes";

/** 购物车、本机历史、服务器历史共用一份文案，和网页、员工 App 的写法一致。 */
const setSaleCopy = {
  en: {
    child: "Set item",
    whole: "Whole set",
    wholeNote: "1 each of {{total}} items",
    unknown: "Item unknown",
    unknownNote: "Items share a barcode or a price",
  },
  zh: {
    child: "子项",
    whole: "整套",
    wholeNote: "{{total}} 个子项各 1 件",
    unknown: "没分出子项",
    unknownNote: "几个子项的码或价格一样",
  },
} as const;

export type SetSaleLocale = keyof typeof setSaleCopy;

/** tag 是标签里的字；detail 是标签后面那截：子项是货号，其余是一句说明。 */
export function setSaleText(
  locale: SetSaleLocale,
  mark: SetSaleMark,
): Readonly<{ tag: string; detail: string | null }> {
  const copy = setSaleCopy[locale];
  switch (mark.kind) {
    case "child":
      return { tag: copy.child, detail: mark.itemNumber };
    case "whole-set":
      return {
        tag: copy.whole,
        detail:
          mark.childCount === null
            ? null
            : copy.wholeNote.replace("{{total}}", String(mark.childCount)),
      };
    case "unknown":
      return { tag: copy.unknown, detail: copy.unknownNote };
  }
}
