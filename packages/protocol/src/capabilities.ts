import type { InteractiveCard } from './cards.js';
import type { Principal } from './identity.js';
import type { PluginManifest, RiskLevel } from './manifest.js';

export interface MessagingAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'file';
}

/** cap:messaging/v1 — Standard messaging capability implemented by IM plugins */
export interface MessagingCapabilityV1 {
  sendTextMessage(input: {
    channelId: string;
    senderId: string;
    senderName?: string;
    text?: string;
    attachments?: MessagingAttachment[];
    replyToId?: string;
    /** Optional deterministic business idempotency key (DB PRIMARY KEY dedupe across retries & instances). */
    idempotencyKey?: string;
  }): Promise<{ messageId: string; seq: number; createdAt: string }>;

  sendInteractiveCard(input: {
    channelId: string;
    senderId: string;
    senderName?: string;
    card: InteractiveCard;
  }): Promise<{ messageId: string; seq: number; createdAt: string }>;

  updateInteractiveCard(input: {
    cardId: string;
    card: InteractiveCard;
  }): Promise<boolean>;

  listChannelsForUser(userId: string, workspaceId?: string): Promise<
    Array<{
      id: string;
      type: 'direct' | 'group';
      name: string;
      memberIds: string[];
    }>
  >;

  createDirectChannel?(input: {
    userAId: string;
    userBId: string;
    workspaceId?: string;
  }): Promise<{ id: string; type: 'direct'; name: string; memberIds: string[] }>;

  addMembersToChannel?(input: {
    channelId: string;
    memberIds: string[];
    actorName?: string;
  }): Promise<{ id: string; name: string; memberIds: string[] }>;

  removeMemberFromChannel?(input: {
    channelId: string;
    memberId: string;
    actorName?: string;
  }): Promise<{ id: string; name: string; memberIds: string[] }>;

  markMessagesRead?(input: {
    channelId: string;
    readerId: string;
    readerName: string;
    upToMessageId?: string;
  }): Promise<{ channelId: string; markedCount: number; messageIds: string[] }>;

  ensureExternalChannel?(input: {
    channelId?: string;
    type: 'direct' | 'group';
    name: string;
    memberIds: string[];
    createdBy: string;
    hostDomain: string;
    externalDomains?: string[];
    remoteChannelId?: string;
  }): Promise<{ id: string; type: 'direct' | 'group'; name: string; memberIds: string[] }>;

  ingestFederatedMessage?(input: {
    channelId: string;
    senderId: string;
    senderName: string;
    text?: string;
    card?: InteractiveCard;
    attachments?: MessagingAttachment[];
    remoteSeq?: number;
    clientMsgId?: string;
  }): Promise<{ messageId: string; seq: number; createdAt: string; deduplicated?: boolean }>;

  verifyOutboxDeliveryAllowed?(input: {
    eventType: string;
    targetDomain: string;
    payload: Record<string, unknown>;
  }): Promise<{ allow: boolean; code?: string; reason?: string }>;

  onOutboxDeliveryStatus?(input: {
    eventType: string;
    targetDomain: string;
    payload: Record<string, unknown>;
    status: 'delivered' | 'dead';
    code?: string;
    error?: string;
  }): Promise<void>;

  getExternalChannel?(channelId: string): Promise<{
    id: string;
    type: 'direct' | 'group';
    name: string;
    memberIds: string[];
    hostDomain: string;
    externalDomains: string[];
    remoteChannelId: string | null;
  } | null>;
}

export type ChatBotVisibility = 'private' | 'shared' | 'workspace';

export type ChatBotDmPolicy =
  | 'shared'
  | 'owner_only'
  | 'managers'
  | 'allowlist'
  | 'all'
  | 'disabled';

export interface ChatBotDescriptor {
  id: string;
  handle: string;
  name: string;
  description?: string;
  provider: string;
  online: boolean;
  groupTriggerMode: 'mention' | 'all';
  ownerId?: string;
  visibility?: ChatBotVisibility;
  dmPolicy?: ChatBotDmPolicy;
}

export interface ChatBotInboundMessage {
  workspaceId: string;
  channelId: string;
  channelType: 'direct' | 'group';
  channelName: string;
  memberIds: string[];
  messageId: string;
  seq: number;
  senderId: string;
  senderName: string;
  senderUsername: string;
  text: string;
  mentions?: string[];
  replyToId?: string;
  replyToSenderId?: string;
  attachments?: Array<{
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    url: string;
    kind: string;
  }>;
  createdAt: string;
}

