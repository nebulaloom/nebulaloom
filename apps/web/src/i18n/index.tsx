import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type Locale = 'en' | 'zh-CN';

const STORAGE_KEY = 'nebulaloom_locale';

const NAV_LABELS_EN: Record<string, string> = {
  'core-home': 'Workbench',
  'core-studio': 'Plugin Studio',
  'core-harness': 'AI Studio',
  'core-plugins': 'Plugins & Security',
  'core-settings': 'Themes & Settings',
  'im-workspace': 'Team Chat',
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
  oa_quick_approval_in_chat: 'Approval Card',
  oa_send_approval_card: 'Approval Card',
  tasks_quick_assign: 'Assign Task',
  hub_ann_quick: 'Announcement',
};

const INTENT_LABELS_EN: Record<string, string> = {
  run_automation_on_resource: 'Run Automation Flow',
  save_to_base_record: 'Save to Multi-Base',
  create_event_from_resource: 'Schedule Event',
  save_to_docs: 'Save to Knowledge Base',
  create_minute_from_event: 'Generate AI Minutes',
  start_p2p_call: 'Start Free P2P Call',
  create_task_from_resource: 'Convert to Task',
};

const SYSTEM_TEXT_EN_EXACT: Record<string, string> = {
  'NebulaLoom 官方体验大厅': 'NebulaLoom Public Lobby',
  '官方体验大厅': 'Public Lobby',
  '默认工作空间': 'Default Workspace',
  '默认组织': 'Default Organization',
  '全员协同大厅': 'Team Lobby',
  'NebulaLoom 系统': 'NebulaLoom System',
  '团队知识库使用指南': 'Team Knowledge Base Guide',
  'NebulaLoom 多格式协同知识库': 'NebulaLoom Collaborative Knowledge Base',
  '行政审批与请假报销规范（2026 版）': 'Admin Approvals & Expense Policy (2026)',
  '初始版本': 'Initial version',
  '研发产品每日站会': 'Daily R&D & Product Standup',
  '同步昨日进展、今日重点与阻塞风险。': 'Sync yesterday progress, today priorities, and blockers.',
  '线上免费 P2P 语音房': 'Free P2P Audio Room',
  '本周迭代架构与插件生态评审': 'Weekly Architecture & Plugin Review',
  '讨论知识库协作体验、日历与邮件插件集成方案。': 'Review Docs collaboration, Calendar, and Mail plugin integration.',
  'A3 会议室 / 线上同步': 'Room A3 / Online',
  '梳理各部门高频协同场景与插件清单': 'Map cross-team collaboration workflows & plugins',
  '整理考勤、审批、知识库、会议与业务插件的接入优先级。': 'Prioritize approvals, knowledge base, meetings, and workflow plugins.',
  '在群聊中测试 TyTalk 音视频会议与屏幕共享': 'Test TyTalk audio/video meeting & screen share in group chat',
  '从全员群顶栏点击 TyTalk 音视频发起会议并验证多人入会连麦。': 'Start a TyTalk call from the lobby header and verify multi-party audio.',
  '全体研发与行政': 'Engineering & Ops',
  '待认领': 'Unassigned',
  '技术研发部': 'Engineering',
  '产品设计部': 'Product & Design',
  '行政与人力': 'Operations & HR',
  '产品设计': 'Product & Design',
  '系统默认空间': 'Default Space',
  '团队知识库': 'Team Wiki',
  '超级管理员': 'Super Admin',
  '团队管理员': 'Workspace Admin',
  '普通成员': 'Member',
  '体验访客': 'Guest',
  '欢迎使用 NebulaLoom 团队消息！你可以在这里单聊、建群，点击下方扩展插槽直接发起群内交互审批卡片，或调用 AI 助手协同办公。':
    'Welcome to NebulaLoom Team Chat! Start direct or group chats, trigger interactive approval cards from composer slots, or collaborate with AI agents.',
  '公开体验大厅：任意体验用户均可一键加入，与其他在线成员联调群聊、审批与协同文档。':
    'Open sandbox lobby: anyone can join in 1 click to test group chat, approvals, and live collaborative docs with others.',
};

export function detectInitialLocale(): Locale {
  try {
    const saved = window.localStorage?.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh-CN') return saved;
  } catch {
    // ignore storage restrictions
  }
  if (typeof navigator !== 'undefined') {
    const candidates =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : [navigator.language || 'en'];
    for (const raw of candidates) {
      const lang = String(raw || '').toLowerCase();
      if (!lang) continue;
      if (lang.startsWith('zh')) return 'zh-CN';
      return 'en';
    }
  }
  return 'en';
}

