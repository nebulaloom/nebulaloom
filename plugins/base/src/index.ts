import { randomUUID } from 'node:crypto';
import {
  buildResourceUri,
  type AiGatewayCapabilityV1,
  type BaseCapabilityV1,
  type CalendarCapabilityV1,
  type InteractiveCard,
  type MessagingCapabilityV1,
  type Principal,
  type TasksCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';

export type BaseFieldType =
  | 'text'
  | 'number'
  | 'select'
  | 'multi_select'
  | 'person'
  | 'date'
  | 'checkbox'
  | 'url'
  | 'status'
  | 'rating'
  | 'formula';

export interface BaseSelectOption {
  value: string;
  label: string;
  color: string;
}

export interface BaseFieldDef {
  id: string;
  name: string;
  type: BaseFieldType;
  width?: number;
  required?: boolean;
  options?: BaseSelectOption[];
  formula?: string;
  unit?: string;
}

export type BaseViewType = 'grid' | 'kanban' | 'timeline' | 'form';

export interface BaseViewDef {
  id: string;
  name: string;
  type: BaseViewType;
  groupByFieldId?: string;
  startDateFieldId?: string;
  endDateFieldId?: string;
  hiddenFieldIds?: string[];
}

export interface BaseFormConfig {
  enabled: boolean;
  headline: string;
  description: string;
  submitLabel: string;
  notifyChannelId?: string | null;
}

export interface BaseTableRecord {
  id: string;
  workspaceId: string;
  name: string;
  icon: string;
  description: string;
  templateKey: string | null;
  fields: BaseFieldDef[];
  views: BaseViewDef[];
  formConfig: BaseFormConfig;
  recordCount?: number;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface BaseRowRecord {
  id: string;
  workspaceId: string;
  tableId: string;
  values: Record<string, unknown>;
  computed: Record<string, unknown>;
  sourceUri: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

interface TableDbRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  icon: string;
  description: string;
  template_key: string | null;
  fields_json: string;
  views_json: string;
  form_config_json: string;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
  record_count?: number | string;
}

interface RecordDbRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  table_id: string;
  values_json: string;
  source_uri: string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface BaseTemplateDef {
  key: string;
  name: string;
  icon: string;
  description: string;
  fields: BaseFieldDef[];
  views: BaseViewDef[];
  formConfig: BaseFormConfig;
  sampleRows: Array<Record<string, unknown>>;
}

function isoDateOffset(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export const BASE_TEMPLATES: BaseTemplateDef[] = [
  {
    key: 'project_tracker',
    name: '项目进度追踪',
    icon: '🚀',
    description: '统一管理里程碑、状态看板、甘特排期与预算进度，支持表单提单和一键派发待办',
    fields: [
      { id: 'title', name: '项目/任务名称', type: 'text', width: 220, required: true },
      {
        id: 'status',
        name: '状态',
        type: 'status',
        width: 120,
        options: [
          { value: 'planning', label: '规划中', color: 'slate' },
          { value: 'in_progress', label: '进行中', color: 'blue' },
          { value: 'review', label: '评审中', color: 'amber' },
          { value: 'done', label: '已完成', color: 'emerald' },
        ],
      },
      {
        id: 'priority',
        name: '优先级',
        type: 'select',
        width: 100,
        options: [
          { value: 'P0', label: 'P0 紧急', color: 'rose' },
          { value: 'P1', label: 'P1 高优', color: 'amber' },
          { value: 'P2', label: 'P2 常规', color: 'indigo' },
        ],
      },
      { id: 'owner', name: '负责人', type: 'person', width: 120 },
      { id: 'start_date', name: '开始日期', type: 'date', width: 125 },
      { id: 'due_date', name: '截止日期', type: 'date', width: 125 },
      { id: 'budget', name: '预算(万)', type: 'number', width: 105, unit: '万' },
      { id: 'spent', name: '已用(万)', type: 'number', width: 105, unit: '万' },
      { id: 'remaining', name: '剩余预算', type: 'formula', width: 110, formula: '{预算(万)} - {已用(万)}' },
      { id: 'progress', name: '置信度', type: 'rating', width: 110 },
    ],
    views: [
      { id: 'v_grid', name: '全部项目', type: 'grid' },
      { id: 'v_kanban', name: '状态看板', type: 'kanban', groupByFieldId: 'status' },
      { id: 'v_timeline', name: '排期甘特', type: 'timeline', startDateFieldId: 'start_date', endDateFieldId: 'due_date' },
      { id: 'v_form', name: '立项收集表', type: 'form' },
    ],
    formConfig: {
      enabled: true,
      headline: '提交新项目 / 里程碑需求',
      description: '填写后将自动入表并可同步通知到团队群聊',
      submitLabel: '提交立项记录',
    },
    sampleRows: [
      {
        title: 'NebulaLoom 开源生态插件市场 v1',
        status: 'in_progress',
        priority: 'P0',
        owner: '核心研发组',
        start_date: isoDateOffset(-5),
        due_date: isoDateOffset(12),
        budget: 45,
        spent: 18,
        progress: 5,
      },
      {
        title: '多维表格与会议纪要跨插件协议落地',
        status: 'review',
        priority: 'P0',
        owner: '产品架构组',
        start_date: isoDateOffset(-3),
        due_date: isoDateOffset(6),
        budget: 28,
        spent: 21,
        progress: 4,
      },
      {
        title: '移动端离线缓存与消息增量同步',
        status: 'planning',
        priority: 'P1',
        owner: '客户端团队',
        start_date: isoDateOffset(4),
        due_date: isoDateOffset(22),
        budget: 30,
        spent: 4,
        progress: 4,
      },
      {
        title: '安全基线审计与沙箱隔离压测',
        status: 'done',
        priority: 'P1',
        owner: '平台安全组',
        start_date: isoDateOffset(-14),
        due_date: isoDateOffset(-1),
        budget: 20,
        spent: 17,
        progress: 5,
      },
    ],
  },
  {
    key: 'crm_pipeline',
    name: '客户线索 CRM',
    icon: '💼',
    description: '跟踪商机阶段、预计合同额与加权管道价值，内置线索收集表单',
    fields: [
      { id: 'company', name: '客户/公司名称', type: 'text', width: 200, required: true },
      {
        id: 'stage',
        name: '商机阶段',
        type: 'status',
        width: 120,
        options: [
          { value: 'lead', label: '新线索', color: 'slate' },
          { value: 'qualified', label: '需求确认', color: 'blue' },
          { value: 'proposal', label: '方案报价', color: 'amber' },
          { value: 'won', label: '已签约', color: 'emerald' },
          { value: 'lost', label: '暂搁置', color: 'rose' },
        ],
      },
      { id: 'owner', name: '客户经理', type: 'person', width: 120 },
      { id: 'amount', name: '预计金额(万)', type: 'number', width: 120 },
      { id: 'prob', name: '赢单率(%)', type: 'number', width: 105 },
      { id: 'weighted', name: '加权金额', type: 'formula', width: 115, formula: 'ROUND({预计金额(万)} * {赢单率(%)} / 100, 1)' },
      { id: 'close_date', name: '预计签约日', type: 'date', width: 130 },
      { id: 'website', name: '官网链接', type: 'url', width: 160 },
    ],
    views: [
      { id: 'v_grid', name: '客户明细', type: 'grid' },
      { id: 'v_kanban', name: '销售漏斗看板', type: 'kanban', groupByFieldId: 'stage' },
      { id: 'v_form', name: '线索登记表', type: 'form' },
    ],
    formConfig: {
      enabled: true,
      headline: '登记潜在企业客户线索',
      description: '市场/售前填写后自动进入 CRM 销售漏斗',
      submitLabel: '录入线索',
    },
    sampleRows: [
      { company: '星辰智造科技', stage: 'proposal', owner: '陈明', amount: 68, prob: 75, close_date: isoDateOffset(14), website: 'https://example.com' },
      { company: '海纳云数研院', stage: 'qualified', owner: '林溪', amount: 120, prob: 50, close_date: isoDateOffset(30), website: 'https://example.org' },
      { company: '远景生物医药', stage: 'won', owner: '陈明', amount: 95, prob: 100, close_date: isoDateOffset(-2), website: '' },
    ],
  },
  {
    key: 'issue_backlog',
    name: '需求与缺陷池',
    icon: '🐛',
    description: '集中受理产品需求与线上缺陷，看板流转排期并可一键转团队待办',
    fields: [
      { id: 'title', name: '问题/需求标题', type: 'text', width: 240, required: true },
      {
        id: 'kind',
        name: '类型',
        type: 'select',
        width: 100,
        options: [
          { value: 'feature', label: '新需求', color: 'indigo' },
          { value: 'bug', label: '缺陷 Bug', color: 'rose' },
          { value: 'improvement', label: '体验优化', color: 'blue' },
        ],
      },
      {
        id: 'status',
        name: '处理状态',
        type: 'status',
        width: 115,
        options: [
          { value: 'triage', label: '待分诊', color: 'slate' },
          { value: 'fixing', label: '开发中', color: 'blue' },
          { value: 'testing', label: '待验收', color: 'amber' },
          { value: 'resolved', label: '已关闭', color: 'emerald' },
        ],
      },
      { id: 'assignee', name: '处理人', type: 'person', width: 120 },
      { id: 'blocker', name: '阻塞发布', type: 'checkbox', width: 95 },
      { id: 'target_date', name: '目标解决日', type: 'date', width: 130 },
    ],
    views: [
      { id: 'v_grid', name: '问题清单', type: 'grid' },
      { id: 'v_kanban', name: '研发看板', type: 'kanban', groupByFieldId: 'status' },
      { id: 'v_form', name: '反馈收集表', type: 'form' },
    ],
    formConfig: {
      enabled: true,
      headline: '提交产品需求或问题反馈',
      description: '自动同步研发需求池并支持一键指派负责人',
      submitLabel: '提交反馈',
    },
    sampleRows: [
      { title: '支持多维表公式字段自动重算', kind: 'feature', status: 'resolved', assignee: '架构组', blocker: false, target_date: isoDateOffset(0) },
      { title: 'Android 端离线重连自动补齐消息', kind: 'improvement', status: 'fixing', assignee: '移动端', blocker: true, target_date: isoDateOffset(5) },
    ],
  },
  {
    key: 'team_okr',
    name: '团队 OKR 目标追踪',
    icon: '🎯',
    description: '季度目标与关键结果量化跟进，实时追踪进度与风险',
    fields: [
      { id: 'objective', name: '目标 / 关键结果', type: 'text', width: 250, required: true },
      {
        id: 'quarter',
        name: '周期',
        type: 'select',
        width: 105,
        options: [
          { value: 'Q1', label: 'Q1', color: 'blue' },
          { value: 'Q2', label: 'Q2', color: 'indigo' },
          { value: 'Q3', label: 'Q3', color: 'amber' },
          { value: 'Q4', label: 'Q4', color: 'emerald' },
        ],
      },
      {
        id: 'health',
        name: '健康度',
        type: 'status',
        width: 115,
        options: [
          { value: 'on_track', label: '正常推进', color: 'emerald' },
          { value: 'at_risk', label: '存在风险', color: 'amber' },
          { value: 'behind', label: '已延期', color: 'rose' },
        ],
      },
      { id: 'owner', name: 'Owner', type: 'person', width: 115 },
      { id: 'current_val', name: '当前值', type: 'number', width: 95 },
      { id: 'target_val', name: '目标值', type: 'number', width: 95 },
      { id: 'completion', name: '达成率(%)', type: 'formula', width: 115, formula: 'ROUND({当前值} * 100 / {目标值}, 1)' },
    ],
    views: [
      { id: 'v_grid', name: 'OKR 总览', type: 'grid' },
      { id: 'v_kanban', name: '健康度看板', type: 'kanban', groupByFieldId: 'health' },
    ],
    formConfig: {
      enabled: true,
      headline: '新增季度 OKR 条目',
      description: '提交后自动计算目标达成率',
      submitLabel: '添加 OKR',
    },
    sampleRows: [
      { objective: '开源社区 GitHub Stars 突破 5,000', quarter: 'Q4', health: 'on_track', owner: '开源团队', current_val: 3400, target_val: 5000 },
      { objective: '官方插件生态扩展至 15 个生产可用插件', quarter: 'Q4', health: 'on_track', owner: '平台研发', current_val: 14, target_val: 15 },
    ],
  },
];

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

/**
 * Deterministic, eval-free arithmetic & helper evaluator for Base formula fields.
 * Supports `{Field Name}` / `{field_id}`, `+ - * / ( )`, `ROUND(expr, digits)`, `ABS(expr)`, `MIN(a,b)`, `MAX(a,b)`.
 */
export function evaluateBaseFormula(
  formulaRaw: string,
  fields: BaseFieldDef[],
  values: Record<string, unknown>
): number | string | null {
  const formula = String(formulaRaw ?? '').trim();
  if (!formula) return null;

  const lookupNumeric = (ref: string): number => {
    const key = ref.trim();
    const field = fields.find((f) => f.id === key || f.name === key);
    const val = field ? values[field.id] : values[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'boolean') return val ? 1 : 0;
    const parsed = Number(String(val ?? '').replace(/,/g, '').trim());
    return Number.isFinite(parsed) ? parsed : 0;
  };

  // Handle CONCAT(...) text formulas cleanly
  const concatMatch = /^CONCAT\((.*)\)$/i.exec(formula);
  if (concatMatch) {
    const parts = concatMatch[1]!.split(',').map((part) => {
      const p = part.trim();
      const fieldRef = /^\{([^}]+)\}$/.exec(p);
      if (fieldRef) {
        const k = fieldRef[1]!.trim();
        const f = fields.find((x) => x.id === k || x.name === k);
        return String((f ? values[f.id] : values[k]) ?? '');
      }
      return p.replace(/^['"]|['"]$/g, '');
    });
    return parts.join('');
  }

  // Substitute {Field} tokens with numeric values
  const substituted = formula.replace(/\{([^}]+)\}/g, (_m, ref) => String(lookupNumeric(String(ref))));

  // Recursive descent parser for arithmetic expressions + ROUND / ABS / MIN / MAX
  let pos = 0;
  const src = substituted;

  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos]!)) pos++;
  };

  const parseExpr = (): number => {
    let left = parseTerm();
    skipWs();
    while (pos < src.length && (src[pos] === '+' || src[pos] === '-')) {
      const op = src[pos++]!;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
      skipWs();
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parseUnary();
    skipWs();
    while (pos < src.length && (src[pos] === '*' || src[pos] === '/')) {
      const op = src[pos++]!;
      const right = parseUnary();
      left = op === '*' ? left * right : right === 0 ? 0 : left / right;
      skipWs();
    }
    return left;
  };

  const parseUnary = (): number => {
    skipWs();
    if (src[pos] === '-') {
      pos++;
      return -parseUnary();
    }
    if (src[pos] === '+') {
      pos++;
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    skipWs();
    if (src[pos] === '(') {
      pos++;
      const val = parseExpr();
      skipWs();
      if (src[pos] === ')') pos++;
      return val;
    }

    // Function call
    const identStart = pos;
    while (pos < src.length && /[A-Za-z_]/.test(src[pos]!)) pos++;
    if (pos > identStart) {
      const fn = src.slice(identStart, pos).toUpperCase();
      skipWs();
      const args: number[] = [];
      if (src[pos] === '(') {
        pos++;
        skipWs();
        if (src[pos] !== ')') {
          args.push(parseExpr());
          skipWs();
          while (src[pos] === ',') {
            pos++;
            args.push(parseExpr());
            skipWs();
          }
        }
        if (src[pos] === ')') pos++;
      }
      if (fn === 'ROUND') {
        const digits = Math.max(0, Math.min(6, Math.round(args[1] ?? 0)));
        const factor = 10 ** digits;
        return Math.round((args[0] ?? 0) * factor) / factor;
      }
      if (fn === 'ABS') return Math.abs(args[0] ?? 0);
      if (fn === 'MIN') return args.length ? Math.min(...args) : 0;
      if (fn === 'MAX') return args.length ? Math.max(...args) : 0;
      if (fn === 'SUM') return args.reduce((a, b) => a + b, 0);
      return 0;
    }

    // Number literal
    const numStart = pos;
    while (pos < src.length && /[0-9.]/.test(src[pos]!)) pos++;
    if (pos > numStart) {
      const n = Number(src.slice(numStart, pos));
      return Number.isFinite(n) ? n : 0;
    }
    return 0;
  };

  try {
    const out = parseExpr();
    if (!Number.isFinite(out)) return 0;
    return Math.round(out * 1000) / 1000;
  } catch {
    return null;
  }
}

function computeRowFields(fields: BaseFieldDef[], values: Record<string, unknown>): Record<string, unknown> {
  const computed: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.type === 'formula' && field.formula) {
      computed[field.id] = evaluateBaseFormula(field.formula, fields, values);
    }
  }
  return computed;
}