/** cap:chat-bots/v1 — First-class conversational bots (e.g. OpenClaw) participating in DMs & Groups */
export interface ChatBotDirectoryCapabilityV1 {
  listBots(workspaceId: string): Promise<ChatBotDescriptor[]>;
  getBotById(botId: string): Promise<ChatBotDescriptor | null>;
  canUserAccessBot?(
    botId: string,
    principal: {
      id: string;
      workspaceId: string;
      roles: string[];
      permissions: string[];
    }
  ): Promise<{ allowed: boolean; reason?: string }>;
  canUserDirectChat?(
    botId: string,
    principal: {
      id: string;
      workspaceId: string;
      roles: string[];
      permissions: string[];
    }
  ): Promise<{ allowed: boolean; reason?: string }>;
  onChatMessage(event: ChatBotInboundMessage): Promise<void> | void;
}

/** cap:rtc/v1 — Pluggable real-time audio/video/screen-share engine (WebRTC P2P, TyTalk, custom SFU, etc.) */
export interface RtcCapabilityV1 {
  readonly providerId: string;
  readonly providerName: string;
  readonly supportsP2P?: boolean;
  readonly supportsScreenShare?: boolean;
  createRoom(input: {
    workspaceId: string;
    title: string;
    creatorId: string;
    creatorName: string;
    channelId?: string;
    mode?: 'audio' | 'video';
    inviteeUserIds?: string[];
  }): Promise<{
    meetingId: string;
    roomId: string;
    providerId: string;
    title: string;
    status: 'active' | 'ended';
    joinUrl?: string;
  }>;
  getRoomStatus(input: {
    workspaceId: string;
    meetingId: string;
  }): Promise<{
    meetingId: string;
    roomId: string;
    providerId: string;
    title: string;
    status: 'active' | 'ended';
    participantCount: number;
  } | null>;
  endRoom(input: {
    workspaceId: string;
    meetingId: string;
    actorId: string;
    reason?: string;
  }): Promise<{ ok: boolean; status: 'ended' }>;
  listActiveRooms(workspaceId: string): Promise<
    Array<{
      meetingId: string;
      roomId: string;
      providerId: string;
      title: string;
      channelId?: string;
      participantCount: number;
    }>
  >;
}

/** cap:docs/v1 — Standard collaborative knowledge base & multi-format document capability */
export interface DocsCapabilityV1 {
  listSpaces(workspaceId: string): Promise<
    Array<{
      id: string;
      name: string;
      description?: string;
    }>
  >;
  createDocument(input: {
    workspaceId: string;
    spaceId?: string;
    parentId?: string | null;
    title: string;
    docType?: 'rich_text' | 'sheet' | 'pdf';
    contentMarkdown?: string;
    contentHtml?: string;
    authorId: string;
    authorName?: string;
  }): Promise<{
    id: string;
    spaceId: string;
    title: string;
    docType: string;
    uri: string;
    route: string;
  }>;
  getDocument(input: {
    workspaceId: string;
    docId: string;
    principal?: Principal;
  }): Promise<{
    id: string;
    spaceId: string;
    title: string;
    docType: string;
    summaryText?: string;
    uri: string;
    route: string;
    updatedAt: string;
  } | null>;
  appendContent?(input: {
    workspaceId: string;
    docId: string;
    markdown: string;
    authorId: string;
    principal?: Principal;
  }): Promise<{ ok: boolean; version: number }>;
  searchDocuments(input: {
    workspaceId: string;
    query: string;
    limit?: number;
    principal?: Principal;
  }): Promise<
    Array<{
      id: string;
      spaceId: string;
      title: string;
      docType: string;
      snippet?: string;
      uri: string;
      route: string;
    }>
  >;
}

/** cap:tasks/v1 — Standard collaborative tasks & Kanban capability */
export interface TasksCapabilityV1 {
  createTask(input: {
    idempotencyKey?: string;
    workspaceId: string;
    title: string;
    description?: string;
    assigneeId?: string;
    assigneeName?: string;
    priority?: 'low' | 'medium' | 'high' | 'urgent';
    dueDate?: string;
    creatorId: string;
    creatorName?: string;
    sourceUri?: string;
    channelId?: string;
  }): Promise<{
    id: string;
    reused?: boolean;
    title: string;
    status: string;
    uri: string;
    route: string;
  }>;
  listTasks(input: {
    workspaceId: string;
    status?: string;
    assigneeId?: string;
    limit?: number;
  }): Promise<
    Array<{
      id: string;
      title: string;
      status: string;
      priority: string;
      assigneeId?: string | null;
      dueDate?: string | null;
      uri: string;
    }>
  >;
  updateTaskStatus(input: {
    workspaceId: string;
    taskId: string;
    status: 'todo' | 'in_progress' | 'done';
    actorId: string;
  }): Promise<{ id: string; status: string }>;
}

