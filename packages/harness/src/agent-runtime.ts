import { randomUUID } from 'node:crypto';
import type { AiApprovalTicket, AiVerificationStatus, Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel, RegisteredAiTool } from '@nebulaloom/kernel';
import type { ChatMessage, ModelGateway } from './model-gateway.js';
import {
  AI_MAX_WRITE_TOOLS_PER_SESSION,
  AI_MAX_WRITE_TOOLS_PER_TURN,
  buildAiImpactPreview,
  classifyToolExecutionVerification,
  computeCanonicalArgsHash,
  createCorrelationId,
  ensureAiApprovalTicketTable,
  getPersistedSessionWriteCount,
  isEnterpriseWriteHitlRequired,
  reservePersistedSessionWriteQuota,
  reverifyAiExecutionIntersection,
  rowToApprovalTicket,
  type AiToolReadBackVerifier,
  type PersistedApprovalTicketRow,
} from './ai-lifecycle.js';

export interface SessionEntry {
  id: string;
  timestamp: string;
  role: 'user' | 'assistant' | 'tool' | 'approval';
  content: string;
  toolName?: string;
  toolResult?: unknown;
  approvalTicket?: AiApprovalTicket;
}

export interface AgentSession {
  id: string;
  workspaceId: string;
  actorId: string;
  modelId: string;
  createdAt: string;
  entries: SessionEntry[];
}

export interface AgentTurnResult {
  session: AgentSession;
  assistantMessage: string;
  reasoningMessage?: string;
  executedTools: Array<{ toolName: string; result: unknown }>;
  pendingApprovals: AiApprovalTicket[];
  deniedTools: Array<{ toolName: string; reason: string }>;
}

export type AgentStreamEvent =
  | { type: 'session'; sessionId: string; modelId: string; modelName: string }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_start'; toolName: string; args: Record<string, unknown> }
  | {
      type: 'tool_result';
      toolName: string;
      status: 'executed' | 'pending_approval' | 'denied';
      result?: unknown;
      ticket?: AiApprovalTicket;
      reason?: string;
    }
  | { type: 'done'; result: AgentTurnResult }
  | { type: 'error'; error: string };

const APPROVAL_TTL_MS = 10 * 60 * 1000;

/**
 * Append-only Agent Harness Runtime inspired by DeepSeek Harness (dsh).
 * - Auto-discovers tools exposed by enabled business plugins
 * - Enforces User ∩ Plugin permission checks on every tool invocation
 * - Hard-intercepts `critical` tools with single-use Human-in-the-Loop approval tickets
 */
export class AgentHarness {
  private readonly sessions = new Map<string, AgentSession>();
  private readonly tickets = new Map<string, AiApprovalTicket>();
  private readonly ticketLocks = new Set<string>();
  private readonly toolVerifiers = new Map<string, AiToolReadBackVerifier>();
  private readonly compensableTools = new Set<string>();
  private schemaInitPromise: Promise<void> | null = null;

  constructor(
    private readonly kernel: NebulaLoomKernel,
    private readonly modelGateway: ModelGateway
  ) {
    // Built-in independent read-back verifier for official.tasks.create_task:
    // Uses exact ID lookup (get_tasks_by_ids, never LIMIT 200) AND validates against APPROVED args (never return echo)!
    this.registerToolVerifier('official.tasks.create_task', async ({ kernel: k, principal, args, result }) => {
      const taskId = (result as { task?: { id?: string } } | null)?.task?.id;
      const expectedTitle = typeof args.title === 'string' ? args.title.trim() : '';
      const expectedAssignee = typeof args.assigneeId === 'string' && args.assigneeId.trim() ? args.assigneeId.trim() : null;
      const expectedDue = typeof args.dueDate === 'string' && args.dueDate.trim() ? args.dueDate.trim() : null;
      if (!taskId) {
        return { verified: false, detail: '任务创建未返回有效任务 ID，无法完成独立业务回查' };
      }
      const lookupRes = await k.invokeAction<{
        tasks?: Array<{ id: string; title?: string; assigneeId?: string | null; dueDate?: string | null }>;
      }>('official.tasks', 'get_tasks_by_ids', { taskIds: [taskId] }, principal);
      const found = (lookupRes.tasks ?? []).find((t) => t.id === taskId);
      if (!found) {
        return { verified: false, detail: `独立回查未在任务库中找到新创建任务 ${taskId}` };
      }
      if (expectedTitle && found.title !== expectedTitle) {
        return { verified: false, detail: `任务 ${taskId} 落库标题与批准参数不一致` };
      }
      if (expectedAssignee && found.assigneeId !== expectedAssignee) {
        return { verified: false, detail: `任务 ${taskId} 落库负责人与批准参数不一致` };
      }
      if (expectedDue && found.dueDate !== expectedDue) {
        return { verified: false, detail: `任务 ${taskId} 落库截止日期与批准参数不一致` };
      }
      return { verified: true, detail: `已通过精确 ID 独立回查核验任务 ${taskId} 与批准参数一致` };
    });
  }

