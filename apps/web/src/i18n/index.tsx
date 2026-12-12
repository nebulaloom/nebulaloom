import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  LOCALE_OPTIONS,
  STORAGE_KEY,
  SUPPORTED_LOCALES,
  detectInitialLocale,
  getBrandName,
  getIntlLocaleTag,
  getLocaleOption,
  isSupportedLocale,
  isZhLocale,
  normalizeLocaleTag,
  type Locale,
  type LocaleOption,
} from './locales';
import {
  INTENT_LABELS,
  NAV_LABELS,
  SLOT_LABELS,
  localizeBrandInCopy,
  toTraditionalChinese,
  translateInline,
} from './translations';

export {
  LOCALE_OPTIONS,
  SUPPORTED_LOCALES,
  detectInitialLocale,
  getBrandName,
  getIntlLocaleTag,
  getLocaleOption,
  isSupportedLocale,
  isZhLocale,
  localizeBrandInCopy,
  normalizeLocaleTag,
  toTraditionalChinese,
  type Locale,
  type LocaleOption,
};

const SYSTEM_TEXT_EN_EXACT: Record<string, string> = {
  'NebulaLoom 官方体验大厅': 'NebulaLoom Public Lobby',
  '星织官方体验大厅': 'NebulaLoom Public Lobby',
  '官方体验大厅': 'Public Lobby',
  '默认工作空间': 'Default Workspace',
  '默认团队': 'Default Team',
  '默认组织': 'Default Organization',
  '全员协同大厅': 'Team Lobby',
  'NebulaLoom 系统': 'NebulaLoom System',
  '星织系统': 'NebulaLoom System',
  '团队知识库使用指南': 'Team Knowledge Base Guide',
  'NebulaLoom 多格式协同知识库': 'NebulaLoom Collaborative Knowledge Base',
  '行政审批与请假报销规范（2026 版）': 'Admin Approvals & Expense Policy (2026)',
  'Q4 研发与行政预算协同表': 'Q4 Budget & Ops Spreadsheet',
  '研发与架构规范': 'Engineering & Architecture',
  '企业行政与财务': 'Operations & Finance',
  '会议纪要沉淀': 'Meeting Notes Archive',
  'NebulaLoom 内置演示 Harness（零密钥可用）': 'Built-in Demo Harness (Zero Key)',
  '审批中': 'Pending',
  '待审批': 'Pending',
  '已通过': 'Approved',
  '已批准': 'Approved',
  '已驳回': 'Rejected',
  '同意审批': 'Approve',
  '驳回': 'Reject',
  '单号': 'Request ID',
  '类型': 'Type',
  '申请人': 'Applicant',
  '涉及金额': 'Amount',
  '申请事由': 'Reason',
  '采购申请': 'Procurement',
  '采购审批': 'Procurement',
  '报销申请': 'Reimbursement',
  '请假申请': 'Time Off',
  '通用审批': 'General',
  '立即加入会议': 'Join Meeting',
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

let activeLocale: Locale = detectInitialLocale();

export function getCurrentLocale(): Locale {
  return activeLocale;
}

export function tl(zh: string, en: string): string {
  return translateInline(zh, en, activeLocale);
}

/**
 * Localizes built-in / server-seeded system copy (workspace names, demo banner,
 * default channels, welcome docs/messages) across all 15 locales while leaving
 * user-authored content untouched.
 */
export function localizeSystemText(
  text: string | null | undefined,
  forceEnOrLocale?: boolean | Locale
): string {
  if (!text) return '';
  const targetLocale: Locale =
    typeof forceEnOrLocale === 'string'
      ? forceEnOrLocale
      : forceEnOrLocale === true
        ? 'en'
        : forceEnOrLocale === false
          ? isZhLocale(activeLocale)
            ? activeLocale
            : 'zh-CN'
          : activeLocale;

  if (targetLocale === 'zh-CN') {
    return localizeBrandInCopy(text, 'zh-CN');
  }
  if (targetLocale === 'zh-TW') {
    return toTraditionalChinese(localizeBrandInCopy(text, 'zh-TW'));
  }

  const trimmed = text.trim();
  if (SYSTEM_TEXT_EN_EXACT[trimmed]) {
    return translateInline(trimmed, SYSTEM_TEXT_EN_EXACT[trimmed]!, targetLocale);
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

  // A2UI Approval & Meeting card prefixes
  const oaTitleMatch = trimmed.match(/^OA\s*审批[:：]\s*(.+)$/);
  if (oaTitleMatch) {
    return `${translateInline('审批', 'Approval', targetLocale)}: ${oaTitleMatch[1]}`;
  }
  const oaSubMatch = trimmed.match(/^(.+?)\s*发起的审批流程$/);
  if (oaSubMatch) {
    return `${oaSubMatch[1]} · ${translateInline('审批', 'Approval', targetLocale)}`;
  }
  const oaReasonMatch = trimmed.match(/^申请事由[:：]\s*(.+)$/);
  if (oaReasonMatch) {
    return `${translateInline('事由', 'Reason', targetLocale)}: ${oaReasonMatch[1]}`;
  }
  const cardP2pMatch = trimmed.match(/^\[卡片\]\s*免费\s*WebRTC\s*会议[:：]\s*(.+)$/);
  if (cardP2pMatch) {
    return `[Card] Free WebRTC Meeting: ${cardP2pMatch[1]}`;
  }
  const cardTytalkMatch = trimmed.match(/^\[卡片\]\s*TyTalk\s*会议[:：]\s*(.+)$/);
  if (cardTytalkMatch) {
    return `[Card] TyTalk Meeting: ${cardTytalkMatch[1]}`;
  }
  const cardOaMatch = trimmed.match(/^\[卡片\]\s*OA\s*审批[:：]\s*(.+)$/);
  if (cardOaMatch) {
    return `[Card] ${translateInline('审批', 'Approval', targetLocale)}: ${cardOaMatch[1]}`;
  }
  const cardGenericMatch = trimmed.match(/^\[卡片\]\s*(.+)$/);
  if (cardGenericMatch) {
    return `[Card] ${cardGenericMatch[1]}`;
  }

  // Seeded welcome message prefix in channel preview
  if (trimmed.startsWith('欢迎使用 NebulaLoom 团队消息') || trimmed.startsWith('欢迎使用 星织 团队消息')) {
    return SYSTEM_TEXT_EN_EXACT[
      '欢迎使用 NebulaLoom 团队消息！你可以在这里单聊、建群，点击下方扩展插槽直接发起群内交互审批卡片，或调用 AI 助手协同办公。'
    ]!;
  }

  return text;
}

export interface I18nContextValue {
  locale: Locale;
  localeOption: LocaleOption;
  brandName: string;
  /** True for non-Chinese international locales (`en`, `ja`, `ko`, `th`, `vi`, `id`, `ms`, `hi`, `ru`, `kk`, `es`, `fr`, `de`) */
  isEn: boolean;
  /** True for Simplified or Traditional Chinese (`zh-CN`, `zh-TW`) */
  isZh: boolean;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  /** Inline translator across all 15 locales: `l('中文文案', 'English text')` */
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
  const localeOption = getLocaleOption(locale);
  const brandName = getBrandName(locale);

  useEffect(() => {
    activeLocale = locale;
    try {
      window.localStorage?.setItem(STORAGE_KEY, locale);
    } catch {
      // ignore
    }
    const opt = getLocaleOption(locale);
    document.documentElement.lang = opt.intlTag;
    document.title = `${opt.brandName} — ${opt.brandTagline}`;
  }, [locale]);

  const setLocale = (next: Locale) => {
    const resolved = isSupportedLocale(next) ? next : (normalizeLocaleTag(next) ?? 'en');
    activeLocale = resolved;
    setLocaleState(resolved);
  };

  const toggleLocale = () =>
    setLocaleState((cur) => {
      const next: Locale = isZhLocale(cur) ? 'en' : 'zh-CN';
      activeLocale = next;
      return next;
    });

  const isZh = isZhLocale(locale);
  const isEn = !isZh;
  const l = (zh: string, en: string) => translateInline(zh, en, locale);
  const localizeNavLabel = (navId: string, fallback: string) => {
    const mapped = NAV_LABELS[locale]?.[navId];
    if (mapped) return mapped;
    return isZh ? (locale === 'zh-TW' ? toTraditionalChinese(fallback) : fallback) : (NAV_LABELS.en[navId] ?? fallback);
  };
  const localizeSlotLabel = (slotId: string, fallback: string) => {
    const mapped = SLOT_LABELS[locale]?.[slotId];
    if (mapped) return mapped;
    return isZh ? (locale === 'zh-TW' ? toTraditionalChinese(fallback) : fallback) : (SLOT_LABELS.en[slotId] ?? fallback);
  };
  const localizeIntentLabel = (intentId: string, fallback: string) => {
    const mapped = INTENT_LABELS[locale]?.[intentId];
    if (mapped) return mapped;
    return isZh ? (locale === 'zh-TW' ? toTraditionalChinese(fallback) : fallback) : (INTENT_LABELS.en[intentId] ?? fallback);
  };
  const localizeText = (text: string | null | undefined) => localizeSystemText(text, locale);

  return (
    <I18nContext.Provider
      value={{
        locale,
        localeOption,
        brandName,
        isEn,
        isZh,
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
