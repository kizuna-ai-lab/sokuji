import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

// Only import English as the fallback language (always needed)
import enTranslation from './en/translation.json';

// Cache for loaded translations
const translationCache: Record<string, any> = {
  en: enTranslation,
};

// Lazy loaders for all other languages
const translationLoaders: Record<string, () => Promise<any>> = {
  ja: () => import('./ja/translation.json'),
  zh_CN: () => import('./zh_CN/translation.json'),
  zh_TW: () => import('./zh_TW/translation.json'),
  fr: () => import('./fr/translation.json'),
  es: () => import('./es/translation.json'),
  de: () => import('./de/translation.json'),
  ko: () => import('./ko/translation.json'),
  pt_BR: () => import('./pt_BR/translation.json'),
  pt_PT: () => import('./pt_PT/translation.json'),
  id: () => import('./id/translation.json'),
  it: () => import('./it/translation.json'),
  hi: () => import('./hi/translation.json'),
  fi: () => import('./fi/translation.json'),
  fil: () => import('./fil/translation.json'),
  sv: () => import('./sv/translation.json'),
  ru: () => import('./ru/translation.json'),
  ta: () => import('./ta/translation.json'),
  te: () => import('./te/translation.json'),
  th: () => import('./th/translation.json'),
  tr: () => import('./tr/translation.json'),
  uk: () => import('./uk/translation.json'),
  vi: () => import('./vi/translation.json'),
  bn: () => import('./bn/translation.json'),
  fa: () => import('./fa/translation.json'),
  nl: () => import('./nl/translation.json'),
  pl: () => import('./pl/translation.json'),
  ms: () => import('./ms/translation.json'),
  he: () => import('./he/translation.json'),
  ar: () => import('./ar/translation.json'),
};

// Only preload English
const resources = {
  en: {
    translation: enTranslation,
  },
};

// Function to load a translation on demand
export async function loadTranslation(languageCode: string): Promise<void> {
  // Skip if already loaded
  if (translationCache[languageCode]) {
    // Re-add the resource bundle to ensure it's available
    // The last two parameters (true, true) mean: deep merge and overwrite
    i18n.addResourceBundle(languageCode, 'translation', translationCache[languageCode], true, true);
    return;
  }

  // Load the translation
  const loader = translationLoaders[languageCode];
  if (loader) {
    try {
      console.log(`[Sokuji] Loading translation for ${languageCode}...`);
      const startTime = performance.now();
      
      const module = await loader();
      const translation = module.default || module;
      
      // Cache the translation
      translationCache[languageCode] = translation;
      
      // Add to i18n resources with deep merge and overwrite
      i18n.addResourceBundle(languageCode, 'translation', translation, true, true);
      
      const endTime = performance.now();
      console.log(`[Sokuji] Loaded ${languageCode} translation in ${Math.round(endTime - startTime)}ms`);
    } catch (error) {
      console.error(`[Sokuji] Failed to load translation for ${languageCode}:`, error);
    }
  }
}

// Wrapper function to change language with translation loading
export async function changeLanguageWithLoad(lng: string): Promise<string> {
  // Load the translation first if it's not English
  if (lng && lng !== 'en') {
    await loadTranslation(lng);
  }
  
  // Now change the language - this will trigger re-renders
  await i18n.changeLanguage(lng);
  
  return lng;
}

let cachingLanguage = true;

// The most recent language `showLanguageUncached` was asked to show. A call
// checks this again after its own bundle load: if a later call has taken
// over by then, the earlier one changes nothing (last call wins, final-fix
// review Minor 2).
let latestRequested: string | null = null;

