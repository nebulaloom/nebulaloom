import type {
  AutomationComposerOptions,
  AutomationRecommendedTask,
  AutomationStep,
  AutomationTemplate,
  AutomationTriggerType,
  ParsedScheduleInfo,
} from './types.js';

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: 'tpl_daily_task_digest',
    name: '每日研发早报与知识库归档',
    category: '定时汇总',
    description:
      '每天自动拉取团队未完成待办 -> 沙箱 JS 按优先级统计分组并生成 Markdown 表格 -> AI 提炼重点风险 -> 发群播报并归档到知识库。',
    triggerType: 'schedule',
    triggerConfig: {
      cronExpr: '0 1 * * 1-5', // UTC 01:00 = 北京时间工作日 09:00
    },
    steps: [
      {
        id: 'fetch_tasks',
        name: '拉取未完成待办列表',
        kind: 'plugin_action',
        config: {
          preset: 'tasks.list_tasks',
          status: 'todo',
          limit: 50,
        },
      },
      {
        id: 'calc_stats',
        name: '沙箱脚本：统计优先级与增量变化',
        kind: 'script',
        config: {
          code: `function run({ prev, state, utils }) {
  const tasks = Array.isArray(prev?.tasks) ? prev.tasks : [];
  const grouped = utils.groupBy(tasks, 'priority');
  const urgent = (grouped.urgent || []).length;
  const high = (grouped.high || []).length;
  const prevCount = Number(state.get('lastOpenCount') ?? tasks.length);
  const delta = tasks.length - prevCount;
  state.set('lastOpenCount', tasks.length);

  const table = utils.markdownTable(
    ['优先级', '任务标题', '状态'],
    tasks.slice(0, 12).map((t) => [t.priority || 'medium', t.title, t.status])
  );
  console.log('Analyzed tasks:', tasks.length, 'delta:', delta);

  return {
    total: tasks.length,
    urgent,
    high,
    deltaLabel: delta > 0 ? '+' + delta : String(delta),
    date: utils.formatDate(),
    markdown: tasks.length > 0
      ? \`### 📊 每日待办盘点 (\${utils.formatDate()})\\n\\n- 待办总数：**\${tasks.length}**（较上次 \${delta >= 0 ? '+' + delta : delta}）\\n- 紧急/高优：**\${urgent} 紧急 / \${high} 高优**\\n\\n\${table}\`
      : \`### ✅ 今日待办清零 (\${utils.formatDate()})\\n\\n当前没有积压待办，干得漂亮！\`,
  };
}`,
        },
      },
      {
        id: 'ai_summary',
        name: 'AI 提炼今日重点行动建议',
        kind: 'ai_process',
        config: {
          systemPrompt: '你是团队研发效率助手，请用 3 条简洁中文要点给出今日推进建议。',
          prompt: '以下是今日团队待办统计：\n{{steps.calc_stats.output.markdown}}\n\n请提炼最需要优先关注的事项：',
        },
      },
      {
        id: 'archive_doc',
        name: '自动归档早报到知识库',
        kind: 'plugin_action',
        config: {
          preset: 'docs.create_document',
          title: '每日研发早报 · {{steps.calc_stats.output.date}}',
          contentMarkdown:
            '{{steps.calc_stats.output.markdown}}\n\n---\n### 🤖 AI 行动建议\n{{steps.ai_summary.output.text}}',
        },
      },
      {
        id: 'notify_im',
        name: '推送早报卡片到团队群',
        kind: 'plugin_action',
        config: {
          preset: 'im.send_card',
          channelId: 'chn_general',
          title: '每日研发早报 · {{steps.calc_stats.output.date}}',
          subtitle: '由 NebulaLoom 自动化流定时生成',
          badge: '定时早报',
          tone: 'info',
          summary:
            '当前共 {{steps.calc_stats.output.total}} 项待办（{{steps.calc_stats.output.urgent}} 紧急 / {{steps.calc_stats.output.high}} 高优，变化 {{steps.calc_stats.output.deltaLabel}}）。\n\n{{steps.ai_summary.output.text}}',
        },
      },
    ],
  },
  {
    id: 'tpl_approval_to_task',
    name: '审批发起自动建执行待办（事件驱动）',
    category: '跨插件联动',
    description:
      '监听 OA 审批领域事件 `oa.approval.*` -> 条件过滤金额/类型 -> 自动在待办看板创建跟进任务并建立双向溯源关联。',
    triggerType: 'domain_event',
    triggerConfig: {
      eventPattern: 'oa.approval.*',
      samplePayload: {
        title: '采购 GPU 测试服务器',
        amount: 12000,
        applicantName: '林晓月',
        type: 'expense',
      },
    },
    steps: [
      {
        id: 'normalize',
        name: '清洗审批事件字段',
        kind: 'script',
        config: {
          code: `function run({ trigger }) {
  const data = trigger.data || trigger;
  const amount = Number(data.amount || 0);
  return {
    title: String(data.title || '未命名审批'),
    amount,
    priority: amount >= 5000 ? 'high' : 'medium',
    applicant: String(data.applicantName || '成员'),
  };
}`,
        },
      },
      {
        id: 'create_followup_task',
        name: '自动创建跟进待办',
        kind: 'plugin_action',
        config: {
          preset: 'tasks.create_task',
          title: '[审批跟进] {{steps.normalize.output.title}}',
          description:
            '申请人：{{steps.normalize.output.applicant}}，涉及金额：{{steps.normalize.output.amount}} 元。由自动化流自动生成。',
          priority: '{{steps.normalize.output.priority}}',
        },
      },
    ],
  },
  {
    id: 'tpl_meeting_minutes',
    name: '会议结束自动生成纪要文档（事件驱动）',
    category: '跨插件联动',
    description:
      '监听 `rtc.*.ended`（同时兼容免费 WebRTC P2P 与 TyTalk 会议）-> 自动在知识库生成结构化会议纪要草稿并提醒群聊。',
    triggerType: 'domain_event',
    triggerConfig: {
      eventPattern: 'rtc.*.ended',
      samplePayload: {
        roomName: '架构评审周会',
        endReason: 'all_left',
      },
    },
    steps: [
      {
        id: 'prepare_minutes',
        name: '拼装纪要模板内容',
        kind: 'script',
        config: {
          code: `function run({ trigger, utils }) {
  const d = trigger.data || trigger;
  const roomName = String(d.roomName || '团队会议');
  const today = utils.formatDate();
  return {
    docTitle: \`会议纪要 · \${roomName} (\${today})\`,
    markdown: \`# \${roomName} · 会议纪要\\n\\n- 日期：\${today}\\n- 结束状态：\${d.endReason || '正常结束'}\\n\\n## 一、核心结论\\n- （待补充）\\n\\n## 二、后续待办 (Action Items)\\n- [ ] 待指派负责人与截止日期\\n\`,
  };
}`,
        },
      },
      {
        id: 'create_minutes_doc',
        name: '创建知识库纪要文档',
        kind: 'plugin_action',
        config: {
          preset: 'docs.create_document',
          title: '{{steps.prepare_minutes.output.docTitle}}',
          contentMarkdown: '{{steps.prepare_minutes.output.markdown}}',
        },
      },
    ],
  },
  {
    id: 'tpl_webhook_alert_triage',
    name: '外部告警 / Webhook 数据清洗与分派',
    category: '外部数据集成',
    description:
      '为监控告警、GitHub、CRM 或业务系统提供专属 Webhook 入口 -> 沙箱 JS 脚本清洗分类 -> 仅对严重级别告警自动建紧急待办并推群卡片。',
    triggerType: 'webhook',
    triggerConfig: {
      requireHmac: false,
      samplePayload: {
        service: 'billing-api',
        severity: 'critical',
        message: 'Database connection pool exhausted (98% used)',
        latencyMs: 4200,
      },
    },
    steps: [
      {
        id: 'triage_script',
        name: '沙箱脚本：清洗告警并计算严重级别',
        kind: 'script',
        config: {
          code: `function run({ trigger, state, utils }) {
  const sev = String(trigger.severity || 'info').toLowerCase();
  const isCritical = sev === 'critical' || sev === 'p0' || Number(trigger.latencyMs || 0) >= 3000;
  const totalAlerts = Number(state.get('alertCount') || 0) + 1;
  state.set('alertCount', totalAlerts);
  console.log('Processed alert #' + totalAlerts, sev);
  return {
    service: String(trigger.service || 'unknown-service'),
    severity: sev,
    isCritical,
    totalAlerts,
    summary: \`[\${sev.toUpperCase()}] \${trigger.service || '服务'}: \${trigger.message || '收到外部事件'}\`,
    date: utils.formatDate(),
  };
}`,
        },
      },
      {
        id: 'guard_critical',
        name: '仅高危告警继续派单',
        kind: 'condition',
        config: {
          path: 'steps.triage_script.output.isCritical',
          operator: 'eq',
          value: true,
        },
      },
      {
        id: 'create_incident_task',
        name: '创建紧急故障处置待办',
        kind: 'plugin_action',
        config: {
          preset: 'tasks.create_task',
          title: '🚨 {{steps.triage_script.output.summary}}',
          description: '累计接收告警 #{{steps.triage_script.output.totalAlerts}}，请立即排查。',
          priority: 'urgent',
        },
      },
      {
        id: 'alert_card',
        name: '发送告警卡片到群聊',
        kind: 'plugin_action',
        config: {
          preset: 'im.send_card',
          channelId: 'chn_general',
          title: '🚨 业务告警已自动派单',
          subtitle: '服务：{{steps.triage_script.output.service}}',
          badge: '高危告警',
          tone: 'danger',
          summary: '{{steps.triage_script.output.summary}}',
        },
      },
    ],
  },
  {
    id: 'tpl_human_in_loop',
    name: '高危业务处理 + 人工审批确认门禁',
    category: '安全审批流',
    description:
      '脚本先完成数据核对与摘要 -> 发送 IM 交互确认卡片暂停执行 -> 人工点击「批准继续」后再落库创建正式文档或推送外部接口。',
    triggerType: 'manual',
    triggerConfig: {
      samplePayload: {
        batchName: 'Q4 客户返利结算单',
        records: [
          { customer: '星云科技', amount: 3200 },
          { customer: '未来工场', amount: 5800 },
        ],
      },
    },
    steps: [
      {
        id: 'calc_batch',
        name: '沙箱脚本：核算批次总额',
        kind: 'script',
        config: {
          code: `function run({ trigger, utils }) {
  const rows = Array.isArray(trigger.records) ? trigger.records : [];
  const totalAmount = utils.sum(rows, 'amount');
  const md = utils.markdownTable(
    ['客户', '金额 (元)'],
    rows.map((r) => [r.customer, r.amount])
  );
  return {
    batchName: String(trigger.batchName || '自定义业务批次'),
    count: rows.length,
    totalAmount,
    markdown: \`### \${trigger.batchName || '业务核算'}\\n\\n- 明细笔数：\${rows.length}\\n- 合计金额：**¥\${totalAmount}**\\n\\n\${md}\`,
  };
}`,
        },
      },
      {
        id: 'confirm_gate',
        name: '发送 IM 人工确认门禁卡片',
        kind: 'approval_gate',
        config: {
          channelId: 'chn_general',
          title: '待人工确认：{{steps.calc_batch.output.batchName}}',
          summary:
            '核算共 {{steps.calc_batch.output.count}} 笔，合计 ¥{{steps.calc_batch.output.totalAmount}}。点击批准后将自动归档正式结算文档。',
        },
      },
      {
        id: 'write_final_doc',
        name: '审批通过后写入正式文档',
        kind: 'plugin_action',
        config: {
          preset: 'docs.create_document',
          title: '[已确认] {{steps.calc_batch.output.batchName}}',
          contentMarkdown: '{{steps.calc_batch.output.markdown}}',
        },
      },
    ],
  },
  {
    id: 'tpl_custom_data_etl',
    name: '自定义业务数据清洗与指标报表（带状态记忆）',
    category: '数据处理',
    description:
      '展示如何使用 `state.get/set` 在沙箱 JS 脚本中跨次运行持久化保存累计指标、做去重与增长率计算，并输出标准化报表。',
    triggerType: 'manual',
    triggerConfig: {
      samplePayload: {
        items: [
          { dept: '研发部', score: 92 },
          { dept: '产品部', score: 88 },
          { dept: '研发部', score: 96 },
        ],
      },
    },
    steps: [
      {
        id: 'etl_transform',
        name: '沙箱脚本：分组聚合与历史趋势对比',
        kind: 'script',
        config: {
          code: `function run({ trigger, state, utils }) {
  const items = Array.isArray(trigger.items) ? trigger.items : [];
  const byDept = utils.groupBy(items, 'dept');
  const rows = Object.entries(byDept).map(([dept, list]) => {
    const arr = Array.isArray(list) ? list : [];
    const avg = arr.length ? Math.round((utils.sum(arr, 'score') / arr.length) * 10) / 10 : 0;
    return [dept, arr.length, avg];
  });
  const runs = Number(state.get('runCounter') || 0) + 1;
  state.set('runCounter', runs);
  const table = utils.markdownTable(['部门', '样本数', '平均分'], rows);
  return {
    runNumber: runs,
    deptCount: rows.length,
    markdown: \`### 📈 自定义数据聚合报表（第 \${runs} 次统计）\\n\\n\${table}\`,
  };
}`,
        },
      },
    ],
  },
];

