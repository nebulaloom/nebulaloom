import { useEffect, useState } from 'react';
import {
  AtSign,
  Bot,
  Briefcase,
  Building2,
  Check,
  Copy,
  Hash,
  Mail,
  MessageSquare,
  Phone,
  Shield,
  Video,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';

export interface UserProfileCardData {
  id: string;
  username?: string;
  displayName: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  employeeNo?: string;
  departmentName?: string;
  roles?: string[];
  isBot?: boolean;
  botProvider?: string;
  online?: boolean;
  description?: string;
}

export interface ProfileCardAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const AVATAR_GRADIENTS = [
  'from-indigo-500 to-violet-600',
  'from-emerald-500 to-teal-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-cyan-500 to-indigo-600',
];

function avatarGradient(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length]!;
}

function initials(name: string): string {
  const clean = (name || '?').trim();
  if (!clean) return '?';
  if (/[\u4e00-\u9fa5]/.test(clean)) return clean.slice(-2);
  return clean.slice(0, 2).toUpperCase();
}

/**
 * DingTalk / Feishu-style anchored member profile card.
 * Opens near the clicked avatar on desktop (viewport-clamped, never full-screen HTML modal)
 * and gracefully adapts to a clean bottom-sheet card on mobile screens.
 */
export function UserProfileCard({
  user,
  anchor,
  isSelf,
  inGroupChat,
  onClose,
  onSendMessage,
  onMention,
  onStartCall,
}: {
  user: UserProfileCardData;
  anchor: ProfileCardAnchor;
  isSelf: boolean;
  inGroupChat: boolean;
  onClose: () => void;
  onSendMessage: (userId: string) => void;
  onMention?: (displayName: string) => void;
  onStartCall?: (userId: string, callType: 'audio' | 'video') => void;
}) {
  const { l } = useI18n();
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copyValue = (key: string, val: string) => {
    void navigator.clipboard?.writeText(val);
    setCopiedField(key);
    window.setTimeout(() => setCopiedField((cur) => (cur === key ? null : cur)), 1400);
  };

  const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
  const cardW = 312;
  const estCardH = 340;
  let left = anchor.right + 10;
  if (typeof window !== 'undefined') {
    if (left + cardW > window.innerWidth - 12) {
      left = Math.max(12, anchor.left - cardW - 10);
    }
    if (left + cardW > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - cardW - 12);
    }
  }
  let top = anchor.top - 8;
  if (typeof window !== 'undefined') {
    if (top + estCardH > window.innerHeight - 12) {
      top = Math.max(12, window.innerHeight - estCardH - 12);
    }
    if (top < 12) top = 12;
  }

  const grad = avatarGradient(user.id);

  const infoRows: Array<{
    key: string;
    icon: typeof Building2;
    label: string;
    value: string;
    copyable?: boolean;
  }> = [];

  if (user.departmentName) {
    infoRows.push({
      key: 'dept',
      icon: Building2,
      label: l('部门', 'Dept'),
      value: user.departmentName,
    });
  }
  if (user.jobTitle) {
    infoRows.push({
      key: 'title',
      icon: Briefcase,
      label: l('职位', 'Title'),
      value: user.jobTitle,
    });
  }
  if (user.email) {
    infoRows.push({
      key: 'email',
      icon: Mail,
      label: l('邮箱', 'Email'),
      value: user.email,
      copyable: true,
    });
  }
  if (user.phone) {
    infoRows.push({
      key: 'phone',
      icon: Phone,
      label: l('手机', 'Phone'),
      value: user.phone,
      copyable: true,
    });
  }
  if (user.employeeNo) {
    infoRows.push({
      key: 'empno',
      icon: Hash,
      label: l('工号', 'ID'),
      value: user.employeeNo,
      copyable: true,
    });
  }
  if (user.roles && user.roles.length > 0 && !user.isBot) {
    infoRows.push({
      key: 'roles',
      icon: Shield,
      label: l('角色', 'Roles'),
      value: user.roles.join(', '),
    });
  }

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/25 sm:bg-transparent" onClick={onClose} />
      <div
        role="dialog"
        aria-label={user.displayName}
        style={isMobile ? undefined : { left, top, width: cardW }}
        className={
          isMobile
            ? 'fixed inset-x-3 bottom-3 z-50 rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl overflow-hidden safe-pb'
            : 'fixed z-50 rounded-2xl border border-slate-700/90 bg-slate-900/98 backdrop-blur-xl shadow-2xl overflow-hidden'
        }
      >
        {/* Top Accent Banner + Identity */}
        <div className={`relative px-4 pt-4 pb-3.5 bg-gradient-to-br ${grad} bg-opacity-20`}>
          <div className="absolute inset-0 bg-slate-950/65" />
          <button
            type="button"
            onClick={onClose}
            className="absolute top-2.5 right-2.5 z-10 p-1 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>

          <div className="relative z-10 flex items-center gap-3 pr-6">
            <div
              className={`keep-white w-12 h-12 rounded-2xl bg-gradient-to-br ${grad} flex items-center justify-center text-base font-bold text-white shadow-lg ring-2 ring-white/15 shrink-0`}
            >
              {user.isBot ? <Bot className="w-6 h-6" /> : initials(user.displayName)}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-sm font-bold text-white truncate">{user.displayName}</span>
                {isSelf && (
                  <span className="px-1.5 py-0.2 rounded bg-indigo-500/30 border border-indigo-400/40 text-[9px] font-semibold text-indigo-200">
                    {l('我', 'Me')}
                  </span>
                )}
                {user.isBot && (
                  <span className="px-1.5 py-0.2 rounded bg-cyan-500/25 border border-cyan-400/40 text-[9px] font-semibold text-cyan-200">
                    {user.botProvider === 'openclaw' ? 'OpenClaw AI' : 'BOT'}
                  </span>
                )}
              </div>
              {user.username && (
                <button
                  type="button"
                  onClick={() => copyValue('username', `@${user.username}`)}
                  className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-mono text-slate-300 hover:text-white cursor-pointer"
                  title={l('点击复制账号', 'Copy handle')}
                >
                  <span>@{user.username}</span>
                  {copiedField === 'username' ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-2.5 h-2.5 opacity-60" />
                  )}
                </button>
              )}
              {user.isBot && (
                <div className="mt-1 inline-flex items-center gap-1.5 text-[10px]">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      user.online ? 'bg-emerald-400' : 'bg-slate-500'
                    }`}
                  />
                  <span className={user.online ? 'text-emerald-300' : 'text-slate-400'}>
                    {user.online ? l('机器人在线', 'Bot Online') : l('等待连接', 'Bot Offline')}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Profile Fields */}
        <div className="px-4 py-3 space-y-2 text-xs">
          {user.description && (
            <p className="text-[11px] text-slate-300 leading-relaxed bg-slate-950/60 border border-slate-800/80 rounded-xl px-2.5 py-2">
              {user.description}
            </p>
          )}

          {infoRows.length > 0 ? (
            <div className="space-y-1.5">
              {infoRows.map((row) => {
                const Icon = row.icon;
                return (
                  <div
                    key={row.key}
                    className="flex items-center justify-between gap-2 text-[11px] py-0.5"
                  >
                    <span className="inline-flex items-center gap-1.5 text-slate-400 shrink-0 w-14">
                      <Icon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      {row.label}
                    </span>
                    <div className="flex items-center gap-1.5 min-w-0 flex-1 justify-end">
                      <span className="text-slate-200 truncate" title={row.value}>
                        {row.value}
                      </span>
                      {row.copyable && (
                        <button
                          type="button"
                          onClick={() => copyValue(row.key, row.value)}
                          className="p-0.5 rounded hover:bg-slate-800 text-slate-500 hover:text-white cursor-pointer shrink-0"
                          title={l('复制', 'Copy')}
                        >
                          {copiedField === row.key ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            !user.description && (
              <div className="text-[11px] text-slate-500 py-1">
                {l('该成员暂未完善更多个人资料', 'No additional profile details yet')}
              </div>
            )
          )}
        </div>

        {/* DingTalk / Feishu Quick Action Footer */}
        {!isSelf && (
          <div className="px-3.5 py-3 border-t border-slate-800 bg-slate-950/60 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onSendMessage(user.id);
              }}
              className="keep-white flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer transition"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>{l('发消息', 'Message')}</span>
            </button>

            {inGroupChat && onMention && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onMention(user.displayName);
                }}
                title={l(`在群聊中 @${user.displayName}`, `Mention @${user.displayName}`)}
                className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-cyan-300 cursor-pointer transition"
              >
                <AtSign className="w-3.5 h-3.5" />
                <span>{l('@TA', '@')}</span>
              </button>
            )}

            {!user.isBot && onStartCall && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onStartCall(user.id, 'audio');
                  }}
                  title={l('发起语音通话', 'Voice Call')}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-emerald-600/25 border border-slate-700 hover:border-emerald-500/40 text-emerald-400 cursor-pointer transition"
                >
                  <Phone className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onStartCall(user.id, 'video');
                  }}
                  title={l('发起视频通话', 'Video Call')}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-indigo-600/25 border border-slate-700 hover:border-indigo-500/40 text-indigo-400 cursor-pointer transition"
                >
                  <Video className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
