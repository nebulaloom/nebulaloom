import { randomUUID } from 'node:crypto';
import {
  buildResourceUri,
  type CalendarCapabilityV1,
  type CardAction,
  type CardTone,
  type DocsCapabilityV1,
  type InteractiveCard,
  type MessagingCapabilityV1,
  type Principal,
  type RtcCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';

export type RsvpStatus = 'accepted' | 'pending' | 'tentative' | 'declined';

export interface CalendarAttendee {
  userId: string;
  displayName: string;
  rsvp: RsvpStatus;
}

export interface CalendarEventRecord {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  location: string;
  color: string;
  organizerId: string;
  organizerName: string;
  attendees: CalendarAttendee[];
  channelId: string | null;
  cardId: string | null;
  meetingProvider: string | null;
  meetingId: string | null;
  meetingRoomId: string | null;
  meetingUrl: string | null;
  docId: string | null;
  docTitle: string | null;
  sourceUri: string | null;
  reminderMinutes: number;
  recurrenceRule: string | null;
  status: 'confirmed' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}

interface EventRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  start_at: Date | string;
  end_at: Date | string;
  all_day: boolean;
  location: string;
  color: string;
  organizer_id: string;
  organizer_name: string;
  attendees_json: string;
  channel_id: string | null;
  card_id: string | null;
  meeting_provider: string | null;
  meeting_id: string | null;
  meeting_room_id: string | null;
  meeting_url: string | null;
  doc_id: string | null;
  doc_title: string | null;
  source_uri: string | null;
  reminder_minutes: number;
  recurrence_rule: string | null;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(v: Date | string): string {
  return typeof v === 'string' ? v : v.toISOString();
}

function safeJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return (raw as T) ?? fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToEvent(r: EventRow): CalendarEventRecord {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    title: r.title,
    description: r.description ?? '',
    startAt: toIso(r.start_at),
    endAt: toIso(r.end_at),
    allDay: Boolean(r.all_day),
    location: r.location ?? '',
    color: r.color || 'indigo',
    organizerId: r.organizer_id,
    organizerName: r.organizer_name,
    attendees: safeJson<CalendarAttendee[]>(r.attendees_json, []),
    channelId: r.channel_id ?? null,
    cardId: r.card_id ?? null,
    meetingProvider: r.meeting_provider ?? null,
    meetingId: r.meeting_id ?? null,
    meetingRoomId: r.meeting_room_id ?? null,
    meetingUrl: r.meeting_url ?? null,
    docId: r.doc_id ?? null,
    docTitle: r.doc_title ?? null,
    sourceUri: r.source_uri ?? null,
    reminderMinutes: Number(r.reminder_minutes ?? 15),
    recurrenceRule: r.recurrence_rule ?? null,
    status: r.status === 'cancelled' ? 'cancelled' : 'confirmed',
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function formatTimeRange(startIso: string, endIso: string): string {
  const s = new Date(startIso);
  const e = new Date(endIso);
  const pad = (n: number) => String(n).padStart(2, '0');
  const sDate = `${s.getFullYear()}-${pad(s.getMonth() + 1)}-${pad(s.getDate())}`;
  const sTime = `${pad(s.getHours())}:${pad(s.getMinutes())}`;
  const eTime = `${pad(e.getHours())}:${pad(e.getMinutes())}`;
  return `${sDate} ${sTime} ~ ${eTime}`;
}

function formatIcsDate(iso: string): string {
  const d = new Date(iso);
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

function buildIcsCalendar(events: CalendarEventRecord[]): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//NebulaLoom//Team Calendar//EN',
    'CALSCALE:GREGORIAN',
  ];
  for (const ev of events) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${ev.id}@nebulaloom`);
    lines.push(`DTSTAMP:${formatIcsDate(ev.updatedAt)}`);
    lines.push(`DTSTART:${formatIcsDate(ev.startAt)}`);
    lines.push(`DTEND:${formatIcsDate(ev.endAt)}`);
    lines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
    if (ev.description) lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
    if (ev.location || ev.meetingUrl) {
      lines.push(`LOCATION:${escapeIcsText(ev.location || ev.meetingUrl || '')}`);
    }
    lines.push(`STATUS:${ev.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

function buildInviteCard(ev: CalendarEventRecord): InteractiveCard {
  const accepted = ev.attendees.filter((a) => a.rsvp === 'accepted').length;
  const tentative = ev.attendees.filter((a) => a.rsvp === 'tentative').length;
  const declined = ev.attendees.filter((a) => a.rsvp === 'declined').length;
  const isCancelled = ev.status === 'cancelled';
  const tone: CardTone = isCancelled ? 'danger' : 'info';

  const actions: CardAction[] = isCancelled
    ? []
    : [
        {
          id: 'rsvp_accept',
          label: '接受邀请',
          style: 'primary',
          pluginId: 'official.calendar',
          action: 'rsvp',
          payload: { eventId: ev.id, status: 'accepted' },
        },
        {
          id: 'rsvp_tentative',
          label: '暂定',
          style: 'secondary',
          pluginId: 'official.calendar',
          action: 'rsvp',
          payload: { eventId: ev.id, status: 'tentative' },
        },
        {
          id: 'rsvp_decline',
          label: '婉拒',
          style: 'danger',
          pluginId: 'official.calendar',
          action: 'rsvp',
          payload: { eventId: ev.id, status: 'declined' },
        },
      ];

  return {
    schemaVersion: 'a2ui/v1',
    cardId: ev.cardId ?? `card_cal_${ev.id}`,
    sourcePluginId: 'official.calendar',
    header: {
      title: `${isCancelled ? '❌ 已取消日程' : '📅 日程邀请'}：${ev.title}`,
      subtitle: `组织者：${ev.organizerName} · ${formatTimeRange(ev.startAt, ev.endAt)}`,
      badge: isCancelled ? '已取消' : `${accepted} 接受 / ${ev.attendees.length} 受邀`,
      tone,
    },
    blocks: [
      {
        type: 'fields',
        items: [
          { label: '时间', value: formatTimeRange(ev.startAt, ev.endAt) },
          { label: '地点 / 会议', value: ev.meetingRoomId ? `在线音视频会议 (${ev.meetingRoomId})` : ev.location || '线上沟通' },
          { label: '回复统计', value: `${accepted} 接受 · ${tentative} 暂定 · ${declined} 婉拒` },
          ...(ev.docTitle ? [{ label: '会议议程文档', value: ev.docTitle }] : []),
        ],
      },
      ...(ev.description ? [{ type: 'text' as const, content: ev.description }] : []),
      ...(actions.length > 0 ? [{ type: 'actions' as const, actions }] : []),
    ],
  };
}

export const calendarPlugin = definePlugin({
  manifest: {
    id: 'official.calendar',
    name: '团队日历与日程预约',
    version: '1.0.0',
    description:
      '团队协同日历插件：支持月/周/日程视图、成员闲忙冲突探测、一键绑定免费 P2P / TyTalk 音视频会议、自动生成关联会议议程文档、群聊 A2UI 邀请卡片 RSVP 与标准 .ics 导出。',
    author: 'NebulaLoom Official',
    category: 'oa',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
    provides: [{ capability: 'cap:calendar/v1', description: '团队日程管理、闲忙探测与会议预约能力' }],
    consumes: [
      { capability: 'cap:messaging/v1', required: false },
      { capability: 'cap:rtc/v1', required: false },
      { capability: 'cap:docs/v1', required: false },
    ],
    permissions: {
      declare: [
        {
          key: 'calendar.read',
          name: '查看团队日历与成员闲忙状态',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'calendar.write',
          name: '创建、修改日程与响应会议邀请',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'calendar.delete',
          name: '取消或删除团队日程',
          defaultRoles: ['owner', 'admin', 'manager', 'member'],
          riskLevel: 'write',
        },
      ],
      request: ['im.message.send', 'docs.write'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'team-calendar',
          label: '团队日历',
          icon: 'calendar',
          route: '/calendar',
          order: 24,
          requiredPermission: 'calendar.read',
        },
      ],
      exposeSlots: ['calendar.event.actions'],
      injectSlots: [],
      intents: [
        {
          id: 'create_event_from_resource',
          label: '转为日程预约',
          description: '将聊天消息、文档或邮件一键转为团队日程并自动建立关联',
          icon: 'calendar',
          acceptsTypes: ['im.message', 'docs.document', 'mail.message', 'tasks.task', 'text/plain'],
          action: 'create_event',
          requiredPermission: 'calendar.write',
        },
      ],
    },
    hooks: {
      expose: ['calendar.beforeCreate'],
      subscribe: [],
    },
    ai: {
      tools: [
        {
          name: 'list_calendar_events',
          description: '查询指定时间范围内的团队日程安排',
          riskLevel: 'read',
          requiredPermission: 'calendar.read',
          inputSchema: {
            type: 'object',
            properties: {
              fromIso: { type: 'string', description: '起始 ISO 时间（可选，默认今天零点）' },
              toIso: { type: 'string', description: '结束 ISO 时间（可选，默认未来 7 天）' },
            },
          },
        },
        {
          name: 'create_calendar_event',
          description: '创建一条团队日程，可选自动绑定视频会议、创建议程文档并推送群邀请卡片',
          riskLevel: 'write',
          requiredPermission: 'calendar.write',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '日程标题' },
              startAt: { type: 'string', description: '开始时间 ISO 字符串' },
              endAt: { type: 'string', description: '结束时间 ISO 字符串' },
              description: { type: 'string', description: '议程或备注' },
              location: { type: 'string', description: '会议室或地点' },
              attendeeIds: { type: 'array', items: { type: 'string' }, description: '参会人 userId 列表' },
              createMeeting: { type: 'boolean', description: '是否自动创建音视频会议房间' },
              createAgendaDoc: { type: 'boolean', description: '是否自动创建会议议程知识库文档' },
              channelId: { type: 'string', description: '可选推送邀请卡片的群聊 ID' },
            },
            required: ['title', 'startAt', 'endAt'],
          },
        },
        {
          name: 'check_team_availability',
          description: '查询多名团队成员在指定日期的闲忙冲突与共同空闲时段',
          riskLevel: 'read',
          requiredPermission: 'calendar.read',
          inputSchema: {
            type: 'object',
            properties: {
              userIds: { type: 'array', items: { type: 'string' }, description: '成员 userId 列表' },
              date: { type: 'string', description: '查询日期 YYYY-MM-DD' },
              slotMinutes: { type: 'number', description: '建议会议时长（分钟，默认 30）' },
            },
            required: ['date'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS calendar_events (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        start_at TIMESTAMPTZ NOT NULL,
        end_at TIMESTAMPTZ NOT NULL,
        all_day BOOLEAN NOT NULL DEFAULT FALSE,
        location TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT 'indigo',
        organizer_id TEXT NOT NULL,
        organizer_name TEXT NOT NULL,
        attendees_json TEXT NOT NULL DEFAULT '[]',
        channel_id TEXT,
        card_id TEXT,
        meeting_provider TEXT,
        meeting_id TEXT,
        meeting_room_id TEXT,
        meeting_url TEXT,
        doc_id TEXT,
        doc_title TEXT,
        source_uri TEXT,
        reminder_minutes INTEGER NOT NULL DEFAULT 15,
        recurrence_rule TEXT,
        status TEXT NOT NULL DEFAULT 'confirmed',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_cal_events_ws_start ON calendar_events(workspace_id, start_at);
    `);

    const countRows = await ctx.db.query<{ c: string }>(
      'SELECT COUNT(*)::text AS c FROM calendar_events'
    );
    if (Number(countRows[0]?.c ?? 0) === 0) {
      const now = new Date();
      const todayAt = (h: number, m = 0, addDays = 0) => {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + addDays, h, m, 0);
        return d.toISOString();
      };
      await ctx.db.query(
        `INSERT INTO calendar_events
          (id, workspace_id, title, description, start_at, end_at, location, color, organizer_id, organizer_name, attendees_json)
         VALUES
           ('evt_welcome_standup', 'ws_default', '研发产品每日站会', '同步昨日进展、今日重点与阻塞风险。', $1, $2, '线上免费 P2P 语音房', 'indigo', 'system', 'NebulaLoom 系统', '[]'),
           ('evt_welcome_review', 'ws_default', '本周迭代架构与插件生态评审', '讨论知识库协作体验、日历与邮件插件集成方案。', $3, $4, 'A3 会议室 / 线上同步', 'emerald', 'system', 'NebulaLoom 系统', '[]')
         ON CONFLICT DO NOTHING`,
        [todayAt(10, 0, 0), todayAt(10, 30, 0), todayAt(15, 0, 1), todayAt(16, 0, 1)]
      );
    }

    const resolveAttendees = async (
      workspaceId: string,
      rawIds: unknown,
      organizer: Principal
    ): Promise<CalendarAttendee[]> => {
      const dir = ctx.identity.getDirectoryProvider();
      const list: CalendarAttendee[] = [
        { userId: organizer.id, displayName: organizer.displayName, rsvp: 'accepted' },
      ];
      const seen = new Set<string>([organizer.id]);
      const ids = Array.isArray(rawIds) ? rawIds.map((x) => String(x).trim()).filter(Boolean) : [];
      if (ids.length === 0) return list;

      const users = await dir.listUsers(workspaceId).catch(() => []);
      for (const raw of ids) {
        if (seen.has(raw)) continue;
        const found = users.find(
          (u) => u.id === raw || u.username.toLowerCase() === raw.toLowerCase() || u.displayName === raw
        );
        const uid = found?.id ?? raw;
        if (seen.has(uid)) continue;
        seen.add(uid);
        list.push({
          userId: uid,
          displayName: found?.displayName ?? raw,
          rsvp: 'pending',
        });
      }
      return list;
    };

    const handleReminderJob = async (job: { workspaceId: string; payload: Record<string, unknown> }) => {
      const eventId = String(job.payload.eventId ?? '');
      const workspaceId = String(job.payload.workspaceId ?? job.workspaceId);
      const [row] = await ctx.db.query<EventRow>(
        'SELECT * FROM calendar_events WHERE id = $1 AND workspace_id = $2',
        [eventId, workspaceId]
      );
      if (!row || row.status !== 'confirmed') return;
      const ev = rowToEvent(row);
      const eventUri = buildResourceUri({
        workspaceId,
        pluginId: 'official.calendar',
        entityType: 'event',
        entityId: ev.id,
      });
      ctx.events.publish('calendar.reminder', {
        eventId: ev.id,
        title: ev.title,
        startAt: ev.startAt,
        workspaceId,
      });
      await ctx.domainEvents
        .emit({
          type: 'calendar.event.reminder',
          resourceUri: eventUri,
          data: { eventId: ev.id, title: ev.title, startAt: ev.startAt, channelId: ev.channelId },
        })
        .catch(() => {});
      if (ev.channelId) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          await messaging
            .sendTextMessage({
              channelId: ev.channelId,
              senderId: ev.organizerId,
              text: `⏰ 日程提醒：「${ev.title}」将在 ${ev.reminderMinutes} 分钟后开始（${formatTimeRange(ev.startAt, ev.endAt)}）`,
            })
            .catch(() => {});
        }
      }
    };

    const scheduleReminderForEvent = async (ev: CalendarEventRecord) => {
      if (ev.status !== 'confirmed' || ev.reminderMinutes <= 0) return;
      const remindMs = new Date(ev.startAt).getTime() - ev.reminderMinutes * 60_000;
      if (remindMs <= Date.now()) return;
      await ctx.scheduler
        .schedule({
          jobKey: `reminder:${ev.id}`,
          workspaceId: ev.workspaceId,
          runAt: new Date(remindMs).toISOString(),
          payload: { eventId: ev.id, workspaceId: ev.workspaceId },
          handler: handleReminderJob,
        })
        .catch(() => {});
    };

    const createEventCore = async (
      payload: Record<string, unknown>,
      principal: Principal
    ): Promise<{ event: CalendarEventRecord }> => {
      ctx.security.assertPermission(principal, 'calendar.write');
      const title = String(payload.title ?? '').trim();
      if (!title) throw new Error('日程标题不能为空');

      const now = Date.now();
      const defaultStart = new Date(now + 3600_000).toISOString();
      const startDate = new Date(String(payload.startAt ?? defaultStart));
      if (Number.isNaN(startDate.getTime())) throw new Error('开始时间格式无效');
      const rawEnd = payload.endAt
        ? new Date(String(payload.endAt))
        : new Date(startDate.getTime() + 3600_000);
      if (Number.isNaN(rawEnd.getTime()) || rawEnd.getTime() <= startDate.getTime()) {
        throw new Error('结束时间必须晚于开始时间');
      }

      const description = String(payload.description ?? '').trim();
      const location = String(payload.location ?? '').trim();
      const allDay = Boolean(payload.allDay);
      const color = String(payload.color ?? 'indigo').trim() || 'indigo';
      const channelId = payload.channelId ? String(payload.channelId).trim() : null;
      const sourceUri =
        typeof payload.sourceUri === 'string' && payload.sourceUri.startsWith('nl://')
          ? payload.sourceUri
          : null;
      const reminderMinutes = Math.max(0, Math.min(1440, Number(payload.reminderMinutes ?? 15) || 0));
      const recurrenceRule = payload.recurrenceRule ? String(payload.recurrenceRule).trim() : null;

      const id = `evt_${randomUUID().slice(0, 10)}`;
      const attendees = await resolveAttendees(principal.workspaceId, payload.attendeeIds, principal);
      const cardId = channelId && payload.sendInviteCard !== false ? `card_${id}` : null;

      let meetingProvider: string | null = null;
      let meetingId: string | null = null;
      let meetingRoomId: string | null = null;
      let meetingUrl: string | null = payload.meetingUrl ? String(payload.meetingUrl).trim() : null;

      if (payload.createMeeting) {
        const rtcCap = ctx.capabilities.get<RtcCapabilityV1>('cap:rtc/v1');
        if (rtcCap) {
          const room = await rtcCap
            .createRoom({
              workspaceId: principal.workspaceId,
              title,
              creatorId: principal.id,
              creatorName: principal.displayName,
              channelId: channelId ?? undefined,
              mode: 'video',
              inviteeUserIds: attendees.map((a) => a.userId).filter((u) => u !== principal.id),
            })
            .catch(() => null);
          if (room) {
            meetingProvider = room.providerId;
            meetingId = room.meetingId;
            meetingRoomId = room.roomId;
            meetingUrl = room.joinUrl ?? (room.providerId === 'official.rtc-p2p' ? '/rtc-p2p' : '/tytalk');
          }
        }
      }

      let docId: string | null = null;
      let docTitle: string | null = null;
      let docUri: string | null = null;
      if (payload.createAgendaDoc) {
        const docsCap = ctx.capabilities.get<DocsCapabilityV1>('cap:docs/v1');
        if (docsCap) {
          const createdDoc = await docsCap
            .createDocument({
              workspaceId: principal.workspaceId,
              title: `会议议程与纪要 · ${title}`,
              contentMarkdown: [
                `# ${title}`,
                '',
                `- **时间**：${formatTimeRange(startDate.toISOString(), rawEnd.toISOString())}`,
                `- **组织者**：${principal.displayName}`,
                `- **参会人**：${attendees.map((a) => a.displayName).join('、')}`,
                ...(location ? [`- **地点**：${location}`] : []),
                '',
                '## 一、会议议程',
                description || '- （在此补充议程要点）',
                '',
                '## 二、关键结论与行动项',
                '- [ ] 待分配负责人与截止时间',
              ].join('\n'),
              authorId: principal.id,
              authorName: principal.displayName,
            })
            .catch(() => null);
          if (createdDoc) {
            docId = createdDoc.id;
            docTitle = createdDoc.title;
            docUri = createdDoc.uri;
          }
        }
      }

      const hookOut = await ctx.hooks.emit(
        'calendar.beforeCreate',
        { id, title, description, startAt: startDate.toISOString(), endAt: rawEnd.toISOString(), location },
        principal
      );

      const rows = await ctx.db.query<EventRow>(
        `INSERT INTO calendar_events
          (id, workspace_id, title, description, start_at, end_at, all_day, location, color,
           organizer_id, organizer_name, attendees_json, channel_id, card_id,
           meeting_provider, meeting_id, meeting_room_id, meeting_url,
           doc_id, doc_title, source_uri, reminder_minutes, recurrence_rule, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,'confirmed')
         RETURNING *`,
        [
          id,
          principal.workspaceId,
          hookOut.title,
          hookOut.description,
          hookOut.startAt,
          hookOut.endAt,
          allDay,
          hookOut.location,
          color,
          principal.id,
          principal.displayName,
          JSON.stringify(attendees),
          channelId,
          cardId,
          meetingProvider,
          meetingId,
          meetingRoomId,
          meetingUrl,
          docId,
          docTitle,
          sourceUri,
          reminderMinutes,
          recurrenceRule,
        ]
      );
      const ev = rowToEvent(rows[0]!);
      const eventUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.calendar',
        entityType: 'event',
        entityId: ev.id,
      });

      if (docUri) {
        await ctx.links
          .link({
            fromUri: eventUri,
            toUri: docUri,
            relation: 'minutes_of',
            label: docTitle ?? title,
            principal,
          })
          .catch(() => {});
      }
      if (meetingId && meetingProvider) {
        const mtgUri = buildResourceUri({
          workspaceId: principal.workspaceId,
          pluginId: meetingProvider,
          entityType: 'meeting',
          entityId: meetingId,
        });
        await ctx.links
          .link({
            fromUri: eventUri,
            toUri: mtgUri,
            relation: 'related',
            label: title,
            principal,
          })
          .catch(() => {});
      }
      if (sourceUri) {
        await ctx.links
          .link({
            fromUri: eventUri,
            toUri: sourceUri,
            relation: 'generated_from',
            label: title,
            principal,
          })
          .catch(() => {});
      }

      if (channelId && cardId) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging && ctx.security.checkPermission(principal, 'im.message.send').allowed) {
          await messaging
            .sendInteractiveCard({
              channelId,
              senderId: principal.id,
              card: buildInviteCard(ev),
            })
            .catch(() => {});
        }
      }

      await scheduleReminderForEvent(ev);
      await ctx.security.audit({
        principal,
        action: 'calendar.event.create',
        resource: ev.id,
        decision: 'allow',
        metadata: { title: ev.title, startAt: ev.startAt, attendeeCount: attendees.length },
      });
      ctx.events.publish('calendar.updated', { action: 'create', eventId: ev.id });
      void ctx.domainEvents
        .emit({
          type: 'calendar.event.created',
          resourceUri: eventUri,
          principal,
          data: {
            eventId: ev.id,
            title: ev.title,
            startAt: ev.startAt,
            endAt: ev.endAt,
            organizerId: ev.organizerId,
            docId: ev.docId,
            meetingId: ev.meetingId,
          },
        })
        .catch(() => {});

      return { event: ev };
    };

    // ==================== Capability SPI (`cap:calendar/v1`) ====================

    const calendarCap: CalendarCapabilityV1 = {
      createEvent: async (input) => {
        const synthetic: Principal = {
          id: input.organizerId,
          workspaceId: input.workspaceId,
          type: 'user',
          username: input.organizerId,
          displayName: input.organizerId,
          roles: ['member'],
          permissions: ['calendar.read', 'calendar.write', 'im.message.send', 'docs.write'],
        };
        const { event } = await createEventCore(
          {
            title: input.title,
            startAt: input.startAt,
            endAt: input.endAt,
            attendeeIds: input.attendeeIds,
            description: input.description,
            location: input.location,
            meetingUrl: input.meetingUrl,
            sourceUri: input.sourceUri,
          },
          synthetic
        );
        return {
          id: event.id,
          title: event.title,
          startAt: event.startAt,
          endAt: event.endAt,
          uri: buildResourceUri({
            workspaceId: input.workspaceId,
            pluginId: 'official.calendar',
            entityType: 'event',
            entityId: event.id,
          }),
        };
      },
      listEvents: async ({ workspaceId, userId, fromIso, toIso }) => {
        const rows = await ctx.db.query<EventRow>(
          `SELECT * FROM calendar_events
           WHERE workspace_id = $1 AND status = 'confirmed'
             AND end_at >= $2 AND start_at <= $3
           ORDER BY start_at ASC LIMIT 200`,
          [workspaceId, fromIso, toIso]
        );
        return rows
          .map(rowToEvent)
          .filter(
            (e) =>
              !userId ||
              e.organizerId === userId ||
              e.attendees.some((a) => a.userId === userId)
          )
          .map((e) => ({
            id: e.id,
            title: e.title,
            startAt: e.startAt,
            endAt: e.endAt,
            status: e.status,
            uri: buildResourceUri({
              workspaceId,
              pluginId: 'official.calendar',
              entityType: 'event',
              entityId: e.id,
            }),
          }));
      },
    };

    ctx.capabilities.register('cap:calendar/v1', calendarCap, {
      priority: 100,
      providerKey: 'official.calendar',
    });

    ctx.entities.registerPreviewResolver('event', async (eventId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'calendar.read').allowed) return null;
      const [row] = await ctx.db.query<EventRow>(
        'SELECT * FROM calendar_events WHERE id = $1 AND workspace_id = $2',
        [eventId, workspaceId]
      );
      if (!row) return null;
      const ev = rowToEvent(row);
      return {
        title: ev.title,
        subtitle: `${formatTimeRange(ev.startAt, ev.endAt)} · 组织者：${ev.organizerName}`,
        badge: ev.status === 'cancelled' ? '已取消日程' : '团队日程',
        icon: '📅',
        route: `/calendar?event=${ev.id}`,
        updatedAt: ev.updatedAt,
        metadata: { startAt: ev.startAt, endAt: ev.endAt, status: ev.status },
      };
    });

    ctx.search.registerProvider(async (q, principal) => {
      if (!ctx.security.checkPermission(principal, 'calendar.read').allowed) return [];
      const rows = await ctx.db.query<EventRow>(
        'SELECT * FROM calendar_events WHERE workspace_id = $1 ORDER BY start_at DESC LIMIT 80',
        [principal.workspaceId]
      );
      return rows
        .map(rowToEvent)
        .filter(
          (e) =>
            !q ||
            e.title.toLowerCase().includes(q) ||
            e.description.toLowerCase().includes(q) ||
            e.location.toLowerCase().includes(q)
        )
        .map((e) => ({
          id: `event:${e.id}`,
          pluginId: 'official.calendar',
          entityType: 'event',
          title: `📅 ${e.title}`,
          snippet: `${formatTimeRange(e.startAt, e.endAt)}${e.location ? ` · ${e.location}` : ''}`,
          route: `/calendar?event=${e.id}`,
          requiredPermission: 'calendar.read',
        }));
    });

    // ==================== Actions ====================

    ctx.actions.register('list_events', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.read');
      const now = new Date();
      const defaultFrom = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const defaultTo = new Date(now.getFullYear(), now.getMonth() + 2, 0, 23, 59, 59).toISOString();
      const fromIso = payload.fromIso ? String(payload.fromIso) : defaultFrom;
      const toIso = payload.toIso ? String(payload.toIso) : defaultTo;
      const scope = String(payload.scope ?? 'team');
      const q = String(payload.search ?? '').trim().toLowerCase();
      const includeCancelled = Boolean(payload.includeCancelled);

      const rows = await ctx.db.query<EventRow>(
        `SELECT * FROM calendar_events
         WHERE workspace_id = $1 AND end_at >= $2 AND start_at <= $3
         ORDER BY start_at ASC LIMIT 300`,
        [principal.workspaceId, fromIso, toIso]
      );

      const events = rows.map(rowToEvent).filter((e) => {
        if (!includeCancelled && e.status === 'cancelled') return false;
        if (
          scope === 'mine' &&
          e.organizerId !== principal.id &&
          !e.attendees.some((a) => a.userId === principal.id)
        ) {
          return false;
        }
        if (
          q &&
          !e.title.toLowerCase().includes(q) &&
          !e.description.toLowerCase().includes(q) &&
          !e.location.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });
      return { events };
    });

    ctx.actions.register('get_event', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.read');
      const eventId = String(payload.eventId ?? '').trim();
      const [row] = await ctx.db.query<EventRow>(
        'SELECT * FROM calendar_events WHERE id = $1 AND workspace_id = $2',
        [eventId, principal.workspaceId]
      );
      if (!row) throw new Error('日程不存在');
      const ev = rowToEvent(row);
      const uri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.calendar',
        entityType: 'event',
        entityId: ev.id,
      });
      const links = await ctx.links
        .listFor(uri, principal, { direction: 'both', includePreviews: true })
        .then((list) =>
          list.map((lk) => ({
            ...lk,
            preview: (lk.fromUri === uri ? lk.toPreview : lk.fromPreview) ?? undefined,
          }))
        )
        .catch(() => []);
      return { event: ev, uri, links };
    });

    ctx.actions.register('create_event', async (payload, { principal }) =>
      createEventCore(payload, principal)
    );

    ctx.actions.register('update_event', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.write');
      const eventId = String(payload.eventId ?? '').trim();
      const [row] = await ctx.db.query<EventRow>(
        'SELECT * FROM calendar_events WHERE id = $1 AND workspace_id = $2',
        [eventId, principal.workspaceId]
      );
      if (!row) throw new Error('日程不存在');
      const cur = rowToEvent(row);

      const title = payload.title !== undefined ? String(payload.title).trim() : cur.title;
      const description =
        payload.description !== undefined ? String(payload.description).trim() : cur.description;
      const startAt = payload.startAt ? new Date(String(payload.startAt)).toISOString() : cur.startAt;
      const endAt = payload.endAt ? new Date(String(payload.endAt)).toISOString() : cur.endAt;
      if (new Date(endAt).getTime() <= new Date(startAt).getTime()) {
        throw new Error('结束时间必须晚于开始时间 / End time must be after start time');
      }
      const allDay = payload.allDay !== undefined ? Boolean(payload.allDay) : cur.allDay;
      const reminderMinutes =
        payload.reminderMinutes !== undefined
          ? Math.max(0, Math.min(10080, Number(payload.reminderMinutes) || 0))
          : cur.reminderMinutes;
      const recurrenceRule =
        payload.recurrenceRule !== undefined
          ? payload.recurrenceRule
            ? String(payload.recurrenceRule).trim()
            : null
          : cur.recurrenceRule;
      const location = payload.location !== undefined ? String(payload.location).trim() : cur.location;
      const color = payload.color !== undefined ? String(payload.color).trim() : cur.color;
      const attendees = Array.isArray(payload.attendeeIds)
        ? await resolveAttendees(principal.workspaceId, payload.attendeeIds, principal)
        : cur.attendees;

      const updatedRows = await ctx.db.query<EventRow>(
        `UPDATE calendar_events
         SET title = $1, description = $2, start_at = $3, end_at = $4,
             all_day = $5, reminder_minutes = $6, recurrence_rule = $7,
             location = $8, color = $9, attendees_json = $10, updated_at = NOW()
         WHERE id = $11 AND workspace_id = $12
         RETURNING *`,
        [
          title,
          description,
          startAt,
          endAt,
          allDay,
          reminderMinutes,
          recurrenceRule,
          location,
          color,
          JSON.stringify(attendees),
          eventId,
          principal.workspaceId,
        ]
      );
      const updated = rowToEvent(updatedRows[0]!);
      if (updated.cardId && updated.channelId) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          await messaging
            .updateInteractiveCard({ cardId: updated.cardId, card: buildInviteCard(updated) })
            .catch(() => {});
        }
      }
      await ctx.scheduler.cancel(`reminder:${eventId}`, principal.workspaceId).catch(() => {});
      await scheduleReminderForEvent(updated);
      ctx.events.publish('calendar.updated', { action: 'update', eventId });
      return { event: updated };
    });

    ctx.actions.register('rsvp', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.write');
      const eventId = String(payload.eventId ?? '').trim();
      const rawStatus = String(payload.status ?? 'accepted');
      const rsvpStatus: RsvpStatus = (['accepted', 'tentative', 'declined', 'pending'].includes(rawStatus)
        ? rawStatus
        : 'accepted') as RsvpStatus;

      const [row] = await ctx.db.query<EventRow>(
        'SELECT * FROM calendar_events WHERE id = $1 AND workspace_id = $2',
        [eventId, principal.workspaceId]
      );
      if (!row) throw new Error('日程不存在');
      const cur = rowToEvent(row);

      const exists = cur.attendees.some((a) => a.userId === principal.id);
      const nextAttendees: CalendarAttendee[] = exists
        ? cur.attendees.map((a) =>
            a.userId === principal.id
              ? { ...a, displayName: principal.displayName, rsvp: rsvpStatus }
              : a
          )
        : [...cur.attendees, { userId: principal.id, displayName: principal.displayName, rsvp: rsvpStatus }];

      const updatedRows = await ctx.db.query<EventRow>(
        `UPDATE calendar_events SET attendees_json = $1, updated_at = NOW()
         WHERE id = $2 AND workspace_id = $3 RETURNING *`,
        [JSON.stringify(nextAttendees), eventId, principal.workspaceId]
      );
      const updated = rowToEvent(updatedRows[0]!);

      if (updated.cardId && updated.channelId) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          await messaging
            .updateInteractiveCard({ cardId: updated.cardId, card: buildInviteCard(updated) })
            .catch(() => {});
        }
      }
      ctx.events.publish('calendar.updated', { action: 'rsvp', eventId, userId: principal.id, status: rsvpStatus });
      return { event: updated };
    });

    ctx.actions.register('cancel_event', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.delete');
      const eventId = String(payload.eventId ?? '').trim();
      const updatedRows = await ctx.db.query<EventRow>(
        `UPDATE calendar_events SET status = 'cancelled', updated_at = NOW()
         WHERE id = $1 AND workspace_id = $2 RETURNING *`,
        [eventId, principal.workspaceId]
      );
      if (!updatedRows[0]) throw new Error('日程不存在');
      const updated = rowToEvent(updatedRows[0]);
      await ctx.scheduler.cancel(`reminder:${eventId}`, principal.workspaceId).catch(() => {});
      if (updated.cardId && updated.channelId) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          await messaging
            .updateInteractiveCard({ cardId: updated.cardId, card: buildInviteCard(updated) })
            .catch(() => {});
        }
      }
      ctx.events.publish('calendar.updated', { action: 'cancel', eventId });
      void ctx.domainEvents
        .emit({
          type: 'calendar.event.cancelled',
          resourceUri: buildResourceUri({
            workspaceId: principal.workspaceId,
            pluginId: 'official.calendar',
            entityType: 'event',
            entityId: eventId,
          }),
          principal,
          data: { eventId, title: updated.title },
        })
        .catch(() => {});
      return { event: updated };
    });

    ctx.actions.register('delete_event', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.delete');
      const eventId = String(payload.eventId ?? '').trim();
      await ctx.db.query('DELETE FROM calendar_events WHERE id = $1 AND workspace_id = $2', [
        eventId,
        principal.workspaceId,
      ]);
      await ctx.scheduler.cancel(`reminder:${eventId}`, principal.workspaceId).catch(() => {});
      ctx.events.publish('calendar.updated', { action: 'delete', eventId });
      return { deleted: true, eventId };
    });

    ctx.actions.register('attach_agenda_doc', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.write');
      const eventId = String(payload.eventId ?? '').trim();
      const [row] = await ctx.db.query<EventRow>(
        'SELECT * FROM calendar_events WHERE id = $1 AND workspace_id = $2',
        [eventId, principal.workspaceId]
      );
      if (!row) throw new Error('日程不存在');
      const ev = rowToEvent(row);
      if (ev.docId) return { event: ev, docId: ev.docId, docTitle: ev.docTitle };

      const docsCap = ctx.capabilities.get<DocsCapabilityV1>('cap:docs/v1');
      if (!docsCap) throw new Error('协同知识库插件未启用');
      const createdDoc = await docsCap.createDocument({
        workspaceId: principal.workspaceId,
        title: `会议议程与纪要 · ${ev.title}`,
        contentMarkdown: [
          `# ${ev.title}`,
          '',
          `- **时间**：${formatTimeRange(ev.startAt, ev.endAt)}`,
          `- **组织者**：${ev.organizerName}`,
          `- **参会人**：${ev.attendees.map((a) => a.displayName).join('、') || principal.displayName}`,
          '',
          '## 一、会议议程',
          ev.description || '- （在此补充会议议程）',
          '',
          '## 二、会议纪要与行动项',
          '- [ ] 待补充行动项与负责人',
        ].join('\n'),
        authorId: principal.id,
        authorName: principal.displayName,
      });

      const updatedRows = await ctx.db.query<EventRow>(
        `UPDATE calendar_events SET doc_id = $1, doc_title = $2, updated_at = NOW()
         WHERE id = $3 AND workspace_id = $4 RETURNING *`,
        [createdDoc.id, createdDoc.title, eventId, principal.workspaceId]
      );
      const updated = rowToEvent(updatedRows[0]!);
      await ctx.links
        .link({
          fromUri: buildResourceUri({
            workspaceId: principal.workspaceId,
            pluginId: 'official.calendar',
            entityType: 'event',
            entityId: ev.id,
          }),
          toUri: createdDoc.uri,
          relation: 'minutes_of',
          label: createdDoc.title,
          principal,
        })
        .catch(() => {});
      ctx.events.publish('calendar.updated', { action: 'attach_doc', eventId });
      return { event: updated, docId: createdDoc.id, docTitle: createdDoc.title, route: createdDoc.route };
    });

    ctx.actions.register('start_event_meeting', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.write');
      const eventId = String(payload.eventId ?? '').trim();
      const [row] = await ctx.db.query<EventRow>(
        'SELECT * FROM calendar_events WHERE id = $1 AND workspace_id = $2',
        [eventId, principal.workspaceId]
      );
      if (!row) throw new Error('日程不存在');
      const ev = rowToEvent(row);
      const rtcCap = ctx.capabilities.get<RtcCapabilityV1>('cap:rtc/v1');
      if (!rtcCap) throw new Error('音视频会议插件未启用');

      const room = await rtcCap.createRoom({
        workspaceId: principal.workspaceId,
        title: ev.title,
        creatorId: principal.id,
        creatorName: principal.displayName,
        channelId: ev.channelId ?? undefined,
        mode: 'video',
        inviteeUserIds: ev.attendees.map((a) => a.userId).filter((u) => u !== principal.id),
      });
      const meetingUrl = room.joinUrl ?? (room.providerId === 'official.rtc-p2p' ? '/rtc-p2p' : '/tytalk');
      const updatedRows = await ctx.db.query<EventRow>(
        `UPDATE calendar_events
         SET meeting_provider = $1, meeting_id = $2, meeting_room_id = $3, meeting_url = $4, updated_at = NOW()
         WHERE id = $5 AND workspace_id = $6 RETURNING *`,
        [room.providerId, room.meetingId, room.roomId, meetingUrl, eventId, principal.workspaceId]
      );
      ctx.events.publish('calendar.updated', { action: 'meeting_started', eventId });
      return { event: rowToEvent(updatedRows[0]!), room, route: meetingUrl };
    });

    ctx.actions.register('check_availability', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.read');
      const dateStr = String(payload.date ?? new Date().toISOString().slice(0, 10)).slice(0, 10);
      const slotMinutes = Math.max(15, Math.min(180, Number(payload.slotMinutes ?? 30) || 30));
      const userIds = Array.isArray(payload.userIds) && payload.userIds.length > 0
        ? payload.userIds.map((x) => String(x))
        : [principal.id];

      const dayStart = new Date(`${dateStr}T00:00:00.000Z`);
      const dayEnd = new Date(`${dateStr}T23:59:59.999Z`);
      const rows = await ctx.db.query<EventRow>(
        `SELECT * FROM calendar_events
         WHERE workspace_id = $1 AND status = 'confirmed'
           AND end_at > $2 AND start_at < $3
         ORDER BY start_at ASC`,
        [principal.workspaceId, dayStart.toISOString(), dayEnd.toISOString()]
      );
      const allDayEvents = rows.map(rowToEvent);
      const busyByUser: Record<string, Array<{ eventId: string; title: string; startAt: string; endAt: string }>> = {};
      const combinedBusy: Array<{ start: number; end: number }> = [];

      for (const uid of userIds) {
        const userBusy = allDayEvents
          .filter(
            (e) =>
              e.organizerId === uid ||
              e.attendees.some((a) => a.userId === uid && a.rsvp !== 'declined')
          )
          .map((e) => ({
            eventId: e.id,
            title: e.title,
            startAt: e.startAt,
            endAt: e.endAt,
          }));
        busyByUser[uid] = userBusy;
        for (const b of userBusy) {
          combinedBusy.push({ start: new Date(b.startAt).getTime(), end: new Date(b.endAt).getTime() });
        }
      }

      // Compute suggested common free slots during 09:00..19:00 local-ish working window
      const tzOffsetMs = Number(payload.timezoneOffsetMinutes ?? 480) * 60_000;
      const workStartUtc = new Date(`${dateStr}T09:00:00.000Z`).getTime() - tzOffsetMs;
      const workEndUtc = new Date(`${dateStr}T19:00:00.000Z`).getTime() - tzOffsetMs;
      const stepMs = slotMinutes * 60_000;
      const freeSlots: Array<{ startAt: string; endAt: string }> = [];
      for (let t = workStartUtc; t + stepMs <= workEndUtc && freeSlots.length < 12; t += stepMs) {
        const slotEnd = t + stepMs;
        const overlaps = combinedBusy.some((b) => b.start < slotEnd && b.end > t);
        if (!overlaps) {
          freeSlots.push({ startAt: new Date(t).toISOString(), endAt: new Date(slotEnd).toISOString() });
        }
      }

      return { date: dateStr, slotMinutes, userIds, busyByUser, freeSlots };
    });

    ctx.actions.register('export_ics', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'calendar.read');
      const eventId = payload.eventId ? String(payload.eventId).trim() : null;
      const rows = eventId
        ? await ctx.db.query<EventRow>(
            'SELECT * FROM calendar_events WHERE id = $1 AND workspace_id = $2',
            [eventId, principal.workspaceId]
          )
        : await ctx.db.query<EventRow>(
            `SELECT * FROM calendar_events WHERE workspace_id = $1 AND status = 'confirmed' ORDER BY start_at ASC LIMIT 200`,
            [principal.workspaceId]
          );
      const events = rows.map(rowToEvent);
      return {
        filename: eventId ? `${eventId}.ics` : 'nebulaloom-calendar.ics',
        mimeType: 'text/calendar;charset=utf-8',
        ics: buildIcsCalendar(events),
        count: events.length,
      };
    });

    // ==================== AI Tools ====================

    ctx.tools.register('list_calendar_events', async (args, { principal }) => {
      const fromIso = args.fromIso ? String(args.fromIso) : new Date().toISOString();
      const toIso = args.toIso
        ? String(args.toIso)
        : new Date(Date.now() + 7 * 86400_000).toISOString();
      const events = await calendarCap.listEvents({
        workspaceId: principal.workspaceId,
        userId: principal.id,
        fromIso,
        toIso,
      });
      return { count: events.length, events };
    });

    ctx.tools.register('create_calendar_event', async (args, { principal }) => {
      const res = await createEventCore(args, principal);
      return {
        eventId: res.event.id,
        title: res.event.title,
        startAt: res.event.startAt,
        endAt: res.event.endAt,
        docId: res.event.docId,
        meetingId: res.event.meetingId,
      };
    });

    ctx.tools.register('check_team_availability', async (args, { principal }) => {
      const dateStr = String(args.date ?? new Date().toISOString().slice(0, 10)).slice(0, 10);
      const rows = await ctx.db.query<EventRow>(
        `SELECT * FROM calendar_events WHERE workspace_id = $1 AND status = 'confirmed'
           AND end_at > $2 AND start_at < $3`,
        [principal.workspaceId, `${dateStr}T00:00:00.000Z`, `${dateStr}T23:59:59.999Z`]
      );
      return {
        date: dateStr,
        scheduledCount: rows.length,
        events: rows.map(rowToEvent).map((e) => ({
          title: e.title,
          startAt: e.startAt,
          endAt: e.endAt,
          attendees: e.attendees.map((a) => a.displayName),
        })),
      };
    });
  },
});