export const RECOMMENDED_TASKS: AutomationRecommendedTask[] = [
  {
    id: 'rec_price_monitor',
    title: '定时数据与价格监控',
    titleEn: 'Scheduled Data & Price Monitor',
    subtitle: '定期追踪目标数据或商品到手价变化，结合历史记录对比并在达标时提醒',
    subtitleEn: 'Track target data or price changes periodically, compare with saved KV history, and alert on threshold',
    category: 'monitor',
    scheduleLabel: '每周五 20:00',
    scheduleLabelEn: 'Every Fri 20:00',
    suggestedPrompt:
      '我要创建一个定时任务，【每周五晚上 8 点】帮我拉取关注清单的当前价格与核心指标，用沙箱脚本对比历史状态变化并标出降幅最大的条目，再用 AI 整理购买建议并推送群聊。',
    suggestedPromptEn:
      'Create a scheduled task [every Friday at 8pm] to check tracked prices and metrics, compare deltas in the JS sandbox KV state, summarize recommendations with AI, and notify team chat.',
    defaultSkills: ['sandbox', 'http', 'im'],
  },
  {
    id: 'rec_daily_briefing',
    title: '每日安排简报',
    titleEn: 'Daily Agenda Briefing',
    subtitle: '每个工作日早晨汇总待办、重点优先级与今日行动建议，开启高效一天',
    subtitleEn: 'Morning digest of open tasks, priority shifts, and top action recommendations',
    category: 'schedule',
    scheduleLabel: '工作日 09:00',
    scheduleLabelEn: 'Weekdays 09:00',
    suggestedPrompt:
      '我要创建一个定时任务，【每个工作日早上 9 点】自动拉取团队未完成待办，按优先级统计增量变化，用 AI 提炼 3 条今日推进建议，归档到知识库并推送早报卡片到团队群。',
    suggestedPromptEn:
      'Create a scheduled task [every weekday at 9am] to gather open tasks, compute priority deltas in sandbox, summarize top 3 focus areas with AI, archive to Knowledge Base, and post to chat.',
    defaultSkills: ['sandbox', 'tasks', 'docs', 'im'],
    templateId: 'tpl_daily_task_digest',
  },
  {
    id: 'rec_weekly_report',
    title: '工作周报自动汇总',
    titleEn: 'Automated Weekly Work Report',
    subtitle: '自动汇总本周工作进展与知识库产出，一键生成结构化周报并归档',
    subtitleEn: 'Aggregate weekly task progress and knowledge outputs into a structured Friday report',
    category: 'schedule',
    scheduleLabel: '每周五 18:00',
    scheduleLabelEn: 'Every Fri 18:00',
    suggestedPrompt:
      '我要创建一个定时任务，【每周五下午 6 点】汇总本周团队待办推进情况并结合企业知识库文档，用 AI 自动撰写结构化工作周报，沉淀到知识库并发送摘要到群聊。',
    suggestedPromptEn:
      'Create a scheduled task [every Friday at 6pm] to summarize weekly task progress and knowledge docs into a structured weekly report, archive to Docs, and share in team chat.',
    defaultSkills: ['sandbox', 'tasks', 'docs', 'im'],
  },
  {
    id: 'rec_competitor_research',
    title: '竞品与行业动态调研',
    titleEn: 'Competitor & Industry Watch',
    subtitle: '定期跟进行业热点与竞品产品变动，清晰整理要点并沉淀进知识库',
    subtitleEn: 'Track competitor updates and industry trends regularly and archive concise briefs to Docs',
    category: 'monitor',
    scheduleLabel: '每周一 09:30',
    scheduleLabelEn: 'Every Mon 09:30',
    suggestedPrompt:
      '我要创建一个定时任务，【每周一上午 9 点半】帮我整理重点竞品与行业动态摘要，与企业知识库中的产品定位对比差异，输出本周关注清单并归档到知识库。',
    suggestedPromptEn:
      'Create a scheduled task [every Monday at 9:30am] to compile competitor and industry updates, compare against internal KB docs, and archive an action brief.',
    defaultSkills: ['sandbox', 'docs', 'im'],
  },
  {
    id: 'rec_daily_news',
    title: '每日行业资讯推送',
    titleEn: 'Daily Industry News Digest',
    subtitle: '汇总领域重要动态，按重要度与相关性排序并定时推送到频道',
    subtitleEn: 'Curate important domain updates ranked by priority and deliver to your team channel',
    category: 'schedule',
    scheduleLabel: '每天 08:30',
    scheduleLabelEn: 'Daily 08:30',
    suggestedPrompt:
      '我要创建一个定时任务，【每天早上 8 点半】汇总 AI 与软件工程领域的重要动态，按优先级提炼 5 条精简要点，以卡片形式推送到团队群。',
    suggestedPromptEn:
      'Create a scheduled task [every day at 8:30am] to curate top 5 AI & engineering updates ranked by importance and send a clean card to team chat.',
    defaultSkills: ['sandbox', 'im'],
  },
  {
    id: 'rec_overdue_patrol',
    title: '待办逾期与风险巡检',
    titleEn: 'Overdue & Risk Task Patrol',
    subtitle: '定期扫描紧急及高优先级未完成任务，变化趋势一目了然并自动预警',
    subtitleEn: 'Scan urgent/high-priority open tasks, track backlog trend, and notify owners',
    category: 'schedule',
    scheduleLabel: '工作日 10:00',
    scheduleLabelEn: 'Weekdays 10:00',
    suggestedPrompt:
      '我要创建一个定时任务，【每个工作日上午 10 点】扫描所有紧急和高优先级待办，用沙箱脚本对比昨日积压数，若有增长则通过 AI 给出风险提示并推送提醒卡片。',
    suggestedPromptEn:
      'Create a scheduled task [every weekday at 10am] to inspect urgent and high-priority tasks, compare backlog against yesterday in KV state, and alert the channel.',
    defaultSkills: ['sandbox', 'tasks', 'im'],
  },
  {
    id: 'rec_daily_knowledge',
    title: '每日学点小知识',
    titleEn: 'Daily Micro-Learning Tip',
    subtitle: '每天一个团队精选业务或技术小问答，持续拓展团队知识面',
    subtitleEn: 'One bite-sized engineering or domain Q&A every day to level up the team',
    category: 'schedule',
    scheduleLabel: '每天 12:00',
    scheduleLabelEn: 'Daily 12:00',
    suggestedPrompt:
      '我要创建一个定时任务，【每天中午 12 点】结合企业知识库内容生成一个 3 分钟就能看完的实用小知识问答，发送到团队群并记录已推送主题避免重复。',
    suggestedPromptEn:
      'Create a scheduled task [every day at 12pm] to generate a 3-minute practical Q&A grounded in our Knowledge Base, post to chat, and remember sent topics in KV state.',
    defaultSkills: ['sandbox', 'docs', 'im'],
  },
  {
    id: 'rec_meeting_minutes',
    title: '会议结束自动沉淀纪要',
    titleEn: 'Auto Meeting Minutes to KB',
    subtitle: '监听音视频会议结束事件，自动创建结构化会议纪要草稿并关联',
    subtitleEn: 'Listen to voice/video meeting end events and automatically create linked KB minutes',
    category: 'collab',
    scheduleLabel: '事件触发 · 会议结束',
    scheduleLabelEn: 'Event · Meeting Ended',
    suggestedPrompt:
      '当团队语音或视频会议结束时，自动在知识库创建一份结构化会议纪要草稿，包含结论与行动项清单，并通知群聊。',
    suggestedPromptEn:
      'When any team voice/video meeting ends, automatically create a structured minutes draft in Knowledge Base and notify the channel.',
    defaultSkills: ['sandbox', 'docs', 'im'],
    templateId: 'tpl_meeting_minutes',
  },
  {
    id: 'rec_approval_followup',
    title: '审批通过自动派发待办',
    titleEn: 'Approval to Follow-Up Task',
    subtitle: '监听 OA 审批事件，自动在待办看板创建执行任务并建立双向溯源',
    subtitleEn: 'Watch OA approval events and automatically spawn linked follow-up tasks on Kanban',
    category: 'collab',
    scheduleLabel: '事件触发 · OA 审批',
    scheduleLabelEn: 'Event · OA Approval',
    suggestedPrompt:
      '当有新的 OA 审批发起或通过时，清洗审批金额与申请人信息，自动在待办看板创建一个跟进执行任务并关联原审批。',
    suggestedPromptEn:
      'When an OA approval is submitted or approved, extract amount and applicant info and automatically create a linked follow-up task.',
    defaultSkills: ['sandbox', 'tasks'],
    templateId: 'tpl_approval_to_task',
  },
  {
    id: 'rec_webhook_triage',
    title: '外部告警 Webhook 智能分诊',
    titleEn: 'Webhook Alert Triage',
    subtitle: '接收外部监控/CRM 回调，沙箱清洗分级并仅对严重告警自动建紧急待办',
    subtitleEn: 'Ingest HMAC-verified webhooks, triage severity in JS sandbox, and auto-create urgent tasks',
    category: 'webhook',
    scheduleLabel: 'Webhook · HMAC 验签',
    scheduleLabelEn: 'Webhook · HMAC',
    suggestedPrompt:
      '创建一个 Webhook 自动化流接收外部监控告警，用沙箱脚本判断严重级别，仅高危告警自动创建紧急故障待办并推红色预警卡片到群聊。',
    suggestedPromptEn:
      'Create a webhook flow for external monitoring alerts, triage severity in JS sandbox, and open an urgent task plus danger card for critical incidents.',
    defaultSkills: ['sandbox', 'tasks', 'im'],
    templateId: 'tpl_webhook_alert_triage',
  },
];

