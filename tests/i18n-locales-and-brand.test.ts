import { describe, expect, it } from 'vitest';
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

describe('12-Locale Internationalization & Regional Brand Identity', () => {
  it('Supports all 12 required locales including Southeast Asia and East Asia', () => {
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
      'es',
      'fr',
      'de',
    ]);
    expect(LOCALE_OPTIONS).toHaveLength(12);
    for (const loc of SUPPORTED_LOCALES) {
      expect(NAV_LABELS[loc]).toBeDefined();
      expect(Object.keys(NAV_LABELS[loc]).length).toBeGreaterThanOrEqual(15);
      expect(SLOT_LABELS[loc]).toBeDefined();
      expect(INTENT_LABELS[loc]).toBeDefined();
      expect(getIntlLocaleTag(loc)).toBeTruthy();
    }
  });

  it('Maps regional brand names: 星织 (zh-CN), 星織 (zh-TW), NebulaLoom (all other 10 locales)', () => {
    expect(getBrandName('zh-CN')).toBe('星织');
    expect(getBrandName('zh-TW')).toBe('星織');
    const intlLocales: Locale[] = ['en', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'es', 'fr', 'de'];
    for (const loc of intlLocales) {
      expect(getBrandName(loc)).toBe('NebulaLoom');
      expect(isZhLocale(loc)).toBe(false);
    }
    expect(isZhLocale('zh-CN')).toBe(true);
    expect(isZhLocale('zh-TW')).toBe(true);
  });

  it('Auto-detects locale from browser/OS navigator languages across regions', () => {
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
    expect(detectInitialLocale(['es-MX'])).toBe('es');
    expect(detectInitialLocale(['fr-CA'])).toBe('fr');
    expect(detectInitialLocale(['de-CH'])).toBe('de');
    expect(detectInitialLocale(['xx-YY', 'en-GB'])).toBe('en');
    expect(detectInitialLocale(['xx-YY'])).toBe('en');
    expect(normalizeLocaleTag('zh_Hant_TW')).toBe('zh-TW');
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
    expect(translateInline('工作台', 'Workbench', 'ja')).toBe('ワークベンチ');
    expect(translateInline('工作台', 'Workbench', 'ko')).toBe('워크벤치');
    expect(translateInline('工作台', 'Workbench', 'th')).toBe('หน้าหลัก');
    expect(translateInline('工作台', 'Workbench', 'vi')).toBe('Bàn làm việc');
    expect(translateInline('工作台', 'Workbench', 'id')).toBe('Beranda');
    expect(translateInline('工作台', 'Workbench', 'ms')).toBe('Meja Kerja');
    expect(translateInline('工作台', 'Workbench', 'es')).toBe('Inicio');
    expect(translateInline('工作台', 'Workbench', 'fr')).toBe('Accueil');
    expect(translateInline('工作台', 'Workbench', 'de')).toBe('Übersicht');
    // Dynamic greeting interpolation
    expect(translateInline('早安，Alice', 'Good morning, Alice', 'th')).toBe('สวัสดีตอนเช้า, Alice');
    expect(translateInline('早安，Alice', 'Good morning, Alice', 'ja')).toBe('おはようございます, Alice');
  });
});
