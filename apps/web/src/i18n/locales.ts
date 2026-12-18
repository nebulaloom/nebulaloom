import { getClientPlatform } from '../lib/server-connection';

export type Locale =
  | 'zh-CN'
  | 'zh-TW'
  | 'en'
  | 'ja'
  | 'ko'
  | 'th'
  | 'vi'
  | 'id'
  | 'ms'
  | 'hi'
  | 'ru'
  | 'kk'
  | 'es'
  | 'fr'
  | 'de';

export interface LocaleOption {
  code: Locale;
  /** Native display name shown in the language picker */
  nativeName: string;
  /** Concise short badge for compact buttons */
  shortCode: string;
  /** Region hint */
  region: string;
  /** BCP-47 tag for Intl / Date formatting */
  intlTag: string;
  /** Product brand name for this locale (same Logo everywhere) */
  brandName: string;
  /** Localized product tagline / browser document title suffix */
  brandTagline: string;
}

export const LOCALE_OPTIONS: LocaleOption[] = [
  {
    code: 'zh-CN',
    nativeName: '简体中文',
    shortCode: '简中',
    region: '中国大陆 / 新加坡',
    intlTag: 'zh-CN',
    brandName: '星织',
    brandTagline: '开放模块协同办公平台',
  },
  {
    code: 'zh-TW',
    nativeName: '繁體中文',
    shortCode: '繁中',
    region: '台灣 / 香港 / 澳門',
    intlTag: 'zh-TW',
    brandName: '星織',
    brandTagline: '開放模組協同辦公平台',
  },
  {
    code: 'en',
    nativeName: 'English',
    shortCode: 'EN',
    region: 'Global',
    intlTag: 'en-US',
    brandName: 'NebulaLoom',
    brandTagline: 'Open Modular Collaboration OS',
  },
  {
    code: 'ja',
    nativeName: '日本語',
    shortCode: '日本語',
    region: '日本',
    intlTag: 'ja-JP',
    brandName: 'NebulaLoom',
    brandTagline: 'オープンモジュラー協働ワークスペース',
  },
  {
    code: 'ko',
    nativeName: '한국어',
    shortCode: '한국어',
    region: '대한민국',
    intlTag: 'ko-KR',
    brandName: 'NebulaLoom',
    brandTagline: '오픈 모듈형 협업 워크스페이스',
  },
  {
    code: 'th',
    nativeName: 'ไทย',
    shortCode: 'ไทย',
    region: 'ประเทศไทย',
    intlTag: 'th-TH',
    brandName: 'NebulaLoom',
    brandTagline: 'แพลตฟอร์มทำงานร่วมกันแบบโมดูลาร์',
  },
  {
    code: 'vi',
    nativeName: 'Tiếng Việt',
    shortCode: 'VI',
    region: 'Việt Nam',
    intlTag: 'vi-VN',
    brandName: 'NebulaLoom',
    brandTagline: 'Không gian làm việc cộng tác mô-đun',
  },
  {
    code: 'id',
    nativeName: 'Bahasa Indonesia',
    shortCode: 'ID',
    region: 'Indonesia',
    intlTag: 'id-ID',
    brandName: 'NebulaLoom',
    brandTagline: 'Ruang Kerja Kolaborasi Modular',
  },
  {
    code: 'ms',
    nativeName: 'Bahasa Melayu',
    shortCode: 'MS',
    region: 'Malaysia',
    intlTag: 'ms-MY',
    brandName: 'NebulaLoom',
    brandTagline: 'Ruang Kerja Kolaborasi Modular',
  },
  {
    code: 'hi',
    nativeName: 'हिन्दी',
    shortCode: 'HI',
    region: 'भारत / South Asia',
    intlTag: 'hi-IN',
    brandName: 'NebulaLoom',
    brandTagline: 'ओपन मॉड्यूलर सहयोग कार्यक्षेत्र',
  },
  {
    code: 'ru',
    nativeName: 'Русский',
    shortCode: 'RU',
    region: 'Центральная Азия / CIS',
    intlTag: 'ru-RU',
    brandName: 'NebulaLoom',
    brandTagline: 'Модульная платформа совместной работы',
  },
  {
    code: 'kk',
    nativeName: 'Қазақша',
    shortCode: 'KK',
    region: 'Қазақстан',
    intlTag: 'kk-KZ',
    brandName: 'NebulaLoom',
    brandTagline: 'Модульдік бірлескен жұмыс кеңістігі',
  },
  {
    code: 'es',
    nativeName: 'Español',
    shortCode: 'ES',
    region: 'España / LATAM',
    intlTag: 'es-ES',
    brandName: 'NebulaLoom',
    brandTagline: 'Espacio de trabajo colaborativo modular',
  },
  {
    code: 'fr',
    nativeName: 'Français',
    shortCode: 'FR',
    region: 'France / Canada',
    intlTag: 'fr-FR',
    brandName: 'NebulaLoom',
    brandTagline: 'Espace de travail collaboratif modulaire',
  },
  {
    code: 'de',
    nativeName: 'Deutsch',
    shortCode: 'DE',
    region: 'Deutschland / DACH',
    intlTag: 'de-DE',
    brandName: 'NebulaLoom',
    brandTagline: 'Modulare Kollaborationsplattform',
  },
];