let activeLocale: Locale = detectInitialLocale();

export function getCurrentLocale(): Locale {
  return activeLocale;
}

export function tl(zh: string, en: string): string {
  return activeLocale === 'en' ? en : zh;
}

/**
 * Localizes built-in / server-seeded system copy (workspace names, demo banner,
 * default channels, welcome docs/messages) when running in English mode,
 * while leaving user-authored content untouched.
 */
export function localizeSystemText(
  text: string | null | undefined,
  forceEn?: boolean
): string {
  if (!text) return '';
  const isEn = forceEn ?? activeLocale === 'en';
  if (!isEn) return text;

  const trimmed = text.trim();
  if (SYSTEM_TEXT_EN_EXACT[trimmed]) {
    return SYSTEM_TEXT_EN_EXACT[trimmed];
  }

  // Personal sandbox workspace: "<name> 的体验空间" -> "<name>'s Sandbox"
  const sandboxMatch = trimmed.match(/^(.+?)\s*的体验空间$/);
  if (sandboxMatch) {
    return `${sandboxMatch[1]}'s Sandbox`;
  }

  // Personal private workspace: "<name> 的工作空间" -> "<name>'s Workspace"
  const wsMatch = trimmed.match(/^(.+?)\s*的工作空间$/);
  if (wsMatch) {
    return `${wsMatch[1]}'s Workspace`;
  }

  // Public sandbox notice banner from auth-org / env
  if (trimmed.startsWith('官方多团队体验环境')) {
    const capMatch = trimmed.match(/上限\s*(\d+)\s*人/);
    const ttlMatch = trimmed.match(/(\d+)\s*小时/);
    const maxMembers = capMatch ? capMatch[1] : '10';
    const ttlText = ttlMatch ? `after ${ttlMatch[1]}h of inactivity` : 'periodically';
    return `Public Multi-Team Sandbox · Up to ${maxMembers} members per team; temporary demo data auto-pruned ${ttlText}. Self-host for production (join the Public Lobby anytime to test with others).`;
  }

  // Built-in local org mail display name: "<name>（组织内邮）"
  const localMailMatch = trimmed.match(/^(.+?)（组织内邮）$/);
  if (localMailMatch) {
    return `${localMailMatch[1]} (Org Mail)`;
  }

  // Seeded welcome message prefix in channel preview
  if (trimmed.startsWith('欢迎使用 NebulaLoom 团队消息')) {
    return SYSTEM_TEXT_EN_EXACT[
      '欢迎使用 NebulaLoom 团队消息！你可以在这里单聊、建群，点击下方扩展插槽直接发起群内交互审批卡片，或调用 AI 助手协同办公。'
    ]!;
  }

  return text;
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
  localizeIntentLabel: (intentId: string, fallback: string) => string;
  localizeText: (text: string | null | undefined) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  activeLocale = locale;

  useEffect(() => {
    activeLocale = locale;
    try {
      window.localStorage?.setItem(STORAGE_KEY, locale);
    } catch {
      // ignore
    }
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = (next: Locale) => {
    activeLocale = next;
    setLocaleState(next);
  };
  const toggleLocale = () =>
    setLocaleState((cur) => {
      const next: Locale = cur === 'en' ? 'zh-CN' : 'en';
      activeLocale = next;
      return next;
    });
  const isEn = locale === 'en';
  const l = (zh: string, en: string) => (isEn ? en : zh);
  const localizeNavLabel = (navId: string, fallback: string) =>
    isEn ? (NAV_LABELS_EN[navId] ?? fallback) : fallback;
  const localizeSlotLabel = (slotId: string, fallback: string) =>
    isEn ? (SLOT_LABELS_EN[slotId] ?? fallback) : fallback;
  const localizeIntentLabel = (intentId: string, fallback: string) =>
    isEn ? (INTENT_LABELS_EN[intentId] ?? fallback) : fallback;
  const localizeText = (text: string | null | undefined) => localizeSystemText(text, isEn);

  return (
    <I18nContext.Provider
      value={{
        locale,
        isEn,
        setLocale,
        toggleLocale,
        l,
        localizeNavLabel,
        localizeSlotLabel,
        localizeIntentLabel,
        localizeText,
      }}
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