/** cap:calendar/v1 — Standard calendar & availability capability (implemented by calendar plugins) */
export interface CalendarCapabilityV1 {
  createEvent(input: {
    workspaceId: string;
    title: string;
    startAt: string;
    endAt: string;
    organizerId: string;
    attendeeIds?: string[];
    description?: string;
    location?: string;
    meetingUrl?: string;
    sourceUri?: string;
  }): Promise<{ id: string; title: string; startAt: string; endAt: string; uri: string }>;
  listEvents(input: {
    workspaceId: string;
    userId: string;
    fromIso: string;
    toIso: string;
  }): Promise<
    Array<{
      id: string;
      title: string;
      startAt: string;
      endAt: string;
      status: string;
      uri: string;
    }>
  >;
}

/** cap:mail/v1 — Standard IMAP/SMTP mail bridge capability (implemented by mail plugins) */
export interface MailCapabilityV1 {
  isConfigured(workspaceId: string, userId?: string): Promise<boolean>;
  sendMail(input: {
    workspaceId: string;
    actorId: string;
    to: string[];
    cc?: string[];
    subject: string;
    text?: string;
    html?: string;
    attachmentBlobIds?: string[];
  }): Promise<{ messageId: string; sentAt: string }>;
}

/** cap:notify/v1 — Unified multi-channel notification router */
export interface NotificationCapabilityV1 {
  notify(input: {
    workspaceId: string;
    userIds: string[];
    title: string;
    body: string;
    category: 'chat' | 'docs' | 'task' | 'approval' | 'calendar' | 'mail' | 'rtc' | 'system';
    resourceUri?: string;
    route?: string;
    priority?: 'low' | 'normal' | 'high';
  }): Promise<{ delivered: number }>;
}