const ZH_DOW_MAP: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

const EN_DOW_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const DOW_LABELS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DOW_LABELS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localTimeToUtc(
  localHour: number,
  localMinute: number,
  tzOffsetMinutes: number
): { utcHour: number; utcMinute: number; dayDelta: number } {
  const total = localHour * 60 + localMinute - tzOffsetMinutes;
  let dayDelta = 0;
  let normalized = total;
  while (normalized < 0) {
    normalized += 1440;
    dayDelta -= 1;
  }
  while (normalized >= 1440) {
    normalized -= 1440;
    dayDelta += 1;
  }
  return {
    utcHour: Math.floor(normalized / 60),
    utcMinute: normalized % 60,
    dayDelta,
  };
}

function shiftDowField(dow: number | '1-5' | '*', dayDelta: number): string {
  if (dow === '*') return '*';
  if (dow === '1-5') {
    if (dayDelta === 0) return '1-5';
    return [1, 2, 3, 4, 5].map((d) => (d + dayDelta + 7) % 7).join(',');
  }
  return String((dow + dayDelta + 7) % 7);
}

/**
 * Parses natural-language Chinese or English schedules (e.g. "每周五晚上 8 点",
 * "每个工作日早上 9 点半", "every Friday at 8pm", "每 30 分钟") into a UTC 5-field
 * cron expression plus localized human-readable schedule labels.
 */
