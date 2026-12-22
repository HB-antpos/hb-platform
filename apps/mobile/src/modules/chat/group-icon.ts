// 群图标：没换过时用分店名称或群名的首字，换过的用服务端存的文字或图案。纯函数，不依赖界面。
import type { ComponentProps } from "react";
import type { MaterialCommunityIcons } from "@expo/vector-icons";
import { initialOf } from "./display";
import type { ConversationSummary, GroupIcon } from "./types";

export type GroupIconSymbol = ComponentProps<typeof MaterialCommunityIcons>["name"];

export const MAX_ICON_TEXT = 2;

/**
 * 十种底色，配白字的对比度都在 4.5 以上。名称和服务端 ConversationIcon.cs 是同一份。
 * 顺序有用：门店群默认取分店代码最后一位对应的那个，换了顺序各店的颜色都会变。
 */
export const GROUP_ICON_COLORS = [
  { name: "indigo", value: "#4F46E5" },
  { name: "olive", value: "#4D7C0F" },
  { name: "teal", value: "#0F766E" },
  { name: "orange", value: "#C2410C" },
  { name: "sky", value: "#0369A1" },
  { name: "brown", value: "#92400E" },
  { name: "magenta", value: "#A21CAF" },
  { name: "green", value: "#15803D" },
  { name: "rose", value: "#BE123C" },
  { name: "slate", value: "#475569" },
] as const;

/** 能选的图案，和服务端是同一份。 */
export const GROUP_ICON_SYMBOLS = [
  "storefront-outline",
  "warehouse",
  "truck-outline",
  "package-variant-closed",
  "cart-outline",
  "tag-outline",
  "cash-register",
  "gift-outline",
  "pine-tree",
  "balloon",
  "flower-outline",
  "home-outline",
  "lightbulb-outline",
  "silverware-fork-knife",
  "toy-brick-outline",
  "paw-outline",
  "account-group-outline",
  "star-outline",
  "calendar-outline",
  "clipboard-text-outline",
  "wrench-outline",
  "shield-check-outline",
  "coffee-outline",
  "school-outline",
] as const satisfies readonly GroupIconSymbol[];

type IconSource = Pick<ConversationSummary, "id" | "kind" | "name" | "storeCode" | "storeName" | "icon">;

const LETTER = /[0-9A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u3400-\u9fff]/;
const CJK = /[\u3400-\u9fff]/;

/** 前两个单词的首字母，只有一个单词就取一个；中文开头的只取第一个字。一个能用的字都没有时按头像的老办法取。 */
export function lettersOf(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/)
    .map((word) => Array.from(word).find((char) => LETTER.test(char)))
    .filter((char) => char !== undefined);
  const [first, second] = initials;
  if (!first) return initialOf(name);
  // 「Kotara 门店群」只要 K，不要「K门」。
  return (CJK.test(first) || !second || CJK.test(second) ? first : first + second).toUpperCase();
}

/** 输入框里的文字变成图标上的字：去掉不能用的，最多两个，英文大写。 */
export const toIconText = (input: string) =>
  Array.from(input).filter((char) => LETTER.test(char)).slice(0, MAX_ICON_TEXT).join("").toUpperCase();

function hashOf(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  return hash;
}

/** 门店群看分店代码的最后一位，不是数字的按代码算；普通群按群编号算，改群名颜色不变。 */
function defaultColorOf({ id, storeCode }: IconSource): string {
  const digit = storeCode?.match(/\d$/)?.[0];
  return GROUP_ICON_COLORS[digit ? Number(digit) : hashOf(storeCode ?? id) % GROUP_ICON_COLORS.length].name;
}

/** 没换过时的图标。门店群取分店名称，不取群名；分店停用后名称取不到，才用群名。 */
export const defaultIconOf = (conversation: IconSource): GroupIcon => ({
  text: lettersOf(conversation.storeName || conversation.name),
  symbol: null,
  color: defaultColorOf(conversation),
});

const isKnownSymbol = (symbol: string | null): symbol is (typeof GROUP_ICON_SYMBOLS)[number] =>
  (GROUP_ICON_SYMBOLS as readonly (string | null)[]).includes(symbol);

/** 这个群现在该显示的图标。图案或颜色是以后新加的、这个版本不认识时，退回默认。 */
export function iconOf(conversation: IconSource): GroupIcon {
  const { icon } = conversation;
  const known = icon && GROUP_ICON_COLORS.some(({ name }) => name === icon.color) && (icon.text || isKnownSymbol(icon.symbol));
  return known ? icon : defaultIconOf(conversation);
}

export const isSameIcon = (left: GroupIcon, right: GroupIcon) =>
  left.text === right.text && left.symbol === right.symbol && left.color === right.color;

/** 图标怎么画：底色，加上图案或文字。 */
export const paintOf = ({ text, symbol, color }: GroupIcon) => ({
  backgroundColor: GROUP_ICON_COLORS.find(({ name }) => name === color)?.value ?? GROUP_ICON_COLORS[0].value,
  symbol: isKnownSymbol(symbol) ? symbol : null,
  text: text ?? "",
});
