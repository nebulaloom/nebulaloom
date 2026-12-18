import { createHmac, createSign, randomBytes } from 'node:crypto';
import * as http2 from 'node:http2';
import type { RealtimeEvent } from '@nebulaloom/protocol';
import type { SecretVault } from '@nebulaloom/security';
import type { KernelDatabase } from './db.js';

export type PushPlatform = 'android' | 'ios' | 'web' | 'desktop';
export type PushProvider =
  | 'fcm'
  | 'fcm_play'
  | 'apns'
  | 'apns_voip'
  | 'unifiedpush'
  | 'webhook'
  | 'native_fgs';

export interface PushDeviceRecord {
  id: string;
  workspaceId: string;
  userId: string;
  platform: PushPlatform;
  provider: PushProvider;
  pushToken: string;
  deviceName?: string;
  appVersion?: string;
  active: boolean;
  lastSeenAt: string;
  createdAt: string;
}

export interface PushGatewayStoredConfig {
  enabled: boolean;
  fcmProjectId?: string;
  fcmClientEmail?: string;
  fcmPrivateKey?: string;
  apnsKeyId?: string;
  apnsTeamId?: string;
  apnsBundleId?: string;
  apnsPrivateKey?: string;
  apnsSandbox?: boolean;
  webhookUrl?: string;
  webhookSecret?: string;
}

export interface PushGatewayPublicConfig {
  enabled: boolean;
  fcmConfigured: boolean;
  fcmProjectId: string;
  fcmClientEmail: string;
  apnsConfigured: boolean;
  apnsKeyId: string;
  apnsTeamId: string;
  apnsBundleId: string;
  apnsSandbox: boolean;
  webhookConfigured: boolean;
  webhookUrl: string;
  hasWebhookSecret: boolean;
}

export interface PushGatewayConfigPatch {
  enabled?: boolean;
  fcmServiceAccountJson?: string;
  fcmProjectId?: string;
  fcmClientEmail?: string;
  fcmPrivateKey?: string;
  clearFcm?: boolean;
  apnsKeyId?: string;
  apnsTeamId?: string;
  apnsBundleId?: string;
  apnsPrivateKey?: string;
  apnsSandbox?: boolean;
  clearApns?: boolean;
  webhookUrl?: string;
  webhookSecret?: string;
  clearWebhook?: boolean;
}

export interface PushNotificationEnvelope {
  kind: 'call_incoming' | 'call_ended' | 'message' | 'approval' | 'test';
  priority: 'high' | 'normal';
  ttlSeconds: number;
  title: string;
  body: string;
  route?: string;
  silent?: boolean;
  data: Record<string, string>;
}

type PlayWake = { instanceId: string; eventSeq: number; topic: string };

export interface PushDeliveryDetail {
  deviceId: string;
  provider: PushProvider;
  platform: PushPlatform;
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

interface PushDeviceRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  user_id: string;
  platform: string;
  provider: string;
  push_token: string;
  device_name: string | null;
  app_version: string | null;
  active: boolean;
  last_seen_at: Date | string;
  created_at: Date | string;
}

const VAULT_PUSH_CONFIG_KEY = 'core.push_gateway.config.v1';

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function isoString(v: Date | string): string {
  return typeof v === 'string' ? v : v.toISOString();
}

/**
 * NebulaLoom Multi-Channel Push Gateway (Stage 2)
 *
 * Self-hostable, zero-external-SDK push dispatcher supporting:
 *  - Android Native Foreground Keep-Alive registration (`native_fgs`, zero-Google out-of-the-box)
 *  - FCM HTTP v1 (Google Service Account RS256 OAuth2 -> high-priority data/call push)
 *  - APNs HTTP/2 (Apple .p8 ES256 JWT -> alert + VoIP PushKit)
 *  - UnifiedPush (ntfy / Gotify / NextPush per-device HTTP endpoint)
 *  - Custom Enterprise Push Relay Webhook (HMAC-SHA256 signed JSON)
 */
export class PushGatewayService {
  private readonly db: KernelDatabase;
  private readonly vault: SecretVault;
  private readonly fetchFn: typeof fetch;
  private config: PushGatewayStoredConfig = { enabled: true };
  private fcmTokenCache: { token: string; expiresAt: number } | null = null;
  private apnsJwtCache: { jwt: string; expiresAt: number } | null = null;

