import { busyCallLabel, ringingLabel } from '../lib/call-availability';
import { ExternalContactList } from '../components/ExternalContactList';
import { contactMutation, filterContacts, normalizeContacts, type ContactLists, type ContactOperation, type ExternalContactItem } from '../lib/addressBook';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUpRight,
  AtSign,
  Bell,
  BellOff,
  Bot,
  Calendar,
  Check,
  CheckCheck,
  ChevronLeft,
  CheckSquare,
  Copy,
  Eye,
  FileText,
  Globe,
  Hash,
  Image as ImageIcon,
  Loader2,
  MessageSquarePlus,
  Mic,
  Paperclip,
  Pencil,
  Phone,
  Pin,
  PinOff,
  Reply,
  Search,
  Send,
  Settings2,
  Share2,
  ShieldAlert,
  Smile,
  Sparkles,
  Square,
  Stamp,
  Undo2,
  UploadCloud,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  apiRequest,
  invokePluginAction,
  subscribeRealtimeEvent,
  subscribeRealtimeStatus,
  type BootstrapData,
  type InteractiveCard,
  type SlotContribution,
} from '../api';
import { getActiveServerUrl } from '../lib/server-connection';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import {
  classifySendFailure,
  enqueueOutboxEntry,
  loadOutbox,
  mergeChannelMessagesWithOutbox,
  removeOutboxEntry,
  updateOutboxEntry,
  type MessageDeliveryState,
  type OutboxEntry,
  type OutboxScope,
} from '../lib/im-outbox';
import {
  formatFileSize,
  inferClientAttachmentKind,
  MediaPreviewModal,
  resolveMediaUrl,
  type ChatAttachment,
} from '../components/ChatMediaViewer';
import { ImMessageRow, type ImMessageRowActions } from '../components/ImMessageRow';
import {
  UserProfileCard,
  type ProfileCardAnchor,
  type UserProfileCardData,
} from '../components/UserProfileCard';
import type { P2pJoinSession } from '../components/P2pRoomPanel';
import type { TytalkJoinSession } from '../components/TytalkRoomPanel';
import { usePreferredRtcPlugin } from '../lib/rtc-preference';
import {
  startGestureCameraCapture,
  startGestureMicCapture,
  stopStreamTracks,
} from '../lib/media-permissions';
import {
  readHotCache,
  readMemoryCache,
  readPersistentCache,
  writeHotCache,
  writePersistentCache,
} from '../lib/client-cache';
import { tl, useI18n } from '../i18n';

interface CandidateUser {
  id: string;
  username: string;
  displayName: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  employeeNo?: string;
  departmentId?: string | null;
  departmentName?: string;
  roles: string[];
  status?: string;
  isBot?: boolean;
  botProvider?: string;
  online?: boolean;
  description?: string;
  canDirectChat?: boolean;
  canAddToGroup?: boolean;
  dmPolicy?: string;
  isExternal?: boolean;
  peerHandle?: string;
  peerDomain?: string;
}

interface MyContactCard {
  userId: string;
  username: string;
  displayName: string;
  domain: string;
  handle: string;
  cardCode: string;
}

interface Channel {
  id: string;
  type: 'direct' | 'group';
  name: string;
  rawName?: string;
  memberIds: string[];
  peerUser?: CandidateUser;
  unreadCount?: number;
  unreadMentionCount?: number;
  muted?: boolean;
  mutedUntil?: string | null;
  pinned?: boolean;
  pinnedMessageId?: string | null;
  isExternal?: boolean;
  scope?: 'workspace' | 'external';
  hostDomain?: string;
  externalDomains?: string[];
  lastMessage?: {
    id: string;
    seq: number;
    senderName: string;
    preview: string;
    createdAt: string;
  };
}

interface ImSettingsState {
  readReceiptsEnabled: boolean;
  showGroupReadDetail: boolean;
}

interface MessageReadStatusDetail {
  enabled: boolean;
  showDetail: boolean;
  messageId: string;
  readCount: number;
  unreadCount: number;
  totalRecipients: number;
  readBy: Array<{ userId: string; username: string; displayName: string; readAt: string }>;
  unreadBy: Array<{ userId: string; username: string; displayName: string }>;
}

interface ChatReactionUser {
  userId: string;
  displayName: string;
}

interface Message {
  id: string;
  seq: number;
  channelId: string;
  senderId: string;
  senderName: string;
  type: 'text' | 'card';
  text?: string;
  card?: InteractiveCard;
  attachments?: ChatAttachment[];
  replyToId?: string;
  replyTo?: {
    id: string;
    senderName: string;
    preview: string;
    recalled?: boolean;
  };
  reactions?: Record<string, ChatReactionUser[]>;
  mentions?: string[];
  recalled?: boolean;
  senderIsBot?: boolean;
  senderBotProvider?: string;
  readReceipt?: {
    readByUserIds: string[];
    readCount: number;
    unreadCount: number;
    totalRecipients: number;
  };
  pending?: boolean;
  clientMsgId?: string;
  deliveryState?: MessageDeliveryState;
  deliveryError?: string;
  deliveryErrorCode?: string;
  retryable?: boolean;
  createdAt: string;
}

const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '🔥', '✅'];
const COMPOSER_EMOJIS = [
  '👍', '👏', '🎉', '🔥', '❤️', '😂', '😊', '🤔',
  '👀', '✅', '🚀', '💡', '📌', '🙏', '👌', '😅',
  '🫡', '🤝', '⚡', '📅', '📎', '🎯', '✨', '💪',
];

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