  /** Registers an independent business read-back verifier for a tool so it can honestly reach `verified`. */
  registerToolVerifier(fullToolName: string, verifier: AiToolReadBackVerifier): void {
    this.toolVerifiers.set(fullToolName, verifier);
  }

  /** Explicitly declares a tool as having a real compensation handler for impact preview honesty. */
  registerCompensableTool(fullToolName: string): void {
    this.compensableTools.add(fullToolName);
  }

  private async verifyToolResult(
    fullToolName: string,
    args: Record<string, unknown>,
    result: unknown,
    principal: Principal
  ): Promise<{ status: AiVerificationStatus; detail: string }> {
    const base = classifyToolExecutionVerification(result);
    if (base.status === 'failed' || base.status === 'unknown' || base.status === 'accepted') {
      return base;
    }
    const verifier = this.toolVerifiers.get(fullToolName);
    if (!verifier) {
      return base; // Honestly 'executed' (no independent business read-back verifier registered)
    }
    try {
      const v = await verifier({ kernel: this.kernel, principal, args, result });
      return classifyToolExecutionVerification(result, {
        status: v.verified ? 'verified' : 'failed',
        detail: v.detail,
      });
    } catch (err) {
      return {
        status: 'unknown',
        detail: `独立业务回查异常（${err instanceof Error ? err.message : String(err)}），标记为 unknown`,
      };
    }
  }

  private async ensureSchema(): Promise<void> {
    if (!this.schemaInitPromise) {
      this.schemaInitPromise = ensureAiApprovalTicketTable(this.kernel).catch((err) => {
        this.schemaInitPromise = null;
        throw err;
      });
    }
    await this.schemaInitPromise;
  }