export function parseScheduleFromPrompt(
  prompt: string,
  tzOffsetMinutes = 480
): ParsedScheduleInfo {
  const p = prompt.trim();

  // 1. Interval minutes: 每 30 分钟 / 每30分钟 / every 30 minutes
  const minMatch = p.match(/(?:每隔?\s*|every\s+)(\d{1,2})\s*(?:分钟|分|mins?|minutes?)/i);
  if (minMatch) {
    const mins = Math.max(1, Math.min(59, Number(minMatch[1])));
    return {
      detected: true,
      cronExpr: `*/${mins} * * * *`,
      labelZh: `每 ${mins} 分钟`,
      labelEn: `Every ${mins} min`,
    };
  }

  // 2. Interval hours: 每小时 / 每 2 小时 / every 2 hours
  const hrMatch = p.match(/(?:每隔?\s*|every\s+)(\d{1,2})?\s*(?:个小时|小时|hours?|hrs?)/i);
  if (hrMatch && /(?:每隔?|每|every)/i.test(hrMatch[0])) {
    const hrs = Math.max(1, Math.min(23, Number(hrMatch[1] || 1)));
    return {
      detected: true,
      cronExpr: hrs === 1 ? '0 * * * *' : `0 */${hrs} * * *`,
      labelZh: hrs === 1 ? '每小时' : `每 ${hrs} 小时`,
      labelEn: hrs === 1 ? 'Every hour' : `Every ${hrs} hours`,
    };
  }

  // 3. Extract time of day (local)
  let localHour: number | null = null;
  let localMinute = 0;

  const hhmmMatch = p.match(/(?:^|[^\d])([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)(?!\d)/);
  if (hhmmMatch) {
    localHour = Number(hhmmMatch[1]);
    localMinute = Number(hhmmMatch[2]);
    if (/晚上|晚间|下午|pm/i.test(p.slice(Math.max(0, (hhmmMatch.index ?? 0) - 6), (hhmmMatch.index ?? 0) + 12)) && localHour < 12) {
      localHour += 12;
    }
  } else {
    const zhTime = p.match(/(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|晚间)?\s*(\d{1,2})\s*(?:点|时)(?:\s*(半|(\d{1,2})\s*分?))?/);
    if (zhTime) {
      const period = zhTime[1] ?? '';
      let h = Number(zhTime[2]);
      if ((period === '下午' || period === '傍晚' || period === '晚上' || period === '晚间') && h < 12) {
        h += 12;
      } else if (period === '中午' && h < 11) {
        h += 12;
      }
      localHour = Math.max(0, Math.min(23, h));
      if (zhTime[3] === '半') localMinute = 30;
      else if (zhTime[4]) localMinute = Math.max(0, Math.min(59, Number(zhTime[4])));
    } else {
      const enTime = p.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
      if (enTime) {
        let h = Number(enTime[1]);
        const m = enTime[2] ? Number(enTime[2]) : 0;
        const ap = enTime[3]!.toLowerCase();
        if (ap === 'pm' && h < 12) h += 12;
        if (ap === 'am' && h === 12) h = 0;
        localHour = Math.max(0, Math.min(23, h));
        localMinute = Math.max(0, Math.min(59, m));
      }
    }
  }

  // 4. Extract recurrence cadence
  const zhWeekly = p.match(/每(?:个)?(?:周|星期)([一二三四五六日天])/);
  const enWeekly = p.match(/every\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b/i);
  const isWeekday = /工作日|weekday/i.test(p);
  const zhMonthly = p.match(/每月\s*(\d{1,2})\s*[号日]/);
  const isDaily = /每天|每日|every\s*day|daily/i.test(p);
  const isWeeklyGeneric = /每周|周报|weekly/i.test(p);
  const hasScheduleIntent =
    Boolean(zhWeekly || enWeekly || isWeekday || zhMonthly || isDaily || isWeeklyGeneric) ||
    /定时|早报|晚报|日报|schedule|cron/i.test(p);

  if (localHour === null) {
    if (/晚上|晚间|晚报/i.test(p)) localHour = 20;
    else if (/下午|周报/i.test(p)) localHour = 18;
    else if (/中午/i.test(p)) localHour = 12;
    else localHour = 9;
  }

  const timeStr = `${pad2(localHour)}:${pad2(localMinute)}`;
  const { utcHour, utcMinute, dayDelta } = localTimeToUtc(localHour, localMinute, tzOffsetMinutes);

  if (zhWeekly) {
    const dow = ZH_DOW_MAP[zhWeekly[1]!] ?? 5;
    const utcDow = shiftDowField(dow, dayDelta);
    return {
      detected: true,
      cronExpr: `${utcMinute} ${utcHour} * * ${utcDow}`,
      labelZh: `每${DOW_LABELS_ZH[dow]} ${timeStr}`,
      labelEn: `Every ${DOW_LABELS_EN[dow]} ${timeStr}`,
    };
  }

  if (enWeekly) {
    const dow = EN_DOW_MAP[enWeekly[1]!.toLowerCase()] ?? 5;
    const utcDow = shiftDowField(dow, dayDelta);
    return {
      detected: true,
      cronExpr: `${utcMinute} ${utcHour} * * ${utcDow}`,
      labelZh: `每${DOW_LABELS_ZH[dow]} ${timeStr}`,
      labelEn: `Every ${DOW_LABELS_EN[dow]} ${timeStr}`,
    };
  }

  if (isWeekday) {
    const utcDow = shiftDowField('1-5', dayDelta);
    return {
      detected: true,
      cronExpr: `${utcMinute} ${utcHour} * * ${utcDow}`,
      labelZh: `工作日 ${timeStr}`,
      labelEn: `Weekdays ${timeStr}`,
    };
  }

  if (zhMonthly) {
    const dom = Math.max(1, Math.min(28, Number(zhMonthly[1])));
    return {
      detected: true,
      cronExpr: `${utcMinute} ${utcHour} ${dom} * *`,
      labelZh: `每月 ${dom} 日 ${timeStr}`,
      labelEn: `Monthly Day ${dom} ${timeStr}`,
    };
  }

  if (isWeeklyGeneric) {
    const utcDow = shiftDowField(5, dayDelta);
    return {
      detected: true,
      cronExpr: `${utcMinute} ${utcHour} * * ${utcDow}`,
      labelZh: `每周五 ${timeStr}`,
      labelEn: `Every Fri ${timeStr}`,
    };
  }

  if (isDaily || hasScheduleIntent) {
    return {
      detected: hasScheduleIntent,
      cronExpr: `${utcMinute} ${utcHour} * * *`,
      labelZh: `每天 ${timeStr}`,
      labelEn: `Daily ${timeStr}`,
    };
  }

  return {
    detected: false,
    cronExpr: '0 1 * * 1-5',
    labelZh: '工作日 09:00',
    labelEn: 'Weekdays 09:00',
  };
}

/** Converts a 5-field UTC cron string to a concise human-readable local schedule label. */
export function describeCronHuman(
  cronExpr: string,
  tzOffsetMinutes = 480
): { zh: string; en: string } {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return { zh: cronExpr, en: cronExpr };
  const [minPart, hourPart, domPart, monPart, dowPart] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];

  if (minPart.startsWith('*/') && hourPart === '*') {
    const n = minPart.slice(2);
    return { zh: `每 ${n} 分钟`, en: `Every ${n}m` };
  }
  if (hourPart === '*' && /^\d+$/.test(minPart)) {
    return { zh: `每小时 :${pad2(Number(minPart))}`, en: `Hourly :${pad2(Number(minPart))}` };
  }
  if (hourPart.startsWith('*/')) {
    const n = hourPart.slice(2);
    return { zh: `每 ${n} 小时`, en: `Every ${n}h` };
  }

  if (/^\d+$/.test(minPart) && /^\d+$/.test(hourPart) && monPart === '*') {
    const total = Number(hourPart) * 60 + Number(minPart) + tzOffsetMinutes;
    let dayDelta = 0;
    let norm = total;
    while (norm < 0) {
      norm += 1440;
      dayDelta -= 1;
    }
    while (norm >= 1440) {
      norm -= 1440;
      dayDelta += 1;
    }
    const timeStr = `${pad2(Math.floor(norm / 60))}:${pad2(norm % 60)}`;

    if (domPart !== '*' && dowPart === '*') {
      return { zh: `每月 ${domPart} 日 ${timeStr}`, en: `Day ${domPart} ${timeStr}` };
    }
    if (dowPart === '*') {
      return { zh: `每天 ${timeStr}`, en: `Daily ${timeStr}` };
    }
    if (dowPart === '1-5' && dayDelta === 0) {
      return { zh: `工作日 ${timeStr}`, en: `Weekdays ${timeStr}` };
    }
    if (/^\d$/.test(dowPart)) {
      const localDow = (Number(dowPart) + dayDelta + 7) % 7;
      return {
        zh: `每${DOW_LABELS_ZH[localDow]} ${timeStr}`,
        en: `Every ${DOW_LABELS_EN[localDow]} ${timeStr}`,
      };
    }
  }
  return { zh: cronExpr, en: cronExpr };
}