  constructor(
    db: KernelDatabase,
    vault: SecretVault,
    options?: { fetchFn?: typeof fetch }
  ) {
    this.db = db;
    this.vault = vault;
    this.fetchFn = options?.fetchFn ?? fetch;
  }

  async init(): Promise<void> {
    try {
      const raw = await this.vault.getSecret('core', VAULT_PUSH_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PushGatewayStoredConfig>;
        this.config = { enabled: true, ...parsed };
      }
    } catch {
      this.config = { enabled: true };
    }
  }

  getPublicConfig(): PushGatewayPublicConfig {
    return {
      enabled: this.config.enabled !== false,
      fcmConfigured: Boolean(
        this.config.fcmProjectId && this.config.fcmClientEmail && this.config.fcmPrivateKey
      ),
      fcmProjectId: this.config.fcmProjectId ?? '',
      fcmClientEmail: this.config.fcmClientEmail ?? '',
      apnsConfigured: Boolean(
        this.config.apnsKeyId &&
          this.config.apnsTeamId &&
          this.config.apnsBundleId &&
          this.config.apnsPrivateKey
      ),
      apnsKeyId: this.config.apnsKeyId ?? '',
      apnsTeamId: this.config.apnsTeamId ?? '',
      apnsBundleId: this.config.apnsBundleId ?? '',
      apnsSandbox: Boolean(this.config.apnsSandbox),
      webhookConfigured: Boolean(this.config.webhookUrl),
      webhookUrl: this.config.webhookUrl ?? '',
      hasWebhookSecret: Boolean(this.config.webhookSecret),
    };
  }

  async updateConfig(patch: PushGatewayConfigPatch): Promise<PushGatewayPublicConfig> {
    const next: PushGatewayStoredConfig = { ...this.config };

    if (typeof patch.enabled === 'boolean') {
      next.enabled = patch.enabled;
    }

    if (patch.clearFcm) {
      delete next.fcmProjectId;
      delete next.fcmClientEmail;
      delete next.fcmPrivateKey;
    } else if (patch.fcmServiceAccountJson?.trim()) {
      let sa: { project_id?: string; client_email?: string; private_key?: string };
      try {
        sa = JSON.parse(patch.fcmServiceAccountJson.trim()) as typeof sa;
      } catch {
        throw new Error('FCM Service Account JSON 格式无效');
      }
      if (!sa.project_id || !sa.client_email || !sa.private_key) {
        throw new Error('FCM Service Account JSON 缺少 project_id / client_email / private_key');
      }
      next.fcmProjectId = sa.project_id.trim();
      next.fcmClientEmail = sa.client_email.trim();
      next.fcmPrivateKey = sa.private_key.replace(/\\n/g, '\n');
    } else {
      if (patch.fcmProjectId !== undefined) next.fcmProjectId = patch.fcmProjectId.trim() || undefined;
      if (patch.fcmClientEmail !== undefined) next.fcmClientEmail = patch.fcmClientEmail.trim() || undefined;
      if (patch.fcmPrivateKey !== undefined && patch.fcmPrivateKey.trim()) {
        next.fcmPrivateKey = patch.fcmPrivateKey.replace(/\\n/g, '\n');
      }
    }

    if (patch.clearApns) {
      delete next.apnsKeyId;
      delete next.apnsTeamId;
      delete next.apnsBundleId;
      delete next.apnsPrivateKey;
      delete next.apnsSandbox;
    } else {
      if (patch.apnsKeyId !== undefined) next.apnsKeyId = patch.apnsKeyId.trim() || undefined;
      if (patch.apnsTeamId !== undefined) next.apnsTeamId = patch.apnsTeamId.trim() || undefined;
      if (patch.apnsBundleId !== undefined) next.apnsBundleId = patch.apnsBundleId.trim() || undefined;
      if (patch.apnsPrivateKey !== undefined && patch.apnsPrivateKey.trim()) {
        next.apnsPrivateKey = patch.apnsPrivateKey.replace(/\\n/g, '\n');
      }
      if (typeof patch.apnsSandbox === 'boolean') next.apnsSandbox = patch.apnsSandbox;
    }

    if (patch.clearWebhook) {
      delete next.webhookUrl;
      delete next.webhookSecret;
    } else {
      if (patch.webhookUrl !== undefined) {
        const cleaned = patch.webhookUrl.trim();
        if (cleaned && !/^https?:\/\//i.test(cleaned)) {
          throw new Error('Push Webhook URL 必须以 http:// 或 https:// 开头');
        }
        next.webhookUrl = cleaned || undefined;
      }
      if (patch.webhookSecret !== undefined) {
        next.webhookSecret = patch.webhookSecret.trim() || undefined;
      }
    }

    this.config = next;
    this.fcmTokenCache = null;
    this.apnsJwtCache = null;
    await this.vault.setSecret('core', VAULT_PUSH_CONFIG_KEY, JSON.stringify(next));
    return this.getPublicConfig();
  }

