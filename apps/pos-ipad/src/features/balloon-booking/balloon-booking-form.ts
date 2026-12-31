import {
  BALLOON_BOOKING_MAX_NAME_LENGTH,
  BALLOON_BOOKING_MAX_NOTE_LENGTH,
} from "./balloon-booking-types";

/** 04 开头的 10 位手机号，或 02 / 03 / 07 / 08 开头的座机号；与服务端同一条规则。 */
const AUSTRALIAN_PHONE = /^0[23478][0-9]{8}$/u;
export const BALLOON_BOOKING_PHONE_LENGTH = 10;

/** 去掉首尾和连续空格，存成一行。 */
export function normalizeSingleLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

export function isCustomerNameValid(value: string): boolean {
  const name = normalizeSingleLine(value);
  return name.length > 0 && name.length <= BALLOON_BOOKING_MAX_NAME_LENGTH;
}

export function isPhoneValid(value: string): boolean {
  return AUSTRALIAN_PHONE.test(normalizePhone(value));
}

/** 去空格、横线、括号、点，+61 换成 0。 */
export function normalizePhone(value: string): string {
  const compact = value.replace(/[\s\-().]/gu, "");
  return compact.startsWith("+61") ? `0${compact.slice(3)}` : compact;
}

/** 显示和打印：0412 345 678 / 07 3456 7890。没填满时也按这个分段，边输边看得清。 */
export function formatPhone(value: string): string {
  const digits = normalizePhone(value);
  const breaks = digits.startsWith("04") ? [4, 7] : [2, 6];
  return [
    digits.slice(0, breaks[0]),
    digits.slice(breaks[0], breaks[1]),
    digits.slice(breaks[1]),
  ]
    .filter((part) => part.length > 0)
    .join(" ");
}

export type BalloonBookingTextKey =
  | Readonly<{ kind: "char"; char: string }>
  | Readonly<{ kind: "space" }>
  | Readonly<{ kind: "backspace" }>
  | Readonly<{ kind: "clear" }>;

/** 姓名、备注的屏幕键盘：不允许开头空格和连续空格，到长度上限就不再加。 */
export function applyTextKey(
  value: string,
  key: BalloonBookingTextKey,
  maxLength: number,
): string {
  switch (key.kind) {
    case "clear":
      return "";
    case "backspace":
      return value.slice(0, -1);
    case "space":
      return value.length === 0 || value.endsWith(" ") || value.length >= maxLength
        ? value
        : `${value} `;
    case "char":
      return value.length >= maxLength ? value : `${value}${key.char}`;
  }
}

/** 自动大写：开头和空格后面的第一个字母。店员不用每次都点 Shift。 */
export function shouldCapitalizeNext(value: string, field: "name" | "note"): boolean {
  if (value.length === 0) return true;
  // 姓名每个词首字母大写；备注只有句首。
  return field === "name" && /[\s'-]$/u.test(value);
}

/** 点一下常用短语：加在后面，用逗号隔开；已经有了就不重复加，放不下就不加。 */
export function appendNotePhrase(note: string, phrase: string): string {
  const current = note.trim().replace(/[,，]$/u, "").trimEnd();
  const existing = current.toLowerCase().split(",").map((part) => part.trim());
  if (existing.includes(phrase.toLowerCase())) return note;
  const next = current.length === 0 ? phrase : `${current}, ${phrase}`;
  return next.length <= BALLOON_BOOKING_MAX_NOTE_LENGTH ? next : note;
}
