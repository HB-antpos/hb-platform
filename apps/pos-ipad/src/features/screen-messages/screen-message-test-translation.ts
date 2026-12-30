import en from "@/i18n/locales/en.json";
import zh from "@/i18n/locales/zh.json";

/**
 * 只给本目录的 RNTL 测试用：用真实的 zh.json / en.json 代替 react-i18next，
 * 这样测试断言的就是店员真正看到的文案（含插值和单复数键），文案改了测试会跟着暴露。
 */
type Messages = Readonly<Record<string, string | undefined>>;

const RESOURCES: Readonly<Record<string, Messages | undefined>> = { en, zh };
const FALLBACK: Messages = zh;

export function translateForTest(
  language: string,
  key: string,
  values?: Readonly<Record<string, unknown>>,
): string {
  const messages = RESOURCES[language] ?? FALLBACK;
  const count = values?.count;
  const template =
    messages[key] ??
    (typeof count === "number"
      ? messages[`${key}_${count === 1 ? "one" : "other"}`]
      : undefined) ??
    key;
  return template.replace(/\{\{(\w+)\}\}/gu, (_match: string, name: string) =>
    String(values?.[name] ?? ""),
  );
}
