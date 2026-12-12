import { randomUUID } from 'node:crypto';
import {
  buildResourceUri,
  type AiGatewayCapabilityV1,
  type DocsCapabilityV1,
  type InteractiveCard,
  type MessagingCapabilityV1,
  type MinutesCapabilityV1,
  type Principal,
  type TasksCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';

export interface MinuteSegment {
  id: string;
  speaker: string;
  startSec: number;
  text: string;
}

export interface MinuteActionItem {
  id: string;
  title: string;
  assigneeName?: string;
  assigneeId?: string;
  dueDate?: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  dispatchedTaskId?: string | null;
}

export interface MinuteChapter {
  title: string;
  startSec: number;
  summary: string;
}

export interface MeetingMinuteRecord {
  id: string;
  workspaceId: string;
  title: string;
  status: 'draft' | 'transcribing' | 'ready';
  sourceType: 'audio' | 'live_mic' | 'transcript' | 'calendar';
  durationSec: number;
  language: string;
  summary: string;
  decisions: string[];
  risks: string[];
  chapters: MinuteChapter[];
  keywords: string[];
  segments: MinuteSegment[];
  actionItems: MinuteActionItem[];
  meetingRoomId: string | null;
  calendarEventId: string | null;
  channelId: string | null;
  docId: string | null;
  sourceUri: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

interface MinuteDbRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  title: string;
  status: string;
  source_type: string;
  duration_sec: number;
  language: string;
  summary: string;
  decisions_json: string;
  risks_json: string;
  chapters_json: string;
  keywords_json: string;
  segments_json: string;
  action_items_json: string;
  meeting_room_id: string | null;
  calendar_event_id: string | null;
  channel_id: string | null;
  doc_id: string | null;
  source_uri: string | null;
  created_by: string;
  created_by_name: string;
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

function rowToMinute(r: MinuteDbRow): MeetingMinuteRecord {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    title: r.title,
    status: r.status === 'transcribing' ? 'transcribing' : r.status === 'draft' ? 'draft' : 'ready',
    sourceType: (r.source_type as MeetingMinuteRecord['sourceType']) || 'transcript',
    durationSec: Number(r.duration_sec ?? 0),
    language: r.language || 'zh-CN',
    summary: r.summary ?? '',
    decisions: safeJson<string[]>(r.decisions_json, []),
    risks: safeJson<string[]>(r.risks_json, []),
    chapters: safeJson<MinuteChapter[]>(r.chapters_json, []),
    keywords: safeJson<string[]>(r.keywords_json, []),
    segments: safeJson<MinuteSegment[]>(r.segments_json, []),
    actionItems: safeJson<MinuteActionItem[]>(r.action_items_json, []),
    meetingRoomId: r.meeting_room_id ?? null,
    calendarEventId: r.calendar_event_id ?? null,
    channelId: r.channel_id ?? null,
    docId: r.doc_id ?? null,
    sourceUri: r.source_uri ?? null,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function formatSecTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function parseTranscriptToSegments(transcriptText: string, defaultSpeaker = '参会人'): MinuteSegment[] {
  const lines = transcriptText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: MinuteSegment[] = [];
  let cursorSec = 0;

  for (const line of lines) {
    // Pattern: "[01:25] Alice: text" or "01:25 张三：text" or "张三: text"
    const m = /^(?:\[?(\d{1,2}):(\d{2})\]?\s+)?([^：:\n]{1,24})\s*[:：]\s*(.+)$/.exec(line);
    if (m) {
      const parsedSec =
        m[1] !== undefined && m[2] !== undefined ? Number(m[1]) * 60 + Number(m[2]) : cursorSec;
      out.push({
        id: `seg_${randomUUID().slice(0, 6)}`,
        speaker: m[3]!.trim() || defaultSpeaker,
        startSec: parsedSec,
        text: m[4]!.trim(),
      });
      cursorSec = Math.max(cursorSec, parsedSec) + 18;
    } else {
      out.push({
        id: `seg_${randomUUID().slice(0, 6)}`,
        speaker: defaultSpeaker,
        startSec: cursorSec,
        text: line,
      });
      cursorSec += 18;
    }
  }
  return out;
}

export function extractDeterministicSummary(title: string, segments: MinuteSegment[]) {
  const speakers = Array.from(new Set(segments.map((s) => s.speaker)));
  const decisions: string[] = [];
  const risks: string[] = [];
  const actionItems: MinuteActionItem[] = [];

  for (const seg of segments) {
    const t = seg.text;
    if (/决定|确认|结论|达成一致|通过|定稿|decided|agreed|confirmed/i.test(t)) {
      decisions.push(`${seg.speaker}：${t}`);
    }
    if (/风险|阻塞|延期|问题|担心|隐患|risk|blocker|delay/i.test(t)) {
      risks.push(`${seg.speaker}：${t}`);
    }
    if (/负责|跟进|待办|行动项|下周|明天|完成|整理|上线|TODO|action|follow up/i.test(t)) {
      actionItems.push({
        id: `act_${randomUUID().slice(0, 6)}`,
        title: t.length > 72 ? `${t.slice(0, 72)}…` : t,
        assigneeName: seg.speaker,
        priority: /紧急|P0|阻塞|urgent/i.test(t) ? 'urgent' : /优先|尽快|high/i.test(t) ? 'high' : 'medium',
      });
    }
  }

  const chapters: MinuteChapter[] = [];
  if (segments.length > 0) {
    const chunkSize = Math.max(2, Math.ceil(segments.length / 3));
    for (let i = 0; i < segments.length; i += chunkSize) {
      const slice = segments.slice(i, i + chunkSize);
      chapters.push({
        title: `议题 ${chapters.length + 1}（${slice[0]!.speaker} 等发言）`,
        startSec: slice[0]!.startSec,
        summary: slice.map((x) => x.text).join(' ').slice(0, 120),
      });
    }
  }

  const summary =
    segments.length === 0
      ? `「${title}」尚无逐字稿内容，可开始实时语音记录或粘贴文字后重新生成 AI 纪要。`
      : `本次「${title}」共有 ${speakers.length} 位发言人（${speakers.slice(0, 5).join('、')}）参与，记录 ${segments.length} 段发言；共提炼出 ${decisions.length} 项核心决议、${risks.length} 项关注风险与 ${actionItems.length} 条待跟进行动项。`;

  const keywordPool = segments
    .map((s) => s.text)
    .join(' ')
    .match(/[\u4e00-\u9fa5]{2,5}|[A-Za-z][A-Za-z0-9_-]{3,}/g);
  const freq = new Map<string, number>();
  for (const w of keywordPool ?? []) {
    if (/^(我们|大家|这个|那个|今天|已经|可以|需要|然后|所以|问题|一下)$/.test(w)) continue;
    freq.set(w, (freq.get(w) ?? 0) + 1);
  }
  const keywords = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([w]) => w);

  return { summary, decisions, risks, chapters, keywords, actionItems };
}

function buildMinuteMarkdown(m: MeetingMinuteRecord): string {
  const lines = [
    `# 🎙️ 会议纪要：${m.title}`,
    '',
    `> 生成时间：${new Date(m.createdAt).toLocaleString('zh-CN')} · 记录人：${m.createdByName} · 时长：${formatSecTimestamp(m.durationSec)}`,
    '',
    '## 一、核心摘要',
    m.summary || '（暂无摘要）',
    '',
    '## 二、关键决议',
    ...(m.decisions.length > 0 ? m.decisions.map((d) => `- ✅ ${d}`) : ['- 暂无显式决议']),
    '',
    '## 三、风险与阻塞',
    ...(m.risks.length > 0 ? m.risks.map((r) => `- ⚠️ ${r}`) : ['- 暂无明显风险']),
    '',
    '## 四、行动项（Action Items）',
    ...(m.actionItems.length > 0
      ? m.actionItems.map(
          (a) =>
            `- [ ] **${a.title}**${a.assigneeName ? ` — 负责人：${a.assigneeName}` : ''}${a.dueDate ? `（截止 ${a.dueDate}）` : ''}`
        )
      : ['- 暂无行动项']),
    '',
    '## 五、完整发言逐字稿',
    ...m.segments.map((s) => `- **[${formatSecTimestamp(s.startSec)}] ${s.speaker}**：${s.text}`),
  ];
  return lines.join('\n');
}

export const minutesPlugin = definePlugin({
  manifest: {
    id: 'official.minutes',
    name: '智能会议纪要',
    version: '1.0.0',
    description:
      '开源 AI 会议妙记：支持实时语音听写、音频/逐字稿导入、发言人时间轴、AI 自动提炼摘要/决议/风险，并一键批量派发待办、归档知识库文档与推送群卡片',
    author: 'NebulaLoom Official',
    category: 'ai',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
    provides: [{ capability: 'cap:minutes/v1', description: '智能会议纪要、发言逐字稿与行动项提取能力' }],
    consumes: [
      { capability: 'cap:tasks/v1', required: false },
      { capability: 'cap:docs/v1', required: false },
      { capability: 'cap:messaging/v1', required: false },
      { capability: 'cap:ai-gateway/v1', required: false },
    ],
    permissions: {
      declare: [
        {
          key: 'minutes.read',
          name: '查看会议纪要、发言逐字稿与行动项',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'minutes.write',
          name: '新建、编辑会议纪要、AI 总结与派发待办',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'minutes.delete',
          name: '删除会议纪要',
          defaultRoles: ['owner', 'admin', 'manager'],
          riskLevel: 'write',
        },
      ],
      request: ['tasks.read', 'tasks.write', 'docs.write', 'im.message.send'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'ai-minutes',
          label: '会议纪要',
          icon: 'mic',
          route: '/minutes',
          order: 25,
          requiredPermission: 'minutes.read',
        },
      ],
      exposeSlots: ['minutes.detail.actions'],
      injectSlots: [],
      intents: [
        {
          id: 'create_minute_from_event',
          label: '生成会议纪要',
          description: '基于日程或群聊内容快速创建结构化会议纪要',
          icon: 'mic',
          acceptsTypes: ['calendar.event', 'im.message', 'text/plain'],
          action: 'create_minute',
          requiredPermission: 'minutes.write',
        },
      ],
    },
    hooks: { expose: ['minutes.created', 'minutes.summarized'], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'list_meeting_minutes',
          description: '列出当前团队最近的智能会议纪要及核心摘要',
          riskLevel: 'read',
          requiredPermission: 'minutes.read',
          inputSchema: {
            type: 'object',
            properties: {
              limit: { type: 'number', description: '返回数量上限（默认 15）' },
            },
          },
        },
        {
          name: 'create_meeting_minute',
          description: '根据逐字稿或发言内容创建一份智能会议纪要并自动提炼决议与行动项',
          riskLevel: 'write',
          requiredPermission: 'minutes.write',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '会议主题' },
              transcriptText: { type: 'string', description: '逐字稿文本（支持“发言人: 内容”按行分隔）' },
              channelId: { type: 'string', description: '可选关联群聊 ID' },
            },
            required: ['title'],
          },
        },
        {
          name: 'summarize_meeting_minute',
          description: '重新调用 AI 对指定会议纪要提炼摘要、决议、风险与行动项',
          riskLevel: 'write',
          requiredPermission: 'minutes.write',
          inputSchema: {
            type: 'object',
            properties: {
              minuteId: { type: 'string', description: '会议纪要 ID' },
            },
            required: ['minuteId'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS meeting_minutes (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ready',
        source_type TEXT NOT NULL DEFAULT 'transcript',
        duration_sec INTEGER NOT NULL DEFAULT 0,
        language TEXT NOT NULL DEFAULT 'zh-CN',
        summary TEXT NOT NULL DEFAULT '',
        decisions_json TEXT NOT NULL DEFAULT '[]',
        risks_json TEXT NOT NULL DEFAULT '[]',
        chapters_json TEXT NOT NULL DEFAULT '[]',
        keywords_json TEXT NOT NULL DEFAULT '[]',
        segments_json TEXT NOT NULL DEFAULT '[]',
        action_items_json TEXT NOT NULL DEFAULT '[]',
        meeting_room_id TEXT,
        calendar_event_id TEXT,
        channel_id TEXT,
        doc_id TEXT,
        source_uri TEXT,
        created_by TEXT NOT NULL,
        created_by_name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_meeting_minutes_ws ON meeting_minutes(workspace_id, created_at DESC);
    `);

    const ensureStarterMinute = async (workspaceId: string): Promise<void> => {
      const cnt = await ctx.db.query<{ cnt: number | string }>(
        'SELECT COUNT(*)::int AS cnt FROM meeting_minutes WHERE workspace_id = $1',
        [workspaceId]
      );
      if (Number(cnt[0]?.cnt ?? 0) > 0) return;

      const sampleSegments = parseTranscriptToSegments(
        [
          '00:08 产品负责人: 今天重点同步 NebulaLoom v0.1.8 的组合里程碑，包括多维表格、会议纪要和全局 AI Copilot。',
          '00:42 架构师: 我们确认通过 Protocol v2 实体链接打通所有插件，会议纪要提取的行动项可以一键批量派发到团队待办。',
          '01:35 客户端研发: 风险点是 GitHub Actions 同时跑 3 个 macOS Runner 容易排队超时，建议合并 ARM64 和 Intel 到同一个构建任务。',
          '02:18 产品负责人: 达成一致！客户端研发负责本周内完成 CI 合并优化，架构师跟进多维表格公式引擎与跨插件单测。',
        ].join('\n')
      );
      const extracted = extractDeterministicSummary('NebulaLoom 季度产品与插件架构同步会（示例）', sampleSegments);
      const id = `min_${randomUUID().slice(0, 8)}`;
      await ctx.db.query(
        `INSERT INTO meeting_minutes
         (id, workspace_id, title, status, source_type, duration_sec, summary, decisions_json, risks_json, chapters_json, keywords_json, segments_json, action_items_json, created_by, created_by_name)
         VALUES ($1, $2, $3, 'ready', 'transcript', 180, $4, $5, $6, $7, $8, $9, $10, 'system', 'NebulaLoom')`,
        [
          id,
          workspaceId,
          'NebulaLoom 季度产品与插件架构同步会（示例）',
          extracted.summary,
          JSON.stringify(extracted.decisions),
          JSON.stringify(extracted.risks),
          JSON.stringify(extracted.chapters),
          JSON.stringify(extracted.keywords),
          JSON.stringify(sampleSegments),
          JSON.stringify(extracted.actionItems),
        ]
      );
    };

    const loadMinute = async (workspaceId: string, minuteId: string): Promise<MeetingMinuteRecord | null> => {
      const rows = await ctx.db.query<MinuteDbRow>(
        'SELECT * FROM meeting_minutes WHERE id = $1 AND workspace_id = $2',
        [minuteId, workspaceId]
      );
      return rows[0] ? rowToMinute(rows[0]) : null;
    };

    // Retain dispatched tasks even when the model rewrites or omits an action.
    const mergeDispatched = (previous: MinuteActionItem[], incoming: MinuteActionItem[]) => {
      const kept = previous.filter(item => item.dispatchedTaskId);
      const keys = new Set(kept.map(item => item.title.trim().toLowerCase()));
      return [...kept, ...incoming.filter(item => !kept.some(k => k.id === item.id) &&
        !keys.has(item.title.trim().toLowerCase())).map(({dispatchedTaskId, ...item}) => item)];
    };

    const runSmartSummarize = async (title: string, segments: MinuteSegment[]) => {
      const fallback = extractDeterministicSummary(title, segments);
      const ai = ctx.capabilities.get<AiGatewayCapabilityV1>('cap:ai-gateway/v1');
      if (!ai || segments.length === 0) return fallback;
      try {
        const transcript = segments
          .slice(0, 120)
          .map((s) => `[${formatSecTimestamp(s.startSec)}] ${s.speaker}: ${s.text}`)
          .join('\n');
        const res = await ai.completeText({
          systemPrompt:
            '你是专业的企业级会议纪要 AI 助手。请严格返回合法 JSON（不要 Markdown 代码块包裹），结构为：{"summary":"简明会议总结","decisions":["决议1"],"risks":["风险1"],"keywords":["关键词"],"chapters":[{"title":"章节名","startSec":0,"summary":"要点"}],"actionItems":[{"title":"具体待办","assigneeName":"负责人","priority":"medium"}]}',
          userPrompt: `会议主题：${title}\n\n会议逐字稿：\n${transcript}`,
          maxTokens: 900,
        });
        const raw = (res.text ?? '').trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(raw) as Partial<{
          summary: string;
          decisions: string[];
          risks: string[];
          keywords: string[];
          chapters: MinuteChapter[];
          actionItems: Array<{ title: string; assigneeName?: string; dueDate?: string; priority?: string }>;
        }>;
        if (parsed && typeof parsed.summary === 'string' && parsed.summary.trim()) {
          return {
            summary: parsed.summary.trim(),
            decisions: Array.isArray(parsed.decisions) ? parsed.decisions.map(String) : fallback.decisions,
            risks: Array.isArray(parsed.risks) ? parsed.risks.map(String) : fallback.risks,
            keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map(String).slice(0, 8) : fallback.keywords,
            chapters: Array.isArray(parsed.chapters) && parsed.chapters.length > 0 ? parsed.chapters : fallback.chapters,
            actionItems: Array.isArray(parsed.actionItems)
              ? parsed.actionItems.map((a): MinuteActionItem => ({
                  id: `act_${randomUUID().slice(0, 6)}`,
                  title: String(a.title ?? '').trim() || '待跟进事项',
                  assigneeName: a.assigneeName ? String(a.assigneeName) : undefined,
                  dueDate: a.dueDate ? String(a.dueDate) : undefined,
                  priority:
                    a.priority === 'urgent' || a.priority === 'high' || a.priority === 'low'
                      ? a.priority
                      : ('medium' as const),
                }))
              : fallback.actionItems,
          };
        }
      } catch {
        // Fallback to deterministic extraction
      }
      return fallback;
    };

    const createMinuteInternal = async (input: {
      workspaceId: string;
      title: string;
      transcriptText?: string;
      segments?: Array<{ speaker: string; startSec?: number; text: string }>;
      sourceType?: MeetingMinuteRecord['sourceType'];
      durationSec?: number;
      meetingRoomId?: string | null;
      calendarEventId?: string | null;
      channelId?: string | null;
      sourceUri?: string | null;
      actorId: string;
      actorName: string;
      principal?: Principal;
      autoSummarize?: boolean;
    }): Promise<MeetingMinuteRecord> => {
      const id = `min_${randomUUID().slice(0, 8)}`;
      const title = input.title.trim() || '未命名会议纪要';
      const segments: MinuteSegment[] =
        Array.isArray(input.segments) && input.segments.length > 0
          ? input.segments.map((s, idx) => ({
              id: `seg_${randomUUID().slice(0, 6)}`,
              speaker: String(s.speaker || '参会人').trim(),
              startSec: Number(s.startSec ?? idx * 15),
              text: String(s.text ?? '').trim(),
            }))
          : input.transcriptText
            ? parseTranscriptToSegments(input.transcriptText, input.actorName)
            : [];
      const durationSec =
        input.durationSec ?? (segments.length > 0 ? Math.max(60, segments[segments.length - 1]!.startSec + 20) : 0);

      const extracted =
        input.autoSummarize !== false
          ? await runSmartSummarize(title, segments)
          : { summary: '', decisions: [], risks: [], chapters: [], keywords: [], actionItems: [] };

      await ctx.db.query(
        `INSERT INTO meeting_minutes
         (id, workspace_id, title, status, source_type, duration_sec, summary, decisions_json, risks_json, chapters_json, keywords_json, segments_json, action_items_json, meeting_room_id, calendar_event_id, channel_id, source_uri, created_by, created_by_name)
         VALUES ($1, $2, $3, 'ready', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [
          id,
          input.workspaceId,
          title,
          input.sourceType ?? 'transcript',
          durationSec,
          extracted.summary,
          JSON.stringify(extracted.decisions),
          JSON.stringify(extracted.risks),
          JSON.stringify(extracted.chapters),
          JSON.stringify(extracted.keywords),
          JSON.stringify(segments),
          JSON.stringify(extracted.actionItems),
          input.meetingRoomId ?? null,
          input.calendarEventId ?? null,
          input.channelId ?? null,
          input.sourceUri ?? null,
          input.actorId,
          input.actorName,
        ]
      );

      const minuteUri = buildResourceUri({
        workspaceId: input.workspaceId,
        pluginId: 'official.minutes',
        entityType: 'minute',
        entityId: id,
      });
      if (input.sourceUri && input.principal) {
        await ctx.links
          .link({
            fromUri: input.sourceUri,
            toUri: minuteUri,
            relation: 'minutes_of',
            label: title,
            principal: input.principal,
          })
          .catch(() => {});
      }
      if (input.calendarEventId && input.principal) {
        const evtUri = buildResourceUri({
          workspaceId: input.workspaceId,
          pluginId: 'official.calendar',
          entityType: 'event',
          entityId: input.calendarEventId,
        });
        await ctx.links
          .link({
            fromUri: evtUri,
            toUri: minuteUri,
            relation: 'minutes_of',
            label: title,
            principal: input.principal,
          })
          .catch(() => {});
      }
      ctx.events.publish('minutes.updated', { action: 'created', minuteId: id }, undefined, input.workspaceId);
      return (await loadMinute(input.workspaceId, id))!;
    };

    // Provide cap:minutes/v1
    const minutesCapability: MinutesCapabilityV1 = {
      async createMinute(input) {
        const m = await createMinuteInternal({
          ...input,
          actorName: input.actorName ?? input.actorId,
        });
        return {
          id: m.id,
          title: m.title,
          summary: m.summary,
          actionItemCount: m.actionItems.length,
          uri: buildResourceUri({
            workspaceId: input.workspaceId,
            pluginId: 'official.minutes',
            entityType: 'minute',
            entityId: m.id,
          }),
          route: `/minutes?id=${m.id}`,
        };
      },
      async listMinutes(input) {
        await ensureStarterMinute(input.workspaceId);
        const rows = await ctx.db.query<MinuteDbRow>(
          'SELECT * FROM meeting_minutes WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2',
          [input.workspaceId, Math.max(1, Math.min(50, input.limit ?? 20))]
        );
        return rows.map((r) => {
          const m = rowToMinute(r);
          return {
            id: m.id,
            title: m.title,
            status: m.status,
            summary: m.summary,
            createdAt: m.createdAt,
            uri: buildResourceUri({
              workspaceId: input.workspaceId,
              pluginId: 'official.minutes',
              entityType: 'minute',
              entityId: m.id,
            }),
            route: `/minutes?id=${m.id}`,
          };
        });
      },
    };
    ctx.capabilities.register('cap:minutes/v1', minutesCapability, {
      priority: 100,
      providerKey: 'official.minutes',
    });

    const getAccessibleChannelIds = async (
      principal: Parameters<typeof ctx.security.assertPermission>[0]
    ): Promise<Set<string>> => {
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) return new Set<string>();
      const channels = await messaging
        .listChannelsForUser(principal.id, principal.workspaceId)
        .catch(() => []);
      return new Set(channels.map((c) => c.id));
    };

    const canAccessMinute = async (
      minute: MeetingMinuteRecord,
      principal: Parameters<typeof ctx.security.assertPermission>[0],
      accessibleChannelIds?: Set<string>
    ): Promise<boolean> => {
      if (minute.workspaceId !== principal.workspaceId) return false;
      if (minute.createdBy === principal.id || minute.createdBy === 'system') return true;
      if (minute.channelId) {
        const chSet = accessibleChannelIds ?? (await getAccessibleChannelIds(principal));
        if (chSet.has(minute.channelId)) return true;
      }
      return false;
    };

    const assertCanAccessMinute = async (
      minute: MeetingMinuteRecord,
      principal: Parameters<typeof ctx.security.assertPermission>[0]
    ): Promise<void> => {
      if (!(await canAccessMinute(minute, principal))) {
        const err = new Error('无权访问他人的私密会议纪要');
        err.name = 'PermissionDeniedError';
        throw err;
      }
    };

    // Entity Preview
    ctx.entities.registerPreviewResolver('minute', async (minuteId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'minutes.read').allowed) return null;
      const m = await loadMinute(workspaceId, minuteId);
      if (!m) return null;
      if (!(await canAccessMinute(m, principal))) return null;
      return {
        title: `🎙️ ${m.title}`,
        subtitle: `${m.segments.length} 段发言 · ${m.actionItems.length} 项待办`,
        badge: '会议纪要',
        icon: '🎙️',
        route: `/minutes?id=${m.id}`,
        updatedAt: m.updatedAt,
      };
    });

    // Global Search
    ctx.search.registerProvider(async (query, principal) => {
      if (!ctx.security.checkPermission(principal, 'minutes.read').allowed) return [];
      const q = query.trim().toLowerCase();
      const accessibleChannelIds = Array.from(await getAccessibleChannelIds(principal));
      const rows = await ctx.db.query<MinuteDbRow>(
        `SELECT * FROM meeting_minutes
         WHERE workspace_id = $1
           AND (
             created_by = $2
             OR created_by = 'system'
             OR (channel_id IS NOT NULL AND channel_id = ANY($3::text[]))
           )
         ORDER BY updated_at DESC LIMIT 50`,
        [principal.workspaceId, principal.id, accessibleChannelIds]
      );
      return rows
        .map(rowToMinute)
        .filter(
          (m) =>
            !q ||
            m.title.toLowerCase().includes(q) ||
            m.summary.toLowerCase().includes(q) ||
            m.segments.some((s) => s.text.toLowerCase().includes(q) || s.speaker.toLowerCase().includes(q)) ||
            m.actionItems.some((a) => a.title.toLowerCase().includes(q))
        )
        .slice(0, 20)
        .map((m) => ({
          id: `minute:${m.id}`,
          pluginId: 'official.minutes',
          entityType: 'minute',
          title: `🎙️ ${m.title}`,
          snippet: m.summary.slice(0, 140),
          route: `/minutes?id=${m.id}`,
          requiredPermission: 'minutes.read',
        }));
    });

    // ─── Actions ───

    ctx.actions.register('list_minutes', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.read');
      await ensureStarterMinute(principal.workspaceId);
      const q = String(payload.search ?? '').trim().toLowerCase();
      const accessibleChannelIds = Array.from(await getAccessibleChannelIds(principal));
      const rows = await ctx.db.query<MinuteDbRow>(
        `SELECT * FROM meeting_minutes
         WHERE workspace_id = $1
           AND (
             created_by = $2
             OR created_by = 'system'
             OR (channel_id IS NOT NULL AND channel_id = ANY($3::text[]))
           )
         ORDER BY created_at DESC LIMIT 80`,
        [principal.workspaceId, principal.id, accessibleChannelIds]
      );
      let list = rows.map(rowToMinute);
      if (q) {
        list = list.filter(
          (m) =>
            m.title.toLowerCase().includes(q) ||
            m.summary.toLowerCase().includes(q) ||
            m.keywords.some((k) => k.toLowerCase().includes(q))
        );
      }
      return { minutes: list };
    });

    ctx.actions.register('get_minute', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.read');
      const minuteId = String(payload.minuteId ?? '').trim();
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) throw new Error('会议纪要不存在');
      await assertCanAccessMinute(minute, principal);
      const selfUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.minutes',
        entityType: 'minute',
        entityId: minute.id,
      });
      const rawLinks = await ctx.links
        .listFor(selfUri, principal, { direction: 'both', includePreviews: true })
        .catch(() => []);
      const linkedEntities = rawLinks.map((lk) => ({
        ...lk,
        preview: lk.fromUri === selfUri ? lk.toPreview : lk.fromPreview,
      }));
      if (ctx.security.checkPermission(principal,'tasks.read').allowed) {
        for (const item of minute.actionItems) {
          if (!item.dispatchedTaskId) continue;
          const detail = await ctx.actions.invoke<{task:{status:string}}>('official.tasks','get_task',
            {taskId:item.dispatchedTaskId},principal).catch(()=>null);
          if (detail) Object.assign(item,{taskStatus:detail.task.status});
        }
      }
      return { minute, uri: selfUri, linkedEntities };
    });

    ctx.actions.register('create_minute', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.write');
      const title = String(payload.title ?? '').trim();
      if (!title || title.length > 120) throw new Error('会议主题不能为空且不超过 120 字');
      const minute = await createMinuteInternal({
        workspaceId: principal.workspaceId,
        title,
        transcriptText: payload.transcriptText ? String(payload.transcriptText) : undefined,
        segments: Array.isArray(payload.segments)
          ? (payload.segments as Array<{ speaker: string; startSec?: number; text: string }>)
          : undefined,
        sourceType: (payload.sourceType as MeetingMinuteRecord['sourceType']) || 'transcript',
        durationSec: payload.durationSec ? Number(payload.durationSec) : undefined,
        meetingRoomId: payload.meetingRoomId ? String(payload.meetingRoomId) : null,
        calendarEventId: payload.calendarEventId ? String(payload.calendarEventId) : null,
        channelId: payload.channelId ? String(payload.channelId) : null,
        sourceUri: payload.sourceUri ? String(payload.sourceUri) : null,
        actorId: principal.id,
        actorName: principal.displayName,
        principal,
        autoSummarize: payload.autoSummarize !== false,
      });
      return {
        minute,
        uri: buildResourceUri({
          workspaceId: principal.workspaceId,
          pluginId: 'official.minutes',
          entityType: 'minute',
          entityId: minute.id,
        }),
      };
    });

    ctx.actions.register('append_segment', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.write');
      const minuteId = String(payload.minuteId ?? '').trim();
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) throw new Error('会议纪要不存在');
      await assertCanAccessMinute(minute, principal);
      const text = String(payload.text ?? '').trim();
      if (!text) throw new Error('发言内容不能为空');
      const speaker = String(payload.speaker ?? principal.displayName).trim() || principal.displayName;
      const startSec =
        payload.startSec !== undefined
          ? Number(payload.startSec)
          : minute.segments.length > 0
            ? minute.segments[minute.segments.length - 1]!.startSec + 12
            : 0;
      const seg: MinuteSegment = { id: `seg_${randomUUID().slice(0, 6)}`, speaker, startSec, text };
      const nextSegments = [...minute.segments, seg];
      const nextDuration = Math.max(minute.durationSec, startSec + 10);
      await ctx.db.query(
        'UPDATE meeting_minutes SET segments_json = $1, duration_sec = $2, updated_at = NOW() WHERE id = $3 AND workspace_id = $4',
        [JSON.stringify(nextSegments), nextDuration, minuteId, principal.workspaceId]
      );
      ctx.events.publish('minutes.updated', { action: 'segment_appended', minuteId }, undefined, principal.workspaceId);
      return { segment: seg, minute: await loadMinute(principal.workspaceId, minuteId) };
    });

    ctx.actions.register('update_minute', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.write');
      const minuteId = String(payload.minuteId ?? '').trim();
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) throw new Error('会议纪要不存在');
      await assertCanAccessMinute(minute, principal);

      const title = payload.title !== undefined ? String(payload.title).trim() || minute.title : minute.title;
      const summary = payload.summary !== undefined ? String(payload.summary) : minute.summary;
      const segments = Array.isArray(payload.segments) ? (payload.segments as MinuteSegment[]) : minute.segments;
      const actionItems = Array.isArray(payload.actionItems)
        ? mergeDispatched(minute.actionItems,payload.actionItems as MinuteActionItem[])
        : minute.actionItems;
      const decisions = Array.isArray(payload.decisions) ? payload.decisions.map(String) : minute.decisions;
      const risks = Array.isArray(payload.risks) ? payload.risks.map(String) : minute.risks;

      const written = await ctx.db.query(
        `UPDATE meeting_minutes
         SET title = $1, summary = $2, segments_json = $3, action_items_json = $4, decisions_json = $5, risks_json = $6, updated_at = NOW()
         WHERE id = $7 AND workspace_id = $8 AND action_items_json = $9 RETURNING id`,
        [
          title,
          summary,
          JSON.stringify(segments),
          JSON.stringify(actionItems),
          JSON.stringify(decisions),
          JSON.stringify(risks),
          minuteId,
          principal.workspaceId,
          JSON.stringify(minute.actionItems),
        ]
      );
      if(!written.length) throw new Error('行动项已更新，请刷新后重试');
      ctx.events.publish('minutes.updated', { action: 'updated', minuteId }, undefined, principal.workspaceId);
      return { minute: await loadMinute(principal.workspaceId, minuteId) };
    });

    ctx.actions.register('ai_summarize_minute', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.write');
      const minuteId = String(payload.minuteId ?? '').trim();
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) throw new Error('会议纪要不存在');
      await assertCanAccessMinute(minute, principal);
      const extracted = await runSmartSummarize(minute.title, minute.segments);
      extracted.actionItems = mergeDispatched(minute.actionItems, extracted.actionItems);
      const written = await ctx.db.query(
        `UPDATE meeting_minutes
         SET summary = $1, decisions_json = $2, risks_json = $3, chapters_json = $4, keywords_json = $5, action_items_json = $6, status = 'ready', updated_at = NOW()
         WHERE id = $7 AND workspace_id = $8 AND action_items_json = $9 RETURNING id`,
        [
          extracted.summary,
          JSON.stringify(extracted.decisions),
          JSON.stringify(extracted.risks),
          JSON.stringify(extracted.chapters),
          JSON.stringify(extracted.keywords),
          JSON.stringify(extracted.actionItems),
          minuteId,
          principal.workspaceId,
          JSON.stringify(minute.actionItems),
        ]
      );
      if(!written.length) throw new Error('行动项已更新，请刷新后重试');
      ctx.events.publish('minutes.updated', { action: 'summarized', minuteId }, undefined, principal.workspaceId);
      return { minute: await loadMinute(principal.workspaceId, minuteId) };
    });

    ctx.actions.register('dispatch_action_items', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.write');
      ctx.security.assertPermission(principal, 'minutes.write');
      const minuteId = String(payload.minuteId ?? '').trim();
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) throw new Error('会议纪要不存在');
      await assertCanAccessMinute(minute, principal);
      const tasksCap = ctx.capabilities.get<TasksCapabilityV1>('cap:tasks/v1');
      if (!tasksCap) throw new Error('待办任务插件尚未启用');

      const targetIds = Array.isArray(payload.actionItemIds)
        ? new Set(payload.actionItemIds.map(String))
        : null;
      const owners = payload.owners;
      if (owners !== undefined && (!owners || typeof owners !== 'object' || Array.isArray(owners))) {
        throw new Error('负责人格式无效');
      }
      const confirmed = new Map<string,{id:string;displayName:string}>();
      if (owners && typeof owners === 'object' && Object.keys(owners).length) {
        const members = await ctx.identity.getDirectoryProvider().listUsers(principal.workspaceId);
        for (const [id,userId] of Object.entries(owners)) {
          if (!minute.actionItems.some(item=>item.id===id) || (targetIds && !targetIds.has(id))) throw new Error('请重新核对行动项');
          const member=members.find(u=>u.id===userId && u.workspaceId===principal.workspaceId && u.status==='active');
          if (!member) throw new Error('负责人不在当前团队或已经停用');
          confirmed.set(id,member);
        }
      }
      const minuteUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.minutes',
        entityType: 'minute',
        entityId: minute.id,
      });
      const createdTasks: Array<{ actionItemId: string; taskId: string; title: string }> = [];

      const nextItems = [...minute.actionItems];
      for (let i = 0; i < nextItems.length; i++) {
        const item = nextItems[i]!;
        if (item.dispatchedTaskId) continue;
        if (targetIds && !targetIds.has(item.id)) continue;
        const owner = confirmed.get(item.id);
        const created = await tasksCap.createTask({
          idempotencyKey: JSON.stringify(['minute',minuteId,item.id]),
          workspaceId: principal.workspaceId,
          title: item.title,
          description: `来自会议纪要「${minute.title}」${item.assigneeName ? `\n建议负责人：${item.assigneeName}` : ''}`,
          assigneeId: owner?.id,
          assigneeName: owner?.displayName,
          priority: item.priority,
          dueDate: item.dueDate,
          creatorId: principal.id,
          creatorName: principal.displayName,
          sourceUri: minuteUri,
        });
        await ctx.links
          .link({
            fromUri: minuteUri,
            toUri: created.uri,
            relation: 'related',
            label: created.title,
            principal,
          })
          .catch(() => {});
        nextItems[i] = { ...item, assigneeId: owner?.id, assigneeName: owner?.displayName ?? item.assigneeName, dispatchedTaskId: created.id };
        if (!created.reused) createdTasks.push({ actionItemId: item.id, taskId: created.id, title: created.title });
      }

      // Merge independently dispatched rows under concurrent requests without overwriting other edits.
      for (let attempt=0;attempt<5;attempt++) {
        const current = await loadMinute(principal.workspaceId,minuteId);
        if (!current) throw new Error('会议纪要不存在');
        const merged=current.actionItems.map(item=>{
          const dispatched = nextItems.find(next=>next.id===item.id && next.dispatchedTaskId);
          return dispatched && !item.dispatchedTaskId ? {...item,assigneeId:dispatched.assigneeId,assigneeName:dispatched.assigneeName,dispatchedTaskId:dispatched.dispatchedTaskId} : item;
        });
        const saved=await ctx.db.query(
          `UPDATE meeting_minutes SET action_items_json=$1,updated_at=NOW()
           WHERE id=$2 AND workspace_id=$3 AND action_items_json=$4 RETURNING id`,
          [JSON.stringify(merged),minuteId,principal.workspaceId,JSON.stringify(current.actionItems)]);
        if(saved.length) break;
        if(attempt===4) throw new Error('纪要有并发修改，请刷新重试');
      }
      ctx.events.publish('minutes.updated', { action: 'tasks_dispatched', minuteId }, undefined, principal.workspaceId);
      return {
        dispatchedCount: createdTasks.length,
        createdTasks,
        minute: await loadMinute(principal.workspaceId, minuteId),
      };
    });

    ctx.actions.register('export_to_doc', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.write');
      const minuteId = String(payload.minuteId ?? '').trim();
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) throw new Error('会议纪要不存在');
      await assertCanAccessMinute(minute, principal);
      const docsCap = ctx.capabilities.get<DocsCapabilityV1>('cap:docs/v1');
      if (!docsCap) throw new Error('知识库文档插件尚未启用');
      const minuteUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.minutes',
        entityType: 'minute',
        entityId: minute.id,
      });
      const doc = await docsCap.createDocument({
        workspaceId: principal.workspaceId,
        title: `会议纪要：${minute.title}`,
        contentMarkdown: buildMinuteMarkdown(minute),
        docType: 'rich_text',
        authorId: principal.id,
        authorName: principal.displayName,
      });
      await ctx.db.query('UPDATE meeting_minutes SET doc_id = $1, updated_at = NOW() WHERE id = $2', [
        doc.id,
        minute.id,
      ]);
      await ctx.links
        .link({
          fromUri: minuteUri,
          toUri: doc.uri,
          relation: 'minutes_of',
          label: doc.title,
          principal,
        })
        .catch(() => {});
      ctx.events.publish('minutes.updated', { action: 'exported_doc', minuteId }, undefined, principal.workspaceId);
      return { doc };
    });

    ctx.actions.register('share_to_chat', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.read');
      const minuteId = String(payload.minuteId ?? '').trim();
      const channelId = String(payload.channelId ?? '').trim();
      if (!channelId) throw new Error('请选择目标群聊');
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) throw new Error('会议纪要不存在');
      await assertCanAccessMinute(minute, principal);
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) throw new Error('消息插件尚未启用');

      const card: InteractiveCard = {
        schemaVersion: 'a2ui/v1',
        cardId: `card_min_${minute.id}_${randomUUID().slice(0, 6)}`,
        sourcePluginId: 'official.minutes',
        header: {
          title: `🎙️ 会议纪要：${minute.title}`,
          subtitle: `由 ${principal.displayName} 分享 · ${minute.decisions.length} 项决议 · ${minute.actionItems.length} 项待办`,
          badge: 'AI 会议纪要',
          tone: 'info',
        },
        blocks: [
          { type: 'text', content: minute.summary || '（暂无摘要）' },
          ...(minute.decisions.length > 0
            ? [
                {
                  type: 'fields' as const,
                  items: minute.decisions.slice(0, 3).map((d, i) => ({ label: `决议 ${i + 1}`, value: d })),
                },
              ]
            : []),
        ],
      };
      const sent = await messaging.sendInteractiveCard({
        channelId,
        senderId: principal.id,
        senderName: principal.displayName,
        card,
      });
      return { sent, cardId: card.cardId };
    });

    ctx.actions.register('delete_minute', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.delete');
      const minuteId = String(payload.minuteId ?? '').trim();
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) return { ok: true, minuteId };
      await assertCanAccessMinute(minute, principal);
      await ctx.db.query('DELETE FROM meeting_minutes WHERE id = $1 AND workspace_id = $2', [
        minuteId,
        principal.workspaceId,
      ]);
      ctx.events.publish('minutes.updated', { action: 'deleted', minuteId }, undefined, principal.workspaceId);
      return { ok: true, minuteId };
    });

    // ─── AI Tools ───

    ctx.tools.register('list_meeting_minutes', async (args, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.read');
      const accessibleChannelIds = Array.from(await getAccessibleChannelIds(principal));
      const limit = Math.max(1, Math.min(50, args.limit ? Number(args.limit) : 15));
      const rows = await ctx.db.query<MinuteDbRow>(
        `SELECT * FROM meeting_minutes
         WHERE workspace_id = $1
           AND (
             created_by = $2
             OR created_by = 'system'
             OR (channel_id IS NOT NULL AND channel_id = ANY($3::text[]))
           )
         ORDER BY created_at DESC LIMIT $4`,
        [principal.workspaceId, principal.id, accessibleChannelIds, limit]
      );
      return {
        minutes: rows.map((r) => {
          const m = rowToMinute(r);
          return {
            id: m.id,
            title: m.title,
            status: m.status,
            summary: m.summary,
            createdAt: m.createdAt,
            uri: buildResourceUri({
              workspaceId: principal.workspaceId,
              pluginId: 'official.minutes',
              entityType: 'minute',
              entityId: m.id,
            }),
            route: `/minutes?id=${m.id}`,
          };
        }),
      };
    });

    ctx.tools.register('create_meeting_minute', async (args, { principal }) => {
      return minutesCapability.createMinute({
        workspaceId: principal.workspaceId,
        title: String(args.title ?? '会议纪要'),
        transcriptText: args.transcriptText ? String(args.transcriptText) : undefined,
        channelId: args.channelId ? String(args.channelId) : undefined,
        actorId: principal.id,
        actorName: principal.displayName,
        autoSummarize: true,
      });
    });

    ctx.tools.register('summarize_meeting_minute', async (args, { principal }) => {
      ctx.security.assertPermission(principal, 'minutes.write');
      const minuteId = String(args.minuteId ?? '').trim();
      const minute = await loadMinute(principal.workspaceId, minuteId);
      if (!minute) throw new Error('会议纪要不存在');
      await assertCanAccessMinute(minute, principal);
      const extracted = await runSmartSummarize(minute.title, minute.segments);
      extracted.actionItems = mergeDispatched(minute.actionItems, extracted.actionItems);
      const written = await ctx.db.query(
        `UPDATE meeting_minutes
         SET summary = $1, decisions_json = $2, risks_json = $3, chapters_json = $4, keywords_json = $5, action_items_json = $6, updated_at = NOW()
         WHERE id = $7 AND workspace_id = $8 AND action_items_json = $9 RETURNING id`,
        [
          extracted.summary,
          JSON.stringify(extracted.decisions),
          JSON.stringify(extracted.risks),
          JSON.stringify(extracted.chapters),
          JSON.stringify(extracted.keywords),
          JSON.stringify(extracted.actionItems),
          minuteId,
          principal.workspaceId,
          JSON.stringify(minute.actionItems),
        ]
      );
      if(!written.length) throw new Error('行动项已更新，请刷新后重试');
      return { minuteId, ...extracted };
    });
  },

  async exportData(ctx) {
    const minutes = await ctx.db.query('SELECT * FROM meeting_minutes');
    return { minutes };
  },
});

export default minutesPlugin;
