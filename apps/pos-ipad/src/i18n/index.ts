import * as Localization from "expo-localization";
import { createInstance } from "i18next";
import { initReactI18next } from "react-i18next";

import { fillCopyTemplate, type DeviceNounLocale } from "@/i18n/device-noun";
import en from "@/i18n/locales/en.json";
import zh from "@/i18n/locales/zh.json";
import {
  readStoredLanguage,
  saveStoredLanguage,
  type AppLanguage,
} from "@/ui/preferences/terminal-ui-preferences";

const i18n = createInstance();

/**
 * 全局文案包里的「这台 iPad」写成 {{device}}，初始化时就按当前设备换成「iPad / 平板」，
 * 这样各页面照旧调用 t(key)、不必每处都传 device。其它占位符原样保留，交给 i18next 插值。
 */
function withDeviceNoun(
  messages: Readonly<Record<string, string>>,
  locale: DeviceNounLocale,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(messages).map(([key, value]) => [
      key,
      fillCopyTemplate(value, locale),
    ]),
  );
}

function detectDeviceLanguage(): AppLanguage {
  return Localization.getLocales()[0]?.languageCode === "zh" ? "zh" : "en";
}

export function resolveInitialLanguage(): AppLanguage {
  return readStoredLanguage() ?? detectDeviceLanguage();
}

const preferredLanguage = resolveInitialLanguage();

void i18n.use(initReactI18next).init({
  compatibilityJSON: "v4",
  fallbackLng: "en",
  lng: preferredLanguage,
  resources: {
    en: { translation: withDeviceNoun(en, "en") },
    zh: { translation: withDeviceNoun(zh, "zh") },
  },
  interpolation: {
    escapeValue: false,
  },
});

export async function changeAppLanguage(language: AppLanguage): Promise<void> {
  await i18n.changeLanguage(language);
  await saveStoredLanguage(language);
}

export async function toggleAppLanguage(): Promise<AppLanguage> {
  const currentLanguage = i18n.resolvedLanguage ?? i18n.language;
  const nextLanguage: AppLanguage = currentLanguage.startsWith("zh") ? "en" : "zh";
  await changeAppLanguage(nextLanguage);
  return nextLanguage;
}

export type { AppLanguage } from "@/ui/preferences/terminal-ui-preferences";
export default i18n;