  getOrCreateSession(principal: Principal, sessionId?: string, modelId?: string): AgentSession {
    if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (existing && existing.actorId === principal.id) {
        if (modelId) existing.modelId = modelId;
        return existing;
      }
    }
    const id = sessionId ?? `ses_${randomUUID().slice(0, 12)}`;
    const session: AgentSession = {
      id,
      workspaceId: principal.workspaceId,
      actorId: principal.id,
      modelId: modelId ?? this.modelGateway.getModel(undefined, principal.workspaceId).id,
      createdAt: new Date().toISOString(),
      entries: [],
    };
    this.sessions.set(id, session);
    return session;
  }

  listSessions(principal: Principal): AgentSession[] {
    return [...this.sessions.values()].filter((s) => s.actorId === principal.id);
  }

  listPendingApprovals(principal: Principal): AiApprovalTicket[] {
    const now = Date.now();
    const result: AiApprovalTicket[] = [];
    for (const ticket of this.tickets.values()) {
      if (ticket.actorId !== principal.id) continue;
      if (ticket.workspaceId && ticket.workspaceId !== principal.workspaceId) continue;
      if (ticket.status === 'pending' && new Date(ticket.expiresAt).getTime() <= now) {
        ticket.status = 'expired';
      }
      if (ticket.status === 'pending') {
        result.push({ ...ticket });
      }
    }
    return result;
  }

  async listPendingApprovalsAsync(principal: Principal): Promise<AiApprovalTicket[]> {
    try {
      await this.ensureSchema();
      const rows = await this.kernel.db.backend.coreQuery<PersistedApprovalTicketRow>(
        `SELECT * FROM core_ai_approval_tickets
         WHERE actor_id = $1 AND workspace_id = $2 AND status = 'pending'
         ORDER BY created_at DESC`,
        [principal.id, principal.workspaceId]
      );
      const now = Date.now();
      const out: AiApprovalTicket[] = [];
      for (const r of rows) {
        const tk = rowToApprovalTicket(r);
        if (new Date(tk.expiresAt).getTime() <= now) {
          tk.status = 'expired';
          await this.kernel.db.backend
            .coreQuery(`UPDATE core_ai_approval_tickets SET status = 'expired' WHERE ticket_id = $1`, [
              tk.ticketId,
            ])
            .catch(() => {});
          continue;
        }
        this.tickets.set(tk.ticketId, tk);
        out.push(tk);
      }
      return out;
    } catch {
      return this.listPendingApprovals(principal);
    }
  }

  /** Returns only tools the current user is permitted to invoke (respecting workspace plugin switches) */
  discoverAllowedTools(principal: Principal): RegisteredAiTool[] {
    return this.kernel.listRegisteredTools(principal.workspaceId).filter((tool) => {
      if (!tool.declaration.requiredPermission) return true;
      const pluginRec = this.kernel.getPlugin(tool.pluginId);
      const pluginGranted = [
        ...(pluginRec?.grantedPermissions ?? []),
        ...(pluginRec?.manifest.permissions.declare.map((d) => d.key) ?? []),
      ];
      return this.kernel.policy.evaluate({
        principal,
        requiredPermission: tool.declaration.requiredPermission,
        pluginGrantedPermissions: pluginGranted,
        pluginId: tool.pluginId,
      }).allowed;
    });
  }

  async runTurn(input: {
    principal: Principal;
    message: string;
    sessionId?: string;
    modelId?: string;
    containsSensitiveData?: boolean;
  }): Promise<AgentTurnResult> {
    this.kernel.policy.assertAllowed({
      principal: input.principal,
      requiredPermission: 'core.ai.use',
    });

    const session = this.getOrCreateSession(input.principal, input.sessionId, input.modelId);
    session.entries.push({
      id: `ent_${randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      role: 'user',
      content: input.message,
    });

    const availableTools = this.discoverAllowedTools(input.principal);
    const llmTools = availableTools.map((t) => ({
      name: t.fullName,
      description: `[risk:${t.declaration.riskLevel}] ${t.declaration.description}`,
      parameters: t.declaration.inputSchema,
    }));

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          `You are NebulaLoom Workspace AI Agent acting strictly on behalf of user "${input.principal.displayName}" (${input.principal.username}). ` +
          `Never attempt to bypass permissions. Use discovered tools when helpful.`,
      },
      ...session.entries
        .filter((e) => e.role === 'user' || e.role === 'assistant')
        .map((e) => ({
          role: e.role as 'user' | 'assistant',
          content: e.content,
        })),
    ];

    const completion = await this.modelGateway.complete({
      modelId: session.modelId,
      workspaceId: input.principal.workspaceId,
      messages,
      tools: llmTools,
      containsSensitiveData: input.containsSensitiveData,
    });

    const executedTools: Array<{ toolName: string; result: unknown }> = [];
    const pendingApprovals: AiApprovalTicket[] = [];
    const deniedTools: Array<{ toolName: string; reason: string }> = [];

    let turnWrites = 0;
    for (const tc of completion.toolCalls) {
      const outcome = await this.invokeToolWithGuard(
        session,
        input.principal,
        tc.name,
        tc.arguments,
        { turnWriteCount: turnWrites }
      );
      if (outcome.status === 'executed') {
        const reg = this.kernel.getRegisteredTool(tc.name);
        if (reg && reg.declaration.riskLevel !== 'read') turnWrites += 1;
        executedTools.push({ toolName: tc.name, result: outcome.result });
      } else if (outcome.status === 'pending_approval') {
        turnWrites += 1;
        pendingApprovals.push(outcome.ticket);
      } else {
        deniedTools.push({ toolName: tc.name, reason: outcome.reason });
      }
    }

    let finalText = completion.content;
    if (executedTools.length > 0) {
      const summaryLines = executedTools.map(
        (t) => `✅ 已执行工具 \`${t.toolName}\`：\n\`\`\`json\n${JSON.stringify(t.result, null, 2)}\n\`\`\``
      );
      finalText = [finalText, ...summaryLines].filter(Boolean).join('\n\n');
    }
    if (pendingApprovals.length > 0) {
      const warnLines = pendingApprovals.map(
        (tk) =>
          `🛡️ **安全拦截（高危操作需人工确认）**：工具 \`${tk.pluginId}.${tk.toolName}\` 属于 \`critical\` 级别，已暂停执行并签发确认票据 \`${tk.ticketId}\`。请点击下方按钮确认后放行。`
      );
      finalText = [finalText, ...warnLines].filter(Boolean).join('\n\n');
    }
    if (deniedTools.length > 0) {
      const denyLines = deniedTools.map(
        (d) => `⛔ 工具 \`${d.toolName}\` 被安全策略拦截：${d.reason}`
      );
      finalText = [finalText, ...denyLines].filter(Boolean).join('\n\n');
    }

    session.entries.push({
      id: `ent_${randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      role: 'assistant',
      content: finalText,
    });

    return {
      session: { ...session, entries: [...session.entries] },
      assistantMessage: finalText,
      executedTools,
      pendingApprovals,
      deniedTools,
    };
  }

  /**
   * Streaming variant of `runTurn`: emits live model reasoning/text tokens,
   * tool execution progress, and Human-in-the-Loop approval events as they occur.
   */
  async runTurnStream(input: {
    principal: Principal;
    message: string;
    sessionId?: string;
    modelId?: string;
    containsSensitiveData?: boolean;
    signal?: AbortSignal;
    onEvent: (event: AgentStreamEvent) => void;
  }): Promise<AgentTurnResult> {
    this.kernel.policy.assertAllowed({
      principal: input.principal,
      requiredPermission: 'core.ai.use',
    });

    const session = this.getOrCreateSession(input.principal, input.sessionId, input.modelId);
    const modelCfg = this.modelGateway.getModel(session.modelId, input.principal.workspaceId);

    session.entries.push({
      id: `ent_${randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      role: 'user',
      content: input.message,
    });

    input.onEvent({
      type: 'session',
      sessionId: session.id,
      modelId: modelCfg.id,
      modelName: modelCfg.name,
    });

    const availableTools = this.discoverAllowedTools(input.principal);
    const llmTools = availableTools.map((t) => ({
      name: t.fullName,
      description: `[risk:${t.declaration.riskLevel}] ${t.declaration.description}`,
      parameters: t.declaration.inputSchema,
    }));

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          `You are NebulaLoom Workspace AI Agent acting strictly on behalf of user "${input.principal.displayName}" (${input.principal.username}). ` +
          `Never attempt to bypass permissions. Use discovered tools when helpful.`,
      },
      ...session.entries
        .filter((e) => e.role === 'user' || e.role === 'assistant')
        .map((e) => ({
          role: e.role as 'user' | 'assistant',
          content: e.content,
        })),
    ];

    const completion = await this.modelGateway.completeStream({
      modelId: session.modelId,
      workspaceId: input.principal.workspaceId,
      messages,
      tools: llmTools,
      containsSensitiveData: input.containsSensitiveData,
      signal: input.signal,
      onDelta: (ev) => {
        if (ev.type === 'reasoning') {
          input.onEvent({ type: 'reasoning_delta', delta: ev.delta });
        } else {
          input.onEvent({ type: 'text_delta', delta: ev.delta });
        }
      },
    });

    const executedTools: Array<{ toolName: string; result: unknown }> = [];
    const pendingApprovals: AiApprovalTicket[] = [];
    const deniedTools: Array<{ toolName: string; reason: string }> = [];

    let finalText = completion.content;
    const appendAndEmit = (block: string) => {
      if (!block) return;
      const prefix = finalText ? '\n\n' : '';
      finalText = `${finalText}${prefix}${block}`;
      input.onEvent({ type: 'text_delta', delta: `${prefix}${block}` });
    };

    let turnWrites = 0;
    for (const tc of completion.toolCalls) {
      if (input.signal?.aborted) break;
      input.onEvent({ type: 'tool_start', toolName: tc.name, args: tc.arguments });
      const outcome = await this.invokeToolWithGuard(
        session,
        input.principal,
        tc.name,
        tc.arguments,
        { turnWriteCount: turnWrites }
      );
      if (outcome.status === 'executed') {
        const reg = this.kernel.getRegisteredTool(tc.name);
        if (reg && reg.declaration.riskLevel !== 'read') turnWrites += 1;
        executedTools.push({ toolName: tc.name, result: outcome.result });
        input.onEvent({
          type: 'tool_result',
          toolName: tc.name,
          status: 'executed',
          result: outcome.result,
        });
        appendAndEmit(
          `✅ 已执行工具 \`${tc.name}\`：\n\`\`\`json\n${JSON.stringify(outcome.result, null, 2)}\n\`\`\``
        );
      } else if (outcome.status === 'pending_approval') {
        turnWrites += 1;
        pendingApprovals.push(outcome.ticket);
        input.onEvent({
          type: 'tool_result',
          toolName: tc.name,
          status: 'pending_approval',
          ticket: outcome.ticket,
        });
        appendAndEmit(
          `🛡️ **安全拦截（需人工确认）**：工具 \`${outcome.ticket.pluginId}.${outcome.ticket.toolName}\` 属于 \`${outcome.ticket.riskLevel}\` 级别，已暂停执行并签发确认票据 \`${outcome.ticket.ticketId}\`。请核对影响范围后确认放行。`
        );
      } else {
        deniedTools.push({ toolName: tc.name, reason: outcome.reason });
        input.onEvent({
          type: 'tool_result',
          toolName: tc.name,
          status: 'denied',
          reason: outcome.reason,
        });
        appendAndEmit(`⛔ 工具 \`${tc.name}\` 被安全策略拦截：${outcome.reason}`);
      }
    }

    session.entries.push({
      id: `ent_${randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      role: 'assistant',
      content: finalText,
    });

    const result: AgentTurnResult = {
      session: { ...session, entries: [...session.entries] },
      assistantMessage: finalText,
      reasoningMessage: completion.reasoningContent,
      executedTools,
      pendingApprovals,
      deniedTools,
    };
    input.onEvent({ type: 'done', result });
    return result;
  }

  /**
   * Direct guarded invocation of any registered AI tool.
   * Used both by Agent turns and by explicit API/test calls.
   */
  async invokeToolWithGuard(
    session: AgentSession,
    principal: Principal,
    fullToolName: string,
    args: Record<string, unknown>,
    opts?: {
      turnWriteCount?: number;
      projectId?: string;
      policyRevision?: number;
      correlationId?: string;
    }
  ): Promise<
    | { status: 'executed'; result: unknown; correlationId?: string; verificationStatus?: AiVerificationStatus }
    | { status: 'pending_approval'; ticket: AiApprovalTicket }
    | { status: 'denied'; reason: string }
  > {
    const correlationId = opts?.correlationId ?? createCorrelationId('ai');
    const tool = this.kernel.getRegisteredTool(fullToolName);
    if (!tool) {
      return { status: 'denied', reason: `Tool "${fullToolName}" is not registered` };
    }
    if (!this.kernel.isPluginEnabledForWorkspace(principal.workspaceId, tool.pluginId)) {
      return {
        status: 'denied',
        reason: `Plugin "${tool.pluginId}" is disabled in this workspace`,
      };
    }

    // 1. User ∩ Plugin permission enforcement
    if (tool.declaration.requiredPermission) {
      const pluginRec = this.kernel.getPlugin(tool.pluginId);
      const pluginGranted = [
        ...(pluginRec?.grantedPermissions ?? []),
        ...(pluginRec?.manifest.permissions.declare.map((d) => d.key) ?? []),
      ];
      const check = this.kernel.policy.evaluate({
        principal,
        requiredPermission: tool.declaration.requiredPermission,
        pluginGrantedPermissions: pluginGranted,
        pluginId: tool.pluginId,
      });
      if (!check.allowed) {
        await this.kernel.audit.record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: principal.type,
          pluginId: tool.pluginId,
          action: `ai.tool.${tool.declaration.name}`,
          decision: 'deny',
          reason: check.reason,
          metadata: { correlationId },
        });
        return { status: 'denied', reason: check.reason };
      }
    }

    // 1b. Anti-runaway write quota (DB-backed atomic session budget + per-turn limit)
    const isMutating = tool.declaration.riskLevel === 'write' || tool.declaration.riskLevel === 'critical';
    if (isMutating) {
      await this.ensureSchema();
      const turnWrites = opts?.turnWriteCount ?? 0;
      const sessionWrites = await getPersistedSessionWriteCount(this.kernel, session.id);
      if (turnWrites >= AI_MAX_WRITE_TOOLS_PER_TURN || sessionWrites >= AI_MAX_WRITE_TOOLS_PER_SESSION) {
        const reason = `AI 写操作已触发防自激配额限制（单轮上限 ${AI_MAX_WRITE_TOOLS_PER_TURN} 次 / 单会话上限 ${AI_MAX_WRITE_TOOLS_PER_SESSION} 次）`;
        await this.kernel.audit.record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: principal.type,
          pluginId: tool.pluginId,
          action: `ai.tool.quota_exceeded`,
          decision: 'deny',
          reason,
          metadata: { correlationId, turnWrites, sessionWrites, toolName: tool.fullName },
        });
        return { status: 'denied', reason };
      }
    }

    // 2. Layer 5 Critical Risk + Enterprise HITL Policy Interception (Human-in-the-Loop)
    const enterpriseHitlForWrites =
      tool.declaration.riskLevel === 'write'
        ? await isEnterpriseWriteHitlRequired(this.kernel, principal.workspaceId)
        : false;
    const requiresHitl = tool.declaration.riskLevel === 'critical' || enterpriseHitlForWrites;

    if (requiresHitl) {
      await this.ensureSchema();
      const now = Date.now();
      const argsHash = computeCanonicalArgsHash(tool.fullName, args);
      const impactPreview = buildAiImpactPreview({
        tool,
        args,
        principal,
        projectId: opts?.projectId,
        policyRevision: opts?.policyRevision,
        enterpriseHitlRequired: enterpriseHitlForWrites,
        compensableTools: this.compensableTools,
      });
      const ticket: AiApprovalTicket = {
        ticketId: `atk_${randomUUID().slice(0, 12)}`,
        sessionId: session.id,
        workspaceId: principal.workspaceId,
        actorId: principal.id,
        pluginId: tool.pluginId,
        toolName: tool.declaration.name,
        riskLevel: tool.declaration.riskLevel,
        args,
        argsHash,
        correlationId,
        projectId: opts?.projectId,
        policyRevision: opts?.policyRevision,
        impactPreview,
        summary: `${impactPreview.summary}（参数：${JSON.stringify(args)}）`,
        status: 'pending',
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
      };
      // Fail-closed: approval ticket MUST persist to DB before being surfaced or cached
      try {
        await this.kernel.db.backend.coreQuery(
          `INSERT INTO core_ai_approval_tickets
           (ticket_id, correlation_id, session_id, workspace_id, actor_id, plugin_id, tool_name, risk_level, args_json, args_hash, project_id, policy_revision, impact_preview_json, summary, status, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending', $15, $16)`,
          [
            ticket.ticketId,
            correlationId,
            session.id,
            principal.workspaceId,
            principal.id,
            tool.pluginId,
            tool.declaration.name,
            tool.declaration.riskLevel,
            JSON.stringify(args),
            argsHash,
            opts?.projectId ?? null,
            opts?.policyRevision ?? null,
            JSON.stringify(impactPreview),
            ticket.summary,
            ticket.createdAt,
            ticket.expiresAt,
          ]
        );
      } catch (persistErr) {
        const msg = persistErr instanceof Error ? persistErr.message : String(persistErr);
        await this.kernel.audit
          .record({
            workspaceId: principal.workspaceId,
            actorId: principal.id,
            actorType: principal.type,
            pluginId: tool.pluginId,
            action: 'ai.approval.persist_failed',
            decision: 'deny',
            reason: `Failed to persist approval ticket (fail-closed): ${msg}`,
            metadata: { correlationId, toolName: tool.fullName },
          })
          .catch(() => {});
        return {
          status: 'denied',
          reason: '审批票据持久化失败，按安全默认策略已阻断执行（未产生任何业务副作用）',
        };
      }
      this.tickets.set(ticket.ticketId, ticket);

      session.entries.push({
        id: `ent_${randomUUID().slice(0, 10)}`,
        timestamp: new Date().toISOString(),
        role: 'approval',
        content: ticket.summary,
        toolName: tool.fullName,
        approvalTicket: { ...ticket },
      });

      await this.kernel.audit.record({
        workspaceId: principal.workspaceId,
        actorId: principal.id,
        actorType: principal.type,
        pluginId: tool.pluginId,
        action: `ai.tool.${tool.declaration.name}`,
        resource: ticket.ticketId,
        decision: 'pending_approval',
        reason: enterpriseHitlForWrites
          ? 'Enterprise governance requires HITL approval for AI write action'
          : 'Critical AI tool requires explicit human confirmation',
        metadata: { correlationId, argsHash, projectId: opts?.projectId, policyRevision: opts?.policyRevision, args },
      });

      this.kernel.broadcastRealtime({
        topic: 'harness.approval.required',
        pluginId: 'harness',
        workspaceId: principal.workspaceId,
        targetUserIds: [principal.id],
        payload: ticket,
        timestamp: new Date().toISOString(),
      });

      return { status: 'pending_approval', ticket };
    }

    // 3. Reserve atomic session write quota BEFORE executing mutating tool
    if (isMutating) {
      const reserved = await reservePersistedSessionWriteQuota(
        this.kernel,
        session.id,
        principal.workspaceId,
        AI_MAX_WRITE_TOOLS_PER_SESSION
      );
      if (!reserved.allowed) {
        const reason = `AI 写操作已触发防自激配额限制（单会话上限 ${AI_MAX_WRITE_TOOLS_PER_SESSION} 次）`;
        await this.kernel.audit.record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: principal.type,
          pluginId: tool.pluginId,
          action: 'ai.tool.quota_exceeded',
          decision: 'deny',
          reason,
          metadata: { correlationId, sessionWrites: reserved.writeCount, toolName: tool.fullName },
        });
        return { status: 'denied', reason };
      }
    }

    // 4. Execute read / permitted write tool directly with honest verification + correlationId audit
    const result = await tool.handler(args, { principal });
    const verification = await this.verifyToolResult(tool.fullName, args, result, principal);

    session.entries.push({
      id: `ent_${randomUUID().slice(0, 10)}`,
      timestamp: new Date().toISOString(),
      role: 'tool',
      content: JSON.stringify(result),
      toolName: tool.fullName,
      toolResult: result,
    });

    await this.kernel.audit.record({
      workspaceId: principal.workspaceId,
      actorId: principal.id,
      actorType: principal.type,
      pluginId: tool.pluginId,
      action: `ai.tool.${tool.declaration.name}`,
      decision: verification.status === 'failed' ? 'deny' : 'allow',
      metadata: {
        correlationId,
        riskLevel: tool.declaration.riskLevel,
        verificationStatus: verification.status,
        verificationDetail: verification.detail,
      },
    });

    return { status: 'executed', result, correlationId, verificationStatus: verification.status };
  }

  /**
   * Resolves a pending HITL approval ticket.
   * v2.8.0 Security Hardening:
   * - Serialized lock + atomic DB `WHERE status = 'pending'` transition prevents concurrent replay
   * - Verifies actor ownership, argsHash tamper integrity (prevents "approve A, execute B")
   * - Re-verifies full dynamic permission intersection (live user status ∩ current roles/permissions ∩ plugin ∩ project/policyRevision)
   * - Persists 3-state verification outcome (`verified` | `failed` | `unknown`) + correlationId audit chain
   */
  async resolveApprovalTicket(
    ticketId: string,
    decision: 'approve' | 'reject',
    confirmingPrincipal: Principal,
    opts?: { expectedArgsHash?: string }
  ): Promise<{ ticket: AiApprovalTicket; result?: unknown }> {
    if (this.ticketLocks.has(ticketId)) {
      throw new Error(`Approval ticket "${ticketId}" is already being processed`);
    }
    this.ticketLocks.add(ticketId);
    try {
      await this.ensureSchema();
      // Always hydrate authoritative state from DB first (ensures multi-instance consistency)
      const dbRows = await this.kernel.db.backend.coreQuery<PersistedApprovalTicketRow>(
        `SELECT * FROM core_ai_approval_tickets WHERE ticket_id = $1 LIMIT 1`,
        [ticketId]
      );
      let ticket: AiApprovalTicket | undefined = dbRows[0]
        ? rowToApprovalTicket(dbRows[0])
        : this.tickets.get(ticketId);
      if (ticket) {
        this.tickets.set(ticketId, ticket);
      }
      if (!ticket) {
        throw new Error(`Approval ticket "${ticketId}" not found`);
      }

      const correlationId = ticket.correlationId ?? createCorrelationId('ai');

      if (ticket.actorId !== confirmingPrincipal.id) {
        await this.kernel.audit.record({
          workspaceId: confirmingPrincipal.workspaceId,
          actorId: confirmingPrincipal.id,
          actorType: confirmingPrincipal.type,
          pluginId: ticket.pluginId,
          action: 'ai.approval.resolve',
          resource: ticketId,
          decision: 'deny',
          reason: 'Actor mismatch: cannot approve another user’s critical AI ticket',
          metadata: { correlationId },
        });
        const err = new Error('Only the originating user can confirm this critical AI action');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (ticket.status !== 'pending') {
        throw new Error(`Approval ticket "${ticketId}" is already ${ticket.status}`);
      }
      if (new Date(ticket.expiresAt).getTime() <= Date.now()) {
        ticket.status = 'expired';
        await this.kernel.db.backend
          .coreQuery(`UPDATE core_ai_approval_tickets SET status = 'expired', resolved_at = NOW() WHERE ticket_id = $1`, [
            ticketId,
          ])
          .catch(() => {});
        throw new Error(`Approval ticket "${ticketId}" has expired`);
      }

      if (decision === 'reject') {
        ticket.status = 'rejected';
        await this.kernel.db.backend
          .coreQuery(
            `UPDATE core_ai_approval_tickets SET status = 'rejected', resolved_at = NOW() WHERE ticket_id = $1 AND status = 'pending'`,
            [ticketId]
          )
          .catch(() => {});
        await this.kernel.audit.record({
          workspaceId: confirmingPrincipal.workspaceId,
          actorId: confirmingPrincipal.id,
          actorType: confirmingPrincipal.type,
          pluginId: ticket.pluginId,
          action: `ai.tool.${ticket.toolName}`,
          resource: ticketId,
          decision: 'deny',
          reason: 'Rejected by human user',
          metadata: { correlationId },
        });
        return { ticket: { ...ticket } };
      }

      const fullName = `${ticket.pluginId}.${ticket.toolName}`;

      // 1. Tamper-proof argsHash verification (prevents "approve A, execute B")
      const recomputedHash = computeCanonicalArgsHash(fullName, ticket.args);
      if (
        (ticket.argsHash && ticket.argsHash !== recomputedHash) ||
        (opts?.expectedArgsHash && opts.expectedArgsHash !== recomputedHash)
      ) {
        ticket.status = 'invalidated';
        await this.kernel.db.backend
          .coreQuery(
            `UPDATE core_ai_approval_tickets SET status = 'invalidated', resolved_at = NOW() WHERE ticket_id = $1`,
            [ticketId]
          )
          .catch(() => {});
        await this.kernel.audit.record({
          workspaceId: confirmingPrincipal.workspaceId,
          actorId: confirmingPrincipal.id,
          actorType: confirmingPrincipal.type,
          pluginId: ticket.pluginId,
          action: 'ai.approval.args_hash_mismatch',
          resource: ticketId,
          decision: 'deny',
          reason: 'Approval argsHash mismatch — blocked to prevent parameter tampering',
          metadata: { correlationId, expectedArgsHash: opts?.expectedArgsHash, storedArgsHash: ticket.argsHash },
        });
        const err = new Error('审批参数指纹（argsHash）校验失败，疑似参数被篡改，已拦截执行');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const tool = this.kernel.getRegisteredTool(fullName);
      if (!tool) {
        throw new Error(`Tool "${fullName}" is no longer registered`);
      }

      // 2. Dynamic permission intersection re-verification BEFORE consuming & executing
      const reverified = await reverifyAiExecutionIntersection({
        kernel: this.kernel,
        principal: confirmingPrincipal,
        tool,
        ticket,
      });
      if (!reverified.allowed) {
        ticket.status = 'invalidated';
        await this.kernel.db.backend
          .coreQuery(
            `UPDATE core_ai_approval_tickets SET status = 'invalidated', resolved_at = NOW() WHERE ticket_id = $1`,
            [ticketId]
          )
          .catch(() => {});
        await this.kernel.audit.record({
          workspaceId: confirmingPrincipal.workspaceId,
          actorId: confirmingPrincipal.id,
          actorType: confirmingPrincipal.type,
          pluginId: ticket.pluginId,
          action: 'ai.approval.reverify_denied',
          resource: ticketId,
          decision: 'deny',
          reason: reverified.reason,
          metadata: { correlationId, projectId: ticket.projectId, policyRevision: ticket.policyRevision },
        });
        const err = new Error(reverified.reason || '执行前权限重验失败，原审批票据已自动作废');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      // 2b. Pre-check session write quota BEFORE claiming (read-only check; never leaks quota on concurrent losers)
      const currentWrites = await getPersistedSessionWriteCount(this.kernel, ticket.sessionId);
      if (currentWrites >= AI_MAX_WRITE_TOOLS_PER_SESSION) {
        const reason = `AI 写操作已触发防自激配额限制（单会话上限 ${AI_MAX_WRITE_TOOLS_PER_SESSION} 次）`;
        await this.kernel.audit.record({
          workspaceId: confirmingPrincipal.workspaceId,
          actorId: confirmingPrincipal.id,
          actorType: confirmingPrincipal.type,
          pluginId: ticket.pluginId,
          action: 'ai.tool.quota_exceeded',
          resource: ticketId,
          decision: 'deny',
          reason,
          metadata: { correlationId, sessionWrites: currentWrites },
        });
        const err = new Error(reason);
        err.name = 'PermissionDeniedError';
        throw err;
      }

      // 3. Atomic single-use transition in DB FIRST (so losing concurrent callers never consume write quota!)
      const claimed = await this.kernel.db.backend.coreQuery<{ ticket_id: string }>(
        `UPDATE core_ai_approval_tickets
         SET status = 'consumed', resolved_at = NOW()
         WHERE ticket_id = $1 AND status = 'pending'
         RETURNING ticket_id`,
        [ticketId]
      );
      if (claimed.length === 0) {
        ticket.status = 'consumed';
        throw new Error(`Approval ticket "${ticketId}" is already consumed`);
      }

      // 3b. Now atomically reserve 1 write-quota slot for the sole winner; if quota just filled concurrently, invalidate & abort!
      const reserved = await reservePersistedSessionWriteQuota(
        this.kernel,
        ticket.sessionId,
        confirmingPrincipal.workspaceId,
        AI_MAX_WRITE_TOOLS_PER_SESSION
      );
      if (!reserved.allowed) {
        ticket.status = 'invalidated';
        await this.kernel.db.backend
          .coreQuery(
            `UPDATE core_ai_approval_tickets SET status = 'invalidated', verification_status = 'failed', verification_detail = $1 WHERE ticket_id = $2`,
            [`会话写配额已满（${AI_MAX_WRITE_TOOLS_PER_SESSION} 次），未执行业务操作`, ticketId]
          )
          .catch(() => {});
        const reason = `AI 写操作已触发防自激配额限制（单会话上限 ${AI_MAX_WRITE_TOOLS_PER_SESSION} 次）`;
        const err = new Error(reason);
        err.name = 'PermissionDeniedError';
        throw err;
      }
      ticket.status = 'consumed';

      let result: unknown;
      let verification: { status: AiVerificationStatus; detail: string };
      try {
        result = await tool.handler(ticket.args, { principal: confirmingPrincipal });
        verification = await this.verifyToolResult(fullName, ticket.args, result, confirmingPrincipal);
      } catch (execErr) {
        const msg = execErr instanceof Error ? execErr.message : String(execErr);
        verification = { status: 'failed', detail: msg };
        ticket.verificationStatus = 'failed';
        ticket.verificationDetail = msg;
        await this.kernel.db.backend
          .coreQuery(
            `UPDATE core_ai_approval_tickets SET verification_status = 'failed', verification_detail = $1 WHERE ticket_id = $2`,
            [msg.slice(0, 500), ticketId]
          )
          .catch(() => {});
        await this.kernel.audit.record({
          workspaceId: confirmingPrincipal.workspaceId,
          actorId: confirmingPrincipal.id,
          actorType: confirmingPrincipal.type,
          pluginId: ticket.pluginId,
          action: `ai.tool.${ticket.toolName}`,
          resource: ticketId,
          decision: 'deny',
          reason: `Execution failed after approval: ${msg}`,
          metadata: { correlationId, verificationStatus: 'failed' },
        });
        throw execErr;
      }

      ticket.verificationStatus = verification.status;
      ticket.verificationDetail = verification.detail;
      await this.kernel.db.backend
        .coreQuery(
          `UPDATE core_ai_approval_tickets SET verification_status = $1, verification_detail = $2 WHERE ticket_id = $3`,
          [verification.status, verification.detail.slice(0, 500), ticketId]
        )
        .catch(() => {});

      const session = this.sessions.get(ticket.sessionId);
      if (session) {
        session.entries.push({
          id: `ent_${randomUUID().slice(0, 10)}`,
          timestamp: new Date().toISOString(),
          role: 'tool',
          content: `人工确认放行后执行完成（${verification.status}）：${JSON.stringify(result)}`,
          toolName: fullName,
          toolResult: result,
        });
      }

      await this.kernel.audit.record({
        workspaceId: confirmingPrincipal.workspaceId,
        actorId: confirmingPrincipal.id,
        actorType: confirmingPrincipal.type,
        pluginId: ticket.pluginId,
        action: `ai.tool.${ticket.toolName}`,
        resource: ticketId,
        decision: 'allow',
        reason: 'Explicitly confirmed by human user via hardened HITL ticket',
        metadata: {
          correlationId,
          argsHash: recomputedHash,
          verificationStatus: verification.status,
          verificationDetail: verification.detail,
          args: ticket.args,
        },
      });

      return { ticket: { ...ticket }, result };
    } finally {
      this.ticketLocks.delete(ticketId);
    }
  }
}