/** Audit log entry with tamper-evident hash chain */
export interface AuditLogEntry {
  id: string;
  timestamp: string;
  workspaceId: string;
  actorId: string;
  actorType: string;
  pluginId?: string;
  action: string;
  resource?: string;
  decision: 'allow' | 'deny' | 'pending_approval' | 'error';
  reason?: string;
  metadata?: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export interface RealtimeEvent {
  /** Monotonically increasing durable sequence number (present on all non-ephemeral events) */
  eventSeq?: number;
  topic: string;
  pluginId: string;
  workspaceId: string;
  targetUserIds?: string[];
  payload: unknown;
  timestamp: string;
  /** High-frequency transient signals (presence/typing/cursor) that skip durable journal storage */
  ephemeral?: boolean;
}

export type PluginLifecycleStatus =
  | 'installed'
  | 'enabled'
  | 'disabled'
  | 'quarantined'
  | 'error';

export interface InstalledPluginRecord {
  manifest: PluginManifest;
  status: PluginLifecycleStatus;
  grantedPermissions: string[];
  grantedHosts: string[];
  signedBy?: string;
  signatureValid: boolean;
  licenseStatus: 'not-required' | 'valid' | 'missing' | 'invalid' | 'expired';
  licenseDetails?: {
    orgId: string;
    plan: string;
    maxSeats: number;
    expiresAt: string;
  };
  schemaName?: string;
  installedAt: string;
  updatedAt: string;
  lastError?: string;
  origin: 'official' | 'marketplace' | 'studio' | 'local';
  /** When set, this plugin is installed privately for this user (no admin required) */
  ownerUserId?: string;
  installScope?: 'workspace' | 'personal';
  /** Node-level lifecycle status on the host server (independent of workspace override) */
  serverStatus?: PluginLifecycleStatus;
  /** Workspace-level enabled state for the active workspace (inherits node status when unset) */
  workspaceEnabled?: boolean;
  /** Optional workspace-scoped JSON configuration for this plugin */
  workspaceConfig?: Record<string, unknown>;
  /** Essential core identity/system plugins cannot be disabled at workspace scope */
  essential?: boolean;
}

export interface PermissionDiff {
  addedPermissions: string[];
  removedPermissions: string[];
  addedHosts: string[];
  removedHosts: string[];
  requiresReconsent: boolean;
}

export interface SecurityScanFinding {
  severity: 'info' | 'warning' | 'critical';
  ruleId: string;
  message: string;
  snippet?: string;
}

export interface SecurityScanReport {
  passed: boolean;
  score: number;
  findings: SecurityScanFinding[];
}

export interface AiImpactPreview {
  action: string;
  riskLevel: RiskLevel;
  targetPlugin: string;
  affectedKeys: string[];
  permissionIntersection: string[];
  compensable: boolean;
  compensationNote?: string;
  summary: string;
}

export type AiVerificationStatus = 'accepted' | 'executed' | 'verified' | 'failed' | 'unknown';

export interface AiApprovalTicket {
  ticketId: string;
  sessionId: string;
  workspaceId?: string;
  actorId: string;
  pluginId: string;
  toolName: string;
  riskLevel: RiskLevel;
  args: Record<string, unknown>;
  argsHash?: string;
  correlationId?: string;
  projectId?: string;
  policyRevision?: number;
  impactPreview?: AiImpactPreview;
  summary: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed' | 'invalidated';
  verificationStatus?: AiVerificationStatus;
  verificationDetail?: string;
  createdAt: string;
  expiresAt: string;
}

export interface ModelConfig {
  id: string;
  name: string;
  provider: 'mock-demo' | 'deepseek' | 'openai-compatible' | 'anthropic' | 'ollama';
  baseUrl?: string;
  model: string;
  apiKeySecretRef?: string;
  maxTokens?: number;
  isDefault?: boolean;
  allowSensitiveData?: boolean;
  /** Owning workspace ID (`'__global__'` for server-wide fallback models, or `ws_*` for workspace BYOK) */
  workspaceId?: string;
  scope?: 'global' | 'workspace';
}

/** cap:ai-gateway/v1 — Host-provided neutral AI LLM completion gateway (respects Layer 5 DLP) */
export interface AiGatewayCapabilityV1 {
  listModels(): Array<{
    id: string;
    name: string;
    provider: ModelConfig['provider'];
    model: string;
    isDefault?: boolean;
    allowSensitiveData?: boolean;
  }>;
  completeText(input: {
    modelId?: string;
    systemPrompt?: string;
    userPrompt: string;
    containsSensitiveData?: boolean;
    maxTokens?: number;
  }): Promise<{
    text: string;
    reasoning?: string;
    modelId: string;
    provider: string;
    model: string;
  }>;
}

/** cap:automation/v1 — Programmable cross-plugin workflow & custom data-processing automation hub */
export interface AutomationCapabilityV1 {
  handleWebhookTrigger(input: {
    token: string;
    rawBody: string;
    body: Record<string, unknown>;
    signatureHeader?: string;
    timestampHeader?: string;
  }): Promise<{
    ok: boolean;
    flowId: string;
    flowName: string;
    runId: string;
    status: string;
    output?: unknown;
  }>;
  triggerFlow(input: {
    workspaceId: string;
    flowId: string;
    payload?: Record<string, unknown>;
    actorId: string;
    actorName?: string;
  }): Promise<{
    runId: string;
    status: string;
    output?: unknown;
  }>;
}

/** cap:base/v1 — Multi-dimensional Base / structured table, views & form capability */
export interface BaseCapabilityV1 {
  listTables(workspaceId: string): Promise<
    Array<{
      id: string;
      name: string;
      icon: string;
      description: string;
      recordCount: number;
      uri: string;
      route: string;
    }>
  >;
  createRecord(input: {
    workspaceId: string;
    tableId: string;
    values: Record<string, unknown>;
    actorId: string;
    actorName?: string;
    sourceUri?: string;
  }): Promise<{
    id: string;
    tableId: string;
    title: string;
    uri: string;
    route: string;
  }>;
  queryRecords(input: {
    workspaceId: string;
    tableId: string;
    search?: string;
    limit?: number;
  }): Promise<
    Array<{
      id: string;
      tableId: string;
      values: Record<string, unknown>;
      uri: string;
    }>
  >;
}

/** cap:minutes/v1 — AI Meeting Minutes, transcript & action-item extraction capability */
export interface MinutesCapabilityV1 {
  createMinute(input: {
    workspaceId: string;
    title: string;
    transcriptText?: string;
    segments?: Array<{
      speaker: string;
      startSec?: number;
      text: string;
    }>;
    meetingRoomId?: string;
    calendarEventId?: string;
    channelId?: string;
    sourceUri?: string;
    actorId: string;
    actorName?: string;
    autoSummarize?: boolean;
  }): Promise<{
    id: string;
    title: string;
    summary: string;
    actionItemCount: number;
    uri: string;
    route: string;
  }>;
  listMinutes(input: {
    workspaceId: string;
    limit?: number;
  }): Promise<
    Array<{
      id: string;
      title: string;
      status: string;
      summary: string;
      createdAt: string;
      uri: string;
      route: string;
    }>
  >;
}
