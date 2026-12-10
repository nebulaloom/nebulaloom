import type { AutomationStep, AutomationTemplate, AutomationTriggerType } from './types.js';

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

/**
 * Deterministic fallback planner when user generates a flow from natural language on
 * the built-in demo model (or if an external LLM returns malformed JSON).
 */
export function buildHeuristicFlowFromPrompt(prompt: string): {
  name: string;
  description: string;
  triggerType: AutomationTriggerType;
  triggerConfig: Record<string, unknown>;
  steps: AutomationStep[];
} {
  const p = prompt.trim();
  const isSchedule = /每天|每周|定时|每小时|cron|早报|晚报|周报|日报/i.test(p);
  const isWebhook = /webhook|外部|告警|github|回调|推送进来|接口接收/i.test(p);
  const isEvent = /审批|会议结束|新建文档|新建任务|事件|当有/i.test(p);
  const needsApproval = /审批确认|人工确认|批准后|确认后再/i.test(p);
  const needsDoc = /文档|知识库|归档|周报|日报|纪要|报表/i.test(p);
  const needsTask = /待办|任务|派单|工单|指派/i.test(p);
  const needsAi = /ai|总结|摘要|分析|提炼|润色|智能/i.test(p);
  const needsIm = /群|通知|播报|提醒|卡片|消息/i.test(p) || (!needsDoc && !needsTask);

  const triggerType: AutomationTriggerType = isSchedule
    ? 'schedule'
    : isWebhook
      ? 'webhook'
      : isEvent
        ? 'domain_event'
        : 'manual';

  const triggerConfig: Record<string, unknown> =
    triggerType === 'schedule'
      ? { cronExpr: /每周|周报/i.test(p) ? '0 9 * * 5' : '0 1 * * 1-5' }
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

  if (/待办|任务|早报|周报/i.test(p) && triggerType !== 'webhook') {
    steps.push({
      id: 'load_tasks',
      name: '拉取团队待办数据',
      kind: 'plugin_action',
      config: { preset: 'tasks.list_tasks', limit: 30 },
    });
  }

  steps.push({
    id: 'process_data',
    name: '自定义沙箱脚本：业务数据清洗与计算',
    kind: 'script',
    config: {
      code: `function run({ trigger, prev, state, utils }) {
  const count = Number(state.get('execCount') || 0) + 1;
  state.set('execCount', count);
  const tasks = Array.isArray(prev?.tasks) ? prev.tasks : [];
  const today = utils.formatDate();
  console.log('Executed custom business logic #' + count);
  return {
    date: today,
    execCount: count,
    itemCount: tasks.length || (Array.isArray(trigger.items) ? trigger.items.length : 1),
    summary: tasks.length > 0
      ? \`共整理 \${tasks.length} 项待办数据（第 \${count} 次执行，日期 \${today}）。\`
      : \`已完成业务输入处理（第 \${count} 次执行，日期 \${today}）：\` + JSON.stringify(trigger).slice(0, 220),
  };
}`,
    },
  });

  if (needsAi) {
    steps.push({
      id: 'ai_analyze',
      name: 'AI 智能摘要与建议',
      kind: 'ai_process',
      config: {
        systemPrompt: '你是企业业务自动化 AI 助手，请输出简洁清晰的中文分析与行动建议。',
        prompt: `业务目标：${p}\n\n数据结果：{{steps.process_data.output.summary}}`,
      },
    });
  }

  if (needsApproval) {
    steps.push({
      id: 'human_confirm',
      name: '人工审批确认门禁',
      kind: 'approval_gate',
      config: {
        channelId: 'chn_general',
        title: `自动化确认：${p.slice(0, 24)}`,
        summary: '{{steps.process_data.output.summary}}',
      },
    });
  }

  if (needsTask) {
    steps.push({
      id: 'create_task',
      name: '自动生成跟进待办',
      kind: 'plugin_action',
      config: {
        preset: 'tasks.create_task',
        title: `[自动生成] ${p.slice(0, 28)} · {{steps.process_data.output.date}}`,
        description: needsAi
          ? '{{steps.ai_analyze.output.text}}'
          : '{{steps.process_data.output.summary}}',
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
        title: `${p.slice(0, 24)} · {{steps.process_data.output.date}}`,
        contentMarkdown: needsAi
          ? '## 处理汇总\n{{steps.process_data.output.summary}}\n\n## AI 分析\n{{steps.ai_analyze.output.text}}'
          : '## 处理汇总\n{{steps.process_data.output.summary}}',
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
        channelId: 'chn_general',
        title: `自动化流执行完成 · ${p.slice(0, 22)}`,
        subtitle: '日期：{{steps.process_data.output.date}}',
        badge: '自动化播报',
        tone: 'success',
        summary: needsAi
          ? '{{steps.ai_analyze.output.text}}'
          : '{{steps.process_data.output.summary}}',
      },
    });
  }

  const shortName = p.replace(/[，。！？,.!?]/g, ' ').trim().slice(0, 26) || '自定义业务自动化流';
  return {
    name: shortName,
    description: `由自然语言自动生成：${p.slice(0, 200)}`,
    triggerType,
    triggerConfig,
    steps,
  };
}