/**
 * Shows `lng` in this document without storing it as the document's own
 * choice. The extension overlay follows the side panel's language (plan 1e-4
 * ruling 5), and its storage may be the side panel's: an ordinary switch
 * would cache `i18nextLng` there, a second writer of the side panel's choice
 * (controller ruling M11). The first call turns the language detector's
 * caches off for the rest of this document's life — through `init`, the
 * detector module's own API. Only the overlay's page calls this. The
 * document's own i18next init has already cached the language it detected,
 * before any call here; where the storage is shared, that writes back the
 * `i18nextLng` it just read, so the guarantee is never a different value.
 *
 * Last call wins. Two requests can be in flight together — the side panel
 * sends a language, then a newer one, before the first has finished loading
 * its bundle (`ConnectedOverlay.tsx`'s own guard is what makes sure both are
 * sent at all). Whichever settles last only takes effect if it is still the
 * most recently requested language; an overtaken one resolves without
 * calling `changeLanguage`.
 */
export async function showLanguageUncached(lng: string): Promise<string> {
  if (cachingLanguage) {
    cachingLanguage = false;
    i18n.services.languageDetector?.init?.(i18n.services, { ...i18n.options.detection, caches: [] }, i18n.options);
  }
  latestRequested = lng;
  if (lng && lng !== 'en') {
    await loadTranslation(lng);
  }
  if (latestRequested !== lng) return lng;
  await i18n.changeLanguage(lng);
  return lng;
}

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources,
    fallbackLng: 'en',
    debug: false, // Disable debug mode to reduce startup overhead
    
    interpolation: {
      escapeValue: false, // React already does escaping
    },
    
    detection: {
      order: ['localStorage', 'navigator', 'htmlTag'],
      caches: ['localStorage'],
    },
    
    react: {
      useSuspense: false,
      // A bundle's arrival redraws what `useTranslation` mounted. The detected
      // language loads in the background (below), after the first render; a
      // page with nothing else to redraw it — the extension overlay, idle
      // after a stop — would otherwise keep English (plan 1e-4 Task 9).
      bindI18nStore: 'added',
    },
    
    // Don't preload any languages except the fallback
    preload: false,
    
    // Support country-specific language codes
    load: 'all', // Allow country-specific variations like zh_CN, pt_BR
    cleanCode: false, // Don't clean country codes from language codes
    
    // Explicitly list all supported languages
    supportedLngs: ['en', 'ja', 'zh_CN', 'zh_TW', 'fr', 'es', 'de', 'ko', 
                    'pt_BR', 'pt_PT', 'id', 'it', 'hi', 'fi', 'fil', 'sv', 
                    'ru', 'ta', 'te', 'th', 'tr', 'uk', 'vi', 'bn', 'fa', 
                    'nl', 'pl', 'ms', 'he', 'ar'],
    
    keySeparator: '.', // Use dot notation for nested keys
    
    // Return the key if translation is missing (no network calls)
    missingKeyHandler: false,
  });

// The document's `lang` follows the UI language. Chromium picks the font for
// `sans-serif`, and for CJK glyphs no listed font has, by the content
// language: left at the pages' hard-coded `en`, a zh-TW Windows drew the
// glyphs Microsoft JhengHei lacks in SimSun, a serif (#559). index.scss
// orders its CJK fonts by the same attribute. Our codes use `_`, BCP 47 `-`.
// The document's `dir` follows the same language: right-to-left for the
// languages written right to left in this list (Arabic, Persian, Hebrew).
const RTL_LANGUAGES = new Set(['ar', 'fa', 'he']);
function syncDocumentLang(lng: string | undefined): void {
  if (lng && typeof document !== 'undefined') {
    const tag = lng.replace('_', '-');
    document.documentElement.lang = tag;
    document.documentElement.dir = RTL_LANGUAGES.has(tag.split('-')[0]) ? 'rtl' : 'ltr';
  }
}
syncDocumentLang(i18n.language);

// Listen for language changes and load translations on demand
i18n.on('languageChanged', async (lng) => {
  syncDocumentLang(lng);
  if (lng && lng !== 'en') {
    await loadTranslation(lng);
  }
});

// Load the detected language immediately after init (non-blocking)
const detectedLang = i18n.language;
if (detectedLang && detectedLang !== 'en') {
  // Load in the background without blocking startup
  setTimeout(() => {
    loadTranslation(detectedLang).catch(console.error);
  }, 0);
}

export default i18n;