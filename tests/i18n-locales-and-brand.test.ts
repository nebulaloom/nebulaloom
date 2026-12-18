import { describe, expect, it, vi } from 'vitest';
import {
  LOCALE_OPTIONS,
  SUPPORTED_LOCALES,
  detectInitialLocale,
  getBrandName,
  getIntlLocaleTag,
  isZhLocale,
  normalizeLocaleTag,
  type Locale,
} from '../apps/web/src/i18n/locales';
import {
  INTENT_LABELS,
  NAV_LABELS,
  SLOT_LABELS,
  localizeBrandInCopy,
  toTraditionalChinese,
  translateInline,
} from '../apps/web/src/i18n/translations';

describe('15-Locale Internationalization & Regional Brand Identity', () => {
  it('Supports all 15 required locales across East Asia, SE Asia, South Asia, Central Asia/CIS, and Global', () => {
    expect(SUPPORTED_LOCALES).toEqual([
      'zh-CN',
      'zh-TW',
      'en',
      'ja',
      'ko',
      'th',
      'vi',
      'id',
      'ms',
      'hi',
      'ru',
      'kk',
      'es',
      'fr',
      'de',
    ]);
    expect(LOCALE_OPTIONS).toHaveLength(15);
    for (const loc of SUPPORTED_LOCALES) {
      expect(NAV_LABELS[loc]).toBeDefined();
      expect(Object.keys(NAV_LABELS[loc]).length).toBeGreaterThanOrEqual(15);
      expect(SLOT_LABELS[loc]).toBeDefined();
      expect(INTENT_LABELS[loc]).toBeDefined();
      expect(getIntlLocaleTag(loc)).toBeTruthy();
    }
  });

  it('Maps regional brand names: 星织 (zh-CN), 星織 (zh-TW), NebulaLoom (all other 13 locales)', () => {
    expect(getBrandName('zh-CN')).toBe('星织');
    expect(getBrandName('zh-TW')).toBe('星織');
    const intlLocales: Locale[] = [
      'en',
      'ja',
      'ko',
      'th',
      'vi',
      'id',
      'ms',
      'hi',
      'ru',
      'kk',
      'es',
      'fr',
      'de',
    ];
    for (const loc of intlLocales) {
      expect(getBrandName(loc)).toBe('NebulaLoom');
      expect(isZhLocale(loc)).toBe(false);
    }
    expect(isZhLocale('zh-CN')).toBe(true);
    expect(isZhLocale('zh-TW')).toBe(true);
  });

  it('starts native apps in English, preserves explicit choices and leaves Web regional defaults alone', () => {
    const memory = new Map<string, string>();
    const browser = {
      location: { protocol: 'https:', hostname: 'localhost', search: '' },
      localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v) },
    };
    try {
      vi.stubGlobal('navigator', { languages: ['zh-CN'] });
      vi.stubGlobal('window', browser);
      expect(detectInitialLocale()).toBe('zh-CN');
      for (const native of [{ Capacitor: { isNativePlatform: () => true } }, { __TAURI_INTERNALS__: {} }]) {
        memory.clear();
        vi.stubGlobal('window', { ...browser, ...native });
        expect(detectInitialLocale()).toBe('en');
        memory.set('nebulaloom_locale', 'zh-TW');
        expect(detectInitialLocale()).toBe('zh-TW');
        expect(detectInitialLocale(undefined, '?lang=ja')).toBe('ja');
        expect(detectInitialLocale()).toBe('ja');
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it('Auto-detects locale from ?lang= query param and browser/OS navigator languages across regions', () => {
    expect(detectInitialLocale(['zh-CN', 'en-US'])).toBe('zh-CN');
    expect(detectInitialLocale(['zh-SG'])).toBe('zh-CN');
    expect(detectInitialLocale(['zh-TW'])).toBe('zh-TW');
    expect(detectInitialLocale(['zh-HK'])).toBe('zh-TW');
    expect(detectInitialLocale(['zh-Hant-MO'])).toBe('zh-TW');
    expect(detectInitialLocale(['ja-JP'])).toBe('ja');
    expect(detectInitialLocale(['ko-KR'])).toBe('ko');
    expect(detectInitialLocale(['th-TH'])).toBe('th');
    expect(detectInitialLocale(['vi-VN'])).toBe('vi');
    expect(detectInitialLocale(['id-ID'])).toBe('id');
    expect(detectInitialLocale(['in-ID'])).toBe('id');
    expect(detectInitialLocale(['ms-MY'])).toBe('ms');
    expect(detectInitialLocale(['hi-IN'])).toBe('hi');
    expect(detectInitialLocale(['ru-RU'])).toBe('ru');
    expect(detectInitialLocale(['ru-KZ'])).toBe('ru');
    expect(detectInitialLocale(['kk-KZ'])).toBe('kk');
    expect(detectInitialLocale(['es-MX'])).toBe('es');
    expect(detectInitialLocale(['fr-CA'])).toBe('fr');
    expect(detectInitialLocale(['de-CH'])).toBe('de');
    expect(detectInitialLocale(['xx-YY', 'en-GB'])).toBe('en');
    expect(detectInitialLocale(['xx-YY'])).toBe('en');
    expect(normalizeLocaleTag('zh_Hant_TW')).toBe('zh-TW');
    expect(normalizeLocaleTag('hi_IN')).toBe('hi');
    expect(normalizeLocaleTag('kk_KZ')).toBe('kk');
    expect(normalizeLocaleTag('kz')).toBe('kk');
    // Explicit ?lang= query param overrides navigator languages
    expect(detectInitialLocale(['en-US'], '?lang=ja')).toBe('ja');
    expect(detectInitialLocale(['zh-CN'], '?lang=hi-IN')).toBe('hi');
    expect(detectInitialLocale(['en-US'], '?locale=ru_KZ')).toBe('ru');
    expect(detectInitialLocale(['en-US'], '?lang=kk')).toBe('kk');
    expect(detectInitialLocale(['zh-CN'], '?lang=zh-TW')).toBe('zh-TW');
    expect(detectInitialLocale(['ja-JP'], '?lang=invalid')).toBe('ja');
  });

  it('Localizes brand name in prose while preserving URLs, package names, and installer filenames', () => {
    expect(localizeBrandInCopy('欢迎使用 NebulaLoom 工作台', 'zh-CN')).toBe('欢迎使用 星织 工作台');
    expect(localizeBrandInCopy('欢迎使用 NebulaLoom 工作台', 'zh-TW')).toBe('欢迎使用 星織 工作台');
    expect(localizeBrandInCopy('Welcome to NebulaLoom Workspace', 'en')).toBe(
      'Welcome to NebulaLoom Workspace'
    );
    // Technical identifiers must remain intact
    expect(
      localizeBrandInCopy(
        '访问 https://test.nebulaloom.com 或安装 @nebulaloom/server 与 NebulaLoom-v0.1.12.dmg',
        'zh-CN'
      )
    ).toBe('访问 https://test.nebulaloom.com 或安装 @nebulaloom/server 与 NebulaLoom-v0.1.12.dmg');
  });

  it('Translates inline UI strings accurately across zh-CN, zh-TW, and all international locales', () => {
    expect(translateInline('登录 NebulaLoom 工作台', 'Sign in to NebulaLoom', 'zh-CN')).toBe(
      '登录 星织 工作台'
    );
    expect(translateInline('登录 NebulaLoom 工作台', 'Sign in to NebulaLoom', 'zh-TW')).toBe(
      '登入 星織 工作台'
    );
    expect(toTraditionalChinese('退出登录并切换服务器视频会议设置')).toBe(
      '登出並切換伺服器視訊會議設定'
    );
    expect(translateInline('工作台', 'Home', 'ja')).toBe('ホーム');
    expect(translateInline('工作台', 'Home', 'ko')).toBe('홈');
    expect(translateInline('工作台', 'Home', 'th')).toBe('หน้าหลัก');
    expect(translateInline('工作台', 'Home', 'vi')).toBe('Trang chủ');
    expect(translateInline('工作台', 'Home', 'id')).toBe('Beranda');
    expect(translateInline('工作台', 'Home', 'ms')).toBe('Utama');
    expect(translateInline('工作台', 'Home', 'hi')).toBe('होम');
    expect(translateInline('工作台', 'Home', 'ru')).toBe('Главная');
    expect(translateInline('工作台', 'Home', 'kk')).toBe('Басты бет');
    expect(translateInline('工作台', 'Home', 'es')).toBe('Inicio');
    expect(translateInline('工作台', 'Home', 'fr')).toBe('Accueil');
    expect(translateInline('工作台', 'Home', 'de')).toBe('Start');
    expect(translateInline('待办与看板', 'Tasks & Boards', 'en')).toBe('Tasks & Boards');
    expect(translateInline('看板', 'Board', 'ja')).toBe('ボード');
    expect(translateInline('看板', 'Board', 'th')).toBe('บอร์ด');
    expect(translateInline('看板', 'Board', 'hi')).toBe('बोर्ड');
    expect(translateInline('看板', 'Board', 'ru')).toBe('Доска');
    expect(translateInline('看板', 'Board', 'kk')).toBe('Тақта');
    // Ensure zero Chinglish / overly literal terms leak into any international navigation labels
    for (const loc of SUPPORTED_LOCALES) {
      if (isZhLocale(loc)) continue;
      const allLabels = Object.values(NAV_LABELS[loc]).join(' | ');
      expect(allLabels).not.toMatch(/Kanban|カンバン|칸반|Multi-Base|Multi-Basis|Multi-Pangkalan|Workbench|ワークベンチ|워크벤치|RBAC/i);
    }
    // Dynamic greeting interpolation
    expect(translateInline('早安，Alice', 'Good morning, Alice', 'th')).toBe('สวัสดีตอนเช้า, Alice');
    expect(translateInline('早安，Alice', 'Good morning, Alice', 'ja')).toBe('おはようございます, Alice');
    expect(translateInline('早安，Alice', 'Good morning, Alice', 'hi')).toBe('सुप्रभात, Alice');
    expect(translateInline('早安，Alice', 'Good morning, Alice', 'ru')).toBe('Доброе утро, Alice');
    expect(translateInline('早安，Alice', 'Good morning, Alice', 'kk')).toBe('Қайырлы таң, Alice');
  });
});
