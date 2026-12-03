import { createInstance, type BackendModule } from "i18next";
import { initReactI18next } from "react-i18next";
import { observeI18nInit } from "./init";
import { resolveSupportedLocale, type SupportedLocale } from "./locales";
import { en } from "./resources/en";

type LazyLocale = Exclude<SupportedLocale, "en">;
type LocaleResource = Record<string, unknown>;

// Cold-start bundle split: load non-English locale bundles on demand instead of in the startup chunk.
const LOCALE_LOADERS: Record<LazyLocale, () => Promise<LocaleResource>> = {
  ar: () => import("./resources/ar").then((mod) => mod.ar as LocaleResource),
  es: () => import("./resources/es").then((mod) => mod.es as LocaleResource),
  fr: () => import("./resources/fr").then((mod) => mod.fr as LocaleResource),
  ja: () => import("./resources/ja").then((mod) => mod.ja as LocaleResource),
  ko: () => import("./resources/ko").then((mod) => mod.ko as LocaleResource),
  "pt-BR": () => import("./resources/pt-BR").then((mod) => mod.ptBR as LocaleResource),
  ru: () => import("./resources/ru").then((mod) => mod.ru as LocaleResource),
  "zh-CN": () => import("./resources/zh-CN").then((mod) => mod.zhCN as LocaleResource),
};

const loadedLocaleResources = new Map<LazyLocale, Promise<LocaleResource>>();

function loadLocaleResource(locale: LazyLocale): Promise<LocaleResource> {
  const existing = loadedLocaleResources.get(locale);
  if (existing) {
    return existing;
  }
  const pending = LOCALE_LOADERS[locale]().catch((error: unknown) => {
    loadedLocaleResources.delete(locale);
    throw error;
  });
  loadedLocaleResources.set(locale, pending);
  return pending;
}

const lazyLocaleBackend: BackendModule = {
  type: "backend",
  init() {},
  read(language, namespace, callback) {
    if (namespace !== "translation") {
      callback(null, {});
      return;
    }
    if (language === "en") {
      callback(null, en);
      return;
    }
    if (!(language in LOCALE_LOADERS)) {
      callback(null, {});
      return;
    }
    void loadLocaleResource(language as LazyLocale).then(
      (resource) => callback(null, resource),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), null),
    );
  },
};

// Pre-warm the browser's system locale chunk in parallel with app bootstrap so
// non-English desktop sessions switch without waiting on a cold chunk fetch.
if (
  typeof navigator !== "undefined" &&
  Array.isArray(navigator.languages) &&
  navigator.languages.length > 0
) {
  const detectedLocale = resolveSupportedLocale("system", navigator.languages);
  if (detectedLocale !== "en") {
    void loadLocaleResource(detectedLocale).catch(() => {});
  }
}

const i18n = createInstance();

observeI18nInit(
  i18n
    .use(lazyLocaleBackend)
    .use(initReactI18next)
    .init({
      compatibilityJSON: "v4",
      fallbackLng: "en",
      lng: "en",
      load: "currentOnly",
      initAsync: false,
      partialBundledLanguages: true,
      resources: {
        en: { translation: en },
      },
      interpolation: {
        escapeValue: false,
      },
      react: {
        useSuspense: false,
      },
    }),
);

export function getCurrentInterfaceLocale(): SupportedLocale {
  return resolveSupportedLocale("system", [i18n.resolvedLanguage ?? i18n.language]);
}

export { i18n };