/**
 * Deterministic fallback planner when user generates a flow from natural language on
 * the built-in demo model (or if an external LLM returns malformed JSON).
 */
export function buildHeuristicFlowFromPrompt(
  prompt: string,
  options: AutomationComposerOptions = {}
): {
  name: string;
  description: string;
  triggerType: AutomationTriggerType;
  triggerConfig: Record<string, unknown>;
  steps: AutomationStep[];
  parsedSchedule?: ParsedScheduleInfo;
} {
  const p = prompt.trim();
  const skillSet = new Set(options.skills ?? []);
  const parsedSchedule = parseScheduleFromPrompt(p, options.timezoneOffsetMinutes ?? 480);

  const isSchedule =
    options.triggerOverride === 'schedule' ||
    (!options.triggerOverride && parsedSchedule.detected);
  const isWebhook =
    options.triggerOverride === 'webhook' ||
    (!options.triggerOverride && /webhook|外部|告警|github|回调|推送进来|接口接收/i.test(p));
  const isEvent =
    options.triggerOverride === 'domain_event' ||
    (!options.triggerOverride && /审批|会议结束|新建文档|新建任务|事件|当有/i.test(p));

  const needsSandbox = options.useSandbox !== false;
  const needsKnowledgeSearch =
    Boolean(options.useKnowledgeBase) || skillSet.has('docs') || /知识库|企业知识|资料库|文档对比/i.test(p);
  const needsApproval =
    skillSet.has('approval') || /审批确认|人工确认|批准后|确认后再/i.test(p);
  const needsDoc =
    Boolean(options.useKnowledgeBase) ||
    skillSet.has('docs') ||
    /文档|知识库|归档|周报|日报|纪要|报表|调研/i.test(p);
  const needsTask = skillSet.has('tasks') || /待办|任务|派单|工单|指派/i.test(p);
  const needsHttp =
    skillSet.has('http') || /https?:\/\/|抓取|接口|监控.*价|比价|股价/i.test(p);
  const needsAi =
    Boolean(options.modelId) ||
    /ai|总结|摘要|分析|提炼|润色|智能|周报|简报|调研|建议|监控|小知识|资讯|新闻/i.test(p);
  const needsIm =
    skillSet.has('im') || /群|通知|播报|提醒|卡片|消息|推送/i.test(p) || (!needsDoc && !needsTask);
  const targetChannelId = options.channelId || 'chn_general';

  const triggerType: AutomationTriggerType =
    options.triggerOverride ??
    (isSchedule
      ? 'schedule'
      : isWebhook
        ? 'webhook'
        : isEvent
          ? 'domain_event'
          : 'manual');

  const triggerConfig: Record<string, unknown> =
    triggerType === 'schedule'
      ? {
          cronExpr: parsedSchedule.cronExpr,
          scheduleLabel: parsedSchedule.labelZh,
        }
      : triggerType === 'domain_event'
        ? {
            eventPattern: /审批/i.test(p)
              ? 'oa.approval.*'
              : /会议/i.test(p)
                ? 'rtc.*.ended'
                : /文档/i.test(p)
                  ? 'docs.document.created'
                  : 'tasks.task.*',
          }
        : triggerType === 'webhook'
          ? { requireHmac: false, samplePayload: { source: 'external', title: '测试数据', value: 100 } }
          : { samplePayload: { title: '业务处理输入示例', items: [{ name: '样本 A', value: 42 }] } };

  const steps: AutomationStep[] = [];

  if (/待办|任务|早报|周报|简报|巡检/i.test(p) && triggerType !== 'webhook') {
    steps.push({
      id: 'load_tasks',
      name: '拉取团队待办数据',
      kind: 'plugin_action',
      config: { preset: 'tasks.list_tasks', limit: 40 },
    });
  }

  if (needsKnowledgeSearch) {
    const querySeed = p
      .replace(/我要创建一个定时任务|定时任务|每周.|每天|工作日|帮我|自动/g, '')
      .trim()
      .slice(0, 16);
    steps.push({
      id: 'search_kb',
      name: '检索企业知识库相关资料',
      kind: 'plugin_action',
      config: { preset: 'docs.search_documents', query: querySeed || '周报' },
    });
  }

  const urlMatch = p.match(/https?:\/\/[^\s"'，。]+/i);
  if (needsHttp && urlMatch) {
    steps.push({
      id: 'fetch_remote',
      name: '抓取目标接口数据（SSRF 防护）',
      kind: 'http_request',
      config: {
        url: urlMatch[0],
        method: 'GET',
      },
    });
  }

  if (needsSandbox) {
    const isMonitor = /价格|监控|比价|股价|变化|趋势|对比/i.test(p);
    steps.push({
      id: 'process_data',
      name: isMonitor
        ? '沙箱脚本：状态记忆与历史变化对比'
        : '自定义沙箱脚本：业务数据清洗与计算',
      kind: 'script',
      config: {
        code: isMonitor
          ? `function run({ trigger, steps, prev, state, utils }) {
  const runNo = Number(state.get('checkCount') || 0) + 1;
  const lastSnapshot = state.get('lastSnapshot') || null;
  const today = utils.formatDate();
  const payload = steps.fetch_remote?.output?.body ?? prev ?? trigger;
  state.set('checkCount', runNo);
  state.set('lastSnapshot', { date: today, sample: JSON.stringify(payload).slice(0, 200) });
  console.log('Monitor check #' + runNo, today);
  return {
    date: today,
    execCount: runNo,
    hadPrevious: Boolean(lastSnapshot),
    previousDate: lastSnapshot?.date || '首次记录',
    summary: \`第 \${runNo} 次巡检完成（\${today}），上次基线：\${lastSnapshot?.date || '首次采集'}。最新快照：\` + JSON.stringify(payload).slice(0, 220),
  };
}`
          : `function run({ trigger, steps, prev, state, utils }) {
  const count = Number(state.get('execCount') || 0) + 1;
  state.set('execCount', count);
  const tasks = Array.isArray(steps.load_tasks?.output?.tasks)
    ? steps.load_tasks.output.tasks
    : Array.isArray(prev?.tasks)
      ? prev.tasks
      : [];
  const docs = Array.isArray(steps.search_kb?.output?.documents)
    ? steps.search_kb.output.documents
    : [];
  const today = utils.formatDate();
  console.log('Executed business task #' + count, 'tasks:', tasks.length, 'docs:', docs.length);
  return {
    date: today,
    execCount: count,
    itemCount: tasks.length || docs.length || 1,
    summary: tasks.length > 0
      ? \`共整理 \${tasks.length} 项待办\${docs.length ? '与 ' + docs.length + ' 篇关联知识文档' : ''}（第 \${count} 次执行，日期 \${today}）。\`
      : docs.length > 0
        ? \`已检索到 \${docs.length} 篇知识库资料并完成整理（第 \${count} 次执行，日期 \${today}）。\`
        : \`已完成业务输入处理（第 \${count} 次执行，日期 \${today}）：\` + JSON.stringify(trigger).slice(0, 220),
  };
}`,
      },
    });
  }

  const summaryRef = needsSandbox
    ? '{{steps.process_data.output.summary}}'
    : '{{prev}}';
  const dateRef = needsSandbox ? '{{steps.process_data.output.date}}' : '{{now}}';

  if (needsAi) {
    steps.push({
      id: 'ai_analyze',
      name: 'AI 智能整理与行动建议',
      kind: 'ai_process',
      config: {
        ...(options.modelId ? { modelId: options.modelId } : {}),
        systemPrompt: '你是 NebulaLoom 企业工作任务 AI 助手，请输出结构清晰、简洁可直接行动的中文结果。',
        prompt: `任务指令：${p}\n\n已采集数据与上下文：${summaryRef}`,
      },
    });
  }

  if (needsApproval) {
    steps.push({
      id: 'human_confirm',
      name: '人工审批确认门禁',
      kind: 'approval_gate',
      config: {
        channelId: targetChannelId,
        title: `自动化确认：${p.slice(0, 24)}`,
        summary: summaryRef,
      },
    });
  }

  if (needsTask && !/汇总|早报|周报|简报|巡检/i.test(p)) {
    steps.push({
      id: 'create_task',
      name: '自动生成跟进待办',
      kind: 'plugin_action',
      config: {
        preset: 'tasks.create_task',
        title: `[自动生成] ${p.slice(0, 28)} · ${dateRef}`,
        description: needsAi ? '{{steps.ai_analyze.output.text}}' : summaryRef,
        priority: 'medium',
      },
    });
  }

  if (needsDoc) {
    steps.push({
      id: 'save_doc',
      name: '自动沉淀结果到知识库',
      kind: 'plugin_action',
      config: {
        preset: 'docs.create_document',
        title: `${p.replace(/^我要创建一个定时任务[，,]?\s*/, '').slice(0, 24)} · ${dateRef}`,
        contentMarkdown: needsAi
          ? `## 任务结果汇总\n${summaryRef}\n\n## AI 整理与建议\n{{steps.ai_analyze.output.text}}`
          : `## 任务结果汇总\n${summaryRef}`,
      },
    });
  }

  if (needsIm) {
    steps.push({
      id: 'notify_chat',
      name: '发送结果卡片到群聊',
      kind: 'plugin_action',
      config: {
        preset: 'im.send_card',
        channelId: targetChannelId,
        title: `${triggerType === 'schedule' ? '定时任务播报' : '工作任务完成'} · ${p.replace(/^我要创建一个定时任务[，,]?\s*/, '').slice(0, 20)}`,
        subtitle:
          triggerType === 'schedule'
            ? `定时规则：${parsedSchedule.labelZh} · 日期：${dateRef}`
            : `日期：${dateRef}`,
        badge: triggerType === 'schedule' ? '定时任务' : '自动化播报',
        tone: 'success',
        summary: needsAi ? '{{steps.ai_analyze.output.text}}' : summaryRef,
      },
    });
  }

  const cleanedTitle = p
    .replace(/^我要创建一个(?:定时|自动化)?任务[，,:：\s]*/i, '')
    .replace(/【[^】]+】/g, '')
    .replace(/[，。！？,.!?]/g, ' ')
    .trim()
    .slice(0, 26);
  const shortName = cleanedTitle || '自定义定时任务';
  return {
    name: shortName,
    description: p.slice(0, 240),
    triggerType,
    triggerConfig,
    steps,
    parsedSchedule: triggerType === 'schedule' ? parsedSchedule : undefined,
  };
}