function formatShortTime(
  iso?: string,
  l: (zh: string, en: string) => string = tl
): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return hm;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return l(`昨天 ${hm}`, `Yesterday ${hm}`);
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function summarizeClientMessagePreview(
  msg: Partial<Message>,
  l: (zh: string, en: string) => string = tl
): string {
  if (msg.recalled) {
    return l(
      `${msg.senderName ?? ''} 撤回了一条消息`,
      `${msg.senderName ?? ''} recalled a message`
    ).trim();
  }
  if (msg.type === 'card' && msg.card) {
    return l(
      `[卡片] ${msg.card.header?.title ?? '交互卡片'}`,
      `[Card] ${msg.card.header?.title ?? 'Interactive Card'}`
    );
  }
  if (msg.attachments && msg.attachments.length > 0) {
    const first = msg.attachments[0]!;
    const tag =
      first.kind === 'image'
        ? l('[图片]', '[Image]')
        : first.kind === 'video'
          ? l('[视频]', '[Video]')
          : first.kind === 'audio'
            ? l('[语音]', '[Voice]')
            : first.kind === 'pdf'
              ? '[PDF]'
              : l('[文件]', '[File]');
    return msg.text ? `${tag} ${msg.text}`.slice(0, 60) : `${tag} ${first.filename}`.slice(0, 60);
  }
  return String(msg.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

interface ChannelCacheEntry {
  messages: Message[];
  latestSeq: number;
  hasMore: boolean;
  syncedAt: number;
  serverSyncedAt?: string;
}

const MAX_CACHED_MSGS_PER_CHANNEL = 120;

export function ImView({
  bootstrap,
  initialChannelId,
  isActive = true,
  realtimeTick,
  lastRealtimeEvent,
  onJoinTytalkSession,
  onJoinP2pSession,
  onUnreadTotalChange,
  onNavigate,
  onToast,
}: {
  bootstrap: BootstrapData;
  initialChannelId?: string;
  isActive?: boolean;
  realtimeTick: number;
  lastRealtimeEvent?: { topic: string; payload: unknown; seq: number } | null;
  onJoinTytalkSession?: (session: TytalkJoinSession) => void;
  onJoinP2pSession?: (session: P2pJoinSession) => void;
  onUnreadTotalChange?: (total: number) => void;
  onNavigate?: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, isEn, localizeSlotLabel, localizeText } = useI18n();
  const currentUserId = bootstrap.principal?.id ?? '';
  const currentWorkspaceId = bootstrap.principal?.workspaceId || 'ws_default';
  const defaultWorkspaceGeneralChannelId =
    currentWorkspaceId === 'ws_default' ? 'chn_general' : `chn_general_${currentWorkspaceId}`;
  const isAdmin = Boolean(
    bootstrap.principal?.permissions.includes('*') ||
      bootstrap.principal?.permissions.includes('im.settings.manage') ||
      bootstrap.principal?.permissions.includes('core.plugins.manage')
  );
  const {
    p2pEnabled,
    tytalkEnabled,
    anyRtcEnabled,
    activeRtcPlugin,
    setPreferred: setPreferredRtcPlugin,
  } = usePreferredRtcPlugin(bootstrap);
  const togglePreferredRtcPlugin = () => {
    const next =
      activeRtcPlugin === 'official.rtc-p2p' ? 'official.rtc-tytalk' : 'official.rtc-p2p';
    setPreferredRtcPlugin(next);
    onToast(
      next === 'official.rtc-p2p'
        ? l('已切换为 WebRTC P2P 免费直连通话', 'Switched to Free WebRTC P2P calls')
        : l('已切换为 TyTalk 云端引擎通话', 'Switched to TyTalk RTC engine')
    );
  };

  // Frame-0 synchronous hydration from L1/localStorage cache (zero blank flash on open or tab switch!)
  const [channels, setChannels] = useState<Channel[]>(
    () => readHotCache<Channel[]>('im:channels', currentUserId) ?? []
  );
  const [candidates, setCandidates] = useState<CandidateUser[]>(
    () => readHotCache<CandidateUser[]>('im:candidates', currentUserId) ?? []
  );
  const [activeChannelId, setActiveChannelId] = useState<string>(
    () =>
      initialChannelId ||
      readHotCache<Channel[]>('im:channels', currentUserId)?.[0]?.id ||
      defaultWorkspaceGeneralChannelId
  );
  const [messages, setMessages] = useState<Message[]>(() => {
    const initId =
      initialChannelId ||
      readHotCache<Channel[]>('im:channels', currentUserId)?.[0]?.id ||
      defaultWorkspaceGeneralChannelId;
    return readMemoryCache<ChannelCacheEntry>(`im:msgs:${initId}`, currentUserId)?.messages ?? [];
  });
  const [hasMoreHistory, setHasMoreHistory] = useState<boolean>(() => {
    const initId =
      initialChannelId ||
      readHotCache<Channel[]>('im:channels', currentUserId)?.[0]?.id ||
      defaultWorkspaceGeneralChannelId;
    return readMemoryCache<ChannelCacheEntry>(`im:msgs:${initId}`, currentUserId)?.hasMore ?? false;
  });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [unreadByChannel, setUnreadByChannel] = useState<Record<string, number>>(() => {
    const cached = readHotCache<Channel[]>('im:channels', currentUserId) ?? [];
    const map: Record<string, number> = {};
    for (const ch of cached) {
      if ((ch.unreadCount ?? 0) > 0) map[ch.id] = ch.unreadCount!;
    }
    return map;
  });
  const [imSettings, setImSettings] = useState<ImSettingsState>(
    () =>
      readHotCache<ImSettingsState>('im:settings', currentUserId) ?? {
        readReceiptsEnabled: true,
        showGroupReadDetail: true,
      }
  );
  const [draftsByChannel, setDraftsByChannel] = useState<Record<string, string>>(
    () => readHotCache<Record<string, string>>('im:drafts', currentUserId) ?? {}
  );
  const [showImSettings, setShowImSettings] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [readDetailPopover, setReadDetailPopover] = useState<{
    messageId: string;
    x: number;
    y: number;
    placement: 'above' | 'below';
    loading: boolean;
    data: MessageReadStatusDetail | null;
    tab: 'unread' | 'read';
  } | null>(null);
  const [callPickerType, setCallPickerType] = useState<'audio' | 'video' | null>(null);
  const [callSelectedIds, setCallSelectedIds] = useState<string[]>([]);
  const [startingCall, setStartingCall] = useState(false);

  // Sidebar search & tabs
  const [sidebarTab, setSidebarTab] = useState<'all' | 'direct' | 'group' | 'external' | 'contacts'>('all');
  const [sidebarQuery, setSidebarQuery] = useState('');
  const [mobileView, setMobileView] = useState<'list' | 'chat'>('list');

  // Cross-org / federated external contacts state
  const [myContactCard, setMyContactCard] = useState<MyContactCard | null>(null);
  const [addressBook, setAddressBook] = useState(() => normalizeContacts({}));
  const [contactStatus, setContactStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const contactLoadId = useRef(0);
  const { accepted: externalContacts, incoming: pendingIncomingContacts } = addressBook;
  const [addContactHandle, setAddContactHandle] = useState('');
  const [addContactNote, setAddContactNote] = useState('');
  const [addingContact, setAddingContact] = useState(false);
  const [copiedCard, setCopiedCard] = useState(false);
  const [showNewExtGroup, setShowNewExtGroup] = useState(false);
  const [extGroupName, setExtGroupName] = useState('');
  const [selectedExtHandles, setSelectedExtHandles] = useState<string[]>([]);
  const [selectedExtColleagues, setSelectedExtColleagues] = useState<string[]>([]);
  const [creatingExtGroup, setCreatingExtGroup] = useState(false);

  // Native Android back gesture: return from chat room to channel list instead of exiting app
  useEffect(() => {
    const onAndroidBack = (ev: Event) => {
      if (isActive && mobileView === 'chat') {
        ev.preventDefault();
        setMobileView('list');
      }
    };
    window.addEventListener('nebulaloom:android-back', onAndroidBack);
    return () => window.removeEventListener('nebulaloom:android-back', onAndroidBack);
  }, [isActive, mobileView]);

  // Composer state
  const [text, setText] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [replyTarget, setReplyTarget] = useState<Message | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [profilePopover, setProfilePopover] = useState<{
    user: UserProfileCardData;
    anchor: ProfileCardAnchor;
  } | null>(null);

  // Voice message recording
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceTimerRef = useRef<number | null>(null);

  // Dialogs & drawers
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showMembersPanel, setShowMembersPanel] = useState(false);
  const [unreadOnlyFilter, setUnreadOnlyFilter] = useState(false);
  const [pinnedMessage, setPinnedMessage] = useState<Message | null>(null);
  const [loadingChannelMsgs, setLoadingChannelMsgs] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const debouncedChatSearch = useDebouncedValue(chatSearchQuery, 220);
  const [chatSearchResults, setChatSearchResults] = useState<Message[]>([]);
  const [chatSearching, setChatSearching] = useState(false);
  const chatSearchReqRef = useRef(0);
  const chatSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [editingGroupName, setEditingGroupName] = useState(false);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const [groupName, setGroupName] = useState('');
  const [selectedNewMembers, setSelectedNewMembers] = useState<string[]>([]);
  const [showQuickApproval, setShowQuickApproval] = useState(false);
  const [approvalTitle, setApprovalTitle] = useState('');
  const [approvalAmount, setApprovalAmount] = useState('1200');
  const [approvalReason, setApprovalReason] = useState('');
  const [showQuickTask, setShowQuickTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPriority, setTaskPriority] = useState('p1');
  const [taskAssigneeId, setTaskAssigneeId] = useState('');
  const [taskDesc, setTaskDesc] = useState('');

  // Lightbox / PDF preview modal
  const [previewImage, setPreviewImage] = useState<ChatAttachment | null>(null);
  const [previewPdf, setPreviewPdf] = useState<ChatAttachment | null>(null);

  // Right-click message context menu, quote jump highlight & forward modal
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    msg: Message;
    cleanText: string;
    canRecall: boolean;
    isSelf: boolean;
    selectedText: string;
    quotedMessageId?: string;
  } | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [forwardTarget, setForwardTarget] = useState<{ msg: Message; cleanText: string } | null>(
    null
  );
  const [forwardQuery, setForwardQuery] = useState('');
  const [forwardingId, setForwardingId] = useState<string | null>(null);

  // Live bot thinking / processing / done status keyed by channelId -> botId
  const [botActivities, setBotActivities] = useState<
    Record<
      string,
      Record<
        string,
        {
          botId: string;
          botName: string;
          status: 'thinking' | 'processing' | 'done' | 'error';
          detail?: string;
          updatedAt: number;
        }
      >
    >
  >({});

  // Scroll management
  const messageStreamRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const [newMsgBelow, setNewMsgBelow] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const sendingRef = useRef(false);
  const [sending, setSending] = useState(false);

  // Incremental cache & sync refs (zero redundant fetches)
  const channelCacheRef = useRef<Map<string, ChannelCacheEntry>>(new Map());
  const activeChannelIdRef = useRef(activeChannelId);
  activeChannelIdRef.current = activeChannelId;
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const inflightChannelSyncRef = useRef<Set<string>>(new Set());
  const markReadTimerRef = useRef<number | null>(null);
  const lastMarkedSeqRef = useRef<Map<string, number>>(new Map());
  const prefetchTimerRef = useRef<number | null>(null);
  const warmedTopChannelsRef = useRef(false);
  const prevChannelIdRef = useRef(activeChannelId);
  const textRef = useRef(text);
  textRef.current = text;
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const pendingMessagesRef = useRef<Map<string, Message>>(new Map());
  const outboxFlushingRef = useRef(false);
  const outboxScopeRef = useRef<OutboxScope>({
    serverUrl: getActiveServerUrl(),
    workspaceId: bootstrap.principal?.workspaceId,
    userId: currentUserId,
  });
  outboxScopeRef.current = {
    serverUrl: getActiveServerUrl(),
    workspaceId: bootstrap.principal?.workspaceId,
    userId: currentUserId,
  };

  const outboxEntryToUiMessage = (entry: OutboxEntry): Message => ({
    id: entry.clientMsgId,
    clientMsgId: entry.clientMsgId,
    seq: Number.MAX_SAFE_INTEGER - 1,
    channelId: entry.channelId,
    senderId: currentUserId,
    senderName: bootstrap.principal?.displayName ?? l('我', 'Me'),
    type: 'text',
    text: entry.text,
    attachments: entry.attachments,
    replyToId: entry.replyToId,
    replyTo: entry.replyTo,
    mentions: entry.mentions,
    createdAt: entry.createdAt,
    pending: entry.status === 'sending',
    deliveryState: entry.status,
    deliveryError: entry.errorMessage,
    deliveryErrorCode: entry.failureReason,
    retryable: entry.retryable,
  });

  const syncPendingMapFromOutbox = (entries: OutboxEntry[]) => {
    pendingMessagesRef.current.clear();
    for (const e of entries) {
      pendingMessagesRef.current.set(e.clientMsgId, outboxEntryToUiMessage(e));
    }
  };

  // Hydrate persistent offline outbox on mount/scope change so queued messages survive reload/restarts
  useEffect(() => {
    const saved = loadOutbox(outboxScopeRef.current);
    syncPendingMapFromOutbox(saved);
  }, [currentUserId, bootstrap.principal?.workspaceId]);

  const headerSlots = bootstrap.slots['im.header.actions'] ?? [];
  const composerSlots = bootstrap.slots['im.composer.tools'] ?? [];

  const scrollToBottom = (smooth = false) => {
    const el = messageStreamRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    setNewMsgBelow(0);
  };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'f' && activeChannelIdRef.current) {
        ev.preventDefault();
        setChatSearchOpen(true);
        window.setTimeout(() => chatSearchInputRef.current?.focus(), 0);
        return;
      }
      if (ev.key === 'Escape') {
        setContextMenu(null);
        setReadDetailPopover(null);
        if (chatSearchOpen) {
          setChatSearchOpen(false);
          setChatSearchQuery('');
          setChatSearchResults([]);
        } else if (forwardTarget) {
          setForwardTarget(null);
        } else if (showMembersPanel) {
          setShowMembersPanel(false);
          setEditingGroupName(false);
        } else if (showEmojiPicker) {
          setShowEmojiPicker(false);
        } else if (replyTarget) {
          setReplyTarget(null);
        }
      }
    };
    const onResize = () => {
      setContextMenu(null);
      setReadDetailPopover(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [contextMenu, readDetailPopover, chatSearchOpen, forwardTarget, showMembersPanel, showEmojiPicker, replyTarget]);

  useEffect(() => {
    setContextMenu(null);
    setReadDetailPopover(null);
    setChatSearchOpen(false);
    setChatSearchQuery('');
    setChatSearchResults([]);
    setPinnedMessage(null);
    setEditingGroupName(false);
  }, [activeChannelId]);

  useEffect(() => {
    const chId = activeChannelId;
    const q = debouncedChatSearch.trim();
    if (!chatSearchOpen || !chId || !q) {
      setChatSearchResults([]);
      setChatSearching(false);
      return;
    }
    const reqId = ++chatSearchReqRef.current;
    setChatSearching(true);
    void invokePluginAction<{ messages: Message[] }>('official.im', 'search_messages', {
      channelId: chId,
      query: q,
      limit: 30,
    })
      .then((res) => {
        if (chatSearchReqRef.current !== reqId) return;
        setChatSearchResults(res.result.messages ?? []);
      })
      .catch(() => {
        if (chatSearchReqRef.current !== reqId) return;
        setChatSearchResults([]);
      })
      .finally(() => {
        if (chatSearchReqRef.current === reqId) setChatSearching(false);
      });
  }, [chatSearchOpen, activeChannelId, debouncedChatSearch]);

  // Periodically prune stale bot thinking indicators (safety net against unexpected disconnects)
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setBotActivities((prev) => {
        let changed = false;
        const next: typeof prev = {};
        for (const [chId, bots] of Object.entries(prev)) {
          const kept: typeof bots = {};
          for (const [botId, entry] of Object.entries(bots)) {
            const ttl = entry.status === 'done' || entry.status === 'error' ? 3000 : 120_000;
            if (now - entry.updatedAt < ttl) {
              kept[botId] = entry;
            } else {
              changed = true;
            }
          }
          if (Object.keys(kept).length > 0) {
            next[chId] = kept;
          } else if (Object.keys(bots).length > 0) {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 2000);
    return () => window.clearInterval(timer);
  }, []);

  const openMessageContextMenu = (
    e: React.MouseEvent,
    msg: Message,
    cleanText: string,
    canRecall: boolean,
    isSelf: boolean,
    quotedMessageId?: string
  ) => {
    if (e.shiftKey || msg.recalled || msg.pending || msg.senderId === 'system') return;
    e.preventDefault();
    e.stopPropagation();
    const selectedText = window.getSelection?.()?.toString().trim() ?? '';
    const menuW = 224;
    const menuH = 340;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
    setContextMenu({
      x,
      y,
      msg,
      cleanText,
      canRecall,
      isSelf,
      selectedText,
      quotedMessageId,
    });
  };

  const highlightAndScrollMsg = (targetMsgId: string) => {
    const node = document.getElementById(`im-msg-${targetMsgId}`);
    if (!node) return false;
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMsgId(targetMsgId);
    window.setTimeout(() => {
      setHighlightedMsgId((cur) => (cur === targetMsgId ? null : cur));
    }, 1800);
    return true;
  };

  const jumpToMessageAroundSeq = async (targetMsgId: string, targetSeq?: number) => {
    if (highlightAndScrollMsg(targetMsgId)) return;
    const chId = activeChannelIdRef.current;
    if (!chId || !targetSeq) {
      onToast(l('原消息不在当前已加载列表中，可向上翻页加载历史消息', 'Original message is outside loaded range'));
      return;
    }
    try {
      const res = await invokePluginAction<{ messages: Message[]; hasMore?: boolean }>(
        'official.im',
        'list_messages',
        { channelId: chId, aroundSeq: targetSeq, limit: 60 }
      );
      if (activeChannelIdRef.current !== chId) return;
      setMessages(res.result.messages ?? []);
      setHasMoreHistory(Boolean(res.result.hasMore));
      window.requestAnimationFrame(() => {
        window.setTimeout(() => {
          highlightAndScrollMsg(targetMsgId);
        }, 50);
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('跳转历史消息失败', 'Failed to jump to message'), 'error');
    }
  };

  const scrollToMessage = (targetMsgId: string) => {
    const found = messages.find((m) => m.id === targetMsgId);
    void jumpToMessageAroundSeq(targetMsgId, found?.seq);
  };

  const handleForwardMessage = async (target: {
    channelId?: string;
    userId?: string;
    label: string;
  }) => {
    if (!forwardTarget) return;
    const key = target.channelId || target.userId || '';
    setForwardingId(key);
    try {
      let destChannelId = target.channelId;
      if (!destChannelId && target.userId) {
        const dmRes = await invokePluginAction<{ channel: Channel }>('official.im', 'create_direct', {
          targetUserId: target.userId,
        });
        destChannelId = dmRes.result.channel.id;
      }
      if (!destChannelId) return;
      const src = forwardTarget.msg;
      const bodyText =
        (forwardTarget.cleanText ? localizeText(forwardTarget.cleanText) : '') ||
        (src.card
          ? l(`[卡片] ${src.card.header.title}`, `[Card] ${src.card.header.title}`)
          : '') ||
        (src.attachments?.length
          ? l(`[附件] ${src.attachments[0]!.filename}`, `[Attachment] ${src.attachments[0]!.filename}`)
          : '');
      const forwardedText = `[${l('转发自', 'Forwarded from')} ${localizeText(src.senderName)}]${
        bodyText ? `\n${bodyText}` : ''
      }`;
      await invokePluginAction('official.im', 'send_message', {
        channelId: destChannelId,
        text: forwardedText,
        attachments: src.attachments && src.attachments.length > 0 ? src.attachments : undefined,
      });
      onToast(
        l(
          `已转发消息到「${localizeText(target.label)}」`,
          `Forwarded to ${localizeText(target.label)}`
        )
      );
      setForwardTarget(null);
      setForwardQuery('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setForwardingId(null);
    }
  };

  const persistChannelMessages = (
    channelId: string,
    nextMessages: Message[],
    hasMore?: boolean,
    serverSyncedAt?: string
  ) => {
    const confirmed = nextMessages.filter(
      (m) =>
        !m.pending &&
        m.deliveryState !== 'sending' &&
        m.deliveryState !== 'queued_offline' &&
        !(m.deliveryState === 'failed' && m.id === m.clientMsgId)
    );
    const trimmed =
      confirmed.length > MAX_CACHED_MSGS_PER_CHANNEL
        ? confirmed.slice(-MAX_CACHED_MSGS_PER_CHANNEL)
        : confirmed;
    const prev = channelCacheRef.current.get(channelId);
    const latestSeq = trimmed.reduce((max, m) => (m.seq > max ? m.seq : max), prev?.latestSeq ?? 0);
    const entry: ChannelCacheEntry = {
      messages: trimmed,
      latestSeq,
      hasMore: hasMore !== undefined ? hasMore : (prev?.hasMore ?? false),
      syncedAt: Date.now(),
      serverSyncedAt: serverSyncedAt ?? prev?.serverSyncedAt,
    };
    channelCacheRef.current.set(channelId, entry);
    writePersistentCache(`im:msgs:${channelId}`, entry, currentUserId);
  };

  const patchChannelCache = (channelId: string, updater: (prev: Message[]) => Message[]) => {
    const prevEntry = channelCacheRef.current.get(channelId);
    if (prevEntry) {
      const nextMsgs = updater(prevEntry.messages);
      persistChannelMessages(channelId, nextMsgs, prevEntry.hasMore);
    }
    if (channelId === activeChannelIdRef.current) {
      setMessages((prev) => {
        const next = updater(prev);
        if (!prevEntry) persistChannelMessages(channelId, next);
        return next;
      });
    }
  };

  const syncUnreadTotal = (map: Record<string, number>, chList?: Channel[]) => {
    const list = chList ?? channelsRef.current;
    const mutedIds = new Set(list.filter((c) => c.muted).map((c) => c.id));
    let total = 0;
    for (const [chId, cnt] of Object.entries(map)) {
      if (!mutedIds.has(chId)) total += cnt;
    }
    onUnreadTotalChange?.(total);
  };

  const patchChannelPreviewInPlace = (
    channelId: string,
    msg: Partial<Message>,
    opts?: { incrementUnread?: boolean; clearUnread?: boolean }
  ) => {
    const exists = channelsRef.current.some((c) => c.id === channelId);
    if (!exists) {
      void loadChannels();
      return;
    }
    const preview = summarizeClientMessagePreview(msg, l);
    setChannels((prev) => {
      const updated = prev.map((ch) => {
        if (ch.id !== channelId) return ch;
        const nextUnread = opts?.clearUnread
          ? 0
          : opts?.incrementUnread
            ? (ch.unreadCount ?? 0) + 1
            : ch.unreadCount;
        return {
          ...ch,
          unreadCount: nextUnread,
          lastMessage: {
            id: msg.id ?? ch.lastMessage?.id ?? '',
            seq: msg.seq ?? ch.lastMessage?.seq ?? 0,
            senderName: msg.senderName ?? ch.lastMessage?.senderName ?? '',
            preview: preview || ch.lastMessage?.preview || '',
            createdAt: msg.createdAt ?? new Date().toISOString(),
          },
        };
      });
      updated.sort((a, b) => {
        const ta = a.lastMessage?.createdAt ? new Date(a.lastMessage.createdAt).getTime() : 0;
        const tb = b.lastMessage?.createdAt ? new Date(b.lastMessage.createdAt).getTime() : 0;
        if (tb !== ta) return tb - ta;
        if (a.id === defaultWorkspaceGeneralChannelId) return -1;
        if (b.id === defaultWorkspaceGeneralChannelId) return 1;
        return a.name.localeCompare(b.name);
      });
      writeHotCache('im:channels', updated, currentUserId);
      return updated;
    });
    if (opts?.incrementUnread) {
      setUnreadByChannel((prev) => {
        const next = { ...prev, [channelId]: (prev[channelId] ?? 0) + 1 };
        syncUnreadTotal(next);
        return next;
      });
    } else if (opts?.clearUnread) {
      setUnreadByChannel((prev) => {
        if (!prev[channelId]) return prev;
        const next = { ...prev };
        delete next[channelId];
        syncUnreadTotal(next);
        return next;
      });
    }
  };

  const loadChannels = async () => {
    try {
      const res = await invokePluginAction<{
        channels: Channel[];
        totalUnreadCount?: number;
        imSettings?: ImSettingsState;
      }>('official.im', 'list_channels');
      setChannels(res.result.channels);
      writeHotCache('im:channels', res.result.channels, currentUserId);
      const nextMap: Record<string, number> = {};
      for (const ch of res.result.channels) {
        if ((ch.unreadCount ?? 0) > 0) nextMap[ch.id] = ch.unreadCount!;
      }
      setUnreadByChannel(nextMap);
      if (typeof res.result.totalUnreadCount === 'number') {
        onUnreadTotalChange?.(res.result.totalUnreadCount);
      }
      if (res.result.imSettings) {
        setImSettings(res.result.imSettings);
        writeHotCache('im:settings', res.result.imSettings, currentUserId);
      }
      if (
        res.result.channels.length > 0 &&
        !res.result.channels.some((c) => c.id === activeChannelIdRef.current)
      ) {
        setActiveChannelId(res.result.channels[0]!.id);
      }
      // Background warm-up of top 3 recent channels (0ms instant clicks!)
      if (!warmedTopChannelsRef.current && res.result.channels.length > 1) {
        warmedTopChannelsRef.current = true;
        const toWarm = res.result.channels
          .filter((c) => c.id !== activeChannelIdRef.current)
          .slice(0, 3);
        window.setTimeout(() => {
          for (const ch of toWarm) {
            void prefetchChannel(ch.id);
          }
        }, 450);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const markChannelAsRead = (channelId: string, latestOtherSeq?: number) => {
    if (!channelId || !isActiveRef.current || document.visibilityState !== 'visible') return;
    const prevMarked = lastMarkedSeqRef.current.get(channelId) ?? 0;
    const hasUnreadBadge = (unreadByChannel[channelId] ?? 0) > 0;
    if (latestOtherSeq !== undefined && latestOtherSeq <= prevMarked && !hasUnreadBadge) {
      return;
    }
    if (markReadTimerRef.current !== null) {
      window.clearTimeout(markReadTimerRef.current);
    }
    markReadTimerRef.current = window.setTimeout(() => {
      markReadTimerRef.current = null;
      if (!isActiveRef.current || document.visibilityState !== 'visible') return;
      void invokePluginAction<{ markedCount: number }>('official.im', 'mark_channel_read', {
        channelId,
      })
        .then((res) => {
          if (latestOtherSeq && latestOtherSeq > prevMarked) {
            lastMarkedSeqRef.current.set(channelId, latestOtherSeq);
          }
          if (res.result.markedCount > 0 || (unreadByChannel[channelId] ?? 0) > 0) {
            setUnreadByChannel((prev) => {
              if (!prev[channelId]) return prev;
              const next = { ...prev };
              delete next[channelId];
              syncUnreadTotal(next);
              return next;
            });
            setChannels((prev) =>
              prev.map((ch) => (ch.id === channelId ? { ...ch, unreadCount: 0 } : ch))
            );
          }
        })
        .catch(() => {});
    }, 180);
  };

  const mergeIncrementalMessages = (
    existing: Message[],
    incoming: Message[],
    readUpdates?: Record<
      string,
      { readByUserIds: string[]; readCount: number; unreadCount: number; totalRecipients: number }
    >,
    updatedMessages?: Message[]
  ): Message[] => {
    const byId = new Map<string, Message>();
    for (const m of existing) {
      if (readUpdates && readUpdates[m.id]) {
        byId.set(m.id, { ...m, readReceipt: readUpdates[m.id] });
      } else {
        byId.set(m.id, m);
      }
    }
    if (updatedMessages && updatedMessages.length > 0) {
      for (const um of updatedMessages) {
        const prev = byId.get(um.id);
        byId.set(um.id, {
          ...(prev ?? um),
          ...um,
          readReceipt: (readUpdates && readUpdates[um.id]) || um.readReceipt || prev?.readReceipt,
        });
      }
    }
    for (const m of incoming) {
      if (m.clientMsgId) byId.delete(m.clientMsgId);
      byId.set(m.id, m);
    }
    return Array.from(byId.values()).sort((a, b) => {
      const diff = a.seq - b.seq;
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
  };

  const prefetchChannel = async (channelId: string) => {
    if (!channelId || inflightChannelSyncRef.current.has(channelId)) return;
    const existing =
      channelCacheRef.current.get(channelId) ??
      (await readPersistentCache<ChannelCacheEntry>(`im:msgs:${channelId}`, currentUserId));
    if (existing) {
      channelCacheRef.current.set(channelId, existing);
      // Fresh within 15s -> skip unnecessary background prefetch
      if (Date.now() - existing.syncedAt < 15_000) return;
    }
    inflightChannelSyncRef.current.add(channelId);
    try {
      const afterSeq = existing?.latestSeq ?? 0;
      const res = await invokePluginAction<{
        messages: Message[];
        updatedMessages?: Message[];
        serverNow?: string;
        hasMore?: boolean;
        readReceiptUpdates?: Record<
          string,
          { readByUserIds: string[]; readCount: number; unreadCount: number; totalRecipients: number }
        >;
      }>('official.im', 'list_messages', {
        channelId,
        ...(afterSeq > 0
          ? { afterSeq, ...(existing?.serverSyncedAt ? { updatedSince: existing.serverSyncedAt } : {}) }
          : { limit: 60 }),
      });
      const merged =
        afterSeq > 0 && existing
          ? mergeIncrementalMessages(
              existing.messages,
              res.result.messages,
              res.result.readReceiptUpdates,
              res.result.updatedMessages
            )
          : res.result.messages;
      persistChannelMessages(
        channelId,
        merged,
        afterSeq > 0 ? existing?.hasMore : Boolean(res.result.hasMore),
        res.result.serverNow
      );
    } catch {
      // silent background prefetch
    } finally {
      inflightChannelSyncRef.current.delete(channelId);
    }
  };

  const schedulePrefetchChannel = (channelId: string) => {
    if (channelId === activeChannelIdRef.current) return;
    if (prefetchTimerRef.current !== null) {
      window.clearTimeout(prefetchTimerRef.current);
    }
    prefetchTimerRef.current = window.setTimeout(() => {
      prefetchTimerRef.current = null;
      void prefetchChannel(channelId);
    }, 100);
  };

  const loadMessages = async (
    channelId: string,
    forceScrollBottom = false,
    options?: { forceFull?: boolean }
  ) => {
    const forceFull = Boolean(options?.forceFull);

    // 1. Frame-0 L1 / IndexedDB cache hydration -> instant channel switch with zero white flash!
    let cached = channelCacheRef.current.get(channelId) ?? null;
    if (!cached) {
      const fromDisk = await readPersistentCache<ChannelCacheEntry>(
        `im:msgs:${channelId}`,
        currentUserId
      );
      if (fromDisk) {
        channelCacheRef.current.set(channelId, fromDisk);
        cached = fromDisk;
      }
    }

    if (cached && activeChannelIdRef.current === channelId) {
      const pendingForChannel = Array.from(pendingMessagesRef.current.values()).filter(
        (m) => m.channelId === channelId
      );
      setMessages(
        pendingForChannel.length > 0 ? [...cached.messages, ...pendingForChannel] : cached.messages
      );
      setHasMoreHistory(cached.hasMore);
      setLoadingChannelMsgs(false);
      if (forceScrollBottom || isNearBottomRef.current) {
        window.requestAnimationFrame(() => scrollToBottom(false));
      }
    } else if (activeChannelIdRef.current === channelId) {
      setLoadingChannelMsgs(true);
    }

    // 2. Incremental delta sync (`afterSeq` + `updatedSince`) when cached, or bounded initial window (`limit: 80`)
    const afterSeq = !forceFull && cached && cached.latestSeq > 0 ? cached.latestSeq : 0;
    try {
      const res = await invokePluginAction<{
        messages: Message[];
        updatedMessages?: Message[];
        pinnedMessage?: Message | null;
        serverNow?: string;
        imSettings?: ImSettingsState;
        hasMore?: boolean;
        readReceiptUpdates?: Record<
          string,
          { readByUserIds: string[]; readCount: number; unreadCount: number; totalRecipients: number }
        >;
      }>('official.im', 'list_messages', {
        channelId,
        ...(afterSeq > 0
          ? { afterSeq, ...(cached?.serverSyncedAt ? { updatedSince: cached.serverSyncedAt } : {}) }
          : { limit: 80 }),
      });

      const baseMessages =
        afterSeq > 0 && cached
          ? mergeIncrementalMessages(
              cached.messages,
              res.result.messages,
              res.result.readReceiptUpdates,
              res.result.updatedMessages
            )
          : res.result.messages;

      const nextHasMore =
        afterSeq > 0 && cached ? cached.hasMore : Boolean(res.result.hasMore);
      persistChannelMessages(channelId, baseMessages, nextHasMore, res.result.serverNow);

      if (res.result.imSettings) {
        setImSettings(res.result.imSettings);
        writeHotCache('im:settings', res.result.imSettings, currentUserId);
      }

      if (activeChannelIdRef.current !== channelId) return;

      if (res.result.pinnedMessage !== undefined) {
        setPinnedMessage(res.result.pinnedMessage ?? null);
      }
      setLoadingChannelMsgs(false);

      const pendingForChannel = Array.from(pendingMessagesRef.current.values()).filter(
        (m) => m.channelId === channelId
      );
      const { merged, confirmedClientIds } = mergeChannelMessagesWithOutbox(
        baseMessages,
        pendingForChannel
      );
      if (confirmedClientIds.length > 0) {
        for (const cid of confirmedClientIds) {
          pendingMessagesRef.current.delete(cid);
          removeOutboxEntry(outboxScopeRef.current, cid);
        }
      }
      setMessages(merged);
      setHasMoreHistory(nextHasMore);

      if ((forceScrollBottom || isNearBottomRef.current) && (afterSeq === 0 || res.result.messages.length > 0)) {
        window.requestAnimationFrame(() => scrollToBottom(false));
      }

      const latestOther = [...baseMessages]
        .reverse()
        .find((m) => m.senderId !== currentUserId && m.senderId !== 'system');
      if (latestOther || (unreadByChannel[channelId] ?? 0) > 0) {
        markChannelAsRead(channelId, latestOther?.seq);
      }
    } catch (err) {
      if (!cached) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    }
  };

  const handleLoadOlderMessages = async () => {
    const channelId = activeChannelIdRef.current;
    if (!channelId || loadingOlder || !hasMoreHistory) return;
    const oldest = messages.find((m) => !m.pending && m.seq > 0);
    if (!oldest) return;
    const el = messageStreamRef.current;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    setLoadingOlder(true);
    try {
      const res = await invokePluginAction<{
        messages: Message[];
        hasMore?: boolean;
      }>('official.im', 'list_messages', {
        channelId,
        beforeSeq: oldest.seq,
        limit: 60,
      });
      if (activeChannelIdRef.current !== channelId) return;
      const older = res.result.messages;
      const nextHasMore = Boolean(res.result.hasMore);
      setHasMoreHistory(nextHasMore);
      if (older.length > 0) {
        setMessages((prev) => {
          const merged = mergeIncrementalMessages(older, prev);
          persistChannelMessages(channelId, merged, nextHasMore);
          return merged;
        });
        // Preserve visual viewport anchor after prepending older messages
        window.requestAnimationFrame(() => {
          const curEl = messageStreamRef.current;
          if (curEl) {
            curEl.scrollTop += curEl.scrollHeight - prevScrollHeight;
          }
        });
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleUpdateImSettings = async (patch: Partial<ImSettingsState>) => {
    setSavingSettings(true);
    try {
      const res = await invokePluginAction<{ settings: ImSettingsState }>(
        'official.im',
        'update_im_settings',
        patch
      );
      setImSettings(res.result.settings);
      writeHotCache('im:settings', res.result.settings, currentUserId);
      onToast(l('消息已读回执配置已更新', 'Read receipt settings updated'));
      if (activeChannelId) void loadMessages(activeChannelId, false, { forceFull: true });
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleInspectReadDetail = async (
    messageId: string,
    anchor?: { left: number; right: number; top: number; bottom: number }
  ) => {
    if (readDetailPopover?.messageId === messageId) {
      setReadDetailPopover(null);
      return;
    }
    const popW = 288;
    const estH = 290;
    const margin = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rawX = anchor ? anchor.right - popW : (vw - popW) / 2;
    const x = Math.max(margin, Math.min(rawX, vw - popW - margin));
    const canPlaceAbove = anchor ? anchor.top - estH - 8 >= 56 : false;
    const placement: 'above' | 'below' = canPlaceAbove ? 'above' : 'below';
    const y = anchor
      ? canPlaceAbove
        ? anchor.top - 8
        : Math.min(anchor.bottom + 8, Math.max(56, vh - estH - margin))
      : Math.max(64, (vh - estH) / 2);

    setReadDetailPopover({
      messageId,
      x,
      y,
      placement,
      loading: true,
      data: null,
      tab: 'unread',
    });

    try {
      const res = await invokePluginAction<MessageReadStatusDetail>(
        'official.im',
        'get_message_read_status',
        { messageId }
      );
      setReadDetailPopover((cur) =>
        cur && cur.messageId === messageId
          ? {
              ...cur,
              loading: false,
              data: res.result,
              tab: res.result.unreadBy.length > 0 ? 'unread' : 'read',
            }
          : cur
      );
    } catch (err) {
      setReadDetailPopover((cur) => (cur && cur.messageId === messageId ? null : cur));
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleStartCall = async (callType: 'audio' | 'video', calleeIds: string[]) => {
    if (!activeChannel) return;
    // Start getUserMedia synchronously inside the user click gesture (WKWebView / Safari requirement)
    const preMicPromise = startGestureMicCapture();
    const preCamPromise = callType === 'video' ? startGestureCameraCapture() : undefined;
    setStartingCall(true);
    try {
      const chName = localizeText(activeChannel.name);
      const roomName =
        activeChannel.type === 'direct'
          ? callType === 'audio'
            ? l(`与 ${chName} 的语音通话`, `Voice call with ${chName}`)
            : l(`与 ${chName} 的视频通话`, `Video call with ${chName}`)
          : callType === 'audio'
            ? l(`${chName} · 群语音通话`, `${chName} · Group Voice Call`)
            : l(`${chName} · 群视频通话`, `${chName} · Group Video Call`);
      const isMeetingOnly = activeChannel.type === 'group' && calleeIds.length === 0;
      const actionName = isMeetingOnly ? 'start_meeting' : 'start_call';
      const res = await invokePluginAction<{
        session?: TytalkJoinSession | P2pJoinSession;
        invites?: Array<{ calleeName: string }>;
        busyUserIds?: string[];
      }>(activeRtcPlugin, actionName, {
        channelId: isMeetingOnly ? undefined : activeChannel.id,
        calleeIds,
        callType,
        roomName,
      });
      setCallPickerType(null);
      setCallSelectedIds([]);
      if (res.result.session) {
        if (activeRtcPlugin === 'official.rtc-p2p') {
          onJoinP2pSession?.({
            ...(res.result.session as P2pJoinSession),
            preAcquiredMicPromise: preMicPromise,
            preAcquiredCamPromise: preCamPromise,
          });
        } else {
          onJoinTytalkSession?.({
            ...(res.result.session as TytalkJoinSession),
            preAcquiredMicPromise: preMicPromise,
            preAcquiredCamPromise: preCamPromise,
          });
        }
      } else {
        void preMicPromise.then((r) => stopStreamTracks(r.stream));
        void preCamPromise?.then((r) => stopStreamTracks(r.stream));
      }
      const calledList = (res.result.invites ?? []).map((i) => i.calleeName);
      onToast(ringingLabel(calledList, res.result.busyUserIds?.length));
      void loadMessages(activeChannel.id, true);
    } catch (err) {
      void preMicPromise.then((r) => stopStreamTracks(r.stream));
      void preCamPromise?.then((r) => stopStreamTracks(r.stream));
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setStartingCall(false);
    }
  };

  const handleTriggerChannelCall = (callType: 'audio' | 'video') => {
    if (!activeChannel) return;
    if (activeChannel.type === 'direct') {
      const peerId =
        activeChannel.peerUser?.id ??
        activeChannel.memberIds.find((id) => id !== currentUserId) ??
        '';
      void handleStartCall(callType, peerId ? [peerId] : []);
      return;
    }
    // Group chat: default to 0 pre-selected members (Create Meeting Only) — never auto-select everyone
    void loadCandidates();
    setCallSelectedIds([]);
    setCallPickerType(callType);
  };

  const loadCandidates = async () => {
    try {
      const res = await invokePluginAction<{ users: CandidateUser[] }>(
        'official.im',
        'list_candidates'
      );
      setCandidates(res.result.users);
      writeHotCache('im:candidates', res.result.users, currentUserId);
    } catch {
      // ignore if directory unavailable
    }
  };

  useEffect(() => {
    if (initialChannelId) {
      setActiveChannelId(initialChannelId);
      setMobileView('chat');
    }
  }, [initialChannelId]);

  // Initial load once on mount (NOT on every realtimeTick!)
  useEffect(() => {
    void loadChannels();
    void loadCandidates();
    void loadExternalContacts();
  }, []);

  // Keep-alive tab reactivation & foreground resume: mark unread messages in active channel as read
  useEffect(() => {
    if (!isActive || !activeChannelId) return;
    if ((unreadByChannel[activeChannelId] ?? 0) > 0) {
      markChannelAsRead(activeChannelId);
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && activeChannelIdRef.current) {
        markChannelAsRead(activeChannelIdRef.current);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [isActive, activeChannelId]);

  // Save & restore per-channel drafts + switch channel cleanly with 0ms L1/IDB cache + incremental sync
  useEffect(() => {
    if (!activeChannelId) return;
    const prevId = prevChannelIdRef.current;
    if (prevId && prevId !== activeChannelId) {
      const prevDraft = textRef.current;
      setDraftsByChannel((prev) => {
        const curSaved = prev[prevId] ?? '';
        if (curSaved === prevDraft) return prev;
        const next = { ...prev };
        if (prevDraft.trim()) next[prevId] = prevDraft;
        else delete next[prevId];
        writeHotCache('im:drafts', next, currentUserId);
        return next;
      });
      setText(draftsByChannel[activeChannelId] ?? '');
    }
    prevChannelIdRef.current = activeChannelId;

    setUnreadByChannel((prev) => {
      if (!prev[activeChannelId]) return prev;
      const next = { ...prev };
      delete next[activeChannelId];
      syncUnreadTotal(next);
      return next;
    });
    setReplyTarget(null);
    setReadDetailPopover(null);
    setContextMenu(null);
    setShowMembersPanel(false);
    isNearBottomRef.current = true;
    void loadMessages(activeChannelId, true);
  }, [activeChannelId]);

  // Note: IM resyncs cleanly via `lastRealtimeEvent` (`ws.reconnected`, `rtc.tytalk.ended`, `im.*`)
  // instead of broad `realtimeTick` so unrelated Docs/Tasks/OA events trigger ZERO IM HTTP fetches.
  void realtimeTick;

  // Lossless pub/sub WebSocket event handler (ZERO React batching drops on rapid bursts like
  // `im.card.updated` + `im.message.created` + `rtc.tytalk.ended`, and ZERO HTTP refetch storms!)
  void lastRealtimeEvent;
  const handleRealtimeRef = useRef<(ev: { topic: string; payload: unknown }) => void>(() => {});
  handleRealtimeRef.current = ({ topic, payload }) => {
    const p = payload as Partial<Message> | null;

    if (topic === 'im.card.updated' && (p?.id || p?.card?.cardId)) {
      const targetCh = p.channelId || activeChannelIdRef.current;
      const incomingCardId = p.card?.cardId;
      patchChannelCache(targetCh, (prev) =>
        prev.map((m) =>
          m.id === p.id || (incomingCardId && m.card?.cardId === incomingCardId)
            ? { ...m, card: p.card ?? m.card }
            : m
        )
      );
      if (p.card) {
        patchChannelPreviewInPlace(targetCh, { ...p, type: 'card' });
      }
    } else if (topic === 'im.message.updated' && p?.id) {
      const targetCh = p.channelId || activeChannelIdRef.current;
      patchChannelCache(targetCh, (prev) =>
        prev.map((m) => (m.id === p.id ? { ...m, ...p } : m))
      );
      patchChannelPreviewInPlace(targetCh, p);
    } else if (topic === 'im.messages.read') {
      const ev = payload as {
        channelId?: string;
        messageIds?: string[];
        readerId?: string;
      } | null;
      if (ev?.channelId && ev.readerId && Array.isArray(ev.messageIds)) {
        const readSet = new Set(ev.messageIds);
        const readerId = ev.readerId;
        // Multi-device read sync: if THIS user read the channel on another device, immediately clear unread badges here!
        if (readerId === currentUserId) {
          const chId = ev.channelId;
          setUnreadByChannel((prev) => {
            if (!prev[chId]) return prev;
            const next = { ...prev };
            delete next[chId];
            syncUnreadTotal(next);
            return next;
          });
          setChannels((prev) => {
            const next = prev.map((c) => (c.id === chId ? { ...c, unreadCount: 0 } : c));
            writeHotCache('im:channels', next, currentUserId);
            return next;
          });
        }
        patchChannelCache(ev.channelId, (prev) =>
          prev.map((m) => {
            if (!readSet.has(m.id) || !m.readReceipt || m.senderId === readerId) return m;
            if (m.readReceipt.readByUserIds.includes(readerId)) return m;
            const nextReaders = [...m.readReceipt.readByUserIds, readerId];
            return {
              ...m,
              readReceipt: {
                ...m.readReceipt,
                readByUserIds: nextReaders,
                readCount: nextReaders.length,
                unreadCount: Math.max(0, m.readReceipt.totalRecipients - nextReaders.length),
              },
            };
          })
        );
      }
    } else if (topic === 'im.channel.pref.updated') {
      const ev = payload as { channelId?: string; muted?: boolean; mutedUntil?: string | null } | null;
      if (ev?.channelId && typeof ev.muted === 'boolean') {
        setChannels((prev) => {
          const next = prev.map((c) =>
            c.id === ev.channelId ? { ...c, muted: ev.muted, mutedUntil: ev.mutedUntil ?? null } : c
          );
          writeHotCache('im:channels', next, currentUserId);
          syncUnreadTotal(unreadByChannel, next);
          return next;
        });
      }
    } else if (topic === 'im.settings.updated') {
      const ev = payload as { settings?: ImSettingsState } | null;
      if (ev?.settings) {
        setImSettings(ev.settings);
        writeHotCache('im:settings', ev.settings, currentUserId);
        if (activeChannelIdRef.current) {
          void loadMessages(activeChannelIdRef.current, false, { forceFull: true });
        }
      }
    } else if (topic === 'im.bot.status') {
      const ev = payload as {
        channelId?: string;
        botId?: string;
        botName?: string;
        status?: 'thinking' | 'processing' | 'done' | 'idle' | 'error';
        detail?: string;
      } | null;
      if (ev?.channelId && ev.botId && ev.status) {
        const chId = ev.channelId;
        const bId = ev.botId;
        const st = ev.status;
        setBotActivities((prev) => {
          const curChannel = { ...(prev[chId] ?? {}) };
          if (st === 'idle') {
            delete curChannel[bId];
          } else {
            curChannel[bId] = {
              botId: bId,
              botName: ev.botName || curChannel[bId]?.botName || l('AI 机器人', 'AI Bot'),
              status: st,
              detail: ev.detail,
              updatedAt: Date.now(),
            };
          }
          const next = { ...prev };
          if (Object.keys(curChannel).length > 0) {
            next[chId] = curChannel;
          } else {
            delete next[chId];
          }
          return next;
        });
        if (
          chId === activeChannelIdRef.current &&
          (st === 'thinking' || st === 'processing') &&
          isNearBottomRef.current
        ) {
          window.requestAnimationFrame(() => scrollToBottom(true));
        }
      }
    } else if (topic === 'im.message.created' && p?.id && p?.channelId) {
      if (p.senderId) {
        const chId = p.channelId;
        const senderId = p.senderId;
        setBotActivities((prev) => {
          const curCh = prev[chId];
          if (!curCh || !curCh[senderId]) return prev;
          return {
            ...prev,
            [chId]: {
              ...curCh,
              [senderId]: {
                ...curCh[senderId]!,
                status: 'done',
                detail: l('已回复', 'Replied'),
                updatedAt: Date.now(),
              },
            },
          };
        });
      }
      const isViewingChannel =
        p.channelId === activeChannelIdRef.current &&
        isActiveRef.current &&
        document.visibilityState === 'visible';
      const incomingCid = (p as Message).clientMsgId;
      if (incomingCid && pendingMessagesRef.current.has(incomingCid)) {
        pendingMessagesRef.current.delete(incomingCid);
        removeOutboxEntry(outboxScopeRef.current, incomingCid);
      }
      patchChannelCache(p.channelId, (prev) => {
        const cleaned = incomingCid
          ? prev.filter((m) => m.id !== incomingCid && m.clientMsgId !== incomingCid)
          : prev;
        if (cleaned.some((m) => m.id === p.id)) {
          return cleaned.map((m) => (m.id === p.id ? { ...m, ...(p as Message) } : m));
        }
        return [...cleaned, p as Message];
      });
      if (p.channelId === activeChannelIdRef.current) {
        if (isNearBottomRef.current || p.senderId === currentUserId) {
          window.requestAnimationFrame(() => scrollToBottom(true));
        } else {
          setNewMsgBelow((n) => n + 1);
        }
        if (p.senderId !== currentUserId && isViewingChannel) {
          markChannelAsRead(p.channelId, p.seq);
        }
      }
      patchChannelPreviewInPlace(p.channelId, p, {
        incrementUnread: p.senderId !== currentUserId && !isViewingChannel,
        clearUnread: isViewingChannel,
      });
    } else if (topic === 'ws.reconnected') {
      if (activeChannelIdRef.current) void loadMessages(activeChannelIdRef.current, false);
      void loadChannels();
      void loadExternalContacts();
    } else if (topic === 'contacts.updated' || topic === 'contacts.request.received') {
      void loadExternalContacts();
      void loadChannels();
      if (topic === 'contacts.request.received') {
        const req = payload as { peerDisplayName?: string; peerHandle?: string } | null;
        onToast(
          l(
            `收到新的外部好友申请：${req?.peerDisplayName || req?.peerHandle || ''}`,
            `New external contact request from ${req?.peerDisplayName || req?.peerHandle || ''}`
          )
        );
      }
    } else if (topic === 'rtc.tytalk.ended') {
      const ev = payload as {
        channelId?: string | null;
        cardId?: string | null;
        updatedCard?: InteractiveCard;
      } | null;
      if (ev?.cardId && ev.updatedCard) {
        const channelsToPatch = new Set<string>();
        if (ev.channelId) channelsToPatch.add(ev.channelId);
        if (activeChannelIdRef.current) channelsToPatch.add(activeChannelIdRef.current);
        for (const chId of channelsToPatch) {
          patchChannelCache(chId, (prev) =>
            prev.map((m) =>
              m.card?.cardId === ev.cardId ? { ...m, card: ev.updatedCard } : m
            )
          );
        }
      }
      if (activeChannelIdRef.current) void loadMessages(activeChannelIdRef.current, false);
    }
  };

  useEffect(() => {
    return subscribeRealtimeEvent((ev) => handleRealtimeRef.current(ev));
  }, []);

  const uploadSingleFile = async (file: File): Promise<ChatAttachment> => {
    const buf = await file.arrayBuffer();
    const dataBase64 = arrayBufferToBase64(buf);
    const mimeType = file.type || 'application/octet-stream';
    const uploaded = await apiRequest<{
      file: { id: string; filename: string; mimeType: string; sizeBytes: number; signedPath: string };
    }>('/api/storage/upload', {
      method: 'POST',
      body: { filename: file.name, mimeType, dataBase64 },
    });
    return {
      id: uploaded.file.id,
      filename: uploaded.file.filename,
      mimeType: uploaded.file.mimeType,
      sizeBytes: uploaded.file.sizeBytes,
      url: `/api/storage/files/${uploaded.file.id}`,
      kind: inferClientAttachmentKind(uploaded.file.mimeType, uploaded.file.filename),
    };
  };

  const handleFilesSelected = async (files: FileList | File[], sendImmediately = false) => {
    const arr = Array.from(files).slice(0, 9);
    if (arr.length === 0) return;
    setUploading(true);
    try {
      const uploaded: ChatAttachment[] = [];
      for (const f of arr) {
        uploaded.push(await uploadSingleFile(f));
      }
      if (sendImmediately) {
        const res = await invokePluginAction<{ message?: Message }>('official.im', 'send_message', {
          channelId: activeChannelId,
          text: '',
          attachments: uploaded,
          replyToId: replyTarget?.id,
        });
        setReplyTarget(null);
        if (res.result.message) {
          const sent = res.result.message;
          patchChannelCache(activeChannelId, (prev) =>
            prev.some((m) => m.id === sent.id) ? prev : [...prev, sent]
          );
          patchChannelPreviewInPlace(activeChannelId, sent, { clearUnread: true });
          window.requestAnimationFrame(() => scrollToBottom(true));
        } else {
          await loadMessages(activeChannelId, true);
        }
      } else {
        setPendingAttachments((prev) => [...prev, ...uploaded].slice(0, 9));
        textareaRef.current?.focus();
      }
      onToast(
        l(
          `已上传 ${uploaded.length} 个文件（加密存储）`,
          `Uploaded ${uploaded.length} file(s) securely`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleToggleVoiceRecord = async () => {
    if (recordingVoice) {
      mediaRecorderRef.current?.stop();
      setRecordingVoice(false);
      if (voiceTimerRef.current) {
        window.clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onToast(l('当前浏览器不支持语音录制', 'Voice recording is not supported in this browser'), 'error');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      voiceChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) voiceChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(voiceChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 200) return;
        const ext = (recorder.mimeType || '').includes('mp4') ? 'm4a' : 'webm';
        const voicePrefix = l('语音消息', 'voice-note');
        const file = new File(
          [blob],
          `${voicePrefix}-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.${ext}`,
          {
            type: blob.type || 'audio/webm',
          }
        );
        void handleFilesSelected([file], true);
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingSec(0);
      setRecordingVoice(true);
      voiceTimerRef.current = window.setInterval(() => setRecordingSec((s) => s + 1), 1000);
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : l('无法访问麦克风', 'Microphone access denied'),
        'error'
      );
    }
  };

  const dispatchOutboxEntry = async (entry: OutboxEntry): Promise<boolean> => {
    const scope = outboxScopeRef.current;
    const sendingEntry: OutboxEntry = {
      ...entry,
      status: 'sending',
      attempts: entry.attempts + 1,
      lastAttemptAt: new Date().toISOString(),
    };
    updateOutboxEntry(scope, entry.clientMsgId, sendingEntry);
    const uiSending = outboxEntryToUiMessage(sendingEntry);
    pendingMessagesRef.current.set(entry.clientMsgId, uiSending);
    if (activeChannelIdRef.current === entry.channelId) {
      setMessages((prev) =>
        prev.some((m) => m.id === entry.clientMsgId)
          ? prev.map((m) => (m.id === entry.clientMsgId ? uiSending : m))
          : [...prev, uiSending]
      );
    }

    try {
      const res = await invokePluginAction<{ message?: Message }>('official.im', 'send_message', {
        channelId: entry.channelId,
        text: entry.text,
        attachments: entry.attachments && entry.attachments.length > 0 ? entry.attachments : undefined,
        replyToId: entry.replyToId,
        mentions: entry.mentions && entry.mentions.length > 0 ? entry.mentions : undefined,
        clientMsgId: entry.clientMsgId,
      });
      pendingMessagesRef.current.delete(entry.clientMsgId);
      removeOutboxEntry(scope, entry.clientMsgId);
      const confirmed = res.result.message;
      if (confirmed) {
        patchChannelCache(entry.channelId, (prev) => {
          const withoutOptimistic = prev.filter(
            (m) => m.id !== entry.clientMsgId && m.clientMsgId !== entry.clientMsgId
          );
          if (withoutOptimistic.some((m) => m.id === confirmed.id)) {
            return withoutOptimistic.map((m) => (m.id === confirmed.id ? confirmed : m));
          }
          return [...withoutOptimistic, confirmed];
        });
        patchChannelPreviewInPlace(entry.channelId, confirmed, { clearUnread: true });
      } else {
        await loadMessages(entry.channelId, true);
      }
      return true;
    } catch (err) {
      const classified = classifySendFailure(err);
      const failedEntry: OutboxEntry = {
        ...sendingEntry,
        status: classified.nextStatus,
        retryable: classified.retryable,
        failureReason: classified.reason,
        errorMessage: l(classified.messageZh, classified.messageEn),
      };
      updateOutboxEntry(scope, entry.clientMsgId, failedEntry);
      const uiFailed = outboxEntryToUiMessage(failedEntry);
      pendingMessagesRef.current.set(entry.clientMsgId, uiFailed);
      if (activeChannelIdRef.current === entry.channelId) {
        setMessages((prev) =>
          prev.map((m) => (m.id === entry.clientMsgId ? uiFailed : m))
        );
      }
      onToast(l(classified.messageZh, classified.messageEn), 'error');
      return false;
    }
  };

  const flushQueuedOutbox = async () => {
    if (outboxFlushingRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const queued = loadOutbox(outboxScopeRef.current).filter(
      (e) => e.status === 'queued_offline' && e.retryable
    );
    if (queued.length === 0) return;
    outboxFlushingRef.current = true;
    try {
      for (const item of queued) {
        const ok = await dispatchOutboxEntry(item);
        if (!ok && typeof navigator !== 'undefined' && navigator.onLine === false) break;
      }
    } finally {
      outboxFlushingRef.current = false;
    }
  };

  // Automatically flush queued offline messages whenever network or realtime connection recovers
  useEffect(() => {
    const onOnline = () => {
      void flushQueuedOutbox();
    };
    window.addEventListener('online', onOnline);
    const unsubRt = subscribeRealtimeStatus((snap) => {
      if (snap.state === 'connected' || snap.state === 'degraded_http') {
        void flushQueuedOutbox();
      }
    });
    // Also flush any persisted queued_offline messages right after initial mount when online
    const bootTimer = window.setTimeout(() => {
      void flushQueuedOutbox();
    }, 800);
    return () => {
      window.removeEventListener('online', onOnline);
      unsubRt();
      window.clearTimeout(bootTimer);
    };
  }, [currentUserId, bootstrap.principal?.workspaceId]);

  const handleRetryOutboxMessage = async (msg: Message) => {
    const cid = msg.clientMsgId || msg.id;
    const entry = loadOutbox(outboxScopeRef.current).find((e) => e.clientMsgId === cid);
    if (!entry) return;
    await dispatchOutboxEntry(entry);
  };

  const handleDiscardOutboxMessage = (msg: Message) => {
    const cid = msg.clientMsgId || msg.id;
    pendingMessagesRef.current.delete(cid);
    removeOutboxEntry(outboxScopeRef.current, cid);
    setMessages((prev) => prev.filter((m) => m.id !== cid && m.clientMsgId !== cid));
  };

  const handleToggleChannelMute = async (ch: Channel) => {
    const nextMuted = !ch.muted;
    try {
      await invokePluginAction('official.im', 'set_channel_mute', {
        channelId: ch.id,
        muted: nextMuted,
      });
      setChannels((prev) => {
        const updated = prev.map((c) => (c.id === ch.id ? { ...c, muted: nextMuted } : c));
        writeHotCache('im:channels', updated, currentUserId);
        syncUnreadTotal(unreadByChannel, updated);
        return updated;
      });
      onToast(
        nextMuted
          ? l('已开启会话免打扰（多端同步）', 'Channel muted across your devices')
          : l('已恢复会话消息提醒', 'Channel notifications restored')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleToggleChannelPin = async (ch: Channel) => {
    const nextPinned = !ch.pinned;
    try {
      await invokePluginAction('official.im', 'set_channel_pin', {
        channelId: ch.id,
        pinned: nextPinned,
      });
      setChannels((prev) => {
        const updated = prev
          .map((c) => (c.id === ch.id ? { ...c, pinned: nextPinned } : c))
          .sort((a, b) => {
            if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
            const ta = a.lastMessage?.createdAt ? new Date(a.lastMessage.createdAt).getTime() : 0;
            const tb = b.lastMessage?.createdAt ? new Date(b.lastMessage.createdAt).getTime() : 0;
            return tb - ta;
          });
        writeHotCache('im:channels', updated, currentUserId);
        return updated;
      });
      onToast(nextPinned ? l('已置顶该会话', 'Conversation pinned') : l('已取消会话置顶', 'Conversation unpinned'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handlePinMessage = async (messageId: string | null) => {
    const chId = activeChannelIdRef.current;
    if (!chId) return;
    try {
      await invokePluginAction('official.im', 'pin_message', { channelId: chId, messageId });
      if (!messageId) {
        setPinnedMessage(null);
        onToast(l('已取消置顶公告', 'Pinned message cleared'));
      } else {
        const found = messages.find((m) => m.id === messageId) ?? null;
        if (found) setPinnedMessage(found);
        onToast(l('已置顶该消息为群公告', 'Message pinned to top of chat'));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRenameGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChannel || !groupNameDraft.trim()) return;
    try {
      await invokePluginAction('official.im', 'rename_channel', {
        channelId: activeChannel.id,
        name: groupNameDraft.trim(),
      });
      setChannels((prev) =>
        prev.map((c) => (c.id === activeChannel.id ? { ...c, name: groupNameDraft.trim() } : c))
      );
      setEditingGroupName(false);
      onToast(l('群聊名称已更新', 'Group renamed'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (sendingRef.current || uploading) return;

    const rawText = textareaRef.current?.value ?? text;
    const trimmed = rawText.trim();
    const attachmentsSnapshot = [...pendingAttachments];
    const replySnapshot = replyTarget;
    if (!trimmed && attachmentsSnapshot.length === 0) return;

    const targetChannelId = activeChannelId;
    if (!targetChannelId) return;

    // Synchronous lock + instant 0ms composer clear so repeated Enter / key-repeat / network lag
    // can NEVER dispatch the same message twice!
    sendingRef.current = true;
    setSending(true);
    setText('');
    setPendingAttachments([]);
    setReplyTarget(null);
    setShowEmojiPicker(false);
    setMentionQuery(null);
    setDraftsByChannel((prev) => {
      if (!prev[targetChannelId]) return prev;
      const next = { ...prev };
      delete next[targetChannelId];
      writeHotCache('im:drafts', next, currentUserId);
      return next;
    });

    const mentions = Array.from(trimmed.matchAll(/@([\w\u4e00-\u9fa5.-]+)/g)).map((m) => m[1]!);
    const clientMsgId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `cmsg_${crypto.randomUUID().slice(0, 12)}`
        : `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const entry: OutboxEntry = {
      clientMsgId,
      channelId: targetChannelId,
      text: trimmed,
      attachments: attachmentsSnapshot.length > 0 ? attachmentsSnapshot : undefined,
      replyToId: replySnapshot?.id,
      replyTo: replySnapshot
        ? {
            id: replySnapshot.id,
            senderName: replySnapshot.senderName,
            preview: (
              replySnapshot.text ||
              replySnapshot.attachments?.[0]?.filename ||
              replySnapshot.card?.header.title ||
              '...'
            ).slice(0, 80),
            recalled: replySnapshot.recalled,
          }
        : undefined,
      mentions: mentions.length > 0 ? mentions : undefined,
      createdAt: new Date().toISOString(),
      status: typeof navigator !== 'undefined' && navigator.onLine === false ? 'queued_offline' : 'sending',
      retryable: true,
      attempts: 0,
    };

    enqueueOutboxEntry(outboxScopeRef.current, entry);
    const uiMsg = outboxEntryToUiMessage(entry);
    pendingMessagesRef.current.set(clientMsgId, uiMsg);
    setMessages((prev) => [...prev, uiMsg]);
    window.requestAnimationFrame(() => scrollToBottom(true));

    try {
      if (entry.status === 'queued_offline') {
        onToast(l('当前网络已断开，消息已暂存并在联网后自动重发', 'Offline — message queued for auto-send'));
      } else {
        await dispatchOutboxEntry(entry);
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const handleToggleReaction = async (messageId: string, emoji: string) => {
    try {
      const res = await invokePluginAction<{ message: Message }>('official.im', 'toggle_reaction', {
        messageId,
        emoji,
      });
      patchChannelCache(activeChannelIdRef.current, (prev) =>
        prev.map((m) => (m.id === messageId ? res.result.message : m))
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRecallMessage = async (messageId: string) => {
    try {
      const res = await invokePluginAction<{ message: Message }>('official.im', 'recall_message', {
        messageId,
      });
      patchChannelCache(activeChannelIdRef.current, (prev) =>
        prev.map((m) => (m.id === messageId ? res.result.message : m))
      );
      patchChannelPreviewInPlace(activeChannelIdRef.current, res.result.message);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim()) return;
    try {
      const res = await invokePluginAction<{ channel: Channel }>('official.im', 'create_group', {
        name: groupName.trim(),
        memberIds: selectedNewMembers,
      });
      setGroupName('');
      setSelectedNewMembers([]);
      setShowNewGroup(false);
      setSidebarTab('all');
      await loadChannels();
      setActiveChannelId(res.result.channel.id);
      setMobileView('chat');
      onToast(
        l(`群聊「${res.result.channel.name}」已创建`, `Group "${res.result.channel.name}" created`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const loadExternalContacts = async () => {
    const requestId = ++contactLoadId.current;
    try {
      const res = await invokePluginAction<ContactLists & { myCard: MyContactCard }>(
        'official.auth-org', 'list_contacts', {}
      );
      if (requestId !== contactLoadId.current) return;
      const next = normalizeContacts(res.result);
      setMyContactCard(res.result.myCard ?? null);
      setAddressBook(next);
      setContactStatus('ready');
      setSelectedExtHandles((handles) => handles.filter((handle) => next.accepted.some((c) => c.peerHandle === handle)));
    } catch {
      if (requestId === contactLoadId.current) setContactStatus('error');
    }
  };

  const handleContactChange = async (op: ContactOperation, id: string, remark: string) => {
    const { action, input } = contactMutation(op, id, remark);
    try {
      await invokePluginAction('official.auth-org', action, input);
      await loadExternalContacts();
      const messages = {
        remark: l('备注已更新', 'Remark updated'),
        remove: l('已删除好友', 'Contact removed'),
        block: l('已加入黑名单', 'Contact blocked'),
        unblock: l('已解除拉黑', 'Contact unblocked'),
      };
      onToast(messages[op]);
      return true;
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
      return false;
    }
  };

  const handleRequestExternalContact = async (e: React.FormEvent) => {
    e.preventDefault();
    const handle = addContactHandle.trim();
    if (!handle || addingContact) return;
    setAddingContact(true);
    try {
      const res = await invokePluginAction<{
        contact: ExternalContactItem;
        alreadyConnected?: boolean;
        autoAccepted?: boolean;
      }>('official.auth-org', 'request_contact', {
        handle,
        note: addContactNote.trim() || undefined,
      });
      setAddContactHandle('');
      setAddContactNote('');
      await loadExternalContacts();
      if (res.result.alreadyConnected || res.result.autoAccepted) {
        onToast(
          l(
            `已与 ${res.result.contact.peerDisplayName} 建立跨组织外部好友关系`,
            `Connected with external contact ${res.result.contact.peerDisplayName}`
          )
        );
      } else {
        onToast(
          l(
            `已向 ${res.result.contact.peerHandle} 发送外部好友申请`,
            `Contact request sent to ${res.result.contact.peerHandle}`
          )
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setAddingContact(false);
    }
  };

  const handleRespondExternalContact = async (
    contactId: string,
    decision: 'accept' | 'decline'
  ) => {
    try {
      await invokePluginAction('official.auth-org', 'respond_contact', { contactId, decision });
      await loadExternalContacts();
      onToast(
        decision === 'accept'
          ? l('已同意外部好友申请，可发起跨组织单聊或协作群', 'Contact request accepted')
          : l('已拒绝该外部好友申请', 'Contact request declined')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleStartExternalDirect = async (peerHandle: string) => {
    try {
      const res = await invokePluginAction<{ channel: Channel }>(
        'official.im',
        'create_external_direct',
        { peerHandle }
      );
      setSidebarTab('all');
      await loadChannels();
      setActiveChannelId(res.result.channel.id);
      setMobileView('chat');
      textareaRef.current?.focus();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCreateExternalGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extGroupName.trim() || selectedExtHandles.length === 0 || creatingExtGroup) return;
    setCreatingExtGroup(true);
    try {
      const res = await invokePluginAction<{ channel: Channel }>(
        'official.im',
        'create_external_group',
        {
          name: extGroupName.trim(),
          memberIds: selectedExtColleagues,
          peerHandles: selectedExtHandles,
        }
      );
      setExtGroupName('');
      setSelectedExtHandles([]);
      setSelectedExtColleagues([]);
      setShowNewExtGroup(false);
      setSidebarTab('external');
      await loadChannels();
      setActiveChannelId(res.result.channel.id);
      setMobileView('chat');
      onToast(
        l(
          `外部协作群「${res.result.channel.name}」已创建`,
          `External group "${res.result.channel.name}" created`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCreatingExtGroup(false);
    }
  };

  const handleStartDirect = async (targetUserId: string) => {
    if (!targetUserId || targetUserId === currentUserId) return;
    try {
      const res = await invokePluginAction<{ channel: Channel }>('official.im', 'create_direct', {
        targetUserId,
      });
      setSidebarTab('all');
      await loadChannels();
      setActiveChannelId(res.result.channel.id);
      setMobileView('chat');
      textareaRef.current?.focus();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleAddMemberToActiveGroup = async (userId: string) => {
    try {
      await invokePluginAction('official.im', 'add_members', {
        channelId: activeChannelId,
        memberIds: [userId],
      });
      await loadChannels();
      await loadMessages(activeChannelId);
      onToast(l('已邀请成员加入群聊', 'Member invited to group'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRemoveMemberFromActiveGroup = async (memberId: string) => {
    try {
      await invokePluginAction('official.im', 'remove_member', {
        channelId: activeChannelId,
        memberId,
      });
      await loadChannels();
      await loadMessages(activeChannelId);
      onToast(l('群成员已更新', 'Group members updated'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSlotClick = async (slot: SlotContribution) => {
    if (slot.pluginId === 'official.oa-approval' && slot.action === 'quick_approval_dialog') {
      setShowQuickApproval(true);
      setShowQuickTask(false);
      return;
    }
    if (slot.pluginId === 'official.tasks' && slot.action === 'quick_task_dialog') {
      setShowQuickTask(true);
      setShowQuickApproval(false);
      void loadCandidates();
      return;
    }
    try {
      const slotLabel = localizeSlotLabel(slot.id, slot.label);
      const chName = activeChannel?.name ? localizeText(activeChannel.name) : l('群聊', 'Group');
      const res = await invokePluginAction<{
        session?: TytalkJoinSession | P2pJoinSession;
      }>(slot.pluginId, slot.action, {
        channelId: activeChannelId,
        title:
          activeChannel?.type === 'direct'
            ? l(`与 ${chName} 的音视频通话`, `Call with ${chName}`)
            : l(`来自「${chName}」的 ${slotLabel}`, `${slotLabel} from "${chName}"`),
        details: l('通过 IM 扩展插槽快捷创建', 'Created via IM composer slot'),
      });
      if (slot.pluginId === 'official.rtc-p2p' && res.result.session) {
        onJoinP2pSession?.(res.result.session as P2pJoinSession);
      } else if (slot.pluginId === 'official.rtc-tytalk' && res.result.session) {
        onJoinTytalkSession?.(res.result.session as TytalkJoinSession);
      }
      await loadMessages(activeChannelId, true);
      onToast(l(`插槽动作「${slotLabel}」执行成功`, `Action "${slotLabel}" succeeded`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCreateChatApproval = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await invokePluginAction('official.oa-approval', 'create_approval', {
        type: 'expense',
        title: approvalTitle || l('服务器与办公费用报销', 'Server & Office Expense Reimbursement'),
        amount: Number(approvalAmount || 0),
        reason: approvalReason || l('研发与团队日常支出', 'Engineering & daily team expenses'),
        channelId: activeChannelId,
      });
      setShowQuickApproval(false);
      setApprovalTitle('');
      setApprovalReason('');
      await loadMessages(activeChannelId, true);
      onToast(l('审批卡片已发送到当前会话', 'Approval card sent to this chat'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCreateChatTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    try {
      await invokePluginAction('official.tasks', 'create_task', {
        title: taskTitle.trim(),
        priority: taskPriority,
        assigneeId: taskAssigneeId || undefined,
        description: taskDesc.trim(),
        channelId: activeChannelId,
      });
      setShowQuickTask(false);
      setTaskTitle('');
      setTaskDesc('');
      setTaskAssigneeId('');
      await loadMessages(activeChannelId, true);
      onToast(
        l(
          '协同待办已创建，并向当前会话发送了可交互任务卡片',
          'Task created and interactive card sent to this chat'
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleTextChange = (val: string) => {
    setText(val);
    const match = /(?:^|\s)@([\w\u4e00-\u9fa5.-]*)$/.exec(val);
    if (match && activeChannel?.type === 'group') {
      setMentionQuery(match[1] ?? '');
      setMentionActiveIdx(0);
    } else {
      setMentionQuery(null);
      setMentionActiveIdx(0);
    }
  };

  const insertMention = (name: string) => {
    setText((prev) => prev.replace(/(?:^|\s)@[\w\u4e00-\u9fa5.-]*$/, (m) => `${m.startsWith(' ') ? ' ' : ''}@${name} `));
    setMentionQuery(null);
    setMentionActiveIdx(0);
    textareaRef.current?.focus();
  };

  /**
   * Quick @mention: clicking a colleague's name in group chat inserts `@DisplayName `
   * right at the composer caret (avoiding duplicate consecutive @Name) and focuses the input.
   */
  const appendQuickMention = (displayName: string) => {
    const cleanName = displayName.trim();
    if (!cleanName) return;
    const token = `@${cleanName} `;
    const el = textareaRef.current;
    setMentionQuery(null);
    setMentionActiveIdx(0);

    setText((prev) => {
      if (el && document.activeElement === el) {
        const start = el.selectionStart ?? prev.length;
        const end = el.selectionEnd ?? prev.length;
        const before = prev.slice(0, start);
        const after = prev.slice(end);
        if (before.endsWith(token)) return prev;
        const prefix = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
        const inserted = `${prefix}${token}`;
        const nextCursor = before.length + inserted.length;
        window.requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        });
        return `${before}${inserted}${after}`;
      }
      if (prev.endsWith(token)) return prev;
      const prefix = prev.length > 0 && !/\s$/.test(prev) ? ' ' : '';
      const next = `${prev}${prefix}${token}`;
      window.requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          const len = next.length;
          textareaRef.current.setSelectionRange(len, len);
        }
      });
      return next;
    });
  };

  const openUserProfilePopover = (
    userId: string,
    fallbackName: string,
    anchor: ProfileCardAnchor,
    meta?: { isBot?: boolean; botProvider?: string }
  ) => {
    const found = candidates.find((c) => c.id === userId);
    const peerFallback = activeChannel?.peerUser?.id === userId ? activeChannel.peerUser : undefined;
    const src = found ?? peerFallback;
    setProfilePopover({
      anchor,
      user: {
        id: userId,
        username: src?.username,
        displayName: src?.displayName || fallbackName,
        email: src?.email,
        phone: src?.phone,
        jobTitle: src?.jobTitle,
        employeeNo: src?.employeeNo,
        departmentName: src?.departmentName ? localizeText(src.departmentName) : undefined,
        roles: src?.roles?.map((r) => localizeText(r)),
        isBot: src?.isBot ?? meta?.isBot,
        botProvider: src?.botProvider ?? meta?.botProvider,
        online: src?.online,
        description: src?.description,
      },
    });
  };

  const handleCallUserFromProfile = async (targetUserId: string, callType: 'audio' | 'video') => {
    const preMicPromise = startGestureMicCapture();
    const preCamPromise = callType === 'video' ? startGestureCameraCapture() : undefined;
    try {
      const dmRes = await invokePluginAction<{ channel: Channel }>('official.im', 'create_direct', {
        targetUserId,
      });
      const dmChannel = dmRes.result.channel;
      const targetUser = candidates.find((c) => c.id === targetUserId);
      const targetName = localizeText(targetUser?.displayName || dmChannel.name);
      const roomName =
        callType === 'audio'
          ? l(`与 ${targetName} 的语音通话`, `Voice call with ${targetName}`)
          : l(`与 ${targetName} 的视频通话`, `Video call with ${targetName}`);
      const callRes = await invokePluginAction<{
        session?: TytalkJoinSession | P2pJoinSession;
        invites?: Array<{ calleeName: string }>;
        busyUserIds?: string[];
      }>(activeRtcPlugin, 'start_call', {
        channelId: dmChannel.id,
        calleeIds: [targetUserId],
        callType,
        roomName,
      });
      if (callRes.result.session) {
        if (activeRtcPlugin === 'official.rtc-p2p') {
          onJoinP2pSession?.({
            ...(callRes.result.session as P2pJoinSession),
            preAcquiredMicPromise: preMicPromise,
            preAcquiredCamPromise: preCamPromise,
          });
        } else {
          onJoinTytalkSession?.({
            ...(callRes.result.session as TytalkJoinSession),
            preAcquiredMicPromise: preMicPromise,
            preAcquiredCamPromise: preCamPromise,
          });
        }
      } else {
        void preMicPromise.then((r) => stopStreamTracks(r.stream));
        void preCamPromise?.then((r) => stopStreamTracks(r.stream));
      }
      onToast(callRes.result.busyUserIds?.length ? busyCallLabel() : l(`正在呼叫 ${targetName}...`, `Calling ${targetName}...`));
    } catch (err) {
      void preMicPromise.then((r) => stopStreamTracks(r.stream));
      void preCamPromise?.then((r) => stopStreamTracks(r.stream));
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) {
          const shotPrefix = l('截图', 'screenshot');
          const named =
            f.name && f.name !== 'image.png'
              ? f
              : new File(
                  [f],
                  `${shotPrefix}-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`,
                  {
                    type: f.type || 'image/png',
                  }
                );
          files.push(named);
        }
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void handleFilesSelected(files, false);
    }
  };

  const activeChannel = channels.find((c) => c.id === activeChannelId);
  const messageRowActionsRef = useRef<ImMessageRowActions>(null as unknown as ImMessageRowActions);
  messageRowActionsRef.current = {
    l,
    onStartDirect: (userId) => void handleStartDirect(userId),
    onInspectProfile: (userId, displayName, anchor, meta) =>
      openUserProfilePopover(userId, displayName, anchor, meta),
    onMentionSender: (displayName) => appendQuickMention(displayName),
    onToggleReaction: (messageId, emoji) => void handleToggleReaction(messageId, emoji),
    onReply: (msg) => {
      setReplyTarget(msg);
      textareaRef.current?.focus();
    },
    onCopyText: (txt) => {
      void navigator.clipboard?.writeText(txt);
      onToast(l('已复制消息文本', 'Copied to clipboard'));
    },
    onRecall: (messageId) => void handleRecallMessage(messageId),
    onOpenContextMenu: (e, msg, cleanText, canRecall, isSelf, quotedMessageId) =>
      openMessageContextMenu(e, msg, cleanText, canRecall, isSelf, quotedMessageId),
    onCardActionDone: (result) => {
      const resObj = result as {
        session?: (TytalkJoinSession & { providerPluginId?: string }) | P2pJoinSession;
        openRoute?: string;
      } | undefined;
      if (resObj?.session && (resObj.session as P2pJoinSession).providerPluginId === 'official.rtc-p2p') {
        onJoinP2pSession?.(resObj.session as P2pJoinSession);
      } else if (resObj?.session && (resObj.session as TytalkJoinSession).provider === 'tytalk') {
        onJoinTytalkSession?.(resObj.session as TytalkJoinSession);
      }
      if (resObj?.openRoute) {
        onNavigate?.(resObj.openRoute);
      }
      void loadMessages(activeChannelIdRef.current, false);
    },
    onToastError: (m) => {
      onToast(m, 'error');
      // Self-heal stale interactive cards (e.g. clicking Join on an already-ended call/meeting)
      if (
        activeChannelIdRef.current &&
        /已结束|ended|expired|失效/i.test(m)
      ) {
        void loadMessages(activeChannelIdRef.current, false, { forceFull: true });
      }
    },
    onScrollToMessage: (messageId) => scrollToMessage(messageId),
    onPreviewImage: (att) => setPreviewImage(att),
    onPreviewPdf: (att) => setPreviewPdf(att),
    onInspectReadDetail: (messageId, anchor) => void handleInspectReadDetail(messageId, anchor),
    onRetryMessage: (msg) => void handleRetryOutboxMessage(msg),
    onDiscardMessage: (msg) => handleDiscardOutboxMessage(msg),
  };
  const colleagues = useMemo(
    () => candidates.filter((u) => u.id !== currentUserId),
    [candidates, currentUserId]
  );

  const visibleIncoming = filterContacts(pendingIncomingContacts, sidebarQuery);
  const visibleExternal = filterContacts(externalContacts, sidebarQuery);
  const filteredChannels = useMemo(() => {
    const q = sidebarQuery.trim().toLowerCase();
    return channels.filter((ch) => {
      if (sidebarTab === 'direct' && ch.type !== 'direct') return false;
      if (sidebarTab === 'group' && ch.type !== 'group') return false;
      if (sidebarTab === 'external' && !ch.isExternal) return false;
      if (unreadOnlyFilter && (unreadByChannel[ch.id] ?? ch.unreadCount ?? 0) === 0 && !(ch.unreadMentionCount ?? 0)) {
        return false;
      }
      if (!q) return true;
      return (
        ch.name.toLowerCase().includes(q) ||
        localizeText(ch.name).toLowerCase().includes(q) ||
        (ch.peerUser?.username.toLowerCase().includes(q) ?? false) ||
        (ch.peerUser?.peerHandle?.toLowerCase().includes(q) ?? false) ||
        (ch.lastMessage?.preview.toLowerCase().includes(q) ?? false) ||
        (ch.lastMessage?.preview
          ? localizeText(ch.lastMessage.preview).toLowerCase().includes(q)
          : false)
      );
    });
  }, [channels, sidebarTab, sidebarQuery, localizeText]);

  const filteredColleagues = useMemo(() => {
    const q = sidebarQuery.trim().toLowerCase();
    if (!q) return colleagues;
    return colleagues.filter(
      (u) => u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)
    );
  }, [colleagues, sidebarQuery]);

  const dmCount = channels.filter((c) => c.type === 'direct').length;
  const groupCount = channels.filter((c) => c.type === 'group').length;
  const externalCount = channels.filter((c) => c.isExternal).length;

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const groupSet =
      activeChannel && activeChannel.type === 'group' && !activeChannel.memberIds.includes('*')
        ? new Set(activeChannel.memberIds)
        : null;
    const eligible = groupSet ? colleagues.filter((u) => groupSet.has(u.id)) : colleagues;
    const list: Array<{ id: string; label: string; sub?: string }> = [
      { id: 'all', label: l('所有人', 'All'), sub: l('通知本群全部成员', 'Notify everyone in this group') },
      ...eligible.map((u) => ({
        id: u.id,
        label: localizeText(u.displayName),
        sub: u.departmentName
          ? `${localizeText(u.departmentName)} · @${u.username}`
          : `@${u.username}`,
      })),
    ];
    return q ? list.filter((x) => x.label.toLowerCase().includes(q) || (x.sub?.toLowerCase().includes(q) ?? false)) : list;
  }, [mentionQuery, colleagues, activeChannel, l, localizeText]);

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left Conversation & Contacts Sidebar (Responsive Master-Detail on mobile) */}
      <div
        className={`${
          mobileView === 'list' ? 'flex w-full' : 'hidden'
        } md:flex md:w-60 lg:w-72 border-r border-slate-800 bg-slate-900/50 flex-col shrink-0 min-w-0`}
      >
        {/* Top Search & New Group */}
        <div className="p-3 border-b border-slate-800 space-y-2.5">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={sidebarQuery}
                onChange={(e) => setSidebarQuery(e.target.value)}
                placeholder={sidebarTab === 'external' ? l('搜索名称、站点、备注或会话', 'Name, site, remark or chat') : l('搜索会话 / 同事...', 'Search chats or people...')}
                className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-indigo-500"
              />
            </div>
            <button
              onClick={() => {
                setShowNewGroup((v) => !v);
                void loadCandidates();
              }}
              title={l('创建新群聊', 'New group chat')}
              className="p-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/30 text-indigo-300 cursor-pointer shrink-0"
            >
              <MessageSquarePlus className="w-4 h-4" />
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setShowImSettings((v) => !v)}
                title={l('管理员消息已读策略设置', 'Admin Read-Receipt Settings')}
                className={`p-1.5 rounded-lg border cursor-pointer shrink-0 ${
                  showImSettings
                    ? 'bg-indigo-600 border-indigo-500 text-white'
                    : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <Settings2 className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Admin Read-Receipt Settings Inline Panel */}
          {showImSettings && isAdmin && (
            <div className="rounded-xl border border-indigo-500/35 bg-slate-950/90 p-2.5 space-y-2 text-[11px]">
              <div className="flex items-center justify-between font-semibold text-indigo-300">
                <span>{l('消息已读/未读策略（管理员）', 'Read Receipt Policy (Admin)')}</span>
                <button
                  type="button"
                  onClick={() => setShowImSettings(false)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <label className="flex items-center justify-between gap-2 text-slate-200 cursor-pointer">
                <span>{l('开启单聊/群聊已读未读标记', 'Show read / unread status')}</span>
                <input
                  type="checkbox"
                  disabled={savingSettings}
                  checked={imSettings.readReceiptsEnabled}
                  onChange={(e) =>
                    void handleUpdateImSettings({ readReceiptsEnabled: e.target.checked })
                  }
                  className="accent-indigo-500"
                />
              </label>
              <label className="flex items-center justify-between gap-2 text-slate-300 cursor-pointer">
                <span>{l('群聊允许查看已读/未读人员名单', 'Show group read/unread list')}</span>
                <input
                  type="checkbox"
                  disabled={savingSettings || !imSettings.readReceiptsEnabled}
                  checked={imSettings.showGroupReadDetail}
                  onChange={(e) =>
                    void handleUpdateImSettings({ showGroupReadDetail: e.target.checked })
                  }
                  className="accent-indigo-500"
                />
              </label>
            </div>
          )}

          {/* 5-Tab Switcher: All / DMs / Groups / External / People */}
          <div className="grid grid-cols-5 gap-1 p-0.5 rounded-lg bg-slate-950/90 border border-slate-800 text-[10.5px]">
            {(
              [
                ['all', l('全部', 'All')],
                ['direct', `${l('单聊', 'DM')}${dmCount > 0 ? ` ${dmCount}` : ''}`],
                ['group', `${l('群聊', 'Grp')}${groupCount > 0 ? ` ${groupCount}` : ''}`],
                [
                  'external',
                  `${l('外部', 'Ext')}${pendingIncomingContacts.length > 0 ? ` ·${pendingIncomingContacts.length}` : externalCount > 0 ? ` ${externalCount}` : ''}`,
                ],
                ['contacts', l('通讯录', 'Dir')],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSidebarTab(id);
                  if (id === 'contacts' || id === 'direct' || id === 'external') {
                    void loadCandidates();
                  }
                  if (id === 'external') void loadExternalContacts();
                }}
                className={`py-1 rounded-md font-medium transition cursor-pointer truncate px-0.5 ${
                  sidebarTab === id
                    ? id === 'external'
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'bg-indigo-600 text-white shadow-sm'
                    : id === 'external' && pendingIncomingContacts.length > 0
                      ? 'text-amber-300 hover:text-amber-200'
                      : 'text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {sidebarTab !== 'contacts' && (
            <div className="flex items-center justify-between text-[10.5px]">
              <button
                type="button"
                onClick={() => setUnreadOnlyFilter((v) => !v)}
                className={`px-2 py-0.5 rounded-md border transition cursor-pointer ${
                  unreadOnlyFilter
                    ? 'bg-rose-500/20 border-rose-500/50 text-rose-200 font-medium'
                    : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {l('仅看未读 / @我', 'Unread / @Me')}
              </button>
              <span className="text-slate-500 font-mono">
                {filteredChannels.length}
              </span>
            </div>
          )}
        </div>

        {/* New Group Inline Creator */}
        {showNewGroup && (
          <form onSubmit={handleCreateGroup} className="p-3 border-b border-slate-800 space-y-2 bg-slate-950/40">
            <div className="flex items-center justify-between text-[11px] font-medium text-indigo-300">
              <span>{l('新建团队群聊', 'Create Team Group')}</span>
              <button type="button" onClick={() => setShowNewGroup(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <input
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder={l('输入群名称，如：研发架构组', 'Group name...')}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
            />
            {colleagues.length > 0 && (
              <div className="max-h-32 overflow-y-auto space-y-1 rounded-lg bg-slate-950/80 p-1.5 border border-slate-800">
                {colleagues
                  .filter((u) => !u.isBot || u.canAddToGroup !== false)
                  .map((u) => {
                  const checked = selectedNewMembers.includes(u.id);
                  return (
                    <label
                      key={u.id}
                      className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-slate-800/70 text-xs text-slate-200 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedNewMembers((prev) =>
                            checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                          )
                        }
                        className="accent-indigo-500"
                      />
                      <span className="truncate">{u.displayName}</span>
                      {u.isBot && (
                        <span className="text-[9px] px-1 py-0.2 rounded bg-cyan-500/20 text-cyan-300 shrink-0">
                          OpenClaw
                        </span>
                      )}
                      <span className="text-[10px] font-mono text-slate-500 ml-auto">@{u.username}</span>
                    </label>
                  );
                })}
              </div>
            )}
            <button
              type="submit"
              className="w-full py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs text-white font-medium cursor-pointer"
            >
              {l('创建群聊', 'Create Group')}
            </button>
          </form>
        )}

        {/* Sidebar Body: Contacts Directory OR Conversation List */}
        <div className="native-scroll flex-1 overflow-y-auto p-2 space-y-1">
          {sidebarTab === 'contacts' ? (
            <>
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {l(`组织通讯录 · 点击发起 1对1 单聊 (${filteredColleagues.length})`, `Directory · Click to DM (${filteredColleagues.length})`)}
              </div>
              {filteredColleagues.map((u) => {
                const dmRestricted = Boolean(u.isBot && u.canDirectChat === false);
                return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    if (dmRestricted) {
                      onToast(
                        l(
                          `机器人「${u.displayName}」未对你开放单聊权限，可在所在群聊中 @它 对话`,
                          `Bot "${u.displayName}" does not allow 1-on-1 DM for you. Mention it in a shared group chat instead.`
                        ),
                        'info'
                      );
                      return;
                    }
                    void handleStartDirect(u.id);
                  }}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left transition group ${
                    dmRestricted
                      ? 'opacity-75 hover:bg-slate-800/40 cursor-not-allowed'
                      : 'hover:bg-slate-800/80 cursor-pointer'
                  }`}
                >
                  <div
                    className={`keep-white w-9 h-9 rounded-xl bg-gradient-to-br ${
                      u.isBot ? 'from-indigo-500 to-cyan-500' : avatarGradient(u.id)
                    } flex items-center justify-center text-xs font-bold text-white shrink-0 shadow-sm`}
                  >
                    {u.isBot ? <Bot className="w-4 h-4 text-white" /> : initials(u.displayName)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-100 truncate">{u.displayName}</span>
                      {u.isBot && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 shrink-0">
                          {u.botProvider === 'openclaw' ? 'OpenClaw' : 'BOT'}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] font-mono text-slate-500 truncate">
                      @{u.username} · {u.isBot ? (u.online ? l('在线', 'Online') : l('等待连接', 'Offline')) : u.roles.map((r) => localizeText(r)).join(', ')}
                    </div>
                  </div>
                  {dmRestricted ? (
                    <span className="text-[10px] px-2 py-0.5 rounded-md bg-slate-800 text-amber-300 border border-amber-500/30 shrink-0">
                      {l('仅群聊 @', 'Group @only')}
                    </span>
                  ) : (
                    <span className="text-[10px] px-2 py-0.5 rounded-md bg-emerald-600/15 text-emerald-400 border border-emerald-500/30 opacity-85 group-hover:opacity-100 shrink-0">
                      {l('发消息', 'Chat')}
                    </span>
                  )}
                </button>
                );
              })}
              {filteredColleagues.length === 0 && (
                <div className="text-center py-8 px-3 space-y-2">
                  <div className="text-xs text-slate-500">
                    {l('暂无其他同事账号', 'No other colleagues yet')}
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate?.('/org')}
                    className="text-[11px] text-indigo-400 hover:underline cursor-pointer"
                  >
                    {l('前往「组织与权限」添加成员 →', 'Add members in Organization →')}
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              {/* External Contacts & Cross-Org Collaboration Hub (shown in External tab) */}
              {sidebarTab === 'external' && (
                <div className="mb-2.5 space-y-2 pb-2.5 border-b border-slate-800/80">
                  {myContactCard && (
                    <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-1 text-[10px] font-semibold text-amber-300">
                        <span className="inline-flex items-center gap-1">
                          <Globe className="w-3 h-3" />
                          {l('我的跨组织名片', 'My Global Handle')}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(myContactCard.handle);
                            setCopiedCard(true);
                            window.setTimeout(() => setCopiedCard(false), 1800);
                            onToast(l(`已复制名片 ${myContactCard.handle}`, `Copied ${myContactCard.handle}`));
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800/90 hover:bg-slate-700 text-[10px] text-slate-200 cursor-pointer"
                        >
                          {copiedCard ? <Check className="w-2.5 h-2.5 text-emerald-400" /> : <Copy className="w-2.5 h-2.5" />}
                          {l('复制', 'Copy')}
                        </button>
                      </div>
                      <div className="font-mono text-[11px] text-slate-200 truncate select-all">
                        {myContactCard.handle}
                      </div>
                    </div>
                  )}

                  {/* Add external contact form */}
                  <form onSubmit={handleRequestExternalContact} className="space-y-1.5">
                    <div className="flex items-center gap-1">
                      <input
                        value={addContactHandle}
                        onChange={(e) => setAddContactHandle(e.target.value)}
                        placeholder={l('输入 @账号 或 @账号@域名 加好友', 'Add @user or @user@domain')}
                        className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-[11px] text-white focus:outline-none focus:border-amber-500"
                      />
                      <button
                        type="submit"
                        disabled={!addContactHandle.trim() || addingContact}
                        className="keep-white px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-[11px] font-medium text-white cursor-pointer shrink-0"
                      >
                        {addingContact ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    {addContactHandle.trim() && (
                      <input
                        value={addContactNote}
                        onChange={(e) => setAddContactNote(e.target.value)}
                        placeholder={l('附言（选填，如：项目合作对接）', 'Note (optional)')}
                        className="w-full rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-1 text-[10.5px] text-slate-200 focus:outline-none focus:border-amber-500"
                      />
                    )}
                  </form>

                  {/* Incoming friend requests */}
                  {visibleIncoming.length > 0 && (
                    <div className="space-y-1">
                      <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-amber-400">
                        {l(`待处理好友申请 (${visibleIncoming.length})`, `Pending Requests (${visibleIncoming.length})`)}
                      </div>
                      {visibleIncoming.map((c) => (
                        <div
                          key={c.id}
                          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 space-y-1.5"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">{c.peerDisplayName}</div>
                            <div className="text-[10px] font-mono text-amber-300/90 truncate">{c.peerHandle}</div>
                            {c.note && <div className="text-[10px] text-slate-300 mt-0.5 truncate">{c.note}</div>}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleRespondExternalContact(c.id, 'accept')}
                              className="keep-white flex-1 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] font-medium text-white cursor-pointer"
                            >
                              {l('同意', 'Accept')}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRespondExternalContact(c.id, 'decline')}
                              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
                            >
                              {l('拒绝', 'Decline')}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Accepted external contacts + Create External Group */}
                  <div className="space-y-1">
                    <div className="px-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      <span>{l(`外部联系人 (${visibleExternal.length})`, `External Contacts (${visibleExternal.length})`)}</span>
                      {contactStatus === 'ready' && externalContacts.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowNewExtGroup((v) => !v)}
                          className="text-amber-400 hover:underline font-normal normal-case cursor-pointer"
                        >
                          {showNewExtGroup ? l('收起', 'Close') : l('+ 外部协作群', '+ External Group')}
                        </button>
                      )}
                    </div>

                    {contactStatus === 'ready' && showNewExtGroup && (
                      <form
                        onSubmit={handleCreateExternalGroup}
                        className="rounded-xl border border-amber-500/35 bg-slate-950/90 p-2 space-y-1.5"
                      >
                        <input
                          value={extGroupName}
                          onChange={(e) => setExtGroupName(e.target.value)}
                          placeholder={l('外部协作群名称（如：供应商联调群）', 'External group name...')}
                          className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] text-white"
                        />
                        <div className="max-h-24 overflow-y-auto space-y-0.5 text-[11px]">
                          {externalContacts.map((c) => {
                            const checked = selectedExtHandles.includes(c.peerHandle);
                            return (
                              <label key={c.id} className="flex items-center gap-1.5 px-1 py-0.5 rounded hover:bg-slate-800/70 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setSelectedExtHandles((prev) =>
                                      checked ? prev.filter((x) => x !== c.peerHandle) : [...prev, c.peerHandle]
                                    )
                                  }
                                  className="accent-amber-500"
                                />
                                <span className="text-amber-300 text-[9px] px-1 rounded bg-amber-500/15">{l('外部', 'Ext')}</span>
                                <span className="truncate text-slate-200">{c.remark || c.peerDisplayName}</span>
                              </label>
                            );
                          })}
                          {colleagues
                            .filter((u) => !u.isBot)
                            .slice(0, 12)
                            .map((u) => {
                              const checked = selectedExtColleagues.includes(u.id);
                              return (
                                <label key={u.id} className="flex items-center gap-1.5 px-1 py-0.5 rounded hover:bg-slate-800/70 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedExtColleagues((prev) =>
                                        checked ? prev.filter((x) => x !== u.id) : [...prev, u.id]
                                      )
                                    }
                                    className="accent-indigo-500"
                                  />
                                  <span className="text-indigo-300 text-[9px] px-1 rounded bg-indigo-500/15">{l('内部', 'Int')}</span>
                                  <span className="truncate text-slate-300">{u.displayName}</span>
                                </label>
                              );
                            })}
                        </div>
                        <button
                          type="submit"
                          disabled={!extGroupName.trim() || selectedExtHandles.length === 0 || creatingExtGroup}
                          className="keep-white w-full py-1 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-[11px] font-medium text-white cursor-pointer"
                        >
                          {creatingExtGroup ? l('创建中...', 'Creating...') : l('创建外部协作群', 'Create External Group')}
                        </button>
                      </form>
                    )}

                    {contactStatus === 'ready' ? (
                      <ExternalContactList {...addressBook} accepted={visibleExternal} query={sidebarQuery}
                        onChat={handleStartExternalDirect} onChange={handleContactChange} />
                    ) : contactStatus === 'error' ? (
                      <button type="button" className="py-3 px-2 text-xs text-amber-300" onClick={() => void loadExternalContacts()}>
                        {l('联系人加载失败，点击重试', 'Could not load contacts. Tap to retry.')}
                      </button>
                    ) : <p className="text-xs text-slate-400">{l('加载中…', 'Loading…')}</p>}
                  </div>
                </div>
              )}

              {filteredChannels.map((ch) => {
                const active = ch.id === activeChannelId;
                const unread = unreadByChannel[ch.id] ?? 0;
                const draft = !active ? (draftsByChannel[ch.id] ?? '').trim() : '';
                const chThinkingBots = Object.values(botActivities[ch.id] ?? {}).filter(
                  (b) => b.status === 'thinking' || b.status === 'processing'
                );
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onMouseEnter={() => schedulePrefetchChannel(ch.id)}
                    onClick={() => {
                      setActiveChannelId(ch.id);
                      setMobileView('chat');
                    }}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2.5 rounded-xl text-left transition cursor-pointer ${
                      active
                        ? 'bg-indigo-600/15 border border-indigo-500/40 shadow-sm'
                        : 'border border-transparent hover:bg-slate-800/70'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <div
                        className={`keep-white w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold text-white shadow-sm ${
                          ch.peerUser?.isBot
                            ? 'bg-gradient-to-br from-indigo-500 to-cyan-500'
                            : ch.type === 'direct'
                              ? `bg-gradient-to-br ${avatarGradient(ch.peerUser?.id ?? ch.id)}`
                              : 'bg-gradient-to-br from-indigo-500 to-violet-600'
                        }`}
                      >
                        {ch.peerUser?.isBot ? (
                          <Bot className="w-4 h-4 text-white" />
                        ) : ch.type === 'direct' ? (
                          initials(localizeText(ch.name))
                        ) : (
                          <Hash className="w-4 h-4 text-white" />
                        )}
                      </div>
                      {unread > 0 && (
                        <span
                          className={`keep-white absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold text-white flex items-center justify-center ${
                            ch.muted ? 'bg-slate-600' : 'bg-rose-500'
                          }`}
                        >
                          {unread > 99 ? '99+' : unread}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="inline-flex items-center gap-1 min-w-0">
                          {ch.pinned && <Pin className="w-2.5 h-2.5 text-indigo-400 shrink-0" />}
                          <span className="text-xs font-semibold text-slate-100 truncate">
                            {localizeText(ch.name)}
                          </span>
                          {ch.muted && (
                            <BellOff className="w-3 h-3 text-slate-500 shrink-0" />
                          )}
                        </span>
                        <span className="text-[10px] text-slate-500 shrink-0">
                          {formatShortTime(ch.lastMessage?.createdAt, l)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 mt-0.5">
                        {ch.isExternal && (
                          <span className="text-[9px] px-1 py-0.2 rounded bg-amber-500/20 text-amber-300 border border-amber-500/35 font-semibold shrink-0">
                            {l('外部', 'Ext')}
                          </span>
                        )}
                        <span
                          className={`text-[9px] px-1 py-0.2 rounded shrink-0 ${
                            ch.peerUser?.isBot
                              ? 'bg-cyan-500/20 text-cyan-300'
                              : ch.type === 'direct'
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-indigo-500/15 text-indigo-400'
                          }`}
                        >
                          {ch.peerUser?.isBot ? 'OpenClaw' : ch.type === 'direct' ? l('私聊', 'DM') : l('群', 'Grp')}
                        </span>
                        {(ch.unreadMentionCount ?? 0) > 0 && (
                          <span className="text-[9px] px-1 py-0.2 rounded bg-rose-500/25 text-rose-300 font-bold shrink-0">
                            {l('有人@我', '@Me')}
                          </span>
                        )}
                        {chThinkingBots.length > 0 ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-cyan-400 font-medium truncate">
                            <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                            <span className="truncate">
                              {l('正在思考处理中...', 'Thinking...')}
                            </span>
                          </span>
                        ) : draft ? (
                          <span className="text-[11px] text-slate-400 truncate">
                            <span className="text-rose-400 font-medium mr-1">{l('[草稿]', '[Draft]')}</span>
                            {draft}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400 truncate">
                            {ch.lastMessage
                              ? `${ch.type === 'group' ? `${localizeText(ch.lastMessage.senderName)}: ` : ''}${localizeText(ch.lastMessage.preview)}`
                              : l('暂无消息，点击开始对话', 'No messages yet')}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}

              {/* Quick Colleagues Strip under All / DM tab so 1-on-1 DM is ALWAYS 1 click away! */}
              {(sidebarTab === 'all' || sidebarTab === 'direct') &&
                filteredColleagues.some((u) => !u.isBot || u.canDirectChat !== false) && (
                <div className="pt-3 mt-2 border-t border-slate-800/80 space-y-1">
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                    <span>{l('快捷发起单聊', 'Quick 1-on-1 DM')}</span>
                    <button
                      type="button"
                      onClick={() => setSidebarTab('contacts')}
                      className="text-indigo-400 hover:underline font-normal normal-case cursor-pointer"
                    >
                      {l('全部', 'All')}
                    </button>
                  </div>
                  {filteredColleagues
                    .filter((u) => !u.isBot || u.canDirectChat !== false)
                    .slice(0, 6)
                    .map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => void handleStartDirect(u.id)}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-800/70 text-left text-xs transition cursor-pointer"
                    >
                      <div
                        className={`keep-white w-6 h-6 rounded-lg bg-gradient-to-br ${avatarGradient(u.id)} flex items-center justify-center text-[10px] font-bold text-white shrink-0`}
                      >
                        {initials(u.displayName)}
                      </div>
                      <span className="text-slate-200 truncate flex-1">{u.displayName}</span>
                      <span className="text-[10px] text-emerald-400">{l('单聊', 'DM')}</span>
                    </button>
                  ))}
                </div>
              )}

              {sidebarTab !== 'external' && filteredChannels.length === 0 && filteredColleagues.length === 0 && (
                <div className="text-center py-8 text-xs text-slate-500">
                  {l('没有匹配的会话或联系人', 'No matching chats or people')}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Main Chat Stage (with Drag & Drop File Upload) */}
      <div
        className={`${
          mobileView === 'chat' ? 'flex' : 'hidden'
        } md:flex flex-1 flex-col min-w-0 relative`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files?.length) {
            void handleFilesSelected(e.dataTransfer.files, false);
          }
        }}
      >
        {/* Drag-and-Drop Overlay */}
        {dragOver && (
          <div className="absolute inset-0 z-40 bg-indigo-950/75 backdrop-blur-sm border-2 border-dashed border-indigo-400 m-3 rounded-2xl flex flex-col items-center justify-center gap-2 pointer-events-none">
            <UploadCloud className="w-10 h-10 text-indigo-400" />
            <div className="text-sm font-semibold text-white">
              {l('松开鼠标上传文件到当前会话', 'Drop files here to attach to chat')}
            </div>
            <div className="text-xs text-slate-300">
              {l('支持图片预览、视频/音频直接播放、PDF 在线阅览与 Office 文档（单文件最大 25MB）', 'Supports images, videos, audio, PDF & Office docs (up to 25MB)')}
            </div>
          </div>
        )}

        {/* Chat Header */}
        <div className="h-14 px-3 md:px-4 border-b border-slate-800 flex items-center justify-between bg-slate-900/30 shrink-0 gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
            <button
              type="button"
              onClick={() => setMobileView('list')}
              aria-label={l('返回会话列表', 'Back to chats')}
              className="md:hidden p-1.5 -ml-1 rounded-lg bg-slate-800/80 text-slate-200 cursor-pointer shrink-0"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div
              className={`keep-white w-8 h-8 rounded-xl flex items-center justify-center text-xs font-bold text-white shrink-0 ${
                activeChannel?.type === 'direct'
                  ? `bg-gradient-to-br ${avatarGradient(activeChannel.peerUser?.id ?? activeChannel.id)}`
                  : 'bg-gradient-to-br from-indigo-500 to-violet-600'
              }`}
            >
              {activeChannel?.type === 'direct' ? (
                initials(localizeText(activeChannel.name))
              ) : (
                <Hash className="w-4 h-4 text-white" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="font-semibold text-white text-sm truncate">
                  {activeChannel?.name ? localizeText(activeChannel.name) : l('全员协同大厅', 'Team Lobby')}
                </h2>
                {activeChannel?.isExternal && (
                  <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 font-semibold shrink-0">
                    <Globe className="w-2.5 h-2.5" />
                    {l('外部 / 跨组织', 'External')}
                  </span>
                )}
                <span
                  className={`hidden sm:inline-flex text-[10px] px-2 py-0.5 rounded-full shrink-0 max-w-[160px] truncate ${
                    activeChannel?.type === 'direct'
                      ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {activeChannel?.type === 'direct'
                    ? activeChannel.peerUser?.peerHandle
                      ? activeChannel.peerUser.peerHandle
                      : activeChannel.peerUser
                        ? `${l('1对1 单聊', 'Direct')} · @${activeChannel.peerUser.username}`
                        : l('1对1 单聊', 'Direct')
                    : activeChannel?.memberIds.includes('*')
                      ? l('全员群', 'All Hands')
                      : `${activeChannel?.memberIds.length ?? 0} ${l('人', 'members')}`}
                </span>
                {(() => {
                  const list = Object.values(botActivities[activeChannelId] ?? {});
                  const working = list.find((b) => b.status === 'thinking' || b.status === 'processing');
                  const completed = !working ? list.find((b) => b.status === 'done') : undefined;
                  if (working) {
                    return (
                      <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 shrink-0 max-w-[180px] truncate">
                        <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                        <span className="truncate">
                          {activeChannel?.type === 'group'
                            ? l(`${working.botName} 正在思考...`, `${working.botName} thinking...`)
                            : working.detail || l('正在思考处理中...', 'Thinking...')}
                        </span>
                      </span>
                    );
                  }
                  if (completed) {
                    return (
                      <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                        <CheckCheck className="w-2.5 h-2.5 shrink-0" />
                        <span>{l('处理完成', 'Done')}</span>
                      </span>
                    );
                  }
                  return null;
                })()}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {activeChannel && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setChatSearchOpen((v) => {
                      const next = !v;
                      if (next) window.setTimeout(() => chatSearchInputRef.current?.focus(), 0);
                      return next;
                    });
                  }}
                  title={l('搜索本会话历史消息 (⌘F)', 'Search in channel (⌘F)')}
                  aria-label={l('搜索本会话历史消息', 'Search in channel')}
                  className={`p-1.5 rounded-lg border transition cursor-pointer ${
                    chatSearchOpen
                      ? 'bg-indigo-600/25 border-indigo-500/50 text-indigo-200'
                      : 'bg-slate-800/80 border-slate-700/80 text-slate-400 hover:text-slate-200 hover:bg-slate-700/80'
                  }`}
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleChannelPin(activeChannel)}
                  title={
                    activeChannel.pinned
                      ? l('取消置顶该会话', 'Unpin conversation')
                      : l('置顶该会话到列表顶部', 'Pin conversation to top')
                  }
                  aria-label={activeChannel.pinned ? l('取消置顶', 'Unpin') : l('置顶会话', 'Pin')}
                  className={`p-1.5 rounded-lg border transition cursor-pointer ${
                    activeChannel.pinned
                      ? 'bg-indigo-500/20 border-indigo-500/40 text-indigo-300'
                      : 'bg-slate-800/80 border-slate-700/80 text-slate-400 hover:text-slate-200 hover:bg-slate-700/80'
                  }`}
                >
                  {activeChannel.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleChannelMute(activeChannel)}
                  title={
                    activeChannel.muted
                      ? l('已免打扰（点击恢复消息提醒）', 'Muted — click to unmute notifications')
                      : l('开启会话免打扰（多端同步）', 'Mute channel notifications across devices')
                  }
                  aria-label={activeChannel.muted ? l('取消免打扰', 'Unmute channel') : l('会话免打扰', 'Mute channel')}
                  className={`p-1.5 rounded-lg border transition cursor-pointer ${
                    activeChannel.muted
                      ? 'bg-amber-500/15 border-amber-500/35 text-amber-300 hover:bg-amber-500/25'
                      : 'bg-slate-800/80 border-slate-700/80 text-slate-400 hover:text-slate-200 hover:bg-slate-700/80'
                  }`}
                >
                  {activeChannel.muted ? (
                    <BellOff className="w-3.5 h-3.5" />
                  ) : (
                    <Bell className="w-3.5 h-3.5" />
                  )}
                </button>
              </>
            )}
            {anyRtcEnabled && activeChannel && !activeChannel.peerUser?.isBot && (
              <>
                {p2pEnabled && tytalkEnabled && (
                  <button
                    type="button"
                    onClick={togglePreferredRtcPlugin}
                    title={
                      activeRtcPlugin === 'official.rtc-p2p'
                        ? l('当前呼叫引擎：WebRTC P2P 免费直连（点击切换 TyTalk）', 'Engine: Free P2P (click to switch to TyTalk)')
                        : l('当前呼叫引擎：TyTalk 会议引擎（点击切换免费 P2P）', 'Engine: TyTalk (click to switch to Free P2P)')
                    }
                    className="inline-flex items-center px-2 py-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700/80 text-[10px] font-medium text-slate-300 cursor-pointer whitespace-nowrap"
                  >
                    {activeRtcPlugin === 'official.rtc-p2p' ? l('P2P 免费', 'P2P Free') : 'TyTalk'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={startingCall}
                  onClick={() => handleTriggerChannelCall('audio')}
                  title={
                    activeRtcPlugin === 'official.rtc-p2p'
                      ? l('发起免费 P2P 语音呼叫', 'Start Free P2P Voice Call')
                      : l('发起语音呼叫', 'Start Voice Call')
                  }
                  className="inline-flex items-center gap-1.5 px-2 lg:px-2.5 py-1.5 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/35 text-emerald-400 text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Phone className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden lg:inline">{l('语音呼叫', 'Voice')}</span>
                </button>
                <button
                  type="button"
                  disabled={startingCall}
                  onClick={() => handleTriggerChannelCall('video')}
                  title={
                    activeRtcPlugin === 'official.rtc-p2p'
                      ? l('发起免费 P2P 视频呼叫', 'Start Free P2P Video Call')
                      : l('发起视频呼叫', 'Start Video Call')
                  }
                  className="inline-flex items-center gap-1.5 px-2 lg:px-2.5 py-1.5 rounded-lg bg-indigo-600/15 hover:bg-indigo-600/25 border border-indigo-500/35 text-indigo-300 text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Video className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden lg:inline">{l('视频呼叫', 'Video')}</span>
                </button>
              </>
            )}
            {activeChannel?.type === 'group' && (
              <button
                onClick={() => {
                  setShowMembersPanel((v) => !v);
                  void loadCandidates();
                }}
                title={l('群成员管理', 'Group Members')}
                className="inline-flex items-center gap-1.5 px-2 lg:px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                <Users className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span className="hidden lg:inline">{l('群成员', 'Members')}</span>
              </button>
            )}
            {headerSlots
              .filter(
                (slot) =>
                  !(anyRtcEnabled && (slot.pluginId === 'official.rtc-tytalk' || slot.pluginId === 'official.rtc-p2p'))
              )
              .map((slot) => (
                <button
                  key={`${slot.pluginId}:${slot.id}`}
                  onClick={() => handleSlotClick(slot)}
                  title={isEn ? localizeSlotLabel(slot.id, slot.label) : slot.description || slot.pluginId}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-medium cursor-pointer whitespace-nowrap"
                >
                  <Video className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden xl:inline">{localizeSlotLabel(slot.id, slot.label)}</span>
                </button>
              ))}
          </div>
        </div>

        {/* In-Channel Search Drawer (Cmd/Ctrl+F) */}
        {chatSearchOpen && activeChannel && (
          <div className="px-3 md:px-5 py-2.5 border-b border-slate-800 bg-slate-900/90 space-y-2 shrink-0">
            <div className="flex items-center gap-2">
              <Search className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <input
                ref={chatSearchInputRef}
                value={chatSearchQuery}
                onChange={(e) => setChatSearchQuery(e.target.value)}
                placeholder={l('搜索当前会话历史消息...', 'Search messages in this channel...')}
                className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
              />
              {chatSearching && <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400 shrink-0" />}
              <button
                type="button"
                onClick={() => {
                  setChatSearchOpen(false);
                  setChatSearchQuery('');
                  setChatSearchResults([]);
                }}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {debouncedChatSearch.trim() && (
              <div className="max-h-48 overflow-y-auto space-y-1">
                {chatSearchResults.length === 0 && !chatSearching ? (
                  <div className="text-[11px] text-slate-500 px-1 py-1">
                    {l('未找到匹配的历史消息', 'No matching messages found')}
                  </div>
                ) : (
                  chatSearchResults.map((hit) => (
                    <button
                      key={hit.id}
                      type="button"
                      onClick={() => void jumpToMessageAroundSeq(hit.id, hit.seq)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg bg-slate-950/70 hover:bg-indigo-600/20 border border-slate-800/80 text-xs transition cursor-pointer"
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span className="font-medium text-indigo-300">{localizeText(hit.senderName)}</span>
                        <span>{formatShortTime(hit.createdAt, l)}</span>
                      </div>
                      <div className="text-slate-200 truncate mt-0.5">{hit.text}</div>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {/* Pinned Channel Message / Announcement Banner */}
        {pinnedMessage && !pinnedMessage.recalled && (
          <div className="px-3 md:px-5 py-2 border-b border-amber-500/25 bg-amber-500/10 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void jumpToMessageAroundSeq(pinnedMessage.id, pinnedMessage.seq)}
              className="flex items-center gap-2 min-w-0 text-left flex-1 cursor-pointer group"
            >
              <Pin className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              <span className="text-[11px] font-semibold text-amber-200 shrink-0">
                {l('置顶消息', 'Pinned')}:
              </span>
              <span className="text-xs text-slate-200 truncate group-hover:text-white">
                {pinnedMessage.senderName}: {pinnedMessage.text || pinnedMessage.card?.header?.title || l('[媒体/卡片]', '[Media/Card]')}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handlePinMessage(null)}
              title={l('取消置顶', 'Unpin')}
              className="p-1 rounded text-amber-300/80 hover:text-white hover:bg-amber-500/20 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Group Members Drawer */}
        {showMembersPanel && activeChannel?.type === 'group' && (
          <div className="mx-3 md:mx-5 mt-3 rounded-xl border border-slate-800 bg-slate-900/95 p-3.5 md:p-4 space-y-3 shrink-0 max-h-[45vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              {editingGroupName ? (
                <form onSubmit={handleRenameGroup} className="flex items-center gap-1.5 flex-1">
                  <input
                    autoFocus
                    value={groupNameDraft}
                    onChange={(e) => setGroupNameDraft(e.target.value)}
                    maxLength={60}
                    className="flex-1 rounded-lg bg-slate-950 border border-indigo-500 px-2.5 py-1 text-xs text-white focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="keep-white px-2.5 py-1 rounded-lg bg-indigo-600 text-xs text-white cursor-pointer"
                  >
                    {l('保存', 'Save')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingGroupName(false)}
                    className="px-2 py-1 rounded-lg border border-slate-700 text-xs text-slate-400 cursor-pointer"
                  >
                    {l('取消', 'Cancel')}
                  </button>
                </form>
              ) : (
                <div className="text-xs font-semibold text-white flex items-center gap-1.5 min-w-0">
                  <Users className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span className="truncate">
                    {l('群成员管理', 'Group Members')} — {localizeText(activeChannel.name)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setGroupNameDraft(activeChannel.name);
                      setEditingGroupName(true);
                    }}
                    title={l('修改群名称', 'Rename group')}
                    className="p-1 rounded text-slate-400 hover:text-indigo-300 hover:bg-slate-800 cursor-pointer shrink-0"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                </div>
              )}
              <button
                onClick={() => {
                  setShowMembersPanel(false);
                  setEditingGroupName(false);
                }}
                className="text-slate-400 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {activeChannel.memberIds.includes('*') ? (
              <div className="text-xs text-slate-400">
                {l(
                  '「全员协同大厅」自动包含组织内全部活跃成员。如需邀请指定成员，请点击左侧「+」创建专属群聊。',
                  'This all-hands group automatically includes all workspace members.'
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-400">
                    {l('当前成员', 'Members')} ({activeChannel.memberIds.length})
                  </div>
                  <div className="space-y-1 max-h-40 overflow-y-auto">
                    {activeChannel.memberIds.map((mid) => {
                      const u = candidates.find((c) => c.id === mid);
                      return (
                        <div
                          key={mid}
                          className="flex items-center justify-between rounded-lg bg-slate-950/80 border border-slate-800 px-2.5 py-1.5 text-xs"
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              openUserProfilePopover(
                                mid,
                                u?.displayName ?? mid,
                                { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
                                { isBot: u?.isBot, botProvider: u?.botProvider }
                              );
                            }}
                            className="text-slate-200 hover:text-indigo-400 truncate cursor-pointer text-left"
                            title={l('查看成员资料', 'View member profile')}
                          >
                            {u ? `${u.displayName} (@${u.username})` : mid}
                          </button>
                          <button
                            onClick={() => void handleRemoveMemberFromActiveGroup(mid)}
                            className="text-[11px] text-rose-400 hover:text-rose-300 cursor-pointer shrink-0 ml-2"
                          >
                            {mid === currentUserId ? l('退群', 'Leave') : l('移出', 'Remove')}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-400">{l('邀请同事加入本群', 'Invite Colleagues')}</div>
                  <div className="space-y-1 max-h-40 overflow-y-auto">
                    {candidates
                      .filter(
                        (c) =>
                          !activeChannel.memberIds.includes(c.id) &&
                          (!c.isBot || c.canAddToGroup !== false)
                      )
                      .map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between rounded-lg bg-slate-950/80 border border-slate-800 px-2.5 py-1.5 text-xs"
                        >
                          <span className="text-slate-200 truncate flex items-center gap-1.5">
                            <span className="truncate">{c.displayName}</span>
                            {c.isBot && (
                              <span className="text-[9px] px-1 py-0.2 rounded bg-cyan-500/20 text-cyan-300 shrink-0">
                                OpenClaw
                              </span>
                            )}
                            <span className="text-[10px] font-mono text-slate-500">@{c.username}</span>
                          </span>
                          <button
                            onClick={() => void handleAddMemberToActiveGroup(c.id)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] cursor-pointer shrink-0 ml-2"
                          >
                            <UserPlus className="w-3 h-3" /> {l('拉入群', 'Add')}
                          </button>
                        </div>
                      ))}
                    {candidates.filter((c) => !activeChannel.memberIds.includes(c.id)).length === 0 && (
                      <div className="text-xs text-slate-500 py-2">
                        {l('所有组织成员均已在本群中', 'All colleagues are already in this group')}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Messages Stream (Memoized Rows + content-visibility + Incremental History) */}
        <div
          ref={messageStreamRef}
          onScroll={() => {
            const el = messageStreamRef.current;
            if (!el) return;
            const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
            isNearBottomRef.current = nearBottom;
            if (nearBottom) setNewMsgBelow(0);
            setReadDetailPopover((cur) => (cur ? null : cur));
          }}
          className="native-scroll flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-5 py-4 space-y-3"
        >
          {hasMoreHistory && messages.length > 0 && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                disabled={loadingOlder}
                onClick={() => void handleLoadOlderMessages()}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer disabled:opacity-50"
              >
                {loadingOlder && <Loader2 className="w-3 h-3 animate-spin" />}
                {loadingOlder
                  ? l('正在加载更早消息...', 'Loading earlier messages...')
                  : l('加载更早历史消息', 'Load earlier messages')}
              </button>
            </div>
          )}
          {messages.length === 0 && loadingChannelMsgs && (
            <div className="space-y-4 py-4 animate-pulse">
              {[1, 2, 3].map((k) => (
                <div key={k} className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-slate-800/80 shrink-0" />
                  <div className="space-y-2 flex-1 max-w-md">
                    <div className="h-3 w-24 rounded bg-slate-800/80" />
                    <div className="h-10 w-full rounded-2xl bg-slate-900 border border-slate-800/70" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {messages.length === 0 && !loadingChannelMsgs && (
            <div className="h-full flex flex-col items-center justify-center text-center text-slate-500 space-y-2">
              <div
                className={`keep-white w-12 h-12 rounded-2xl flex items-center justify-center text-base font-bold text-white ${
                  activeChannel?.type === 'direct'
                    ? `bg-gradient-to-br ${avatarGradient(activeChannel.peerUser?.id ?? activeChannel.id)}`
                    : 'bg-gradient-to-br from-indigo-500 to-violet-600'
                }`}
              >
                {activeChannel?.type === 'direct' ? initials(localizeText(activeChannel.name)) : <Hash className="w-6 h-6 text-white" />}
              </div>
              <div className="text-sm font-medium text-slate-300">
                {activeChannel?.name ? localizeText(activeChannel.name) : ''}
              </div>
              <div className="text-xs max-w-sm">
                {activeChannel?.type === 'direct'
                  ? l('开始 1对1 私密对话吧，支持直接粘贴截图、拖拽文件、发语音消息或一键视频通话。', 'Start a private 1-on-1 conversation — paste images, drop files, record voice notes, or start a call.')
                  : l('发送第一条消息，支持 @成员、富媒体预览、引用回复与插件交互卡片。', 'Send the first message — supports @mentions, rich media, replies, and interactive cards.')}
              </div>
            </div>
          )}

          {messages.map((msg, idx) => {
            const prevMsg = idx > 0 ? messages[idx - 1] : null;
            const prevTs = prevMsg ? new Date(prevMsg.createdAt).getTime() : 0;
            const curTs = new Date(msg.createdAt).getTime();
            const showTimeDivider = !prevMsg || curTs - prevTs > 5 * 60 * 1000;
            const locText = isEn && msg.text ? localizeText(msg.text) : msg.text;
            const locSender = isEn ? localizeText(msg.senderName) : msg.senderName;
            const displayMsg =
              locText !== msg.text || locSender !== msg.senderName
                ? { ...msg, text: locText, senderName: locSender }
                : msg;
            return (
              <ImMessageRow
                key={msg.id}
                msg={displayMsg}
                showTimeDivider={showTimeDivider}
                isHighlighted={highlightedMsgId === msg.id}
                isReadPopoverOpen={readDetailPopover?.messageId === msg.id}
                isDirectChannel={activeChannel?.type === 'direct'}
                currentUserId={currentUserId}
                isAdmin={isAdmin}
                readReceiptsEnabled={imSettings.readReceiptsEnabled}
                locale={l('zh', 'en')}
                actionsRef={messageRowActionsRef}
              />
            );
          })}

          {/* Live Bot Thinking / Processing Indicator Bubbles */}
          {Object.values(botActivities[activeChannelId] ?? {})
            .filter((b) => b.status === 'thinking' || b.status === 'processing')
            .map((b) => (
              <div key={`bot-thinking-${b.botId}`} className="flex items-start gap-2.5">
                <div className="keep-white w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center text-xs font-bold text-white shrink-0 shadow-sm">
                  <Bot className="w-4 h-4 text-white" />
                </div>
                <div className="flex flex-col items-start max-w-[calc(100%-3rem)] sm:max-w-[78%] min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-[11px] font-medium text-slate-400">{b.botName}</span>
                    <span className="text-[9px] px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-medium">
                      OpenClaw
                    </span>
                  </div>
                  <div className="rounded-2xl rounded-tl-sm px-3.5 py-2.5 bg-slate-900 border border-cyan-500/35 text-xs text-slate-300 shadow-sm inline-flex items-center gap-2.5">
                    <span className="inline-flex items-center gap-1" aria-hidden="true">
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-bounce"
                        style={{ animationDelay: '0ms' }}
                      />
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce"
                        style={{ animationDelay: '150ms' }}
                      />
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce"
                        style={{ animationDelay: '300ms' }}
                      />
                    </span>
                    <span className="text-slate-300">
                      {b.detail ||
                        (b.status === 'processing'
                          ? l('正在思考并调用工具处理...', 'Thinking & running tools...')
                          : l('正在思考处理中...', 'Thinking...'))}
                    </span>
                  </div>
                </div>
              </div>
            ))}
        </div>

        {/* Floating "New Messages Below" Pill */}
        {newMsgBelow > 0 && (
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            className="absolute bottom-36 right-6 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium shadow-xl cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            {l(`${newMsgBelow} 条新消息`, `${newMsgBelow} new message(s)`)}
          </button>
        )}

        {/* Quick Approval Dialog */}
        {showQuickApproval && (
          <form
            onSubmit={handleCreateChatApproval}
            className="mx-5 mb-2 p-4 rounded-xl border border-indigo-500/40 bg-slate-900 space-y-3 shrink-0"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-indigo-300">
                {l('跨插件插槽：发送 OA 交互审批卡片', 'Send Approval Card')}
              </span>
              <button
                type="button"
                onClick={() => setShowQuickApproval(false)}
                className="text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                {l('关闭', 'Close')}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input
                value={approvalTitle}
                onChange={(e) => setApprovalTitle(e.target.value)}
                placeholder={l('审批标题（如：云服务器续费）', 'Approval title (e.g. Cloud Server Renewal)')}
                className="col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
              />
              <input
                type="number"
                value={approvalAmount}
                onChange={(e) => setApprovalAmount(e.target.value)}
                placeholder={l('金额 (¥)', 'Amount')}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
              />
            </div>
            <input
              value={approvalReason}
              onChange={(e) => setApprovalReason(e.target.value)}
              placeholder={l('申请事由', 'Reason / justification')}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
            />
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer"
            >
              {l('发送交互审批卡片', 'Send Approval Card')}
            </button>
          </form>
        )}

        {/* Quick Task Dialog */}
        {showQuickTask && (
          <form
            onSubmit={handleCreateChatTask}
            className="mx-5 mb-2 p-4 rounded-xl border border-emerald-500/40 bg-slate-900 space-y-3 shrink-0"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-300">
                {l('跨插件插槽：指派协同待办（双向卡片同步）', 'Assign Task Card')}
              </span>
              <button
                type="button"
                onClick={() => setShowQuickTask(false)}
                className="text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                {l('关闭', 'Close')}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                required
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder={l('任务标题（如：联调 TyTalk 屏幕共享）', 'Task title (e.g. Test TyTalk Screen Share)')}
                className="sm:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
              />
              <select
                value={taskAssigneeId}
                onChange={(e) => setTaskAssigneeId(e.target.value)}
                className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
              >
                <option value="">{l('指派负责人（可选）', 'Assignee (optional)')}</option>
                {candidates.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName} (@{u.username})
                  </option>
                ))}
              </select>
              <select
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value)}
                className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
              >
                <option value="p0">{l('P0 紧急', 'P0 Urgent')}</option>
                <option value="p1">{l('P1 高优', 'P1 High')}</option>
                <option value="p2">{l('P2 常规', 'P2 Normal')}</option>
                <option value="p3">{l('P3 低优', 'P3 Low')}</option>
              </select>
            </div>
            <input
              value={taskDesc}
              onChange={(e) => setTaskDesc(e.target.value)}
              placeholder={l('补充任务要求或交付物说明（可选）', 'Additional requirements or deliverables (optional)')}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
            />
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer"
            >
              {l('创建任务并发送交互卡片', 'Create Task & Send Card')}
            </button>
          </form>
        )}

        {/* Rich Composer Dock */}
        <div className="px-4 pt-2.5 pb-3.5 border-t border-slate-800 bg-slate-900/40 space-y-2 shrink-0 relative">
          {/* Permanent External-Chat Boundary Warning Banner */}
          {activeChannel?.isExternal && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/12 border border-amber-500/35 text-[11px] text-amber-200">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="leading-snug">
                {l(
                  '本会话含外部组织成员（跨组织 / 跨站点协作），请注意信息边界，勿发送内部机密内容。',
                  'This chat includes external participants (cross-org / federated). Avoid sharing internal confidential data.'
                )}
              </span>
            </div>
          )}
          {/* @Mention Autocomplete Popover (with ↑/↓/Tab/Enter keyboard navigation) */}
          {mentionCandidates.length > 0 && (
            <div className="absolute bottom-full left-4 mb-1 w-72 max-h-52 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 shadow-2xl p-1 z-30">
              <div className="px-2 py-1 text-[10px] text-slate-500 flex items-center justify-between">
                <span>{l('选择提醒的群成员', 'Mention member')}</span>
                <span className="font-mono text-[9px] text-slate-600">↑↓ · Enter</span>
              </div>
              {mentionCandidates.map((mc, idx) => (
                <button
                  key={mc.id}
                  type="button"
                  onMouseEnter={() => setMentionActiveIdx(idx)}
                  onClick={() => insertMention(mc.label)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between cursor-pointer ${
                    idx === mentionActiveIdx
                      ? 'bg-indigo-600/25 text-white ring-1 ring-indigo-500/40'
                      : 'text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  <span className="font-medium truncate">@{mc.label}</span>
                  {mc.sub && <span className="text-[10px] text-slate-400 ml-2 truncate">{mc.sub}</span>}
                </button>
              ))}
            </div>
          )}

          {/* Emoji Picker Popover */}
          {showEmojiPicker && (
            <div className="absolute bottom-full left-4 mb-1 w-72 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl p-2.5 z-30">
              <div className="grid grid-cols-8 gap-1">
                {COMPOSER_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => {
                      setText((prev) => `${prev}${em}`);
                      setShowEmojiPicker(false);
                      textareaRef.current?.focus();
                    }}
                    className="p-1.5 rounded-lg hover:bg-slate-800 text-base cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Reply Quote Bar */}
          {replyTarget && (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-950/90 border border-slate-800 text-xs">
              <div className="flex items-center gap-2 min-w-0 text-slate-300">
                <Reply className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span className="font-medium shrink-0">
                  {localizeText(replyTarget.senderName)}
                  {l('：', ': ')}
                </span>
                <span className="truncate text-slate-400">
                  {(replyTarget.text ? localizeText(replyTarget.text) : '') ||
                    (replyTarget.attachments?.length
                      ? `[${replyTarget.attachments[0]!.filename}]`
                      : replyTarget.card?.header.title ?? '...')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setReplyTarget(null)}
                className="text-slate-400 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Pending Staged Attachments Tray (from Paste / Picker / Drag-Drop) */}
          {pendingAttachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pendingAttachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs"
                >
                  {att.kind === 'image' ? (
                    <img
                      src={resolveMediaUrl(att.url)}
                      alt={att.filename}
                      className="w-8 h-8 rounded object-cover"
                    />
                  ) : (
                    <Paperclip className="w-3.5 h-3.5 text-indigo-400" />
                  )}
                  <div className="max-w-[140px]">
                    <div className="text-[11px] text-slate-200 truncate">{att.filename}</div>
                    <div className="text-[9px] text-slate-500">{formatFileSize(att.sizeBytes)}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))
                    }
                    className="text-slate-400 hover:text-rose-400 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Composer Toolbar Row (Media + Emoji + Voice + Plugin Slots) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*,video/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) void handleFilesSelected(e.target.files, false);
                  e.target.value = '';
                }}
              />
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) void handleFilesSelected(e.target.files, false);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => setShowEmojiPicker((v) => !v)}
                title={l('插入表情', 'Emoji')}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <Smile className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => imageInputRef.current?.click()}
                title={l('发送图片或视频（也支持 ⌘V 粘贴截图）', 'Send image or video (or paste with ⌘V)')}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
              >
                <ImageIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                title={l('上传文件（PDF / Word / Excel / 音视频 / 压缩包，最大 25MB）', 'Attach files (up to 25MB)')}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
              >
                <Paperclip className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void handleToggleVoiceRecord()}
                title={recordingVoice ? l('停止并发送语音', 'Stop & send voice note') : l('录制语音消息', 'Record voice message')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs cursor-pointer transition ${
                  recordingVoice
                    ? 'bg-rose-600 text-white animate-pulse'
                    : 'hover:bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {recordingVoice ? (
                  <>
                    <Square className="w-3 h-3 fill-current" />
                    <span className="font-mono text-[11px]">
                      {l('录音中', 'Rec')} {String(Math.floor(recordingSec / 60)).padStart(2, '0')}:
                      {String(recordingSec % 60).padStart(2, '0')}
                    </span>
                  </>
                ) : (
                  <Mic className="w-4 h-4" />
                )}
              </button>

              {composerSlots.length > 0 && <span className="h-4 w-px bg-slate-800 mx-1" />}

              {composerSlots.map((slot) => (
                <button
                  key={`${slot.pluginId}:${slot.id}`}
                  type="button"
                  onClick={() => handleSlotClick(slot)}
                  title={localizeSlotLabel(slot.id, slot.label)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-700/80 text-[11px] text-slate-200 cursor-pointer"
                >
                  {slot.icon === 'stamp' ? (
                    <Stamp className="w-3 h-3 text-amber-400" />
                  ) : slot.icon === 'check-square' ? (
                    <CheckSquare className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Sparkles className="w-3 h-3 text-indigo-400" />
                  )}
                  {localizeSlotLabel(slot.id, slot.label)}
                </button>
              ))}
            </div>

            <span className="hidden xl:inline text-[10px] text-slate-500 shrink-0">
              {uploading
                ? l('正在上传文件…', 'Uploading...')
                : l('Enter 发送 · Shift+Enter 换行 · ⌘V 贴图 · 拖拽传文件', 'Enter send · Shift+Enter newline · Paste/Drop files')}
            </span>
          </div>

          {/* Multi-line Composer Input */}
          <form onSubmit={handleSend} className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              rows={2}
              value={text}
              onChange={(e) => handleTextChange(e.target.value)}
              onPaste={handlePaste}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
                lastCompositionEndAtRef.current = performance.now();
              }}
              onKeyDown={(e) => {
                if (mentionCandidates.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionActiveIdx((i) => (i + 1) % mentionCandidates.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionActiveIdx((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setMentionQuery(null);
                    setMentionActiveIdx(0);
                    return;
                  }
                  if (e.key === 'Tab') {
                    e.preventDefault();
                    const picked = mentionCandidates[mentionActiveIdx] ?? mentionCandidates[0];
                    if (picked) insertMention(picked.label);
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  // Guard against key-repeat AND macOS/Safari WKWebView IME compositionend -> Enter race
                  const justFinishedIme = performance.now() - lastCompositionEndAtRef.current < 80;
                  if (
                    e.repeat ||
                    isComposingRef.current ||
                    e.nativeEvent.isComposing ||
                    e.nativeEvent.keyCode === 229 ||
                    justFinishedIme
                  ) {
                    return;
                  }
                  if (mentionCandidates.length > 0) {
                    e.preventDefault();
                    const picked = mentionCandidates[mentionActiveIdx] ?? mentionCandidates[0];
                    if (picked) insertMention(picked.label);
                    return;
                  }
                  e.preventDefault();
                  e.stopPropagation();
                  void handleSend();
                }
              }}
              placeholder={
                activeChannel?.type === 'direct'
                  ? l(
                      `发消息给 ${localizeText(activeChannel.name)}...`,
                      `Message ${localizeText(activeChannel.name)}...`
                    )
                  : l(
                      `在「${activeChannel?.name ? localizeText(activeChannel.name) : '群聊'}」中发言，输入 @ 提及成员...`,
                      `Message ${activeChannel?.name ? localizeText(activeChannel.name) : 'group'} (type @ to mention)...`
                    )
              }
              className="flex-1 resize-none rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-sm text-white focus:outline-none focus:border-indigo-500 max-h-36"
            />
            <button
              type="submit"
              disabled={sending || uploading || (!text.trim() && pendingAttachments.length === 0)}
              className="keep-white self-end px-3.5 sm:px-4 h-10 sm:h-11 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
            >
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}{' '}
              {l('发送', 'Send')}
            </button>
          </form>
        </div>
      </div>

      {/* Group Call Member Picker Modal */}
      {callPickerType && activeChannel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                {callPickerType === 'audio' ? (
                  <Phone className="w-4 h-4 text-emerald-400" />
                ) : (
                  <Video className="w-4 h-4 text-indigo-400" />
                )}
                {callPickerType === 'audio'
                  ? l('发起群语音呼叫', 'Start Group Voice Call')
                  : l('发起群视频呼叫', 'Start Group Video Call')}
              </div>
              <button
                type="button"
                onClick={() => setCallPickerType(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>
                  {l('选择要振铃呼叫的群成员（进入通话后仍可继续呼叫他人）：', 'Select members to ring (you can invite more mid-call):')}
                </span>
              </div>
              <div className="max-h-60 overflow-y-auto space-y-1.5">
                {candidates
                  .filter(
                    (u) =>
                      u.id !== currentUserId &&
                      (activeChannel.memberIds.includes('*') ||
                        activeChannel.memberIds.includes(u.id))
                  )
                  .map((u) => {
                    const checked = callSelectedIds.includes(u.id);
                    return (
                      <label
                        key={u.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/70 hover:bg-slate-800/70 border border-slate-800 text-xs cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setCallSelectedIds((prev) =>
                                checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                              )
                            }
                            className="accent-emerald-500"
                          />
                          <span className="font-medium text-white truncate">{u.displayName}</span>
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">@{u.username}</span>
                      </label>
                    );
                  })}
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setCallSelectedIds(
                        candidates
                          .filter(
                            (u) =>
                              u.id !== currentUserId &&
                              (activeChannel.memberIds.includes('*') ||
                                activeChannel.memberIds.includes(u.id))
                          )
                          .map((u) => u.id)
                      )
                    }
                    className="text-indigo-400 hover:underline cursor-pointer"
                  >
                    {l('全选', 'All')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCallSelectedIds([])}
                    className="text-slate-400 hover:underline cursor-pointer"
                  >
                    {l('清空', 'None')}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCallPickerType(null)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                  >
                    {l('取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={startingCall}
                    onClick={() => void handleStartCall(callPickerType, callSelectedIds)}
                    className="keep-white inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {callPickerType === 'audio' ? (
                      <Phone className="w-3.5 h-3.5" />
                    ) : (
                      <Video className="w-3.5 h-3.5" />
                    )}
                    {startingCall
                      ? l('发起中…', 'Starting...')
                      : callSelectedIds.length === 0
                        ? l('仅创建会议', 'Create Meeting Only')
                        : l(`开始呼叫 (${callSelectedIds.length})`, `Call (${callSelectedIds.length})`)}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Group Message Read / Unread Anchored Popover Card (Non-Modal, Native Desktop Feel) */}
      {readDetailPopover && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setReadDetailPopover(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setReadDetailPopover(null);
            }}
          />
          <div
            role="dialog"
            aria-label={l('消息阅读状态详情', 'Message Read Status')}
            style={{
              left: readDetailPopover.x,
              top: readDetailPopover.y,
              transform: readDetailPopover.placement === 'above' ? 'translateY(-100%)' : undefined,
            }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 w-72 rounded-xl border border-slate-700/90 bg-slate-900/98 backdrop-blur-xl shadow-2xl overflow-hidden select-none"
          >
            {/* Compact Header with Segmented Tabs */}
            <div className="px-2.5 py-2 border-b border-slate-800/90 flex items-center justify-between gap-2">
              {readDetailPopover.data && !readDetailPopover.data.showDetail ? (
                <div className="text-xs font-semibold text-slate-100 flex items-center gap-1.5 px-1">
                  <CheckCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  {l('阅读状态', 'Read Status')}
                </div>
              ) : (
                <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-950/75 border border-slate-800/80">
                  <button
                    type="button"
                    onClick={() =>
                      setReadDetailPopover((cur) => (cur ? { ...cur, tab: 'unread' } : cur))
                    }
                    className={`px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer flex items-center gap-1 ${
                      readDetailPopover.tab === 'unread'
                        ? 'bg-amber-500/20 text-amber-300 shadow-xs'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span>{l('未读', 'Unread')}</span>
                    {readDetailPopover.data && (
                      <span className="text-[10px] font-mono opacity-80">
                        {readDetailPopover.data.unreadBy.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setReadDetailPopover((cur) => (cur ? { ...cur, tab: 'read' } : cur))
                    }
                    className={`px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer flex items-center gap-1 ${
                      readDetailPopover.tab === 'read'
                        ? 'bg-emerald-500/20 text-emerald-300 shadow-xs'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span>{l('已读', 'Read')}</span>
                    {readDetailPopover.data && (
                      <span className="text-[10px] font-mono opacity-80">
                        {readDetailPopover.data.readBy.length}
                      </span>
                    )}
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => setReadDetailPopover(null)}
                aria-label={l('关闭', 'Close')}
                className="p-1 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Compact Scrollable Body */}
            <div className="max-h-56 overflow-y-auto p-1.5">
              {readDetailPopover.loading || !readDetailPopover.data ? (
                <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                  <span>{l('加载阅读状态...', 'Loading...')}</span>
                </div>
              ) : !readDetailPopover.data.showDetail ? (
                <div className="px-2.5 py-3 text-center space-y-1">
                  <div className="text-xs font-medium text-slate-200">
                    {l(
                      `已读 ${readDetailPopover.data.readCount} 人 · 未读 ${readDetailPopover.data.unreadCount} 人`,
                      `${readDetailPopover.data.readCount} read · ${readDetailPopover.data.unreadCount} unread`
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {l('管理员已关闭群成员明细展示', 'Member list hidden by admin policy')}
                  </div>
                </div>
              ) : readDetailPopover.tab === 'unread' ? (
                readDetailPopover.data.unreadBy.length === 0 ? (
                  <div className="py-6 flex flex-col items-center justify-center gap-1.5 text-emerald-400 text-xs font-medium">
                    <CheckCheck className="w-4 h-4" />
                    <span>{l('全员已读', 'Everyone has read')}</span>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {readDetailPopover.data.unreadBy.map((u) => (
                      <div
                        key={u.userId}
                        className="px-2 py-1.5 rounded-lg hover:bg-slate-800/70 flex items-center justify-between gap-2 text-xs transition"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div
                            className={`keep-white w-6 h-6 rounded-lg bg-gradient-to-br ${avatarGradient(u.userId)} flex items-center justify-center text-[10px] font-bold text-white shrink-0`}
                          >
                            {initials(u.displayName)}
                          </div>
                          <span className="text-slate-200 truncate font-medium">
                            {u.displayName}
                          </span>
                        </div>
                        <span className="text-[10px] font-mono text-slate-500 shrink-0">
                          @{u.username}
                        </span>
                      </div>
                    ))}
                  </div>
                )
              ) : readDetailPopover.data.readBy.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">
                  {l('暂无人已读', 'No one has read yet')}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {readDetailPopover.data.readBy.map((u) => (
                    <div
                      key={u.userId}
                      className="px-2 py-1.5 rounded-lg hover:bg-slate-800/70 flex items-center justify-between gap-2 text-xs transition"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <div
                          className={`keep-white w-6 h-6 rounded-lg bg-gradient-to-br ${avatarGradient(u.userId)} flex items-center justify-center text-[10px] font-bold text-white shrink-0`}
                        >
                          {initials(u.displayName)}
                        </div>
                        <span className="text-slate-200 truncate font-medium">{u.displayName}</span>
                      </div>
                      <span className="text-[10px] text-slate-500 shrink-0">
                        {formatShortTime(u.readAt, l)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Right-Click Message Context Menu */}
      {contextMenu && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setContextMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setContextMenu(null);
            }}
          />
          <div
            role="menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            className="fixed z-50 w-56 rounded-2xl border border-slate-700/90 bg-slate-900/98 backdrop-blur-xl shadow-2xl p-1.5 space-y-1 select-none"
          >
            {/* Quick Emoji Reaction Bar */}
            <div className="flex items-center justify-between px-1.5 py-1 border-b border-slate-800">
              {QUICK_REACTIONS.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => {
                    void handleToggleReaction(contextMenu.msg.id, em);
                    setContextMenu(null);
                  }}
                  title={l(`表情回应 ${em}`, `React ${em}`)}
                  className="w-7 h-7 rounded-lg hover:bg-slate-800 flex items-center justify-center text-sm transition hover:scale-110 cursor-pointer"
                >
                  {em}
                </button>
              ))}
            </div>

            {/* Quote / Reply */}
            <button
              type="button"
              onClick={() => {
                setReplyTarget(contextMenu.msg);
                setContextMenu(null);
                window.setTimeout(() => textareaRef.current?.focus(), 0);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            >
              <Reply className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>{l('回复 / 引用', 'Reply / Quote')}</span>
            </button>

            {/* Jump to Quoted Original Message (when right-clicking inside a reply quote) */}
            {(contextMenu.quotedMessageId || contextMenu.msg.replyTo?.id) && (
              <button
                type="button"
                onClick={() => {
                  const targetId = contextMenu.quotedMessageId || contextMenu.msg.replyTo?.id;
                  setContextMenu(null);
                  if (targetId) scrollToMessage(targetId);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
              >
                <ArrowUpRight className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>{l('定位到原消息', 'Jump to Quoted Message')}</span>
              </button>
            )}

            {/* Copy Selected Text */}
            {contextMenu.selectedText && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(contextMenu.selectedText);
                  onToast(l('已复制选中文本', 'Copied selected text'));
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{l('复制选中文本', 'Copy Selection')}</span>
              </button>
            )}

            {/* Copy Full Message */}
            {contextMenu.cleanText && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(contextMenu.cleanText);
                  onToast(l('已复制消息全文', 'Copied message text'));
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{l('复制消息', 'Copy Message')}</span>
              </button>
            )}

            {/* Pin / Unpin message as channel banner */}
            <button
              type="button"
              onClick={() => {
                const isPinned = pinnedMessage?.id === contextMenu.msg.id;
                setContextMenu(null);
                void handlePinMessage(isPinned ? null : contextMenu.msg.id);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            >
              <Pin className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>
                {pinnedMessage?.id === contextMenu.msg.id
                  ? l('取消置顶消息', 'Unpin Message')
                  : l('置顶消息', 'Pin Message')}
              </span>
            </button>

            {/* Forward to Colleague / Group */}
            <button
              type="button"
              onClick={() => {
                setForwardTarget({ msg: contextMenu.msg, cleanText: contextMenu.cleanText });
                setForwardQuery('');
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{l('转发消息...', 'Forward...')}</span>
            </button>

            <div className="my-1 border-t border-slate-800/80" />

            {/* Chat-to-Action: Convert Message -> Task / Calendar Event / KB Doc */}
            <button
              type="button"
              onClick={() => {
                const { msg, cleanText } = contextMenu;
                setContextMenu(null);
                const wsId = bootstrap.principal?.workspaceId ?? 'ws_default';
                const sourceUri = `nl://${wsId}/official.im/message/${msg.id}`;
                const chName = activeChannel?.name ? localizeText(activeChannel.name) : l('会话', 'Chat');
                const sender = localizeText(msg.senderName);
                const body = localizeText(cleanText);
                const title = (body || l('群聊转待办', 'Task from Chat')).replace(/\s+/g, ' ').slice(0, 48);
                void invokePluginAction('official.tasks', 'create_task', {
                  title,
                  description: l(
                    `来自「${chName}」${sender} 的消息：\n${body}`,
                    `From "${chName}" by ${sender}:\n${body}`
                  ),
                  priority: 'p1',
                  channelId: activeChannelId,
                  sourceUri,
                })
                  .then(() => {
                    onToast(l('已转为团队待办并建立跨插件溯源关联', 'Converted message to task'));
                    void loadMessages(activeChannelId, true);
                  })
                  .catch((err) => onToast(err instanceof Error ? err.message : String(err), 'error'));
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            >
              <CheckSquare className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>{l('转为团队待办', 'Convert to Task')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const { msg, cleanText } = contextMenu;
                setContextMenu(null);
                const wsId = bootstrap.principal?.workspaceId ?? 'ws_default';
                const sourceUri = `nl://${wsId}/official.im/message/${msg.id}`;
                const chName = activeChannel?.name ? localizeText(activeChannel.name) : l('会话', 'Chat');
                const sender = localizeText(msg.senderName);
                const body = localizeText(cleanText);
                const title = (body || l('团队同步会议', 'Team Sync Meeting')).replace(/\s+/g, ' ').slice(0, 40);
                const startAt = new Date(Date.now() + 3600_000).toISOString();
                const endAt = new Date(Date.now() + 5400_000).toISOString();
                void invokePluginAction('official.calendar', 'create_event', {
                  title,
                  description: l(
                    `由「${chName}」${sender} 的消息发起：\n${body}`,
                    `Scheduled from "${chName}" message by ${sender}:\n${body}`
                  ),
                  startAt,
                  endAt,
                  channelId: activeChannelId,
                  sourceUri,
                })
                  .then(() => {
                    onToast(l('已创建团队日程并发送群邀请卡片', 'Scheduled calendar event'));
                    void loadMessages(activeChannelId, true);
                  })
                  .catch((err) => onToast(err instanceof Error ? err.message : String(err), 'error'));
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            >
              <Calendar className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>{l('转为日程预约', 'Schedule Event')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const { msg, cleanText } = contextMenu;
                setContextMenu(null);
                const wsId = bootstrap.principal?.workspaceId ?? 'ws_default';
                const sourceUri = `nl://${wsId}/official.im/message/${msg.id}`;
                const chName = activeChannel?.name ? localizeText(activeChannel.name) : l('会话', 'Chat');
                const sender = localizeText(msg.senderName);
                const body = localizeText(cleanText);
                const snippet = (body || l('讨论记录', 'Discussion Notes')).replace(/\s+/g, ' ').slice(0, 28);
                const title = l(`会话沉淀 · ${snippet}`, `Chat Notes · ${snippet}`);
                void invokePluginAction('official.docs', 'create_doc', {
                  title,
                  docType: 'richtext',
                  contentMd: l(
                    `# ${title}\n\n- **来源会话**：${chName}\n- **原发送人**：${sender}\n\n## 原文内容\n\n${body}\n`,
                    `# ${title}\n\n- **Source Chat**: ${chName}\n- **Author**: ${sender}\n\n## Original Message\n\n${body}\n`
                  ),
                  sourceUri,
                })
                  .then(() => onToast(l('已沉淀为知识库文档并建立双向关联', 'Saved message as KB document')))
                  .catch((err) => onToast(err instanceof Error ? err.message : String(err), 'error'));
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>{l('沉淀为知识文档', 'Save as KB Doc')}</span>
            </button>

            {/* @Mention Sender in Group */}
            {activeChannel?.type === 'group' && !contextMenu.isSelf && (
              <button
                type="button"
                onClick={() => {
                  appendQuickMention(contextMenu.msg.senderName);
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
              >
                <AtSign className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span className="truncate">
                  {l(
                    `@提及 ${localizeText(contextMenu.msg.senderName)}`,
                    `Mention @${localizeText(contextMenu.msg.senderName)}`
                  )}
                </span>
              </button>
            )}

            {/* Inspect Sender Profile Card */}
            <button
              type="button"
              onClick={() => {
                const { x, y, msg } = contextMenu;
                setContextMenu(null);
                openUserProfilePopover(
                  msg.senderId,
                  msg.senderName,
                  { left: x, right: x + 16, top: y, bottom: y + 16 },
                  { isBot: msg.senderIsBot, botProvider: msg.senderBotProvider }
                );
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            >
              <Users className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="truncate">
                {l(
                  `查看 ${localizeText(contextMenu.msg.senderName)} 资料`,
                  `View ${localizeText(contextMenu.msg.senderName)}'s Profile`
                )}
              </span>
            </button>

            {/* Group Read / Unread Detail */}
            {imSettings.readReceiptsEnabled &&
              contextMenu.isSelf &&
              activeChannel?.type === 'group' &&
              contextMenu.msg.readReceipt && (
                <button
                  type="button"
                  onClick={() => {
                    const mid = contextMenu.msg.id;
                    const anchor = {
                      left: contextMenu.x,
                      right: contextMenu.x + 220,
                      top: contextMenu.y,
                      bottom: contextMenu.y + 24,
                    };
                    setContextMenu(null);
                    void handleInspectReadDetail(mid, anchor);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>{l('查看已读 / 未读明细', 'Read Receipt Details')}</span>
                </button>
              )}

            {/* Recall Message */}
            {contextMenu.canRecall && (
              <div className="pt-1 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    const mid = contextMenu.msg.id;
                    setContextMenu(null);
                    void handleRecallMessage(mid);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl hover:bg-rose-950/70 text-xs text-rose-400 cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{l('撤回消息', 'Recall Message')}</span>
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {/* Forward Message Modal */}
      {forwardTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setForwardTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Share2 className="w-4 h-4 text-emerald-400" />
                {l('转发消息到会话', 'Forward Message')}
              </div>
              <button
                type="button"
                onClick={() => setForwardTarget(null)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-3 py-2 text-xs text-slate-300 line-clamp-3">
                <span className="font-semibold text-indigo-300">
                  {localizeText(forwardTarget.msg.senderName)}
                  {l('：', ': ')}
                </span>
                {(forwardTarget.cleanText ? localizeText(forwardTarget.cleanText) : '') ||
                  forwardTarget.msg.card?.header.title ||
                  forwardTarget.msg.attachments?.[0]?.filename ||
                  '...'}
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={forwardQuery}
                  onChange={(e) => setForwardQuery(e.target.value)}
                  placeholder={l('搜索群聊或同事姓名...', 'Search groups or people...')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 pl-8 pr-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div className="max-h-64 overflow-y-auto space-y-1 pr-0.5">
                {channels
                  .filter(
                    (c) =>
                      !forwardQuery.trim() ||
                      c.name.toLowerCase().includes(forwardQuery.trim().toLowerCase()) ||
                      localizeText(c.name).toLowerCase().includes(forwardQuery.trim().toLowerCase())
                  )
                  .map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      disabled={Boolean(forwardingId)}
                      onClick={() =>
                        void handleForwardMessage({ channelId: c.id, label: localizeText(c.name) })
                      }
                      className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl hover:bg-slate-800 text-left text-xs cursor-pointer disabled:opacity-50"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        {c.type === 'group' ? (
                          <Hash className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        ) : (
                          <Users className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        )}
                        <span className="text-slate-200 truncate">{localizeText(c.name)}</span>
                      </span>
                      <span className="text-[10px] text-indigo-400 shrink-0">
                        {forwardingId === c.id ? l('发送中...', 'Sending...') : l('发送', 'Send')}
                      </span>
                    </button>
                  ))}
                {candidates
                  .filter(
                    (u) =>
                      u.id !== currentUserId &&
                      !channels.some((c) => c.type === 'direct' && c.peerUser?.id === u.id) &&
                      (!forwardQuery.trim() ||
                        u.displayName.toLowerCase().includes(forwardQuery.trim().toLowerCase()) ||
                        u.username.toLowerCase().includes(forwardQuery.trim().toLowerCase()))
                  )
                  .map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      disabled={Boolean(forwardingId)}
                      onClick={() =>
                        void handleForwardMessage({ userId: u.id, label: u.displayName })
                      }
                      className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl hover:bg-slate-800 text-left text-xs cursor-pointer disabled:opacity-50"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        {u.isBot ? (
                          <Bot className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        ) : (
                          <Users className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="text-slate-200 truncate">{u.displayName}</span>
                        <span className="text-[10px] font-mono text-slate-500">@{u.username}</span>
                      </span>
                      <span className="text-[10px] text-indigo-400 shrink-0">
                        {forwardingId === u.id ? l('发送中...', 'Sending...') : l('私聊转发', 'Send DM')}
                      </span>
                    </button>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Anchored Member Profile Card Popover */}
      {profilePopover && (
        <UserProfileCard
          user={profilePopover.user}
          anchor={profilePopover.anchor}
          isSelf={profilePopover.user.id === currentUserId}
          inGroupChat={activeChannel?.type === 'group'}
          onClose={() => setProfilePopover(null)}
          onSendMessage={(uid) => void handleStartDirect(uid)}
          onMention={(name) => appendQuickMention(name)}
          onStartCall={(uid, type) => void handleCallUserFromProfile(uid, type)}
        />
      )}

      {/* Fullscreen Image Lightbox & Inline PDF Preview Modal */}
      <MediaPreviewModal
        image={previewImage}
        pdf={previewPdf}
        onClose={() => {
          setPreviewImage(null);
          setPreviewPdf(null);
        }}
      />
    </div>
  );
}
