import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

import enUS from "../locales/en-US.json";

// #676 / 包体预算：仅 en-US（默认 + 回退）静态进入口 chunk；zh-CN 按需动态加载，
// 避免两个全量语言包（各约 29KB 原始）把首屏 shell 撑破 200KB gzip 门限（见 check-bundle.mjs）。
// 其余页面仍可 import() 任一 locale；只有入口只保证 en-US 就绪。
let zhLoading: Promise<void> | undefined;

function normalizeDetectedLanguage(language: string): string {
  const base = language.toLowerCase().split(/[-_]/, 1)[0];
  if (base === "en") return "en-US";
  if (base === "zh") return "zh-CN";
  return language;
}

i18n.on("languageChanged", (language) => {
  if (typeof document !== "undefined") document.documentElement.lang = language;
  // 切换到中文时确保该语言包已就绪（首次为动态加载）。
  void (async () => {
    const base = (language ?? "").toLowerCase();
    if (base.startsWith("zh")) await ensureLocaleForPrimaryLanguage();
  })();
});

export const i18nReady: Promise<unknown> = i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      "en-US": { translation: enUS },
    },
    supportedLngs: ["en-US", "zh-CN"],
    // Locale files use flat keys that contain dots ("shell.nav.Reports"); never split them into paths.
    keySeparator: false,
    fallbackLng: "en-US",
    partialBundledLanguages: true,
    interpolation: {
      escapeValue: false, // React already escapes
    },
    detection: {
      order: ["localStorage", "navigator"],
      caches: ["localStorage"],
      convertDetectedLanguage: normalizeDetectedLanguage,
    },
  });

/**
 * 确保当前语言对应的语言包在首帧渲染前就绪。en-US 已静态就绪；zh-CN 按需 import()。
 * 在入口（main.tsx）首帧前调用，避免中文用户首帧闪现回退英文。
 */
export async function ensureLocaleForPrimaryLanguage(): Promise<void> {
  try {
    await i18nReady;
  } catch {
    return; // 初始化失败走回退语言，不阻塞挂载。
  }
  const base = (i18n.language || i18n.resolvedLanguage || "").toLowerCase();
  if (!base.startsWith("zh")) return;
  if (!i18n.hasResourceBundle("zh-CN", "translation")) {
    zhLoading ??= import("../locales/zh-CN.json")
      .then((mod) => {
        i18n.addResourceBundle("zh-CN", "translation", mod.default, true, true);
      })
      .catch((error) => {
        console.warn({ event: "zh_locale_load_failed", error: String(error) });
      });
    await zhLoading;
  }
  if (i18n.resolvedLanguage !== "zh-CN") {
    await i18n.changeLanguage("zh-CN");
  }
}

export default i18n;
