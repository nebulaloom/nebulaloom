import type { InteractiveCard } from './cards.js';
import type { PluginManifest, RiskLevel } from './manifest.js';

/** cap:messaging/v1 — Standard messaging capability implemented by IM plugins */
export interface MessagingCapabilityV1 {
  sendTextMessage(input: {
    channelId: string;
    senderId: string;
    senderName?: string;
    text: string;
    replyToId?: string;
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
}

export interface ChatBotDescriptor {
  id: string;
  handle: string;
  name: string;
  description?: string;
  provider: string;
  online: boolean;
  groupTriggerMode: 'mention' | 'all';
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
  onChatMessage(event: ChatBotInboundMessage): Promise<void> | void;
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

export interface AiApprovalTicket {
  ticketId: string;
  sessionId: string;
  actorId: string;
  pluginId: string;
  toolName: string;
  riskLevel: RiskLevel;
  args: Record<string, unknown>;
  summary: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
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
}
