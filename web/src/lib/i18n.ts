import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

import enUS from "../locales/en-US.json";
import zhCN from "../locales/zh-CN.json";

function normalizeDetectedLanguage(language: string): string {
  const base = language.toLowerCase().split(/[-_]/, 1)[0];
  if (base === "en") return "en-US";
  if (base === "zh") return "zh-CN";
  return language;
}

i18n.on("languageChanged", (language) => {
  if (typeof document !== "undefined") document.documentElement.lang = language;
});

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      "en-US": { translation: enUS },
      "zh-CN": { translation: zhCN },
    },
    supportedLngs: ["en-US", "zh-CN"],
    // Locale files use flat keys that contain dots ("shell.nav.Reports"); never split them into paths.
    keySeparator: false,
    fallbackLng: "zh-CN",
    interpolation: {
      escapeValue: false, // React already escapes
    },
    detection: {
      order: ["localStorage", "navigator"],
      caches: ["localStorage"],
      convertDetectedLanguage: normalizeDetectedLanguage,
    },
  });

export default i18n;
