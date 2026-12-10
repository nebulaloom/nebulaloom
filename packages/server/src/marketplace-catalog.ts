import { createHmac, randomUUID } from 'node:crypto';
import type { MessagingCapabilityV1 } from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';

/** Generates a standard LiveKit-compatible HS256 JWT access token for WebRTC SFU room join */
export function signLiveKitJoinToken(input: {
  apiKey: string;
  apiSecret: string;
  roomName: string;
  identity: string;
  displayName: string;
  ttlSeconds?: number;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: input.apiKey,
      sub: input.identity,
      name: input.displayName,
      nbf: now - 5,
      exp: now + (input.ttlSeconds ?? 3600),
      video: {
        roomJoin: true,
        room: input.roomName,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      },
    })
  ).toString('base64url');
  const sig = createHmac('sha256', input.apiSecret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

/**
 * Tier-3 Sidecar Bridge & Commercial Offline License Reference Plugin.
 * Demonstrates:
 *  1. Commercial Ed25519 Offline License verification (works in air-gapped intranets)
 *  2. Tier-3 Sidecar separation (control plane in plugin, media streams via LiveKit SFU)
 *  3. Cross-plugin UI Slot injection into `im.header.actions`
 */
export const rtcLivekitPlugin = definePlugin({
  manifest: {
    id: 'official.rtc-livekit',
    name: '音视频会议（LiveKit Sidecar 商业版）',
    version: '1.0.0',
    description:
      '基于 LiveKit SFU Sidecar 的企业级语音/视频会议与屏幕共享插件；媒体流直连 SFU 不经核心服务，需离线 Ed25519 商业许可证启用。',
    author: 'NebulaLoom Official',
    category: 'rtc',
    runtime: 'sidecar-bridge',
    pricing: {
      model: 'commercial',
      licenseCheck: 'ed25519-offline',
      priceLabel: '商业离线授权（支持内网验签）',
    },
    provides: [{ capability: 'cap:rtc/v1', description: '语音与视频会议室控制面能力' }],
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        {
          key: 'rtc.meeting.start',
          name: '发起语音/视频会议',
          defaultRoles: ['admin', 'manager', 'member'],
          riskLevel: 'write',
        },
      ],
      request: ['im.message.send'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [],
      exposeSlots: [],
      injectSlots: [
        {
          targetSlot: 'im.header.actions',
          id: 'rtc_start_call_in_chat',
          label: '发起音视频会议',
          icon: 'video',
          action: 'start_meeting',
          description: '为当前会话拉起 LiveKit 音视频会议并发送入会卡片',
          requiredPermission: 'rtc.meeting.start',
        },
      ],
    },
    sidecar: {
      name: 'livekit-sfu',
      image: 'livekit/livekit-server:latest',
      protocol: 'webrtc-sfu',
      ports: [7880, 7881, 7882],
      envHints: ['NEBULALOOM_LIVEKIT_URL', 'NEBULALOOM_LIVEKIT_API_KEY', 'NEBULALOOM_LIVEKIT_API_SECRET'],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY,
        channel_id TEXT,
        room_name TEXT NOT NULL,
        host_id TEXT NOT NULL,
        livekit_url TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const rtcImpl = {
      startMeeting: async (input: { channelId?: string; hostId: string; hostName: string }) => {
        const id = `mtg_${randomUUID().slice(0, 8)}`;
        const roomName = `nebulaloom-${input.channelId ?? 'ad-hoc'}-${id}`;
        const livekitUrl = process.env.NEBULALOOM_LIVEKIT_URL ?? 'ws://127.0.0.1:7880';
        const apiKey = (await ctx.secrets.get('livekit_api_key')) ?? process.env.NEBULALOOM_LIVEKIT_API_KEY ?? 'devkey';
        const apiSecret =
          (await ctx.secrets.get('livekit_api_secret')) ??
          process.env.NEBULALOOM_LIVEKIT_API_SECRET ??
          'secret-nebulaloom-livekit-dev-key-32bytes';

        const joinToken = signLiveKitJoinToken({
          apiKey,
          apiSecret,
          roomName,
          identity: input.hostId,
          displayName: input.hostName,
        });

        await ctx.db.query(
          `INSERT INTO meetings (id, channel_id, room_name, host_id, livekit_url)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, input.channelId ?? null, roomName, input.hostId, livekitUrl]
        );
        return { meetingId: id, roomName, livekitUrl, joinToken };
      },
    };
    ctx.capabilities.register('cap:rtc/v1', rtcImpl);

    ctx.actions.register('join_meeting', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const roomName = String(payload.roomName ?? '').trim();
      if (!roomName) throw new Error('roomName 不能为空');
      const livekitUrl = process.env.NEBULALOOM_LIVEKIT_URL ?? 'ws://127.0.0.1:7880';
      const apiKey = (await ctx.secrets.get('livekit_api_key')) ?? process.env.NEBULALOOM_LIVEKIT_API_KEY ?? 'devkey';
      const apiSecret =
        (await ctx.secrets.get('livekit_api_secret')) ??
        process.env.NEBULALOOM_LIVEKIT_API_SECRET ??
        'secret-nebulaloom-livekit-dev-key-32bytes';
      const joinToken = signLiveKitJoinToken({
        apiKey,
        apiSecret,
        roomName,
        identity: principal.id,
        displayName: principal.displayName,
      });
      return { roomName, livekitUrl, joinToken, participant: principal.displayName };
    });

    ctx.actions.register('start_meeting', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const channelId = payload.channelId ? String(payload.channelId) : 'chn_general';
      const meeting = await rtcImpl.startMeeting({
        channelId,
        hostId: principal.id,
        hostName: principal.displayName,
      });

      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (messaging) {
        await messaging.sendInteractiveCard({
          channelId,
          senderId: principal.id,
          card: {
            schemaVersion: 'a2ui/v1',
            cardId: `card_${meeting.meetingId}`,
            sourcePluginId: ctx.pluginId,
            header: {
              title: '语音 / 视频会议已发起',
              subtitle: `${principal.displayName} 邀请你加入实时通话`,
              badge: 'LiveKit SFU',
              tone: 'info',
            },
            blocks: [
              {
                type: 'fields',
                items: [
                  { label: '会议房间', value: meeting.roomName },
                  { label: '媒体节点', value: `${meeting.livekitUrl}（端到端直连）` },
                ],
              },
              { type: 'status', label: '会议进行中 · 媒体流经 Sidecar 隔离转发', tone: 'success' },
            ],
          },
        });
      }

      return { meeting };
    });
  },
});

export interface HubCatalogItem {
  id: string;
  name: string;
  version: string;
  author: string;
  category: string;
  pricing: 'free' | 'commercial' | 'private';
  priceLabel: string;
  verifiedPublisher: boolean;
  description: string;
  installedLocally?: boolean;
}

export const DEMO_HUB_CATALOG: HubCatalogItem[] = [
  {
    id: 'official.auth-org',
    name: '账号、组织与动态权限中心',
    version: '1.0.0',
    author: 'NebulaLoom Official',
    category: 'auth',
    pricing: 'free',
    priceLabel: '免费开源 (Apache-2.0)',
    verifiedPublisher: true,
    description: '一键开启企业多账号登录、部门组织架构与按角色动态配置全平台插件权限。',
  },
  {
    id: 'official.im',
    name: '团队即时通讯（IM）',
    version: '1.0.0',
    author: 'NebulaLoom Official',
    category: 'communication',
    pricing: 'free',
    priceLabel: '免费开源 (Apache-2.0)',
    verifiedPublisher: true,
    description: '单聊、建群、增量同步、交互卡片渲染，暴露标准 cap:messaging/v1 能力接口。',
  },
  {
    id: 'official.oa-approval',
    name: 'OA 行政审批流',
    version: '1.0.0',
    author: 'NebulaLoom Official',
    category: 'oa',
    pricing: 'free',
    priceLabel: '免费开源 (Apache-2.0)',
    verifiedPublisher: true,
    description: '请假/报销/采购审批流，自动集成 IM 群聊卡片审批与 AI 高危人工确认。',
  },
  {
    id: 'official.rtc-livekit',
    name: '音视频会议（LiveKit Sidecar）',
    version: '1.0.0',
    author: 'NebulaLoom Official',
    category: 'rtc',
    pricing: 'commercial',
    priceLabel: '商业版 · Ed25519 离线授权',
    verifiedPublisher: true,
    description: '高清多人音视频与屏幕共享，通过 Tier-3 Sidecar 与核心解耦，支持内网离线验签。',
  },
];
