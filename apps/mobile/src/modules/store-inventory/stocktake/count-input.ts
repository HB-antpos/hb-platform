// 录数量那张卡片上的算法：按键怎么变成数、箱里的怎么算、合计多少、存成什么样的一条录入。纯函数，方便测。
import type { CountSlot, DraftLine } from "./draft";
import type { NewEntry } from "./session";
import type { CountProduct } from "./types";

/** 货架上一样东西不会有六位数；多按一下不至于录成几十万。 */
const MAX_DIGITS = 5;

/** 正在录的商品。断网时认不出来的只有码。 */
export interface CountTarget {
  slot?: CountSlot;
  code?: string;
  product?: CountProduct;
  /** 扫到的是外箱的码 */
  isCaseCode?: boolean;
}

export interface CountInput {
  /** 这一格之前录过：再加几件，还是重数、以这次为准 */
  mode: "add" | "set";
  /** 货架上几件；还没按是空串 */
  shelf: string;
  /** 点过「箱已拆」是 true，又点了「恢复」是 false；没点过是空 */
  isUnpacked: boolean | null;
}

export function startInput(mode: CountInput["mode"] = "add"): CountInput {
  return { mode, shelf: "", isUnpacked: null };
}

export function pressDigit(input: CountInput, digit: number): CountInput {
  const { shelf } = input;
  if (shelf.length >= MAX_DIGITS) return input;
  return { ...input, shelf: shelf === "0" ? String(digit) : `${shelf}${digit}` };
}

export function eraseDigit(input: CountInput): CountInput {
  return { ...input, shelf: input.shelf.slice(0, -1) };
}

export interface CountForm {
  /** 货架上之前录过几件；没录过是空 */
  recorded: number | null;
  /** 存放的箱里几件。点了「箱已拆」也还是原来的数，划掉给人看 */
  boxes: number;
  /** 这些件数是几箱；断网时只有单子上的行，不知道几箱，是 0 */
  cartons: number;
  isUnpacked: boolean;
  /** 合计里算几件箱内的 */
  boxQuantity: number;
  /** 货架加箱；货架还没按数字是空 */
  total: number | null;
}

/**
 * 卡片上每一格现在该是多少。line 是这张单里已经录过的同一格。
 * 只有记成 0 件才算「箱已拆」：别的手机可能手工改过箱内件数，和打包记录不一样也照它的数显示、沿用。
 */
export function countFormOf({ slot, product }: CountTarget, line: DraftLine | undefined, input: CountInput): CountForm {
  const packed = slot?.storedQuantity ?? 0;
  const boxes = line?.boxQuantity || packed;
  const isUnpacked = boxes > 0 && (input.isUnpacked ?? line?.boxQuantity === 0);
  const boxQuantity = isUnpacked ? 0 : boxes;
  const recorded = line?.shelfQuantity ?? null;
  const shelf = input.shelf === "" ? null : Number(input.shelf) + (input.mode === "add" ? (recorded ?? 0) : 0);
  const packedOf = product?.children.find((child) => child.setCodeId === slot?.setCodeId) ?? product;
  return {
    recorded,
    boxes,
    cartons: boxes === packed ? (packedOf?.storedCartonCount ?? 0) : 0,
    isUnpacked,
    boxQuantity,
    total: shelf === null ? null : shelf + boxQuantity,
  };
}

/** 按「确定」存下来的那一条；货架还没按数字是空。箱里的数没动过就不带，让服务器按打包记录算。 */
export function entryOf(target: CountTarget, line: DraftLine | undefined, input: CountInput): NewEntry | null {
  if (input.shelf === "") return null;
  const { slot, code } = target;
  const { boxQuantity } = countFormOf(target, line, input);
  const before = line?.boxQuantity ?? slot?.storedQuantity ?? 0;
  return {
    mode: input.mode,
    quantity: Number(input.shelf),
    ...(boxQuantity === before ? null : { boxQuantity }),
    ...(slot ? { slot } : { code }),
  };
}
