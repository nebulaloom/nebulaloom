export type AutomationTriggerType = 'manual' | 'schedule' | 'domain_event' | 'webhook';

export interface AutomationTriggerConfig {
  /** For `schedule`: 5-field UTC cron expression (e.g. "0 1 * * 1-5" = Beijing 09:00) */
  cronExpr?: string;
  /** Human-readable schedule summary (e.g. "每周五 20:00" / "Weekdays 09:00") */
  scheduleLabel?: string;
  /** For `schedule`: recurring interval in ms (alternative to cronExpr, min 1000ms) */
  intervalMs?: number;
  /** For `domain_event`: exact or wildcard pattern (e.g. "tasks.task.created", "oa.*", "rtc.*.ended") */
  eventPattern?: string;
  /** For `webhook`: whether to enforce HMAC-SHA256 signature verification */
  requireHmac?: boolean;
  /** Optional sample JSON payload used for manual test runs / dry-runs */
  samplePayload?: Record<string, unknown>;
}

export type ConditionOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'exists'
  | 'not_empty';

export type AutomationStepKind =
  | 'condition'
  | 'script'
  | 'ai_process'
  | 'plugin_action'
  | 'http_request'
  | 'approval_gate'
  | 'emit_event';

export interface AutomationStep {
  id: string;
  name: string;
  kind: AutomationStepKind;
  config: Record<string, unknown>;
}

export interface AutomationFlow {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  enabled: boolean;
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  steps: AutomationStep[];
  webhookTokenPreview?: string | null;
  requireHmac: boolean;
  createdById: string;
  createdByName: string;
  runCount: number;
  lastRunAt: string | null;
  lastStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationStepLog {
  stepId: string;
  stepName: string;
  kind: AutomationStepKind;
  status: 'ok' | 'skipped' | 'waiting_approval' | 'failed';
  durationMs: number;
  inputSummary?: unknown;
  output?: unknown;
  logs?: string[];
  error?: string;
}

export type AutomationRunStatus =
  | 'running'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'rejected';

export interface AutomationRunRecord {
  id: string;
  workspaceId: string;
  flowId: string;
  flowName: string;
  triggerSource:
    | 'manual'
    | 'dry_run'
    | 'schedule'
    | 'domain_event'
    | 'webhook'
    | 'ai_tool'
    | 'approval_resume';
  status: AutomationRunStatus;
  triggerPayload: Record<string, unknown>;
  stepLogs: AutomationStepLog[];
  finalOutput?: unknown;
  errorMessage?: string | null;
  durationMs: number;
  actorId: string;
  actorName: string;
  pendingStepIndex: number | null;
  pendingCardId: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface AutomationTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  steps: AutomationStep[];
}

export interface AutomationRecommendedTask {
  id: string;
  title: string;
  titleEn: string;
  subtitle: string;
  subtitleEn: string;
  category: 'schedule' | 'monitor' | 'collab' | 'webhook';
  scheduleLabel: string;
  scheduleLabelEn: string;
  suggestedPrompt: string;
  suggestedPromptEn: string;
  defaultSkills: string[];
  templateId?: string;
}

export interface AutomationComposerOptions {
  useSandbox?: boolean;
  useKnowledgeBase?: boolean;
  skills?: string[];
  channelId?: string;
  triggerOverride?: AutomationTriggerType;
  modelId?: string;
  timezoneOffsetMinutes?: number;
}

export interface ParsedScheduleInfo {
  detected: boolean;
  cronExpr: string;
  labelZh: string;
  labelEn: string;
}
