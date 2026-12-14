import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Calendar,
  CheckSquare,
  Eye,
  FileEdit,
  FileText,
  Forward,
  Inbox,
  Link2,
  Loader2,
  Mail,
  MailOpen,
  MessageSquare,
  PenSquare,
  Plus,
  RefreshCw,
  Reply,
  ReplyAll,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useI18n } from '../i18n';
import { sanitizeMailHtml, type SafeHtmlNode } from '../lib/mail-html-sanitizer';

interface MailAccount {
  id: string;
  scope: 'personal' | 'org_shared';
  provider: 'local_org' | 'imap_smtp';
  displayName: string;
  emailAddress: string;
  imapHost: string | null;
  imapPort: number | null;
  imapTls: boolean;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpTls: boolean;
  username: string | null;
  hasPassword: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

interface MailMessage {
  id: string;
  accountId: string;
  folder: 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash';
  fromAddress: string;
  fromName: string;
  to: string[];
  cc: string[];
  subject: string;
  textBody: string;
  htmlBody: string | null;
  snippet: string;
  isRead: boolean;
  isStarred: boolean;
  inReplyTo: string | null;
  sentAt: string;
}

interface MailCounts {
  inboxUnread: number;
  inbox: number;
  sent: number;
  drafts: number;
  starred: number;
  archive: number;
  trash: number;
}

interface LinkedEntity {
  id: string;
  relation: string;
  label?: string;
  preview?: { title: string; subtitle?: string; badge?: string; icon?: string; route?: string };
}

type FolderView = 'inbox' | 'starred' | 'sent' | 'drafts' | 'archive' | 'trash';

interface MailProviderPreset {
  id: string;
  label: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  hint: string;
  domains: string[];
}

function getImapPresets(l: (zh: string, en: string) => string): MailProviderPreset[] {
  return [
    {
      id: 'gmail',
      label: 'Gmail',
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      smtpHost: 'smtp.gmail.com',
      smtpPort: 465,
      hint: l(
        'Gmail / Google Workspace：请开启两步验证，并在 Google 账号安全页生成 16 位应用专用密码填入。',
        'Gmail / Google Workspace: enable 2-Step Verification and use a 16-char Google App Password.'
      ),
      domains: ['gmail.com', 'googlemail.com'],
    },
    {
      id: 'outlook',
      label: 'Outlook / Microsoft 365',
      imapHost: 'outlook.office365.com',
      imapPort: 993,
      smtpHost: 'smtp.office365.com',
      smtpPort: 587,
      hint: l(
        'Outlook / M365：SMTP 端口 587 将自动启用 STARTTLS；若开启 MFA 请使用应用专用密码。',
        'Outlook / M365: SMTP port 587 uses STARTTLS; use an App Password if MFA is enabled.'
      ),
      domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    },
    {
      id: 'icloud',
      label: 'iCloud Mail',
      imapHost: 'imap.mail.me.com',
      imapPort: 993,
      smtpHost: 'smtp.mail.me.com',
      smtpPort: 587,
      hint: l(
        'iCloud 邮箱：请前往 appleid.apple.com 生成应用专用密码（SMTP 587 自动 STARTTLS）。',
        'iCloud Mail: generate an App-Specific Password at appleid.apple.com (STARTTLS on port 587).'
      ),
      domains: ['icloud.com', 'me.com', 'mac.com'],
    },
    {
      id: 'fastmail',
      label: 'Fastmail',
      imapHost: 'imap.fastmail.com',
      imapPort: 993,
      smtpHost: 'smtp.fastmail.com',
      smtpPort: 465,
      hint: l(
        'Fastmail：请在 Settings → Privacy & Security → Integrations 中创建 IMAP/SMTP 应用密码。',
        'Fastmail: create an IMAP/SMTP app password under Settings → Privacy & Security.'
      ),
      domains: ['fastmail.com', 'fastmail.fm'],
    },
    {
      id: 'zoho',
      label: 'Zoho Mail',
      imapHost: 'imap.zoho.com',
      imapPort: 993,
      smtpHost: 'smtp.zoho.com',
      smtpPort: 465,
      hint: l(
        'Zoho Mail：请确认已开启 IMAP 访问；若开启双因素认证，请填写 Zoho 应用专用密码。',
        'Zoho Mail: ensure IMAP access is enabled; use a Zoho App Password if 2FA is active.'
      ),
      domains: ['zoho.com', 'zohomail.com'],
    },
    {
      id: 'qq',
      label: l('QQ 邮箱', 'QQ Mail'),
      imapHost: 'imap.qq.com',
      imapPort: 993,
      smtpHost: 'smtp.qq.com',
      smtpPort: 465,
      hint: l(
        'QQ 邮箱：请在网页端「设置 → 账号」开启 IMAP/SMTP 服务并填写 16 位授权码。',
        'QQ Mail: enable IMAP/SMTP in Settings and enter the 16-char authorization code.'
      ),
      domains: ['qq.com', 'foxmail.com'],
    },
  ];
}

const EXTRA_DOMAIN_SETTINGS: Record<
  string,
  { imapHost: string; imapPort: number; smtpHost: string; smtpPort: number }
> = {
  'yahoo.com': { imapHost: 'imap.mail.yahoo.com', imapPort: 993, smtpHost: 'smtp.mail.yahoo.com', smtpPort: 465 },
  '163.com': { imapHost: 'imap.163.com', imapPort: 993, smtpHost: 'smtp.163.com', smtpPort: 465 },
  '126.com': { imapHost: 'imap.126.com', imapPort: 993, smtpHost: 'smtp.126.com', smtpPort: 465 },
  'yeah.net': { imapHost: 'imap.yeah.net', imapPort: 993, smtpHost: 'smtp.yeah.net', smtpPort: 465 },
  'aliyun.com': { imapHost: 'imap.aliyun.com', imapPort: 993, smtpHost: 'smtp.aliyun.com', smtpPort: 465 },
};

function renderSafeMailNodes(
  nodes: SafeHtmlNode[],
  l: (zh: string, en: string) => string,
  prefix = 'n'
): React.ReactNode {
  return nodes.map((node, idx) => {
    const key = `${prefix}-${idx}`;
    if (node.type === 'text') return node.text;
    if (node.type === 'blocked_image') {
      return (
        <span
          key={key}
          className="inline-flex items-center gap-1 mx-1 px-2 py-0.5 rounded-md border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-200 align-middle"
        >
          {l('已拦截外部图片', 'Blocked external image')}
          {node.alt ? `: ${node.alt}` : ''}
        </span>
      );
    }
    const { tag, attrs, children } = node;
    const props: Record<string, unknown> = { key, ...attrs };
    if (tag === 'a') props.className = 'text-indigo-400 underline break-all hover:text-indigo-300';
    if (tag === 'img') props.className = 'max-w-full h-auto rounded-lg my-2 border border-slate-800';
    if (tag === 'blockquote') props.className = 'border-l-2 border-slate-700 pl-3 my-2 text-slate-400';
    if (tag === 'pre' || tag === 'code') props.className = 'bg-slate-950/80 px-1.5 py-0.5 rounded font-mono text-xs overflow-x-auto';
    if (tag === 'table') props.className = 'w-full border-collapse my-2 text-xs';
    if (tag === 'th' || tag === 'td') props.className = 'border border-slate-800 px-2 py-1 text-left';
    if (tag === 'ul') props.className = 'list-disc pl-5 my-1.5 space-y-0.5';
    if (tag === 'ol') props.className = 'list-decimal pl-5 my-1.5 space-y-0.5';
    if (tag === 'p' || tag === 'div') props.className = 'my-1';
    if (tag === 'hr') props.className = 'my-3 border-slate-800';
    if (tag === 'br' || tag === 'hr' || tag === 'img') {
      return React.createElement(tag, props);
    }
    return React.createElement(tag, props, renderSafeMailNodes(children, l, key));
  });
}

export function MailView({
  initialMessageId,
  bootstrap,
  realtimeTick,
  onNavigate,
  onToast,
}: {
  initialMessageId?: string;
  bootstrap: BootstrapData;
  realtimeTick: number;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const imapPresets = useMemo(() => getImapPresets(l), [l]);
  const canManageOrgMail = Boolean(
    (bootstrap.principal?.permissions ?? []).includes('*') ||
      (bootstrap.principal?.permissions ?? []).includes('mail.org.manage')
  );

  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string>('');
  const [folder, setFolder] = useState<FolderView>('inbox');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 220);
  const loadSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const [messages, setMessages] = useState<MailMessage[]>([]);
  const [counts, setCounts] = useState<MailCounts>({
    inboxUnread: 0,
    inbox: 0,
    sent: 0,
    drafts: 0,
    starred: 0,
    archive: 0,
    trash: 0,
  });
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedMsg, setSelectedMsg] = useState<MailMessage | null>(null);
  const [selectedLinks, setSelectedLinks] = useState<LinkedEntity[]>([]);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const [converting, setConverting] = useState<string | null>(null);
  const [bodyViewMode, setBodyViewMode] = useState<'html' | 'text'>('html');
  const [allowedRemoteImageMsgId, setAllowedRemoteImageMsgId] = useState<string | null>(null);
  const allowRemoteImages = Boolean(selectedMsg && allowedRemoteImageMsgId === selectedMsg.id);

