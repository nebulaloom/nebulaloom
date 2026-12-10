import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type Locale = 'en' | 'zh-CN';

const STORAGE_KEY = 'nebulaloom_locale';

const NAV_LABELS_EN: Record<string, string> = {
  'im-chat': 'Team Chat',
  'oa-approvals': 'Approvals',
  'tasks-board': 'Tasks & Kanban',
  'docs-wiki': 'Knowledge Base',
  'rtc-p2p': 'Free P2P Calls',
  'tytalk-rtc': 'TyTalk Meetings',
  'integrations-hub': 'Bots & Webhooks',
  'openclaw-channel': 'OpenClaw Channel',
  'automation-hub': 'Automation Flows',
  'multi-base': 'Multi-Base',
  'team-calendar': 'Team Calendar',
  'ai-minutes': 'AI Minutes',
  'org-mail': 'Team Mail',
  'org-directory': 'Org & RBAC',
  hub_announcements_nav: 'Announcements',
  hub_okr_nav: 'OKR Goals',
};

const SLOT_LABELS_EN: Record<string, string> = {
  p2p_start_meeting_in_chat: 'Free P2P Room',
  tytalk_start_call_in_chat: 'Start Meeting',
  oa_send_approval_card: 'Approval Card',
  tasks_quick_assign: 'Assign Task',
  hub_ann_quick: 'Announcement',
};

function detectInitialLocale(): Locale {
  try {
    const saved = window.localStorage?.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh-CN') return saved;
  } catch {
    // ignore storage restrictions
  }
  const navLang = (typeof navigator !== 'undefined' ? navigator.language : 'en').toLowerCase();
  return navLang.startsWith('zh') ? 'zh-CN' : 'en';
}

export interface I18nContextValue {
  locale: Locale;
  isEn: boolean;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  /** Concise inline bilingual helper: `l('中文文案', 'English text')` */
  l: (zh: string, en: string) => string;
  localizeNavLabel: (navId: string, fallback: string) => string;
  localizeSlotLabel: (slotId: string, fallback: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  useEffect(() => {
    try {
      window.localStorage?.setItem(STORAGE_KEY, locale);
    } catch {
      // ignore
    }
    document.documentElement.lang = locale;
    document.title =
      locale === 'en'
        ? 'NebulaLoom — AI-Native Modular Organization OS'
        : 'NebulaLoom — AI 原生插件化组织操作系统';
  }, [locale]);

  const setLocale = (next: Locale) => setLocaleState(next);
  const toggleLocale = () => setLocaleState((cur) => (cur === 'en' ? 'zh-CN' : 'en'));
  const isEn = locale === 'en';
  const l = (zh: string, en: string) => (isEn ? en : zh);
  const localizeNavLabel = (navId: string, fallback: string) =>
    isEn ? (NAV_LABELS_EN[navId] ?? fallback) : fallback;
  const localizeSlotLabel = (slotId: string, fallback: string) =>
    isEn ? (SLOT_LABELS_EN[slotId] ?? fallback) : fallback;

  return (
    <I18nContext.Provider
      value={{ locale, isEn, setLocale, toggleLocale, l, localizeNavLabel, localizeSlotLabel }}
    >
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside <I18nProvider>');
  }
  return ctx;
}