function extractRecordTitle(fields: BaseFieldDef[], values: Record<string, unknown>): string {
  const primary = fields.find((f) => f.type === 'text') ?? fields[0];
  if (primary) {
    const v = values[primary.id];
    if (v !== undefined && v !== null && String(v).trim()) {
      return String(v).trim();
    }
  }
  for (const v of Object.values(values)) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '未命名记录';
}

function rowToTable(r: TableDbRow): BaseTableRecord {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    name: r.name,
    icon: r.icon || '📊',
    description: r.description ?? '',
    templateKey: r.template_key ?? null,
    fields: safeJson<BaseFieldDef[]>(r.fields_json, []),
    views: safeJson<BaseViewDef[]>(r.views_json, [{ id: 'v_grid', name: '表格视图', type: 'grid' }]),
    formConfig: safeJson<BaseFormConfig>(r.form_config_json, {
      enabled: true,
      headline: r.name,
      description: '',
      submitLabel: '提交记录',
    }),
    recordCount: r.record_count !== undefined ? Number(r.record_count) : undefined,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function rowToRecord(r: RecordDbRow, fields: BaseFieldDef[]): BaseRowRecord {
  const values = safeJson<Record<string, unknown>>(r.values_json, {});
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    tableId: r.table_id,
    values,
    computed: computeRowFields(fields, values),
    sourceUri: r.source_uri ?? null,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function buildTableSummaryStats(fields: BaseFieldDef[], records: BaseRowRecord[]) {
  const numericSummaries: Array<{ fieldId: string; fieldName: string; sum: number; avg: number; count: number }> = [];
  const statusBreakdowns: Array<{ fieldId: string; fieldName: string; counts: Record<string, number> }> = [];

  for (const field of fields) {
    if (field.type === 'number' || field.type === 'formula') {
      let sum = 0;
      let count = 0;
      for (const rec of records) {
        const raw = field.type === 'formula' ? rec.computed[field.id] : rec.values[field.id];
        const num = typeof raw === 'number' ? raw : Number(raw);
        if (Number.isFinite(num)) {
          sum += num;
          count += 1;
        }
      }
      numericSummaries.push({
        fieldId: field.id,
        fieldName: field.name,
        sum: Math.round(sum * 100) / 100,
        avg: count > 0 ? Math.round((sum / count) * 100) / 100 : 0,
        count,
      });
    } else if (field.type === 'status' || field.type === 'select') {
      const counts: Record<string, number> = {};
      for (const rec of records) {
        const val = String(rec.values[field.id] ?? '未设置');
        counts[val] = (counts[val] ?? 0) + 1;
      }
      statusBreakdowns.push({ fieldId: field.id, fieldName: field.name, counts });
    }
  }
  return { totalRecords: records.length, numericSummaries, statusBreakdowns };
}

export const basePlugin = definePlugin({
  manifest: {
    id: 'official.base',
    name: '多维表格',
    version: '1.0.0',
    description:
      '开源结构化多维数据底座：支持表格/看板/甘特时间线/收集表单四视图、公式自动计算、协议 v2 跨插件联动（转待办/约日程/分享群卡片）与 AI 数据分析',
    author: 'NebulaLoom Official',
    category: 'business',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
    provides: [{ capability: 'cap:base/v1', description: '多维数据表、视图、表单与公式记录能力' }],
    consumes: [
      { capability: 'cap:tasks/v1', required: false },
      { capability: 'cap:calendar/v1', required: false },
      { capability: 'cap:messaging/v1', required: false },
      { capability: 'cap:ai-gateway/v1', required: false },
    ],
    permissions: {
      declare: [
        {
          key: 'base.read',
          name: '查看多维表格、视图与统计数据',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'base.write',
          name: '新建多维表、编辑字段与增删改记录',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'base.delete',
          name: '删除多维表格',
          defaultRoles: ['owner', 'admin', 'manager'],
          riskLevel: 'write',
        },
      ],
      request: ['tasks.write', 'calendar.write', 'im.message.send'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'multi-base',
          label: '多维表格',
          icon: 'table-2',
          route: '/base',
          order: 22,
          requiredPermission: 'base.read',
        },
      ],
      exposeSlots: ['base.record.actions'],
      injectSlots: [],
      intents: [
        {
          id: 'save_to_base_record',
          label: '写入多维表格',
          description: '将聊天、邮件或文档内容结构化沉淀为多维表记录',
          icon: 'table-2',
          acceptsTypes: ['im.message', 'docs.document', 'mail.message', 'text/plain'],
          action: 'create_record',
          requiredPermission: 'base.write',
        },
      ],
    },
    hooks: { expose: ['base.record.created'], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'list_base_tables',
          description: '列出当前团队中的所有多维表格及其记录数量',
          riskLevel: 'read',
          requiredPermission: 'base.read',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'query_base_records',
          description: '检索指定多维表格中的结构化记录与公式计算值',
          riskLevel: 'read',
          requiredPermission: 'base.read',
          inputSchema: {
            type: 'object',
            properties: {
              tableId: { type: 'string', description: '多维表 ID' },
              search: { type: 'string', description: '可选关键字过滤' },
              limit: { type: 'number', description: '返回条数上限（默认 25）' },
            },
            required: ['tableId'],
          },
        },
        {
          name: 'create_base_record',
          description: '向指定多维表格新增一条结构化记录',
          riskLevel: 'write',
          requiredPermission: 'base.write',
          inputSchema: {
            type: 'object',
            properties: {
              tableId: { type: 'string', description: '目标多维表 ID' },
              values: { type: 'object', description: '字段键值对象（支持字段 id 或字段中文名）' },
            },
            required: ['tableId', 'values'],
          },
        },
        {
          name: 'summarize_base_table',
          description: '统计并总结指定多维表格的数值汇总、状态分布与风险洞察',
          riskLevel: 'read',
          requiredPermission: 'base.read',
          inputSchema: {
            type: 'object',
            properties: {
              tableId: { type: 'string', description: '多维表 ID' },
            },
            required: ['tableId'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS base_tables (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT '📊',
        description TEXT NOT NULL DEFAULT '',
        template_key TEXT,
        fields_json TEXT NOT NULL DEFAULT '[]',
        views_json TEXT NOT NULL DEFAULT '[]',
        form_config_json TEXT NOT NULL DEFAULT '{}',
        created_by TEXT NOT NULL,
        created_by_name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS base_records (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        table_id TEXT NOT NULL,
        values_json TEXT NOT NULL DEFAULT '{}',
        source_uri TEXT,
        created_by TEXT NOT NULL,
        created_by_name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_base_tables_ws ON base_tables(workspace_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_base_records_table ON base_records(workspace_id, table_id, updated_at DESC);
    `);

    const ensureWorkspaceStarterTable = async (workspaceId: string): Promise<void> => {
      const existing = await ctx.db.query<{ cnt: number | string }>(
        'SELECT COUNT(*)::int AS cnt FROM base_tables WHERE workspace_id = $1',
        [workspaceId]
      );
      if (Number(existing[0]?.cnt ?? 0) > 0) return;

      const tpl = BASE_TEMPLATES[0]!;
      const tableId = `tbl_${randomUUID().slice(0, 8)}`;
      await ctx.db.query(
        `INSERT INTO base_tables
         (id, workspace_id, name, icon, description, template_key, fields_json, views_json, form_config_json, created_by, created_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'system', 'NebulaLoom')`,
        [
          tableId,
          workspaceId,
          tpl.name,
          tpl.icon,
          tpl.description,
          tpl.key,
          JSON.stringify(tpl.fields),
          JSON.stringify(tpl.views),
          JSON.stringify(tpl.formConfig),
        ]
      );
      for (const sample of tpl.sampleRows) {
        const recId = `rec_${randomUUID().slice(0, 10)}`;
        await ctx.db.query(
          `INSERT INTO base_records (id, workspace_id, table_id, values_json, created_by, created_by_name)
           VALUES ($1, $2, $3, $4, 'system', 'NebulaLoom')`,
          [recId, workspaceId, tableId, JSON.stringify(sample)]
        );
      }
    };

    const loadTable = async (workspaceId: string, tableId: string): Promise<BaseTableRecord | null> => {
      const rows = await ctx.db.query<TableDbRow>(
        `SELECT t.*, (SELECT COUNT(*)::int FROM base_records r WHERE r.table_id = t.id AND r.workspace_id = t.workspace_id) AS record_count
         FROM base_tables t
         WHERE t.id = $1 AND t.workspace_id = $2`,
        [tableId, workspaceId]
      );
      return rows[0] ? rowToTable(rows[0]) : null;
    };

    const loadTableRecords = async (
      workspaceId: string,
      table: BaseTableRecord,
      search?: string,
      limit = 200
    ): Promise<BaseRowRecord[]> => {
      const rows = await ctx.db.query<RecordDbRow>(
        `SELECT * FROM base_records
         WHERE workspace_id = $1 AND table_id = $2
         ORDER BY created_at DESC
         LIMIT $3`,
        [workspaceId, table.id, Math.max(1, Math.min(500, limit))]
      );
      let mapped = rows.map((r) => rowToRecord(r, table.fields));
      const q = (search ?? '').trim().toLowerCase();
      if (q) {
        mapped = mapped.filter(
          (rec) =>
            JSON.stringify(rec.values).toLowerCase().includes(q) ||
            JSON.stringify(rec.computed).toLowerCase().includes(q)
        );
      }
      return mapped;
    };

    const normalizeValues = (fields: BaseFieldDef[], raw: Record<string, unknown>): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw)) {
        const f = fields.find((x) => x.id === k || x.name === k);
        const key = f ? f.id : k;
        if (f?.type === 'number' || f?.type === 'rating') {
          if (v === '' || v === null || v === undefined) {
            out[key] = null;
          } else {
            const n = Number(v);
            out[key] = Number.isFinite(n) ? n : 0;
          }
        } else if (f?.type === 'checkbox') {
          out[key] = Boolean(v);
        } else if (f?.type === 'multi_select') {
          out[key] = Array.isArray(v) ? v.map(String) : v ? [String(v)] : [];
        } else if (f?.type !== 'formula') {
          out[key] = v;
        }
      }
      return out;
    };

    const insertRecordInternal = async (input: {
      workspaceId: string;
      table: BaseTableRecord;
      values: Record<string, unknown>;
      actorId: string;
      actorName: string;
      principal?: Principal;
      sourceUri?: string | null;
    }): Promise<BaseRowRecord> => {
      const id = `rec_${randomUUID().slice(0, 10)}`;
      const normalized = normalizeValues(input.table.fields, input.values);
      await ctx.db.query(
        `INSERT INTO base_records (id, workspace_id, table_id, values_json, source_uri, created_by, created_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          input.workspaceId,
          input.table.id,
          JSON.stringify(normalized),
          input.sourceUri ?? null,
          input.actorId,
          input.actorName,
        ]
      );
      await ctx.db.query('UPDATE base_tables SET updated_at = NOW() WHERE id = $1', [input.table.id]);
      const recUri = buildResourceUri({
        workspaceId: input.workspaceId,
        pluginId: 'official.base',
        entityType: 'record',
        entityId: id,
      });
      if (input.sourceUri && input.principal) {
        await ctx.links
          .link({
            fromUri: input.sourceUri,
            toUri: recUri,
            relation: 'derived_from',
            label: extractRecordTitle(input.table.fields, normalized),
            principal: input.principal,
          })
          .catch(() => {});
      }
      ctx.events.publish('base.updated', { action: 'record_created', tableId: input.table.id, recordId: id }, undefined, input.workspaceId);
      const rows = await ctx.db.query<RecordDbRow>('SELECT * FROM base_records WHERE id = $1', [id]);
      return rowToRecord(rows[0]!, input.table.fields);
    };

    const buildRecordCard = (table: BaseTableRecord, rec: BaseRowRecord, actorName: string): InteractiveCard => {
      const title = extractRecordTitle(table.fields, rec.values);
      const kvItems = table.fields.slice(0, 6).map((f) => {
        const raw = f.type === 'formula' ? rec.computed[f.id] : rec.values[f.id];
        const opt = f.options?.find((o) => o.value === String(raw));
        const valStr = opt
          ? opt.label
          : typeof raw === 'boolean'
            ? raw
              ? '是'
              : '否'
            : Array.isArray(raw)
              ? raw.join(', ')
              : raw !== undefined && raw !== null && String(raw) !== ''
                ? `${raw}${f.unit ? ` ${f.unit}` : ''}`
                : '—';
        return { label: f.name, value: valStr };
      });
      return {
        schemaVersion: 'a2ui/v1',
        cardId: `card_base_${rec.id}_${randomUUID().slice(0, 6)}`,
        sourcePluginId: 'official.base',
        header: {
          title: `${table.icon} ${title}`,
          subtitle: `多维表格 · ${table.name} · 由 ${actorName} 分享`,
          badge: '多维表记录',
          tone: 'info',
        },
        blocks: [{ type: 'fields', items: kvItems }],
      };
    };

    // Provide cap:base/v1
    const baseCapability: BaseCapabilityV1 = {
      async listTables(workspaceId) {
        await ensureWorkspaceStarterTable(workspaceId);
        const rows = await ctx.db.query<TableDbRow>(
          `SELECT t.*, (SELECT COUNT(*)::int FROM base_records r WHERE r.table_id = t.id AND r.workspace_id = t.workspace_id) AS record_count
           FROM base_tables t
           WHERE t.workspace_id = $1
           ORDER BY t.updated_at DESC`,
          [workspaceId]
        );
        return rows.map((r) => {
          const t = rowToTable(r);
          return {
            id: t.id,
            name: t.name,
            icon: t.icon,
            description: t.description,
            recordCount: t.recordCount ?? 0,
            uri: buildResourceUri({ workspaceId, pluginId: 'official.base', entityType: 'table', entityId: t.id }),
            route: `/base?table=${t.id}`,
          };
        });
      },
      async createRecord(input) {
        const table = await loadTable(input.workspaceId, input.tableId);
        if (!table) throw new Error(`多维表格不存在: ${input.tableId}`);
        const rec = await insertRecordInternal({
          workspaceId: input.workspaceId,
          table,
          values: input.values,
          actorId: input.actorId,
          actorName: input.actorName ?? input.actorId,
          sourceUri: input.sourceUri,
        });
        return {
          id: rec.id,
          tableId: table.id,
          title: extractRecordTitle(table.fields, rec.values),
          uri: buildResourceUri({ workspaceId: input.workspaceId, pluginId: 'official.base', entityType: 'record', entityId: rec.id }),
          route: `/base?table=${table.id}&record=${rec.id}`,
        };
      },
      async queryRecords(input) {
        const table = await loadTable(input.workspaceId, input.tableId);
        if (!table) return [];
        const recs = await loadTableRecords(input.workspaceId, table, input.search, input.limit ?? 30);
        return recs.map((r) => ({
          id: r.id,
          tableId: table.id,
          values: { ...r.values, ...r.computed },
          uri: buildResourceUri({ workspaceId: input.workspaceId, pluginId: 'official.base', entityType: 'record', entityId: r.id }),
        }));
      },
    };
    ctx.capabilities.register('cap:base/v1', baseCapability, {
      priority: 100,
      providerKey: 'official.base',
    });

    // Register Protocol v2 Entity Previews
    ctx.entities.registerPreviewResolver('table', async (tableId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'base.read').allowed) return null;
      const table = await loadTable(workspaceId, tableId);
      if (!table) return null;
      return {
        title: `${table.icon} ${table.name}`,
        subtitle: `${table.fields.length} 个字段 · ${table.recordCount ?? 0} 条记录`,
        badge: '多维表格',
        icon: '📊',
        route: `/base?table=${table.id}`,
        updatedAt: table.updatedAt,
      };
    });

    ctx.entities.registerPreviewResolver('record', async (recordId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'base.read').allowed) return null;
      const rows = await ctx.db.query<RecordDbRow>(
        'SELECT * FROM base_records WHERE id = $1 AND workspace_id = $2',
        [recordId, workspaceId]
      );
      if (!rows[0]) return null;
      const table = await loadTable(workspaceId, rows[0].table_id);
      if (!table) return null;
      const rec = rowToRecord(rows[0], table.fields);
      return {
        title: extractRecordTitle(table.fields, rec.values),
        subtitle: `多维表格 · ${table.name}`,
        badge: '多维表记录',
        icon: '📊',
        route: `/base?table=${table.id}&record=${rec.id}`,
        updatedAt: rec.updatedAt,
      };
    });

    // Global Search Provider
    ctx.search.registerProvider(async (query, principal) => {
      if (!ctx.security.checkPermission(principal, 'base.read').allowed) return [];
      const q = query.trim().toLowerCase();
      const tables = await ctx.db.query<TableDbRow>(
        'SELECT * FROM base_tables WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 30',
        [principal.workspaceId]
      );
      const results: Array<{
        id: string;
        pluginId: string;
        entityType: string;
        title: string;
        snippet: string;
        route: string;
        requiredPermission: string;
      }> = [];
      for (const tRow of tables) {
        const t = rowToTable(tRow);
        if (!q || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)) {
          results.push({
            id: `table:${t.id}`,
            pluginId: 'official.base',
            entityType: 'table',
            title: `${t.icon} ${t.name}`,
            snippet: t.description || `多维表格（${t.fields.length} 字段）`,
            route: `/base?table=${t.id}`,
            requiredPermission: 'base.read',
          });
        }
        const recs = await loadTableRecords(principal.workspaceId, t, q || undefined, 10);
        for (const rec of recs) {
          results.push({
            id: `record:${rec.id}`,
            pluginId: 'official.base',
            entityType: 'record',
            title: `📊 ${extractRecordTitle(t.fields, rec.values)} · ${t.name}`,
            snippet: Object.entries(rec.values)
              .slice(0, 4)
              .map(([k, v]) => `${t.fields.find((f) => f.id === k)?.name ?? k}: ${String(v ?? '')}`)
              .join(' | '),
            route: `/base?table=${t.id}&record=${rec.id}`,
            requiredPermission: 'base.read',
          });
          if (results.length >= 25) return results;
        }
      }
      return results;
    });

    // ─── Actions ───

    ctx.actions.register('list_templates', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.read');
      return {
        templates: BASE_TEMPLATES.map((t) => ({
          key: t.key,
          name: t.name,
          icon: t.icon,
          description: t.description,
          fieldCount: t.fields.length,
          viewTypes: t.views.map((v) => v.type),
        })),
      };
    });

    ctx.actions.register('list_tables', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.read');
      await ensureWorkspaceStarterTable(principal.workspaceId);
      const rows = await ctx.db.query<TableDbRow>(
        `SELECT t.*, (SELECT COUNT(*)::int FROM base_records r WHERE r.table_id = t.id AND r.workspace_id = t.workspace_id) AS record_count
         FROM base_tables t
         WHERE t.workspace_id = $1
         ORDER BY t.updated_at DESC`,
        [principal.workspaceId]
      );
      return { tables: rows.map(rowToTable) };
    });

    ctx.actions.register('get_table', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.read');
      const tableId = String(payload.tableId ?? '').trim();
      const search = payload.search ? String(payload.search) : undefined;
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      const records = await loadTableRecords(principal.workspaceId, table, search, 300);
      const stats = buildTableSummaryStats(table.fields, records);
      return { table, records, stats };
    });

    ctx.actions.register('create_table', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const templateKey = payload.templateKey ? String(payload.templateKey) : null;
      const tpl = templateKey ? BASE_TEMPLATES.find((t) => t.key === templateKey) : undefined;

      const name = String(payload.name ?? tpl?.name ?? '').trim();
      if (!name || name.length > 80) throw new Error('多维表名称不能为空且不超过 80 字');
      const icon = String(payload.icon ?? tpl?.icon ?? '📊').trim() || '📊';
      const description = String(payload.description ?? tpl?.description ?? '').trim();
      const fields: BaseFieldDef[] =
        Array.isArray(payload.fields) && payload.fields.length > 0
          ? (payload.fields as BaseFieldDef[])
          : tpl
            ? tpl.fields
            : [
                { id: 'title', name: '名称', type: 'text', width: 220, required: true },
                {
                  id: 'status',
                  name: '状态',
                  type: 'status',
                  width: 120,
                  options: [
                    { value: 'todo', label: '待开始', color: 'slate' },
                    { value: 'in_progress', label: '进行中', color: 'blue' },
                    { value: 'done', label: '已完成', color: 'emerald' },
                  ],
                },
                { id: 'owner', name: '负责人', type: 'person', width: 120 },
                { id: 'due_date', name: '日期', type: 'date', width: 130 },
              ];
      const views: BaseViewDef[] =
        Array.isArray(payload.views) && payload.views.length > 0
          ? (payload.views as BaseViewDef[])
          : tpl
            ? tpl.views
            : [
                { id: 'v_grid', name: '表格视图', type: 'grid' },
                { id: 'v_kanban', name: '状态看板', type: 'kanban', groupByFieldId: 'status' },
                { id: 'v_form', name: '收集表单', type: 'form' },
              ];
      const formConfig: BaseFormConfig = tpl?.formConfig ?? {
        enabled: true,
        headline: `向「${name}」提交数据`,
        description: '填写表单后将自动写入多维表格',
        submitLabel: '提交记录',
      };

      const id = `tbl_${randomUUID().slice(0, 8)}`;
      await ctx.db.query(
        `INSERT INTO base_tables
         (id, workspace_id, name, icon, description, template_key, fields_json, views_json, form_config_json, created_by, created_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          principal.workspaceId,
          name,
          icon,
          description,
          tpl?.key ?? null,
          JSON.stringify(fields),
          JSON.stringify(views),
          JSON.stringify(formConfig),
          principal.id,
          principal.displayName,
        ]
      );

      if (tpl && payload.includeSampleRows !== false) {
        for (const sample of tpl.sampleRows) {
          await ctx.db.query(
            `INSERT INTO base_records (id, workspace_id, table_id, values_json, created_by, created_by_name)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              `rec_${randomUUID().slice(0, 10)}`,
              principal.workspaceId,
              id,
              JSON.stringify(sample),
              principal.id,
              principal.displayName,
            ]
          );
        }
      }

      ctx.events.publish('base.updated', { action: 'table_created', tableId: id }, undefined, principal.workspaceId);
      const table = (await loadTable(principal.workspaceId, id))!;
      const records = await loadTableRecords(principal.workspaceId, table);
      return { table, records, stats: buildTableSummaryStats(table.fields, records) };
    });

    ctx.actions.register('update_table', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const tableId = String(payload.tableId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');

      const name = payload.name !== undefined ? String(payload.name).trim() || table.name : table.name;
      const icon = payload.icon !== undefined ? String(payload.icon).trim() || table.icon : table.icon;
      const description = payload.description !== undefined ? String(payload.description).trim() : table.description;
      const fields = Array.isArray(payload.fields) ? (payload.fields as BaseFieldDef[]) : table.fields;
      const views = Array.isArray(payload.views) ? (payload.views as BaseViewDef[]) : table.views;
      const formConfig =
        payload.formConfig && typeof payload.formConfig === 'object'
          ? { ...table.formConfig, ...(payload.formConfig as Partial<BaseFormConfig>) }
          : table.formConfig;

      await ctx.db.query(
        `UPDATE base_tables
         SET name = $1, icon = $2, description = $3, fields_json = $4, views_json = $5, form_config_json = $6, updated_at = NOW()
         WHERE id = $7 AND workspace_id = $8`,
        [
          name,
          icon,
          description,
          JSON.stringify(fields),
          JSON.stringify(views),
          JSON.stringify(formConfig),
          tableId,
          principal.workspaceId,
        ]
      );
      ctx.events.publish('base.updated', { action: 'table_updated', tableId }, undefined, principal.workspaceId);
      return { table: await loadTable(principal.workspaceId, tableId) };
    });

    ctx.actions.register('delete_table', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.delete');
      const tableId = String(payload.tableId ?? '').trim();
      await ctx.db.query('DELETE FROM base_records WHERE table_id = $1 AND workspace_id = $2', [
        tableId,
        principal.workspaceId,
      ]);
      await ctx.db.query('DELETE FROM base_tables WHERE id = $1 AND workspace_id = $2', [
        tableId,
        principal.workspaceId,
      ]);
      ctx.events.publish('base.updated', { action: 'table_deleted', tableId }, undefined, principal.workspaceId);
      return { ok: true, tableId };
    });

    ctx.actions.register('add_field', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const tableId = String(payload.tableId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      const name = String(payload.name ?? '').trim();
      if (!name) throw new Error('字段名称不能为空');
      const type = String(payload.type ?? 'text') as BaseFieldType;
      const fieldId = `fld_${randomUUID().slice(0, 6)}`;
      const nextField: BaseFieldDef = {
        id: fieldId,
        name,
        type,
        width: Number(payload.width ?? 140),
        required: Boolean(payload.required),
        options: Array.isArray(payload.options)
          ? (payload.options as BaseSelectOption[])
          : type === 'select' || type === 'status' || type === 'multi_select'
            ? [
                { value: 'opt_1', label: '选项 A', color: 'blue' },
                { value: 'opt_2', label: '选项 B', color: 'emerald' },
                { value: 'opt_3', label: '选项 C', color: 'amber' },
              ]
            : undefined,
        formula: type === 'formula' ? String(payload.formula ?? '') : undefined,
        unit: payload.unit ? String(payload.unit) : undefined,
      };
      const nextFields = [...table.fields, nextField];
      await ctx.db.query(
        'UPDATE base_tables SET fields_json = $1, updated_at = NOW() WHERE id = $2 AND workspace_id = $3',
        [JSON.stringify(nextFields), tableId, principal.workspaceId]
      );
      ctx.events.publish('base.updated', { action: 'field_added', tableId, fieldId }, undefined, principal.workspaceId);
      return { field: nextField, table: await loadTable(principal.workspaceId, tableId) };
    });

    ctx.actions.register('update_field', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const tableId = String(payload.tableId ?? '').trim();
      const fieldId = String(payload.fieldId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      const idx = table.fields.findIndex((f) => f.id === fieldId);
      if (idx < 0) throw new Error('字段不存在');
      const prev = table.fields[idx]!;
      const nextName = payload.name !== undefined ? String(payload.name).trim() || prev.name : prev.name;
      const nextOptions = Array.isArray(payload.options)
        ? (payload.options as BaseSelectOption[])
            .map((o, i) => ({
              value: String(o?.value ?? `opt_${i + 1}`).trim() || `opt_${i + 1}`,
              label: String(o?.label ?? '').trim(),
              color: String(o?.color ?? 'blue').trim() || 'blue',
            }))
            .filter((o) => o.label.length > 0)
        : prev.options;
      const nextField: BaseFieldDef = {
        ...prev,
        name: nextName,
        required: payload.required !== undefined ? Boolean(payload.required) : prev.required,
        options: nextOptions,
        formula: payload.formula !== undefined ? String(payload.formula) : prev.formula,
        unit: payload.unit !== undefined ? (payload.unit ? String(payload.unit) : undefined) : prev.unit,
      };
      const nextFields = table.fields.map((f, i) => (i === idx ? nextField : f));
      await ctx.db.query(
        'UPDATE base_tables SET fields_json = $1, updated_at = NOW() WHERE id = $2 AND workspace_id = $3',
        [JSON.stringify(nextFields), tableId, principal.workspaceId]
      );
      ctx.events.publish('base.updated', { action: 'field_updated', tableId, fieldId }, undefined, principal.workspaceId);
      return { field: nextField, table: await loadTable(principal.workspaceId, tableId) };
    });

    ctx.actions.register('delete_field', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const tableId = String(payload.tableId ?? '').trim();
      const fieldId = String(payload.fieldId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      if (table.fields.length <= 1) throw new Error('至少保留一个字段');
      const nextFields = table.fields.filter((f) => f.id !== fieldId);
      if (nextFields.length === table.fields.length) throw new Error('字段不存在');
      await ctx.db.query(
        'UPDATE base_tables SET fields_json = $1, updated_at = NOW() WHERE id = $2 AND workspace_id = $3',
        [JSON.stringify(nextFields), tableId, principal.workspaceId]
      );
      ctx.events.publish('base.updated', { action: 'field_deleted', tableId, fieldId }, undefined, principal.workspaceId);
      return { ok: true, fieldId, table: await loadTable(principal.workspaceId, tableId) };
    });

    ctx.actions.register('create_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const tableId = String(payload.tableId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      const values = (payload.values && typeof payload.values === 'object' ? payload.values : {}) as Record<string, unknown>;
      const record = await insertRecordInternal({
        workspaceId: principal.workspaceId,
        table,
        values,
        actorId: principal.id,
        actorName: principal.displayName,
        principal,
        sourceUri: payload.sourceUri ? String(payload.sourceUri) : null,
      });
      return {
        record,
        uri: buildResourceUri({
          workspaceId: principal.workspaceId,
          pluginId: 'official.base',
          entityType: 'record',
          entityId: record.id,
        }),
      };
    });

    ctx.actions.register('submit_form', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const tableId = String(payload.tableId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      const values = (payload.values && typeof payload.values === 'object' ? payload.values : {}) as Record<string, unknown>;
      for (const f of table.fields) {
        if (f.required && (values[f.id] === undefined || String(values[f.id]).trim() === '')) {
          throw new Error(`请填写必填字段「${f.name}」`);
        }
      }
      const record = await insertRecordInternal({
        workspaceId: principal.workspaceId,
        table,
        values,
        actorId: principal.id,
        actorName: principal.displayName,
      });
      const notifyChannelId =
        (payload.notifyChannelId ? String(payload.notifyChannelId) : null) ??
        table.formConfig.notifyChannelId ??
        null;
      if (notifyChannelId) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          await messaging
            .sendInteractiveCard({
              channelId: notifyChannelId,
              senderId: principal.id,
              senderName: principal.displayName,
              card: buildRecordCard(table, record, principal.displayName),
            })
            .catch(() => {});
        }
      }
      return { record };
    });

    ctx.actions.register('update_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const recordId = String(payload.recordId ?? '').trim();
      const rows = await ctx.db.query<RecordDbRow>(
        'SELECT * FROM base_records WHERE id = $1 AND workspace_id = $2',
        [recordId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('记录不存在');
      const table = await loadTable(principal.workspaceId, rows[0].table_id);
      if (!table) throw new Error('多维表格不存在');
      const prev = safeJson<Record<string, unknown>>(rows[0].values_json, {});
      const patch = normalizeValues(
        table.fields,
        (payload.values && typeof payload.values === 'object' ? payload.values : {}) as Record<string, unknown>
      );
      const merged = { ...prev, ...patch };
      await ctx.db.query(
        'UPDATE base_records SET values_json = $1, updated_at = NOW() WHERE id = $2 AND workspace_id = $3',
        [JSON.stringify(merged), recordId, principal.workspaceId]
      );
      await ctx.db.query('UPDATE base_tables SET updated_at = NOW() WHERE id = $1', [table.id]);
      ctx.events.publish('base.updated', { action: 'record_updated', tableId: table.id, recordId }, undefined, principal.workspaceId);
      const updated = await ctx.db.query<RecordDbRow>('SELECT * FROM base_records WHERE id = $1', [recordId]);
      return { record: rowToRecord(updated[0]!, table.fields) };
    });

    ctx.actions.register('delete_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const recordId = String(payload.recordId ?? '').trim();
      await ctx.db.query('DELETE FROM base_records WHERE id = $1 AND workspace_id = $2', [
        recordId,
        principal.workspaceId,
      ]);
      ctx.events.publish('base.updated', { action: 'record_deleted', recordId }, undefined, principal.workspaceId);
      return { ok: true, recordId };
    });

    ctx.actions.register('get_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.read');
      const recordId = String(payload.recordId ?? '').trim();
      const rows = await ctx.db.query<RecordDbRow>(
        'SELECT * FROM base_records WHERE id = $1 AND workspace_id = $2',
        [recordId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('记录不存在');
      const table = await loadTable(principal.workspaceId, rows[0].table_id);
      if (!table) throw new Error('多维表格不存在');
      const record = rowToRecord(rows[0], table.fields);
      const selfUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.base',
        entityType: 'record',
        entityId: record.id,
      });
      const rawLinks = await ctx.links
        .listFor(selfUri, principal, { direction: 'both', includePreviews: true })
        .catch(() => []);
      const linkedEntities = rawLinks.map((lk) => ({
        ...lk,
        preview: lk.fromUri === selfUri ? lk.toPreview : lk.fromPreview,
      }));
      return { record, table, uri: selfUri, linkedEntities };
    });

    ctx.actions.register('convert_to_task', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const recordId = String(payload.recordId ?? '').trim();
      const rows = await ctx.db.query<RecordDbRow>(
        'SELECT * FROM base_records WHERE id = $1 AND workspace_id = $2',
        [recordId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('记录不存在');
      const table = await loadTable(principal.workspaceId, rows[0].table_id);
      if (!table) throw new Error('多维表格不存在');
      const rec = rowToRecord(rows[0], table.fields);
      const tasksCap = ctx.capabilities.get<TasksCapabilityV1>('cap:tasks/v1');
      if (!tasksCap) throw new Error('待办任务插件尚未启用');
      const title = extractRecordTitle(table.fields, rec.values);
      const recUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.base',
        entityType: 'record',
        entityId: rec.id,
      });
      const dueField = table.fields.find((f) => f.type === 'date' && /due|截止|解决|签约/i.test(`${f.id} ${f.name}`));
      const task = await tasksCap.createTask({
        workspaceId: principal.workspaceId,
        title: `[${table.name}] ${title}`,
        description: table.fields
          .map((f) => `- **${f.name}**: ${String(f.type === 'formula' ? rec.computed[f.id] ?? '' : rec.values[f.id] ?? '')}`)
          .join('\n'),
        dueDate: dueField && rec.values[dueField.id] ? String(rec.values[dueField.id]) : undefined,
        creatorId: principal.id,
        creatorName: principal.displayName,
        sourceUri: recUri,
      });
      await ctx.links
        .link({
          fromUri: recUri,
          toUri: task.uri,
          relation: 'related',
          label: task.title,
          principal,
        })
        .catch(() => {});
      return { task };
    });

    ctx.actions.register('convert_to_event', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const recordId = String(payload.recordId ?? '').trim();
      const rows = await ctx.db.query<RecordDbRow>(
        'SELECT * FROM base_records WHERE id = $1 AND workspace_id = $2',
        [recordId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('记录不存在');
      const table = await loadTable(principal.workspaceId, rows[0].table_id);
      if (!table) throw new Error('多维表格不存在');
      const rec = rowToRecord(rows[0], table.fields);
      const calendarCap = ctx.capabilities.get<CalendarCapabilityV1>('cap:calendar/v1');
      if (!calendarCap) throw new Error('团队日历插件尚未启用');
      const title = extractRecordTitle(table.fields, rec.values);
      const recUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.base',
        entityType: 'record',
        entityId: rec.id,
      });
      const start = payload.startAt ? new Date(String(payload.startAt)) : new Date(Date.now() + 3600_000);
      const end = payload.endAt ? new Date(String(payload.endAt)) : new Date(start.getTime() + 3600_000);
      const event = await calendarCap.createEvent({
        workspaceId: principal.workspaceId,
        title: `跟进评审：${title}`,
        description: `来源多维表格「${table.name}」`,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        organizerId: principal.id,
        sourceUri: recUri,
      });
      await ctx.links
        .link({
          fromUri: recUri,
          toUri: event.uri,
          relation: 'related',
          label: event.title,
          principal,
        })
        .catch(() => {});
      return { event };
    });

    ctx.actions.register('share_to_chat', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.read');
      const recordId = String(payload.recordId ?? '').trim();
      const channelId = String(payload.channelId ?? '').trim();
      if (!channelId) throw new Error('请选择目标群聊或私聊频道');
      const rows = await ctx.db.query<RecordDbRow>(
        'SELECT * FROM base_records WHERE id = $1 AND workspace_id = $2',
        [recordId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('记录不存在');
      const table = await loadTable(principal.workspaceId, rows[0].table_id);
      if (!table) throw new Error('多维表格不存在');
      const rec = rowToRecord(rows[0], table.fields);
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) throw new Error('消息插件尚未启用');
      const card = buildRecordCard(table, rec, principal.displayName);
      const sent = await messaging.sendInteractiveCard({
        channelId,
        senderId: principal.id,
        senderName: principal.displayName,
        card,
      });
      return { sent, cardId: card.cardId };
    });

    ctx.actions.register('ai_summarize_table', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.read');
      const tableId = String(payload.tableId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      const records = await loadTableRecords(principal.workspaceId, table, undefined, 80);
      const stats = buildTableSummaryStats(table.fields, records);

      const fallbackLines = [
        `### ${table.icon} 「${table.name}」数据洞察（共 ${stats.totalRecords} 条记录）`,
        ...stats.statusBreakdowns.map(
          (sb) =>
            `- **${sb.fieldName}分布**：${Object.entries(sb.counts)
              .map(([k, v]) => `${k}(${v})`)
              .join(' · ')}`
        ),
        ...stats.numericSummaries.map(
          (ns) => `- **${ns.fieldName}**：合计 ${ns.sum}，均值 ${ns.avg}（有效 ${ns.count} 条）`
        ),
      ];
      let summary = fallbackLines.join('\n');

      const ai = ctx.capabilities.get<AiGatewayCapabilityV1>('cap:ai-gateway/v1');
      if (ai) {
        try {
          const compactRows = records.slice(0, 25).map((r) => ({ ...r.values, ...r.computed }));
          const res = await ai.completeText({
            systemPrompt: '你是企业级多维表格数据分析顾问，请用简洁清晰的中文 Markdown 输出核心进度摘要、异常风险和 2-3 条可执行建议。',
            userPrompt: `多维表「${table.name}」（共 ${stats.totalRecords} 条）。\n统计指标：${JSON.stringify(stats)}\n样本记录：${JSON.stringify(compactRows)}`,
            maxTokens: 600,
          });
          if (res.text && res.text.trim()) summary = res.text.trim();
        } catch {
          // keep deterministic fallback
        }
      }
      return { summary, stats };
    });

    ctx.actions.register('export_csv', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.read');
      const tableId = String(payload.tableId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      const records = await loadTableRecords(principal.workspaceId, table, undefined, 500);
      const escapeCsv = (val: unknown) => {
        let s = String(val ?? '');
        // Guard against spreadsheet CSV formula injection (DDE / Excel formula eval):
        // explicitly covers ASCII '-', Unicode minus '−' (U+2212), '=', '+', '@', leading whitespace + trigger, and control chars (\t, \r, \n)
        if (/^[\t\r\n]/.test(s) || /^[ \t\r\n]*[=+\-\u2212@]/.test(s)) s = `'${s}`;
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const header = table.fields.map((f) => escapeCsv(f.name)).join(',');
      const lines = records.map((rec) =>
        table.fields
          .map((f) => escapeCsv(f.type === 'formula' ? rec.computed[f.id] : rec.values[f.id]))
          .join(',')
      );
      return {
        filename: `${table.name}.csv`,
        csv: `\uFEFF${[header, ...lines].join('\n')}`,
      };
    });

    ctx.actions.register('import_csv', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'base.write');
      const tableId = String(payload.tableId ?? '').trim();
      const rawCsv = String(payload.csv ?? '');
      if (!rawCsv.trim()) throw new Error('CSV 内容为空');
      if (rawCsv.length > 1_000_000) throw new Error('单次导入 CSV 不能超过 1MB');
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');

      // RFC-4180 compliant parser supporting quoted commas & newlines
      const text = rawCsv.replace(/^\uFEFF/, '');
      const rows: string[][] = [];
      let curRow: string[] = [];
      let curCell = '';
      let inQuotes = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (inQuotes) {
          if (ch === '"' && text[i + 1] === '"') {
            curCell += '"';
            i++;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            curCell += ch;
          }
        } else if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          curRow.push(curCell);
          curCell = '';
        } else if (ch === '\r' || ch === '\n') {
          if (ch === '\r' && text[i + 1] === '\n') i++;
          curRow.push(curCell);
          if (curRow.some((c) => c.trim().length > 0)) rows.push(curRow);
          curRow = [];
          curCell = '';
        } else {
          curCell += ch;
        }
      }
      if (curCell.length > 0 || curRow.length > 0) {
        curRow.push(curCell);
        if (curRow.some((c) => c.trim().length > 0)) rows.push(curRow);
      }
      if (rows.length < 2) throw new Error('CSV 至少需要包含表头行和 1 行数据');
      if (rows.length - 1 > 500) throw new Error('单次 CSV 导入最多支持 500 行记录');

      const headers = rows[0]!.map((h) => h.trim().toLowerCase());
      const writableFields = table.fields.filter((f) => f.type !== 'formula');
      const colToField = headers.map((h) =>
        writableFields.find((f) => f.name.trim().toLowerCase() === h || f.id.toLowerCase() === h) ?? null
      );
      if (!colToField.some(Boolean)) {
        throw new Error('未匹配到任何有效列，请确保 CSV 表头与表格字段名一致');
      }

      let importedCount = 0;
      for (let r = 1; r < rows.length; r++) {
        const cells = rows[r]!;
        const values: Record<string, unknown> = {};
        for (let c = 0; c < colToField.length; c++) {
          const field = colToField[c];
          if (!field) continue;
          const rawVal = (cells[c] ?? '').trim();
          if (!rawVal) continue;
          if ((field.type === 'select' || field.type === 'status') && field.options?.length) {
            const matchedOpt = field.options.find(
              (o) => o.value.toLowerCase() === rawVal.toLowerCase() || o.label.toLowerCase() === rawVal.toLowerCase()
            );
            values[field.id] = matchedOpt ? matchedOpt.value : rawVal;
          } else if (field.type === 'url') {
            if (/^https?:\/\//i.test(rawVal)) values[field.id] = rawVal;
          } else {
            values[field.id] = rawVal;
          }
        }
        await insertRecordInternal({
          workspaceId: principal.workspaceId,
          table,
          values,
          actorId: principal.id,
          actorName: principal.displayName,
          principal,
        });
        importedCount++;
      }
      ctx.events.publish('base.updated', { action: 'csv_imported', tableId, count: importedCount }, undefined, principal.workspaceId);
      return { importedCount, tableId };
    });

    // ─── AI Tools ───

    ctx.tools.register('list_base_tables', async (_args, { principal }) => {
      return { tables: await baseCapability.listTables(principal.workspaceId) };
    });

    ctx.tools.register('query_base_records', async (args, { principal }) => {
      const tableId = String(args.tableId ?? '').trim();
      const records = await baseCapability.queryRecords({
        workspaceId: principal.workspaceId,
        tableId,
        search: args.search ? String(args.search) : undefined,
        limit: args.limit ? Number(args.limit) : 25,
      });
      return { tableId, count: records.length, records };
    });

    ctx.tools.register('create_base_record', async (args, { principal }) => {
      const tableId = String(args.tableId ?? '').trim();
      const values = (args.values && typeof args.values === 'object' ? args.values : {}) as Record<string, unknown>;
      return baseCapability.createRecord({
        workspaceId: principal.workspaceId,
        tableId,
        values,
        actorId: principal.id,
        actorName: principal.displayName,
      });
    });

    ctx.tools.register('summarize_base_table', async (args, { principal }) => {
      const tableId = String(args.tableId ?? '').trim();
      const table = await loadTable(principal.workspaceId, tableId);
      if (!table) throw new Error('多维表格不存在');
      const records = await loadTableRecords(principal.workspaceId, table, undefined, 100);
      return { table: { id: table.id, name: table.name }, stats: buildTableSummaryStats(table.fields, records) };
    });
  },

  async exportData(ctx) {
    const [tables, records] = await Promise.all([
      ctx.db.query('SELECT * FROM base_tables'),
      ctx.db.query('SELECT * FROM base_records'),
    ]);
    return { tables, records };
  },
});

export default basePlugin;