const LOCALE_MAP = new Map<Locale, LocaleOption>(LOCALE_OPTIONS.map((o) => [o.code, o]));

export const SUPPORTED_LOCALES: Locale[] = LOCALE_OPTIONS.map((o) => o.code);

export const STORAGE_KEY = 'nebulaloom_locale';

export function isSupportedLocale(raw: unknown): raw is Locale {
  return typeof raw === 'string' && LOCALE_MAP.has(raw as Locale);
}

export function isZhLocale(locale: Locale): boolean {
  return locale === 'zh-CN' || locale === 'zh-TW';
}

export function getLocaleOption(locale: Locale): LocaleOption {
  return LOCALE_MAP.get(locale) ?? LOCALE_MAP.get('en')!;
}

export function getBrandName(locale: Locale): string {
  return getLocaleOption(locale).brandName;
}

export function getIntlLocaleTag(locale: Locale): string {
  return getLocaleOption(locale).intlTag;
}

export function normalizeLocaleTag(raw: string | null | undefined): Locale | null {
  const lang = String(raw || '')
    .trim()
    .replace(/_/g, '-')
    .toLowerCase();
  if (!lang) return null;
  if (
    lang === 'zh-tw' ||
    lang === 'zh-hk' ||
    lang === 'zh-mo' ||
    lang.startsWith('zh-hant')
  ) {
    return 'zh-TW';
  }
  if (lang === 'zh' || lang.startsWith('zh-')) return 'zh-CN';
  if (lang === 'en' || lang.startsWith('en-')) return 'en';
  if (lang === 'ja' || lang.startsWith('ja-')) return 'ja';
  if (lang === 'ko' || lang.startsWith('ko-')) return 'ko';
  if (lang === 'th' || lang.startsWith('th-')) return 'th';
  if (lang === 'vi' || lang.startsWith('vi-')) return 'vi';
  if (lang === 'id' || lang.startsWith('id-') || lang === 'in' || lang.startsWith('in-')) return 'id';
  if (lang === 'ms' || lang.startsWith('ms-')) return 'ms';
  if (lang === 'hi' || lang.startsWith('hi-')) return 'hi';
  if (lang === 'ru' || lang.startsWith('ru-')) return 'ru';
  if (lang === 'kk' || lang.startsWith('kk-') || lang === 'kz' || lang.startsWith('kz-')) return 'kk';
  if (lang === 'es' || lang.startsWith('es-')) return 'es';
  if (lang === 'fr' || lang.startsWith('fr-')) return 'fr';
  if (lang === 'de' || lang.startsWith('de-')) return 'de';
  return null;
}

export function detectLocaleFromSearch(search?: string | null): Locale | null {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined' && window.location
        ? window.location.search
        : '';
  if (!rawSearch) return null;
  try {
    const params = new URLSearchParams(rawSearch);
    const paramLang = params.get('lang') || params.get('locale');
    if (!paramLang) return null;
    if (isSupportedLocale(paramLang)) return paramLang;
    return normalizeLocaleTag(paramLang);
  } catch {
    return null;
  }
}

export function detectInitialLocale(
  navigatorLanguages?: readonly string[],
  search?: string | null
): Locale {
  // 1. Explicit URL ?lang=<locale> always takes highest priority (e.g. arriving from nebulaloom.com portal)
  const fromQuery =
    search !== undefined
      ? detectLocaleFromSearch(search)
      : !navigatorLanguages
        ? detectLocaleFromSearch()
        : null;
  if (fromQuery) {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage?.setItem(STORAGE_KEY, fromQuery);
      }
    } catch {
      // ignore storage restrictions
    }
    return fromQuery;
  }

  if (!navigatorLanguages) {
    try {
      const saved = window.localStorage?.getItem(STORAGE_KEY);
      if (isSupportedLocale(saved)) return saved;
      const normalizedSaved = normalizeLocaleTag(saved);
      if (normalizedSaved) return normalizedSaved;
    } catch {
      // ignore storage restrictions
    }
  }
  // Only native first runs default to English. URLs and user choices take precedence.
  if (!navigatorLanguages && getClientPlatform() !== 'web') return 'en';
  const candidates =
    navigatorLanguages ??
    (typeof navigator !== 'undefined'
      ? Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : [navigator.language || 'en']
      : ['en']);
  for (const raw of candidates) {
    const matched = normalizeLocaleTag(raw);
    if (matched) return matched;
  }
  return 'en';
}