  // Share-to-chat picker modal + ConfirmDialog state
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareChannelId, setShareChannelId] = useState('');
  const [confirmPermanentDelete, setConfirmPermanentDelete] = useState<MailMessage | null>(null);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState<MailAccount | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const [composeOpen, setComposeOpen] = useState(false);
  const [composeMode, setComposeMode] = useState<'new' | 'reply' | 'reply_all' | 'forward' | 'draft'>('new');
  const [composeAccountId, setComposeAccountId] = useState('');
  const [composeTo, setComposeTo] = useState('');
  const [composeCc, setComposeCc] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeBody, setComposeBody] = useState('');
  const [composeReplyToId, setComposeReplyToId] = useState<string | null>(null);
  const [composeDraftId, setComposeDraftId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [aiIntent, setAiIntent] = useState('');
  const [aiTone, setAiTone] = useState<'formal' | 'friendly' | 'concise'>('formal');
  const [aiDrafting, setAiDrafting] = useState(false);

  const [acctModalOpen, setAcctModalOpen] = useState(false);
  const [acctDisplayName, setAcctDisplayName] = useState('');
  const [acctEmail, setAcctEmail] = useState('');
  const [acctScope, setAcctScope] = useState<'personal' | 'org_shared'>('personal');
  const [acctImapHost, setAcctImapHost] = useState('');
  const [acctImapPort, setAcctImapPort] = useState('993');
  const [acctSmtpHost, setAcctSmtpHost] = useState('');
  const [acctSmtpPort, setAcctSmtpPort] = useState('465');
  const [acctUsername, setAcctUsername] = useState('');
  const [acctPassword, setAcctPassword] = useState('');
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [savingAcct, setSavingAcct] = useState(false);
  const [testingAcctId, setTestingAcctId] = useState<string | null>(null);

  const applyPreset = (p: MailProviderPreset) => {
    setActivePresetId(p.id);
    setAcctImapHost(p.imapHost);
    setAcctImapPort(String(p.imapPort));
    setAcctSmtpHost(p.smtpHost);
    setAcctSmtpPort(String(p.smtpPort));
  };

  const handleAcctEmailChange = (rawEmail: string) => {
    setAcctEmail(rawEmail);
    const domain = rawEmail.trim().toLowerCase().split('@')[1];
    if (!domain) return;
    const matchedPreset = imapPresets.find((p) => p.domains.includes(domain));
    if (matchedPreset) {
      applyPreset(matchedPreset);
      return;
    }
    const extra = EXTRA_DOMAIN_SETTINGS[domain];
    if (extra) {
      setActivePresetId(null);
      setAcctImapHost(extra.imapHost);
      setAcctImapPort(String(extra.imapPort));
      setAcctSmtpHost(extra.smtpHost);
      setAcctSmtpPort(String(extra.smtpPort));
    }
  };

  const [channels, setChannels] = useState<Array<{ id: string; name: string; type?: 'direct' | 'group' }>>([]);

  const loadMessages = async (opts?: { silent?: boolean }) => {
    const seq = ++loadSeqRef.current;
    if (!opts?.silent) setLoading(true);
    try {
      const res = await invokePluginAction<{
        messages: MailMessage[];
        accounts: MailAccount[];
        counts: MailCounts;
      }>('official.mail', 'list_messages', {
        folder,
        accountId: activeAccountId || undefined,
        search: debouncedSearch.trim() || undefined,
      });
      if (seq !== loadSeqRef.current) return;
      setMessages(res.result.messages ?? []);
      setAccounts(res.result.accounts ?? []);
      if (res.result.counts) setCounts(res.result.counts);
      if (!composeAccountId && res.result.accounts?.[0]) {
        setComposeAccountId(res.result.accounts[0].id);
      }
    } catch (err) {
      if (seq === loadSeqRef.current) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadMessages({ silent: messages.length > 0 });
  }, [folder, activeAccountId, debouncedSearch, realtimeTick]);

  useEffect(() => {
    void invokePluginAction<{ channels: Array<{ id: string; name: string; type?: 'direct' | 'group' }> }>(
      'official.im',
      'list_channels'
    )
      .then((res) => {
        const list = res.result.channels ?? [];
        setChannels(list);
        if (!shareChannelId && list[0]) setShareChannelId(list[0].id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!initialMessageId) return;
    void invokePluginAction<{ message: MailMessage; links?: LinkedEntity[] }>(
      'official.mail',
      'get_message',
      { messageId: initialMessageId, markRead: true }
    )
      .then((res) => {
        setSelectedId(res.result.message.id);
        setSelectedMsg(res.result.message);
        setSelectedLinks(res.result.links ?? []);
        setAllowedRemoteImageMsgId(null);
        setBodyViewMode(res.result.message.htmlBody ? 'html' : 'text');
      })
      .catch(() => {});
  }, [initialMessageId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (shareModalOpen) setShareModalOpen(false);
      else if (composeOpen) setComposeOpen(false);
      else if (acctModalOpen) setAcctModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shareModalOpen, composeOpen, acctModalOpen]);

  const sanitizedHtml = useMemo(() => {
    if (!selectedMsg?.htmlBody) return null;
    return sanitizeMailHtml(selectedMsg.htmlBody, { allowRemoteImages });
  }, [selectedMsg?.id, selectedMsg?.htmlBody, allowRemoteImages]);

  const openMessage = async (msg: MailMessage) => {
    const seq = ++detailSeqRef.current;
    setSelectedId(msg.id);
    setSelectedMsg(msg);
    setAiSummary(null);
    setAllowedRemoteImageMsgId((prev) => (prev === msg.id ? prev : null));
    setBodyViewMode(msg.htmlBody ? 'html' : 'text');
    try {
      const res = await invokePluginAction<{
        message: MailMessage;
        links?: LinkedEntity[];
      }>('official.mail', 'get_message', { messageId: msg.id, markRead: true });
      if (detailSeqRef.current !== seq) return;
      setSelectedMsg(res.result.message);
      setSelectedLinks(res.result.links ?? []);
      setBodyViewMode(res.result.message.htmlBody ? 'html' : 'text');
      if (!msg.isRead) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, isRead: true } : m))
        );
        setCounts((c) => ({ ...c, inboxUnread: Math.max(0, c.inboxUnread - 1) }));
      }
    } catch (err) {
      if (detailSeqRef.current === seq) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    }
  };

  const handleSyncImap = async () => {
    const imapAcct =
      accounts.find((a) => a.id === activeAccountId && a.provider === 'imap_smtp') ??
      accounts.find((a) => a.provider === 'imap_smtp');
    if (!imapAcct) {
      onToast(l('当前仅使用组织内邮；点击「邮箱配置」可接入外部 IMAP/SMTP', 'Configure an IMAP/SMTP account first'));
      return;
    }
    setSyncing(true);
    try {
      const res = await invokePluginAction<{ synced: number }>('official.mail', 'sync_inbox', {
        accountId: imapAcct.id,
      });
      await loadMessages();
      onToast(l(`IMAP 同步完成，新增 ${res.result.synced} 封邮件`, `Synced ${res.result.synced} new emails`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleStar = async (msg: MailMessage) => {
    try {
      const res = await invokePluginAction<{ message: MailMessage }>(
        'official.mail',
        'update_message_flags',
        { messageId: msg.id, isStarred: !msg.isStarred }
      );
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? res.result.message : m)));
      if (selectedMsg?.id === msg.id) setSelectedMsg(res.result.message);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleToggleRead = async (msg: MailMessage, nextRead: boolean) => {
    try {
      const res = await invokePluginAction<{ message: MailMessage }>(
        'official.mail',
        'update_message_flags',
        { messageId: msg.id, isRead: nextRead }
      );
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? res.result.message : m)));
      if (selectedMsg?.id === msg.id) setSelectedMsg(res.result.message);
      setCounts((c) => ({
        ...c,
        inboxUnread:
          msg.folder === 'inbox'
            ? Math.max(0, c.inboxUnread + (nextRead ? -1 : 1))
            : c.inboxUnread,
      }));
      onToast(nextRead ? l('已标为已读', 'Marked as read') : l('已标为未读', 'Marked as unread'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handlePermanentDelete = async () => {
    if (!confirmPermanentDelete) return;
    setDeletingBusy(true);
    try {
      await invokePluginAction('official.mail', 'delete_message', {
        messageId: confirmPermanentDelete.id,
        permanent: true,
      });
      if (selectedId === confirmPermanentDelete.id) {
        setSelectedId(null);
        setSelectedMsg(null);
      }
      setConfirmPermanentDelete(null);
      await loadMessages();
      onToast(l('已彻底删除邮件', 'Email permanently deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!confirmDeleteAccount) return;
    setDeletingBusy(true);
    try {
      await invokePluginAction('official.mail', 'delete_account', {
        accountId: confirmDeleteAccount.id,
      });
      if (activeAccountId === confirmDeleteAccount.id) setActiveAccountId('');
      if (composeAccountId === confirmDeleteAccount.id) setComposeAccountId('');
      setConfirmDeleteAccount(null);
      await loadMessages();
      onToast(l('已移除外部邮箱账号', 'Mail account removed'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleMoveFolder = async (msg: MailMessage, targetFolder: 'archive' | 'trash' | 'inbox') => {
    try {
      await invokePluginAction('official.mail', 'update_message_flags', {
        messageId: msg.id,
        folder: targetFolder,
      });
      if (selectedId === msg.id) {
        setSelectedId(null);
        setSelectedMsg(null);
      }
      await loadMessages();
      onToast(
        targetFolder === 'archive'
          ? l('已归档邮件', 'Archived')
          : targetFolder === 'trash'
            ? l('已移至回收站', 'Moved to trash')
            : l('已移回收件箱', 'Moved to inbox')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleAiSummarize = async () => {
    if (!selectedMsg) return;
    setSummarizing(true);
    try {
      const res = await invokePluginAction<{ summary: string }>(
        'official.mail',
        'ai_summarize_mail',
        { messageId: selectedMsg.id }
      );
      setAiSummary(res.result.summary);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSummarizing(false);
    }
  };

  const handleConvert = async (kind: 'task' | 'doc' | 'event' | 'chat', explicitChannelId?: string) => {
    if (!selectedMsg) return;
    setConverting(kind);
    try {
      if (kind === 'task') {
        await invokePluginAction('official.mail', 'convert_to_task', { messageId: selectedMsg.id });
        onToast(l('已一键转为团队待办并建立溯源关联', 'Converted email to task'));
      } else if (kind === 'doc') {
        await invokePluginAction('official.mail', 'save_to_doc', { messageId: selectedMsg.id });
        onToast(l('已归档为知识库文档并建立关联', 'Archived email to Docs'));
      } else if (kind === 'event') {
        await invokePluginAction('official.mail', 'convert_to_event', { messageId: selectedMsg.id });
        onToast(l('已创建关联团队日程', 'Created calendar event'));
      } else {
        const targetId = explicitChannelId || shareChannelId;
        if (!targetId) {
          onToast(l('请先选择目标会话', 'Please choose a target chat'), 'error');
          return;
        }
        await invokePluginAction('official.mail', 'share_to_chat', {
          messageId: selectedMsg.id,
          channelId: targetId,
        });
        setShareModalOpen(false);
        const targetCh = channels.find((c) => c.id === targetId);
        onToast(
          l(
            `已发送邮件卡片至「${targetCh ? localizeText(targetCh.name) : targetId}」`,
            `Shared email card to "${targetCh ? localizeText(targetCh.name) : targetId}"`
          )
        );
      }
      await openMessage(selectedMsg);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setConverting(null);
    }
  };

  const openCompose = (mode: 'new' | 'reply' | 'reply_all' | 'forward' | 'draft', msg?: MailMessage) => {
    setComposeMode(mode);
    const myAddrs = new Set(accounts.map((a) => a.emailAddress.toLowerCase()));
    if ((mode === 'reply' || mode === 'reply_all') && msg) {
      setComposeTo(msg.fromAddress);
      if (mode === 'reply_all') {
        const extraRecipients = Array.from(
          new Set(
            [...msg.to, ...msg.cc]
              .map((s) => s.trim())
              .filter(
                (s) =>
                  Boolean(s) &&
                  s.toLowerCase() !== msg.fromAddress.toLowerCase() &&
                  !myAddrs.has(s.toLowerCase())
              )
          )
        );
        setComposeCc(extraRecipients.join(', '));
      } else {
        setComposeCc('');
      }
      setComposeSubject(msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}`);
      setComposeBody(
        `\n\n${l(
          `--- 原邮件 (${localizeText(msg.fromName)} <${msg.fromAddress}>) ---`,
          `--- Original message (${localizeText(msg.fromName)} <${msg.fromAddress}>) ---`
        )}\n${msg.textBody}`
      );
      setComposeReplyToId(msg.id);
      setComposeDraftId(null);
    } else if (mode === 'forward' && msg) {
      setComposeTo('');
      setComposeCc('');
      setComposeSubject(msg.subject.startsWith('Fwd:') ? msg.subject : `Fwd: ${msg.subject}`);
      setComposeBody(
        `\n\n${l(
          `--- 转发邮件 ---\n发件人: ${localizeText(msg.fromName)} <${msg.fromAddress}>\n时间: ${new Date(msg.sentAt).toLocaleString()}\n主题: ${msg.subject}`,
          `--- Forwarded message ---\nFrom: ${localizeText(msg.fromName)} <${msg.fromAddress}>\nDate: ${new Date(msg.sentAt).toLocaleString()}\nSubject: ${msg.subject}`
        )}\n\n${msg.textBody}`
      );
      setComposeReplyToId(null);
      setComposeDraftId(null);
    } else if (mode === 'draft' && msg) {
      setComposeTo(msg.to.join(', '));
      setComposeCc(msg.cc.join(', '));
      setComposeSubject(msg.subject);
      setComposeBody(msg.textBody);
      setComposeReplyToId(null);
      setComposeDraftId(msg.id);
    } else {
      setComposeTo('');
      setComposeCc('');
      setComposeSubject('');
      setComposeBody('');
      setComposeReplyToId(null);
      setComposeDraftId(null);
    }
    setAiIntent('');
    setComposeOpen(true);
  };

  const handleAiDraft = async () => {
    if (!aiIntent.trim()) return;
    setAiDrafting(true);
    try {
      const res = await invokePluginAction<{ subject: string; body: string }>(
        'official.mail',
        'ai_draft_mail',
        {
          intent: aiIntent.trim(),
          tone: aiTone,
          replyToMessageId: composeReplyToId || undefined,
        }
      );
      if (res.result.subject) setComposeSubject(res.result.subject);
      if (res.result.body) setComposeBody(res.result.body);
      onToast(l('AI 已生成邮件草稿，可按需微调后发送', 'AI draft ready'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setAiDrafting(false);
    }
  };

  const handleSendMail = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    try {
      const toList = composeTo
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const ccList = composeCc
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await invokePluginAction<{ deliveryMode: string }>('official.mail', 'send_mail', {
        accountId: composeAccountId || undefined,
        to: toList,
        cc: ccList,
        subject: composeSubject,
        text: composeBody,
        inReplyTo: composeReplyToId || undefined,
        draftId: composeDraftId || undefined,
      });
      setComposeOpen(false);
      await loadMessages();
      onToast(
        res.result.deliveryMode === 'smtp'
          ? l('邮件已通过外部 SMTP 服务器发出', 'Email sent via SMTP')
          : l('组织内部邮件已即时送达', 'Local org email delivered')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSending(false);
    }
  };

  const handleSaveDraft = async () => {
    try {
      await invokePluginAction('official.mail', 'save_draft', {
        accountId: composeAccountId || undefined,
        draftId: composeDraftId || undefined,
        to: composeTo.split(/[,;\s]+/).filter(Boolean),
        cc: composeCc.split(/[,;\s]+/).filter(Boolean),
        subject: composeSubject,
        text: composeBody,
      });
      setComposeOpen(false);
      await loadMessages();
      onToast(l('已保存至草稿箱', 'Saved to drafts'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAcct(true);
    try {
      await invokePluginAction('official.mail', 'upsert_account', {
        displayName: acctDisplayName.trim() || acctEmail.trim(),
        emailAddress: acctEmail.trim(),
        scope: acctScope,
        provider: 'imap_smtp',
        imapHost: acctImapHost.trim() || undefined,
        imapPort: Number(acctImapPort) || 993,
        imapTls: true,
        smtpHost: acctSmtpHost.trim(),
        smtpPort: Number(acctSmtpPort) || 465,
        smtpTls: true,
        username: acctUsername.trim() || acctEmail.trim(),
        password: acctPassword || undefined,
      });
      setAcctPassword('');
      setAcctEmail('');
      setAcctDisplayName('');
      await loadMessages();
      onToast(l('外部 IMAP/SMTP 邮箱已加密保存', 'Mail account saved securely'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingAcct(false);
    }
  };

  const handleTestAccount = async (accountId: string) => {
    setTestingAcctId(accountId);
    try {
      const res = await invokePluginAction<{ ok: boolean; detail?: string; mailboxCount?: number }>(
        'official.mail',
        'test_account',
        { accountId }
      );
      onToast(
        res.result.detail ||
          l(`连接测试成功（收件箱共 ${res.result.mailboxCount ?? 0} 封）`, 'Connection OK')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setTestingAcctId(null);
    }
  };

  const folderItems: Array<{ id: FolderView; label: string; icon: typeof Inbox; badge?: number }> =
    useMemo(
      () => [
        { id: 'inbox', label: l('收件箱', 'Inbox'), icon: Inbox, badge: counts.inboxUnread },
        { id: 'starred', label: l('星标邮件', 'Starred'), icon: Star, badge: counts.starred },
        { id: 'sent', label: l('已发送', 'Sent'), icon: Send, badge: counts.sent },
        { id: 'drafts', label: l('草稿箱', 'Drafts'), icon: FileEdit, badge: counts.drafts },
        { id: 'archive', label: l('已归档', 'Archive'), icon: Archive },
        { id: 'trash', label: l('回收站', 'Trash'), icon: Trash2 },
      ],
      [counts, l]
    );

  return (
    <div className="h-full flex flex-col lg:flex-row overflow-hidden bg-slate-950/30">
      {/* Pane 1: Folders & Mail Accounts */}
      <aside className="w-full lg:w-56 xl:w-60 border-b lg:border-b-0 lg:border-r border-slate-800/80 bg-slate-950/70 flex flex-col shrink-0">
        <div className="p-3 space-y-2 border-b border-slate-800/80">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 text-indigo-400" />
              <h2 className="text-sm font-bold text-white">{l('团队邮箱', 'Team Mail')}</h2>
            </div>
            <button
              type="button"
              onClick={() => setAcctModalOpen(true)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              title={l('配置 IMAP/SMTP 账号', 'Mail accounts')}
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => openCompose('new')}
            className="keep-white w-full py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
          >
            <PenSquare className="w-3.5 h-3.5" />
            {l('写新邮件', 'Compose')}
          </button>
        </div>

        <nav className="p-2 flex lg:flex-col gap-1 overflow-x-auto no-scrollbar lg:overflow-y-auto">
          {folderItems.map((it) => {
            const Icon = it.icon;
            const active = folder === it.id;
            return (
              <button
                key={it.id}
                type="button"
                onClick={() => {
                  setFolder(it.id);
                  setSelectedId(null);
                  setSelectedMsg(null);
                }}
                className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                  active
                    ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/40'
                    : 'text-slate-300 hover:bg-slate-900 border border-transparent'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Icon className="w-3.5 h-3.5" />
                  {it.label}
                </span>
                {it.badge && it.badge > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-indigo-500/25 text-indigo-200 font-mono">
                    {it.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Mobile/Tablet compact account selector */}
        {accounts.length > 1 && (
          <div className="lg:hidden px-3 pb-2 border-b border-slate-800/80 flex items-center gap-2">
            <select
              aria-label={l('切换邮箱账号', 'Switch mail account')}
              value={activeAccountId}
              onChange={(e) => setActiveAccountId(e.target.value)}
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-200"
            >
              <option value="">{l('全部邮箱收件', 'All Accounts')}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.emailAddress} ({a.provider === 'imap_smtp' ? 'IMAP' : l('内邮', 'Org')})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="hidden lg:block mt-auto p-3 border-t border-slate-800/80 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>{l('已接入邮箱', 'Accounts')} ({accounts.length})</span>
            <button
              type="button"
              onClick={() => setAcctModalOpen(true)}
              className="text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-0.5 cursor-pointer"
            >
              <Plus className="w-3 h-3" /> {l('添加', 'Add')}
            </button>
          </div>
          <div className="space-y-1 max-h-36 overflow-y-auto">
            <button
              type="button"
              onClick={() => setActiveAccountId('')}
              className={`w-full text-left px-2 py-1.5 rounded-lg text-[11px] cursor-pointer truncate ${
                activeAccountId === '' ? 'bg-slate-800 text-white font-semibold' : 'text-slate-400 hover:text-white'
              }`}
            >
              {l('全部邮箱收件', 'All Accounts')}
            </button>
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setActiveAccountId(a.id)}
                className={`w-full text-left px-2 py-1.5 rounded-lg text-[11px] cursor-pointer truncate flex items-center justify-between gap-1 ${
                  activeAccountId === a.id
                    ? 'bg-slate-800 text-white font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <span className="truncate">{a.emailAddress}</span>
                <span className="text-[9px] px-1 rounded bg-slate-900 text-slate-400 shrink-0">
                  {a.provider === 'imap_smtp' ? 'IMAP' : l('内邮', 'Org')}
                </span>
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Pane 2: Message List */}
      <section className="w-full lg:w-80 xl:w-96 border-b lg:border-b-0 lg:border-r border-slate-800/80 bg-slate-950/40 flex flex-col shrink-0 max-h-[38vh] lg:max-h-none">
        <div className="p-3 border-b border-slate-800/80 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={l('搜索主题、发件人或正文...', 'Search mail...')}
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void handleSyncImap()}
            disabled={syncing}
            className="p-1.5 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-300 cursor-pointer"
            title={l('立即同步外部 IMAP 收件箱', 'Sync IMAP inbox')}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing || loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
          {messages.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              {l('当前文件夹暂无邮件', 'No messages in this folder')}
            </div>
          ) : (
            messages.map((m) => {
              const active = selectedId === m.id;
              return (
                <div
                  key={m.id}
                  onClick={() =>
                    m.folder === 'drafts' ? openCompose('draft', m) : void openMessage(m)
                  }
                  className={`p-3.5 cursor-pointer transition space-y-1 ${
                    active ? 'bg-indigo-600/15' : 'hover:bg-slate-900/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {!m.isRead && <span className="w-2 h-2 rounded-full bg-indigo-400 shrink-0" />}
                      <span
                        className={`text-xs truncate ${
                          m.isRead ? 'text-slate-300 font-medium' : 'text-white font-bold'
                        }`}
                      >
                        {m.folder === 'sent'
                          ? `${l('致', 'To')}: ${m.to.join(', ')}`
                          : localizeText(m.fromName) || m.fromAddress}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] text-slate-500">
                        {new Date(m.sentAt).toLocaleDateString()}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleStar(m);
                        }}
                        className="text-slate-500 hover:text-amber-400 cursor-pointer"
                      >
                        <Star
                          className={`w-3.5 h-3.5 ${
                            m.isStarred ? 'fill-amber-400 text-amber-400' : ''
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                  <div
                    className={`text-xs truncate ${
                      m.isRead ? 'text-slate-200' : 'text-white font-semibold'
                    }`}
                  >
                    {m.subject}
                  </div>
                  <div className="text-[11px] text-slate-400 line-clamp-1">{m.snippet}</div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Pane 3: Reading & Cross-Plugin Conversion Workspace */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-slate-950/20">
        {!selectedMsg ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3 text-slate-500">
            <Mail className="w-10 h-10 text-indigo-500/40" />
            <div className="text-sm font-medium text-slate-300">
              {l('选择一封邮件开始阅读，或点击「写新邮件」开始撰写', 'Select an email to read or compose a new one')}
            </div>
            <p className="text-xs max-w-md text-slate-500">
              {l(
                '支持真实外部 IMAP/SMTP 与组织内邮双模运行，并可将任意邮件一键 AI 摘要、转为待办任务、归档知识库、转日程或分享到群聊。',
                'Supports real external IMAP/SMTP and instant local org mail with AI drafting and 1-click conversion to Tasks, Docs, Calendar, or Chat.'
              )}
            </p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-5 md:p-7 space-y-5">
            <div className="space-y-3 pb-4 border-b border-slate-800/80">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <h3 className="text-base font-bold text-white leading-snug">{selectedMsg.subject}</h3>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => openCompose('reply', selectedMsg)}
                    className="keep-white px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Reply className="w-3.5 h-3.5" /> {l('回复', 'Reply')}
                  </button>
                  <button
                    type="button"
                    onClick={() => openCompose('reply_all', selectedMsg)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    title={l('回复全部', 'Reply All')}
                  >
                    <ReplyAll className="w-3.5 h-3.5" /> {l('回复全部', 'Reply All')}
                  </button>
                  <button
                    type="button"
                    onClick={() => openCompose('forward', selectedMsg)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    title={l('转发', 'Forward')}
                  >
                    <Forward className="w-3.5 h-3.5" /> {l('转发', 'Forward')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAiSummarize()}
                    disabled={summarizing}
                    className="px-2.5 py-1.5 rounded-lg bg-violet-600/20 hover:bg-violet-600/35 border border-violet-500/40 text-xs text-violet-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {summarizing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    {l('AI 摘要', 'AI Summary')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleRead(selectedMsg, !selectedMsg.isRead)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                    title={selectedMsg.isRead ? l('标为未读', 'Mark unread') : l('标为已读', 'Mark read')}
                  >
                    <MailOpen className="w-3.5 h-3.5" />
                  </button>
                  {selectedMsg.folder === 'archive' || selectedMsg.folder === 'trash' ? (
                    <button
                      type="button"
                      onClick={() => void handleMoveFolder(selectedMsg, 'inbox')}
                      className="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                      title={l('还原至收件箱', 'Restore to inbox')}
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> {l('还原', 'Restore')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleMoveFolder(selectedMsg, 'archive')}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      title={l('归档', 'Archive')}
                    >
                      <Archive className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {selectedMsg.folder === 'trash' ? (
                    <button
                      type="button"
                      onClick={() => setConfirmPermanentDelete(selectedMsg)}
                      className="px-2 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 text-xs text-rose-200 inline-flex items-center gap-1 cursor-pointer"
                      title={l('彻底删除', 'Delete permanently')}
                    >
                      <Trash2 className="w-3.5 h-3.5" /> {l('彻底删除', 'Delete Forever')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleMoveFolder(selectedMsg, 'trash')}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/30 text-slate-300 hover:text-rose-300 cursor-pointer"
                      title={l('移至回收站', 'Move to trash')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="text-xs text-slate-400 space-y-1">
                <div>
                  <span className="text-slate-500">{l('发件人：', 'From: ')}</span>
                  <span className="text-slate-200 font-medium">{localizeText(selectedMsg.fromName)}</span>{' '}
                  <span className="font-mono text-[11px]">&lt;{selectedMsg.fromAddress}&gt;</span>
                </div>
                <div>
                  <span className="text-slate-500">{l('收件人：', 'To: ')}</span>
                  <span className="font-mono text-[11px] text-slate-300">
                    {selectedMsg.to.join(', ')}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">{l('时间：', 'Date: ')}</span>
                  <span>{new Date(selectedMsg.sentAt).toLocaleString()}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap pt-1">
                <button
                  type="button"
                  disabled={converting !== null}
                  onClick={() => void handleConvert('task')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[11px] text-amber-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5" /> {l('转为待办任务', 'To Task')}
                </button>
                <button
                  type="button"
                  disabled={converting !== null}
                  onClick={() => void handleConvert('doc')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[11px] text-indigo-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" /> {l('归档知识库', 'To Docs')}
                </button>
                <button
                  type="button"
                  disabled={converting !== null}
                  onClick={() => void handleConvert('event')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[11px] text-sky-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Calendar className="w-3.5 h-3.5" /> {l('转为日程会议', 'To Calendar')}
                </button>
                <button
                  type="button"
                  disabled={converting !== null}
                  onClick={() => {
                    if (!shareChannelId && channels[0]) setShareChannelId(channels[0].id);
                    setShareModalOpen(true);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[11px] text-emerald-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5" /> {l('分享到群聊', 'Share to Chat')}
                </button>
              </div>
            </div>

            {aiSummary && (
              <div className="rounded-2xl border border-violet-500/35 bg-violet-950/25 p-4 space-y-1.5">
                <div className="text-xs font-bold text-violet-300 inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" /> {l('AI 邮件要点与行动建议', 'AI Summary & Action Items')}
                </div>
                <div className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed select-text">
                  {aiSummary}
                </div>
              </div>
            )}

            {selectedMsg.htmlBody && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5">
                  <button
                    type="button"
                    onClick={() => setBodyViewMode('html')}
                    className={`px-2 py-0.5 rounded-md cursor-pointer ${
                      bodyViewMode === 'html' ? 'bg-indigo-600 text-white font-medium' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {l('富文本视图', 'Rich HTML')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBodyViewMode('text')}
                    className={`px-2 py-0.5 rounded-md cursor-pointer ${
                      bodyViewMode === 'text' ? 'bg-indigo-600 text-white font-medium' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {l('纯文本', 'Plain Text')}
                  </button>
                </div>
                {bodyViewMode === 'html' && sanitizedHtml && sanitizedHtml.blockedImagesCount > 0 && !allowRemoteImages && (
                  <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg border border-amber-500/35 bg-amber-950/30 text-amber-200">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                    <span>
                      {l(
                        `已默认拦截 ${sanitizedHtml.blockedImagesCount} 张远程图片（防追踪像素）`,
                        `Blocked ${sanitizedHtml.blockedImagesCount} external image(s) for privacy`
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => selectedMsg && setAllowedRemoteImageMsgId(selectedMsg.id)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 text-amber-100 font-medium cursor-pointer"
                    >
                      <Eye className="w-3 h-3" /> {l('显示外部图片', 'Show images')}
                    </button>
                  </div>
                )}
              </div>
            )}

            {selectedMsg.htmlBody && bodyViewMode === 'html' && sanitizedHtml ? (
              <div className="rounded-2xl border border-slate-800/80 bg-slate-900/50 p-5 text-sm text-slate-200 leading-relaxed select-text break-words overflow-x-auto">
                {renderSafeMailNodes(sanitizedHtml.nodes, l)}
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-800/80 bg-slate-900/50 p-5 text-sm text-slate-200 whitespace-pre-wrap leading-relaxed select-text">
                {selectedMsg.textBody}
              </div>
            )}

            {selectedLinks.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-400 inline-flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-emerald-400" />
                  {l('已关联的组织协同资产', 'Linked Workplace Items')} ({selectedLinks.length})
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {selectedLinks.map((lk) => (
                    <button
                      key={lk.id}
                      type="button"
                      onClick={() => lk.preview?.route && onNavigate(lk.preview.route)}
                      className="text-left rounded-xl border border-slate-800 bg-slate-900/60 hover:border-indigo-500/40 p-3 space-y-0.5 cursor-pointer transition"
                    >
                      <div className="text-xs font-semibold text-white truncate">
                        {lk.preview?.icon ? `${lk.preview.icon} ` : ''}
                        {lk.preview?.title ? localizeText(lk.preview.title) : lk.label}
                      </div>
                      {lk.preview?.subtitle && (
                        <div className="text-[11px] text-slate-400 truncate">
                          {localizeText(lk.preview.subtitle)}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Compose Mail Modal */}
      {composeOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSendMail}
            className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="text-sm font-bold text-white inline-flex items-center gap-2">
                <PenSquare className="w-4 h-4 text-indigo-400" />
                {composeMode === 'reply_all'
                  ? l('回复全部', 'Reply All')
                  : composeMode === 'reply'
                    ? l('回复邮件', 'Reply')
                    : composeMode === 'forward'
                      ? l('转发邮件', 'Forward Mail')
                      : l('撰写新邮件', 'Compose Mail')}
              </div>
              <button
                type="button"
                onClick={() => setComposeOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3 text-xs">
              <div className="rounded-xl border border-violet-500/30 bg-violet-950/20 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-violet-300 inline-flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5" /> {l('AI 辅助写信 / 润色回复', 'AI Mail Writer')}
                  </span>
                  <select
                    value={aiTone}
                    onChange={(e) => setAiTone(e.target.value as 'formal' | 'friendly' | 'concise')}
                    className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-200"
                  >
                    <option value="formal">{l('正式专业', 'Formal')}</option>
                    <option value="friendly">{l('友好亲切', 'Friendly')}</option>
                    <option value="concise">{l('简明扼要', 'Concise')}</option>
                  </select>
                </div>
                <div className="flex gap-2">
                  <input
                    value={aiIntent}
                    onChange={(e) => setAiIntent(e.target.value)}
                    placeholder={l('一句话描述写信目的（如：同步本周版本上线时间并请确认验收）...', 'Describe what you want to write...')}
                    className="flex-1 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-white"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAiDraft()}
                    disabled={aiDrafting || !aiIntent.trim()}
                    className="keep-white px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white font-semibold cursor-pointer shrink-0"
                  >
                    {aiDrafting ? l('生成中...', 'Drafting...') : l('AI 生成', 'Generate')}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1">{l('发件账号', 'From Account')}</label>
                  <select
                    value={composeAccountId}
                    onChange={(e) => setComposeAccountId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {localizeText(a.displayName)} &lt;{a.emailAddress}&gt;
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">{l('收件人（多个用逗号分隔）', 'To')} *</label>
                  <input
                    required
                    value={composeTo}
                    onChange={(e) => setComposeTo(e.target.value)}
                    placeholder="alice@company.com, admin@nebulaloom.local"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="sm:col-span-2">
                  <label className="block text-slate-400 mb-1">{l('主题', 'Subject')} *</label>
                  <input
                    required
                    value={composeSubject}
                    onChange={(e) => setComposeSubject(e.target.value)}
                    placeholder={l('输入邮件主题...', 'Email subject...')}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">{l('抄送 (CC)', 'CC')}</label>
                  <input
                    value={composeCc}
                    onChange={(e) => setComposeCc(e.target.value)}
                    placeholder={l('可选', 'Optional')}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">{l('正文', 'Body')}</label>
                <textarea
                  rows={9}
                  value={composeBody}
                  onChange={(e) => setComposeBody(e.target.value)}
                  placeholder={l('撰写邮件正文...', 'Write your message...')}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white leading-relaxed"
                />
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleSaveDraft()}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('存为草稿', 'Save Draft')}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setComposeOpen(false)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                >
                  {l('取消', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={sending}
                  className="keep-white px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {sending ? l('发送中...', 'Sending...') : l('发送邮件', 'Send')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* IMAP / SMTP Account Modal */}
      {acctModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="text-sm font-bold text-white inline-flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                {l('邮箱账号与 IMAP/SMTP 加密接入', 'Mail Accounts (IMAP / SMTP)')}
              </div>
              <button
                type="button"
                onClick={() => setAcctModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="space-y-2">
                <div className="font-semibold text-slate-300">{l('已有邮箱账号', 'Connected Accounts')}</div>
                {accounts.map((a) => (
                  <div
                    key={a.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-white truncate">
                        {localizeText(a.displayName)}{' '}
                        <span className="font-mono text-[11px] text-slate-400">
                          &lt;{a.emailAddress}&gt;
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {a.provider === 'imap_smtp'
                          ? `IMAP: ${a.imapHost || '-'} · SMTP: ${a.smtpHost || '-'}`
                          : l('内置零配置组织内邮（立即收发）', 'Built-in Local Org Mail')}
                      </div>
                      {a.lastError && (
                        <div className="text-[11px] text-rose-400 mt-0.5">{a.lastError}</div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleTestAccount(a.id)}
                        disabled={testingAcctId === a.id}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                      >
                        {testingAcctId === a.id ? l('测试中...', 'Testing...') : l('测试连通性', 'Test')}
                      </button>
                      {a.provider === 'imap_smtp' && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteAccount(a)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/30 text-slate-400 hover:text-rose-300 cursor-pointer"
                          title={l('移除邮箱账号', 'Remove account')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <form onSubmit={handleSaveAccount} className="pt-3 border-t border-slate-800 space-y-3">
                <div className="font-semibold text-white">
                  {l('接入外部邮箱（口令经 AES-256-GCM 加密存储 + SSRF 防护）', 'Connect External IMAP/SMTP')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {imapPresets.map((p) => {
                    const isActive = activePresetId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => applyPreset(p)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-indigo-600/25 border-indigo-500/70 text-indigo-200 font-medium'
                            : 'bg-slate-800 hover:bg-indigo-600/30 border-slate-700 text-slate-300'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                {activePresetId && (() => {
                  const current = imapPresets.find((p) => p.id === activePresetId);
                  if (!current) return null;
                  return (
                    <div className="text-[11px] text-slate-400 bg-slate-950/70 border border-slate-800/80 rounded-lg px-2.5 py-1.5 leading-relaxed">
                      {current.hint}
                    </div>
                  );
                })()}

                <div className="grid grid-cols-2 gap-2">
                  <input
                    required
                    value={acctEmail}
                    onChange={(e) => handleAcctEmailChange(e.target.value)}
                    placeholder={l('邮箱地址 (you@gmail.com)', 'Email address (you@gmail.com)')}
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                  <input
                    value={acctDisplayName}
                    onChange={(e) => setAcctDisplayName(e.target.value)}
                    placeholder={l('显示名称（如：商务合作邮箱）', 'Display name')}
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                  <input
                    value={acctImapHost}
                    onChange={(e) => setAcctImapHost(e.target.value)}
                    placeholder="IMAP Host (imap.gmail.com)"
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                  <input
                    value={acctImapPort}
                    onChange={(e) => setAcctImapPort(e.target.value)}
                    placeholder="IMAP Port (993)"
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                  <input
                    required
                    value={acctSmtpHost}
                    onChange={(e) => setAcctSmtpHost(e.target.value)}
                    placeholder="SMTP Host (smtp.gmail.com)"
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                  <input
                    value={acctSmtpPort}
                    onChange={(e) => setAcctSmtpPort(e.target.value)}
                    placeholder="SMTP Port (465 / 587)"
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                  <input
                    value={acctUsername}
                    onChange={(e) => setAcctUsername(e.target.value)}
                    placeholder={l('登录用户名（默认同邮箱）', 'Username (default email)')}
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                  <input
                    type="password"
                    value={acctPassword}
                    onChange={(e) => setAcctPassword(e.target.value)}
                    placeholder={l('授权码 / 应用专用密码', 'App password / auth code')}
                    className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>

                {canManageOrgMail && (
                  <div className="flex items-center gap-3 text-[11px] text-slate-300">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        checked={acctScope === 'personal'}
                        onChange={() => setAcctScope('personal')}
                      />
                      {l('个人邮箱（仅自己可见）', 'Personal')}
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        checked={acctScope === 'org_shared'}
                        onChange={() => setAcctScope('org_shared')}
                      />
                      {l('组织共享邮箱（如 support@ / hr@）', 'Org Shared Mailbox')}
                    </label>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingAcct}
                    className="keep-white px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
                  >
                    {savingAcct ? l('保存中...', 'Saving...') : l('加密保存邮箱账号', 'Save Mail Account')}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Share-to-Chat Picker Modal */}
      {shareModalOpen && selectedMsg && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShareModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="text-sm font-bold text-white inline-flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-emerald-400" />
                {l('分享邮件到会话', 'Share Email to Chat')}
              </div>
              <button
                type="button"
                onClick={() => setShareModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200 leading-relaxed">
                {l(
                  '注意：将仅发送此邮件的主题、发件人与正文摘要卡片至所选会话（不包含原附件）。请确认目标会话成员范围符合保密要求。',
                  'Notice: Only the subject, sender, and snippet card will be shared to the selected conversation (original attachments are not included). Verify the audience before sharing.'
                )}
              </div>
              <div>
                <label className="block text-slate-400 mb-1.5">
                  {l('选择目标群聊或私聊', 'Select target conversation')}
                </label>
                {channels.length === 0 ? (
                  <div className="text-slate-500 py-3">{l('暂无可用会话', 'No conversations available')}</div>
                ) : (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {channels.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => setShareChannelId(ch.id)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition cursor-pointer ${
                          shareChannelId === ch.id
                            ? 'border-indigo-500 bg-indigo-600/20 text-white'
                            : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:bg-slate-800/70'
                        }`}
                      >
                        <span className="font-medium truncate">{localizeText(ch.name)}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 shrink-0">
                          {ch.type === 'direct' ? l('单聊', 'DM') : l('群聊', 'Group')}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShareModalOpen(false)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={!shareChannelId || converting === 'chat'}
                onClick={() => void handleConvert('chat', shareChannelId)}
                className="keep-white px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
              >
                {converting === 'chat' ? l('发送中...', 'Sharing...') : l('确认发送卡片', 'Confirm Share')}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmPermanentDelete)}
        title={l('彻底删除这封邮件？', 'Permanently delete this email?')}
        description={
          confirmPermanentDelete
            ? l(
                `邮件「${confirmPermanentDelete.subject}」将从回收站永久移除，无法恢复。`,
                `"${confirmPermanentDelete.subject}" will be permanently removed and cannot be recovered.`
              )
            : ''
        }
        confirmLabel={l('彻底删除', 'Delete Forever')}
        tone="danger"
        busy={deletingBusy}
        onCancel={() => setConfirmPermanentDelete(null)}
        onConfirm={() => void handlePermanentDelete()}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteAccount)}
        title={l('移除该外部邮箱账号？', 'Remove external mail account?')}
        description={
          confirmDeleteAccount
            ? l(
                `将断开「${confirmDeleteAccount.emailAddress}」的 IMAP/SMTP 凭证绑定。`,
                `Disconnect IMAP/SMTP credentials for "${confirmDeleteAccount.emailAddress}".`
              )
            : ''
        }
        confirmLabel={l('确认移除', 'Remove')}
        tone="danger"
        busy={deletingBusy}
        onCancel={() => setConfirmDeleteAccount(null)}
        onConfirm={() => void handleDeleteAccount()}
      />
    </div>
  );
}