  private rowToDevice(row: PushDeviceRow): PushDeviceRecord {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      userId: row.user_id,
      platform: row.platform as PushPlatform,
      provider: row.provider as PushProvider,
      pushToken: row.push_token,
      deviceName: row.device_name ?? undefined,
      appVersion: row.app_version ?? undefined,
      active: Boolean(row.active),
      lastSeenAt: isoString(row.last_seen_at),
      createdAt: isoString(row.created_at),
    };
  }

  async registerDevice(input: {
    workspaceId: string;
    userId: string;
    platform: PushPlatform;
    provider: PushProvider;
    pushToken: string;
    deviceName?: string;
    appVersion?: string;
  }): Promise<PushDeviceRecord> {
    const token = input.pushToken.trim();
    if (!token) {
      throw new Error('pushToken is required');
    }
    if (token.length > 2048) {
      throw new Error('pushToken exceeds maximum length');
    }
    const id = `pdev_${randomBytes(8).toString('hex')}`;
    const rows = await this.db.coreQuery<PushDeviceRow>(
      `INSERT INTO core_push_devices
       (id, workspace_id, user_id, platform, provider, push_token, device_name, app_version, active, last_seen_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, NOW(), NOW())
       ON CONFLICT (workspace_id, provider, push_token)
       DO UPDATE SET
         user_id = EXCLUDED.user_id,
         platform = EXCLUDED.platform,
         device_name = COALESCE(EXCLUDED.device_name, core_push_devices.device_name),
         app_version = COALESCE(EXCLUDED.app_version, core_push_devices.app_version),
         active = TRUE,
         last_seen_at = NOW()
       RETURNING *`,
      [
        id,
        input.workspaceId,
        input.userId,
        input.platform,
        input.provider,
        token,
        input.deviceName?.trim() || null,
        input.appVersion?.trim() || null,
      ]
    );
    return this.rowToDevice(rows[0]!);
  }

  async unregisterDevice(params: {
    workspaceId: string;
    userId: string;
    deviceId?: string;
    pushToken?: string;
  }): Promise<number> {
    if (params.deviceId) {
      const rows = await this.db.coreQuery<{ id: string }>(
        `DELETE FROM core_push_devices
         WHERE workspace_id = $1 AND user_id = $2 AND id = $3
         RETURNING id`,
        [params.workspaceId, params.userId, params.deviceId]
      );
      return rows.length;
    }
    if (params.pushToken) {
      const rows = await this.db.coreQuery<{ id: string }>(
        `DELETE FROM core_push_devices
         WHERE workspace_id = $1 AND user_id = $2 AND push_token = $3
         RETURNING id`,
        [params.workspaceId, params.userId, params.pushToken.trim()]
      );
      return rows.length;
    }
    return 0;
  }

  async listUserDevices(workspaceId: string, userId: string): Promise<PushDeviceRecord[]> {
    const rows = await this.db.coreQuery<PushDeviceRow>(
      `SELECT * FROM core_push_devices
       WHERE workspace_id = $1 AND user_id = $2 AND active = TRUE
       ORDER BY last_seen_at DESC`,
      [workspaceId, userId]
    );
    return rows.map((r) => this.rowToDevice(r));
  }

  private async findTargetDevices(
    workspaceId: string,
    targetUserIds: string[]
  ): Promise<PushDeviceRecord[]> {
    if (targetUserIds.length === 0) return [];
    const rows = await this.db.coreQuery<PushDeviceRow>(
      `SELECT * FROM core_push_devices
       WHERE workspace_id = $1 AND user_id = ANY($2::text[]) AND active = TRUE`,
      [workspaceId, targetUserIds]
    );
    return rows.map((r) => this.rowToDevice(r));
  }

  private async deactivateDevice(deviceId: string): Promise<void> {
    await this.db
      .coreQuery(`UPDATE core_push_devices SET active = FALSE WHERE id = $1`, [deviceId])
      .catch(() => {});
  }

  /**
   * Automatically translates durable kernel realtime events into mobile push payloads.
   * Fire-and-forget safe: never blocks live WebSocket broadcast.
   */
  handleRealtimeEvent(event: RealtimeEvent, instanceId?: string): void {
    if (this.config.enabled === false || event.ephemeral) return;
    const p = (event.payload ?? {}) as Record<string, unknown>;

    let targetUserIds: string[] = [];
    let envelope: PushNotificationEnvelope | null = null;

    if (event.topic === 'rtc.call.incoming' && typeof p.calleeId === 'string') {
      targetUserIds = [p.calleeId];
      const inviterName = String(p.inviterName ?? '同事');
      const callType = String(p.callType ?? p.mediaType ?? 'video');
      const mediaLabel = callType === 'audio' ? '语音通话' : '视频通话';
      const roomName = String(p.roomName ?? mediaLabel);
      const providerPluginId = String(p.providerPluginId ?? 'official.rtc-tytalk');
      envelope = {
        kind: 'call_incoming',
        priority: 'high',
        ttlSeconds: 35,
        title: `${inviterName} 邀请你加入${mediaLabel}`,
        body: roomName,
        route: p.channelId ? '/im' : providerPluginId === 'official.rtc-p2p' ? '/rtc-p2p' : '/tytalk',
        data: {
          type: 'call_incoming',
          providerPluginId,
          inviteId: String(p.inviteId ?? ''),
          meetingId: String(p.meetingId ?? ''),
          roomId: String(p.roomId ?? ''),
          roomName,
          callType,
          inviterId: String(p.inviterId ?? ''),
          inviterName,
          channelId: String(p.channelId ?? ''),
          eventSeq: String(event.eventSeq ?? ''),
        },
      };
    } else if (
      event.topic === 'rtc.call.cancelled' ||
      event.topic === 'rtc.call.missed' ||
      event.topic === 'rtc.call.answered' ||
      event.topic === 'rtc.call.declined' ||
      event.topic === 'rtc.tytalk.ended' ||
      event.topic === 'rtc.p2p.ended'
    ) {
      const explicitTargets = Array.isArray(event.targetUserIds) ? event.targetUserIds : [];
      if (explicitTargets.length === 0 && typeof p.calleeId === 'string') {
        targetUserIds = [p.calleeId];
      } else {
        targetUserIds = explicitTargets;
      }
      if (targetUserIds.length > 0) {
        envelope = {
          kind: 'call_ended',
          priority: 'high',
          ttlSeconds: 30,
          title: '通话已结束',
          body: String(p.roomName ?? ''),
          silent: true,
          data: {
            type: 'call_ended',
            reason: event.topic,
            inviteId: String(p.inviteId ?? ''),
            meetingId: String(p.meetingId ?? p.id ?? ''),
            roomId: String(p.roomId ?? ''),
            eventSeq: String(event.eventSeq ?? ''),
          },
        };
      }
    } else if (event.topic === 'im.message.created') {
      const senderId = typeof p.senderId === 'string' ? p.senderId : '';
      const rawTargets = Array.isArray(event.targetUserIds) ? event.targetUserIds : [];
      targetUserIds = rawTargets.filter((uid) => uid && uid !== senderId);
      if (targetUserIds.length > 0) {
        const senderName = String(p.senderName ?? '新消息');
        const text = String(p.text ?? '').trim() || '[富媒体/卡片消息]';
        envelope = {
          kind: 'message',
          priority: 'high',
          ttlSeconds: 3600,
          title: senderName,
          body: text.slice(0, 140),
          route: '/im',
          data: {
            type: 'message',
            channelId: String(p.channelId ?? ''),
            messageId: String(p.id ?? ''),
            senderId,
            senderName,
            eventSeq: String(event.eventSeq ?? ''),
          },
        };
      }
    } else if (event.topic === 'oa.approval') {
      const rawTargets = Array.isArray(event.targetUserIds) ? event.targetUserIds : [];
      targetUserIds = rawTargets;
      if (targetUserIds.length > 0) {
        envelope = {
          kind: 'approval',
          priority: 'normal',
          ttlSeconds: 3600,
          title: 'OA 审批状态更新',
          body: String(p.title ?? p.approvalId ?? '请及时处理审批单'),
          route: '/oa',
          data: {
            type: 'approval',
            approvalId: String(p.approvalId ?? p.id ?? ''),
            eventSeq: String(event.eventSeq ?? ''),
          },
        };
      }
    }

    if (!envelope || targetUserIds.length === 0) return;
    // Never put Play metadata in the shared envelope: other relays serialize it verbatim.
    const wake = instanceId && event.eventSeq && event.eventSeq > 0
      ? { instanceId, eventSeq: event.eventSeq, topic: event.topic } : undefined;
    void this.dispatchToUsers(event.workspaceId, targetUserIds, envelope, wake).catch(() => {});
  }

  async sendTestPush(params: {
    workspaceId: string;
    userId: string;
    title?: string;
    body?: string;
  }): Promise<{ sent: number; failed: number; skipped: number; details: PushDeliveryDetail[] }> {
    return this.dispatchToUsers(params.workspaceId, [params.userId], {
      kind: 'test',
      priority: 'high',
      ttlSeconds: 60,
      title: params.title?.trim() || 'NebulaLoom 推送通道测试',
      body: params.body?.trim() || '如果你看到这条通知，说明移动端推送网关配置成功！',
      route: '/settings',
      data: {
        type: 'test',
        ts: String(Date.now()),
      },
    });
  }

  async dispatchToUsers(
    workspaceId: string,
    userIds: string[],
    envelope: PushNotificationEnvelope,
    playWake?: PlayWake
  ): Promise<{ sent: number; failed: number; skipped: number; details: PushDeliveryDetail[] }> {
    const devices = await this.findTargetDevices(workspaceId, userIds);
    const details: PushDeliveryDetail[] = [];

    if (this.config.webhookUrl && devices.length === 0) {
      try {
        await this.deliverWebhookRelay(this.config.webhookUrl, null, userIds, envelope);
        details.push({
          deviceId: 'global-webhook-relay',
          provider: 'webhook',
          platform: 'android',
          ok: true,
        });
      } catch (err) {
        details.push({
          deviceId: 'global-webhook-relay',
          provider: 'webhook',
          platform: 'android',
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await Promise.all(
      devices.map(async (device) => {
        if (device.provider === 'native_fgs') {
          if (this.config.webhookUrl) {
            try {
              await this.deliverWebhookRelay(
                this.config.webhookUrl,
                device,
                [device.userId],
                envelope
              );
              details.push({
                deviceId: device.id,
                provider: 'webhook',
                platform: device.platform,
                ok: true,
              });
            } catch (err) {
              details.push({
                deviceId: device.id,
                provider: 'webhook',
                platform: device.platform,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          } else {
            details.push({
              deviceId: device.id,
              provider: device.provider,
              platform: device.platform,
              ok: true,
              skipped: true,
            });
          }
          return;
        }

        try {
          if (device.provider === 'fcm_play' && (!playWake || device.platform !== 'android')) {
            details.push({ deviceId: device.id, provider: device.provider, platform: device.platform, ok: true, skipped: true });
            return;
          }
          if (device.provider === 'fcm' || device.provider === 'fcm_play') {
            await this.deliverFcm(device, envelope, device.provider === 'fcm_play' ? playWake : undefined);
          } else if (device.provider === 'apns' || device.provider === 'apns_voip') {
            await this.deliverApns(device, envelope);
          } else if (device.provider === 'unifiedpush') {
            await this.deliverUnifiedPush(device, envelope);
          } else if (device.provider === 'webhook') {
            const targetUrl = /^https?:\/\//i.test(device.pushToken)
              ? device.pushToken
              : this.config.webhookUrl;
            if (!targetUrl) {
              throw new Error('Webhook push URL not configured');
            }
            await this.deliverWebhookRelay(targetUrl, device, [device.userId], envelope);
          }
          details.push({
            deviceId: device.id,
            provider: device.provider,
            platform: device.platform,
            ok: true,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/UNREGISTERED|BadDeviceToken|DeviceTokenNotForTopic|NotRegistered/i.test(msg)) {
            await this.deactivateDevice(device.id);
          }
          details.push({
            deviceId: device.id,
            provider: device.provider,
            platform: device.platform,
            ok: false,
            error: msg,
          });
        }
      })
    );

    const sent = details.filter((d) => d.ok && !d.skipped).length;
    const skipped = details.filter((d) => d.skipped).length;
    const failed = details.filter((d) => !d.ok).length;
    return { sent, failed, skipped, details };
  }

  private async getFcmAccessToken(): Promise<string> {
    if (this.fcmTokenCache && Date.now() < this.fcmTokenCache.expiresAt) {
      return this.fcmTokenCache.token;
    }
    const { fcmClientEmail, fcmPrivateKey } = this.config;
    if (!fcmClientEmail || !fcmPrivateKey) {
      throw new Error('FCM Service Account not configured');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claimSet = base64UrlEncode(
      JSON.stringify({
        iss: fcmClientEmail,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      })
    );
    const unsigned = `${header}.${claimSet}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = base64UrlEncode(signer.sign(fcmPrivateKey));
    const assertion = `${unsigned}.${signature}`;

    const res = await this.fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });
    const json = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error_description?: string;
    };
    if (!res.ok || !json.access_token) {
      throw new Error(`FCM OAuth2 failed (${res.status}): ${json.error_description ?? 'unknown'}`);
    }
    const ttlMs = Math.max(60, (json.expires_in ?? 3600) - 300) * 1000;
    this.fcmTokenCache = {
      token: json.access_token,
      expiresAt: Date.now() + ttlMs,
    };
    return json.access_token;
  }

  private async deliverFcm(
    device: PushDeviceRecord,
    envelope: PushNotificationEnvelope,
    wake?: PlayWake
  ): Promise<void> {
    if (!this.config.fcmProjectId) {
      throw new Error('FCM projectId not configured');
    }
    const accessToken = await this.getFcmAccessToken();
    const message: Record<string, unknown> = wake ? {
      token: device.pushToken,
      data: { kind: 'nebulaloom_wake', instanceId: wake.instanceId, eventSeq: String(wake.eventSeq), topic: wake.topic },
      android: { priority: envelope.priority === 'high' ? 'HIGH' : 'NORMAL', ttl: `${envelope.ttlSeconds}s` },
    } : {
      token: device.pushToken,
      data: {
        ...envelope.data,
        kind: envelope.kind,
        title: envelope.title,
        body: envelope.body,
        route: envelope.route ?? '',
      },
      android: {
        priority: envelope.priority === 'high' ? 'HIGH' : 'NORMAL',
        ttl: `${envelope.ttlSeconds}s`,
        ...(envelope.silent
          ? {}
          : {
              notification: {
                channel_id:
                  envelope.kind === 'call_incoming' ? 'nebulaloom_calls' : 'nebulaloom_messages',
                sound: 'default',
              },
            }),
      },
    };
    if (!wake && !envelope.silent && envelope.kind !== 'call_incoming') {
      message.notification = {
        title: envelope.title,
        body: envelope.body,
      };
    }

    const res = await this.fetchFn(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.config.fcmProjectId)}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message }),
      }
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`FCM send failed (${res.status}): ${errText.slice(0, 240)}`);
    }
  }

  private getApnsJwt(): string {
    if (this.apnsJwtCache && Date.now() < this.apnsJwtCache.expiresAt) {
      return this.apnsJwtCache.jwt;
    }
    const { apnsKeyId, apnsTeamId, apnsPrivateKey } = this.config;
    if (!apnsKeyId || !apnsTeamId || !apnsPrivateKey) {
      throw new Error('APNs key/team/privateKey not configured');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'ES256', kid: apnsKeyId }));
    const claims = base64UrlEncode(JSON.stringify({ iss: apnsTeamId, iat: nowSec }));
    const unsigned = `${header}.${claims}`;
    const signer = createSign('SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = base64UrlEncode(
      signer.sign({ key: apnsPrivateKey, dsaEncoding: 'ieee-p1363' })
    );
    const jwt = `${unsigned}.${signature}`;
    this.apnsJwtCache = {
      jwt,
      expiresAt: Date.now() + 45 * 60 * 1000,
    };
    return jwt;
  }

  private async deliverApns(
    device: PushDeviceRecord,
    envelope: PushNotificationEnvelope
  ): Promise<void> {
    if (!this.config.apnsBundleId) {
      throw new Error('APNs bundleId not configured');
    }
    const jwt = this.getApnsJwt();
    const isVoip = device.provider === 'apns_voip' && envelope.kind === 'call_incoming';
    const host = this.config.apnsSandbox
      ? 'https://api.sandbox.push.apple.com'
      : 'https://api.push.apple.com';
    const topic = isVoip ? `${this.config.apnsBundleId}.voip` : this.config.apnsBundleId;
    const pushType = isVoip ? 'voip' : envelope.silent ? 'background' : 'alert';

    const payload = JSON.stringify({
      aps: envelope.silent
        ? { 'content-available': 1 }
        : {
            alert: { title: envelope.title, body: envelope.body },
            sound: 'default',
            'mutable-content': 1,
          },
      nebulaloom: {
        kind: envelope.kind,
        route: envelope.route ?? '',
        ...envelope.data,
      },
    });

    await new Promise<void>((resolve, reject) => {
      const client = http2.connect(host);
      client.on('error', (err) => {
        client.close();
        reject(err);
      });
      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${encodeURIComponent(device.pushToken)}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': topic,
        'apns-push-type': pushType,
        'apns-priority': envelope.priority === 'high' ? '10' : '5',
        'apns-expiration': String(Math.floor(Date.now() / 1000) + envelope.ttlSeconds),
        'content-type': 'application/json',
      });
      let status = 0;
      let respBody = '';
      req.on('response', (headers) => {
        status = Number(headers[':status'] ?? 0);
      });
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        respBody += chunk;
      });
      req.on('end', () => {
        client.close();
        if (status >= 200 && status < 300) {
          resolve();
        } else {
          reject(new Error(`APNs failed (${status}): ${respBody.slice(0, 240)}`));
        }
      });
      req.on('error', (err) => {
        client.close();
        reject(err);
      });
      req.end(payload);
    });
  }

  private async deliverUnifiedPush(
    device: PushDeviceRecord,
    envelope: PushNotificationEnvelope
  ): Promise<void> {
    if (!/^https?:\/\//i.test(device.pushToken)) {
      throw new Error('UnifiedPush token must be a valid HTTP(S) endpoint URL');
    }
    const res = await this.fetchFn(device.pushToken, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        TTL: String(envelope.ttlSeconds),
        Urgency: envelope.priority === 'high' ? 'high' : 'normal',
      },
      body: JSON.stringify({
        nebulaloom: true,
        ...envelope,
      }),
    });
    if (!res.ok) {
      throw new Error(`UnifiedPush endpoint error (${res.status})`);
    }
  }

  private async deliverWebhookRelay(
    url: string,
    device: PushDeviceRecord | null,
    userIds: string[],
    envelope: PushNotificationEnvelope
  ): Promise<void> {
    const rawBody = JSON.stringify({
      schema: 'nebulaloom.push/v1',
      timestamp: new Date().toISOString(),
      userIds,
      device: device
        ? {
            id: device.id,
            platform: device.platform,
            provider: device.provider,
            pushToken: device.pushToken,
            deviceName: device.deviceName,
          }
        : null,
      notification: envelope,
    });
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-NebulaLoom-Push-Event': envelope.kind,
    };
    if (this.config.webhookSecret) {
      const sig = createHmac('sha256', this.config.webhookSecret).update(rawBody).digest('hex');
      headers['X-NebulaLoom-Push-Signature'] = `sha256=${sig}`;
    }
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers,
      body: rawBody,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Push webhook failed (${res.status}): ${txt.slice(0, 200)}`);
    }
  }
}
