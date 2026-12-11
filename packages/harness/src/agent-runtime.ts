import { randomUUID } from 'node:crypto';
import type { AiApprovalTicket, Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel, RegisteredAiTool } from '@nebulaloom/kernel';
import type { ChatMessage, ModelGateway } from './model-gateway.js';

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

  constructor(
    private readonly kernel: NebulaLoomKernel,
    private readonly modelGateway: ModelGateway
  ) {}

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
      if (ticket.status === 'pending' && new Date(ticket.expiresAt).getTime() <= now) {
        ticket.status = 'expired';
      }
      if (ticket.status === 'pending') {
        result.push({ ...ticket });
      }
    }
    return result;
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

    for (const tc of completion.toolCalls) {
      const outcome = await this.invokeToolWithGuard(
        session,
        input.principal,
        tc.name,
        tc.arguments
      );
      if (outcome.status === 'executed') {
        executedTools.push({ toolName: tc.name, result: outcome.result });
      } else if (outcome.status === 'pending_approval') {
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

    for (const tc of completion.toolCalls) {
      if (input.signal?.aborted) break;
      input.onEvent({ type: 'tool_start', toolName: tc.name, args: tc.arguments });
      const outcome = await this.invokeToolWithGuard(
        session,
        input.principal,
        tc.name,
        tc.arguments
      );
      if (outcome.status === 'executed') {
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
        pendingApprovals.push(outcome.ticket);
        input.onEvent({
          type: 'tool_result',
          toolName: tc.name,
          status: 'pending_approval',
          ticket: outcome.ticket,
        });
        appendAndEmit(
          `🛡️ **安全拦截（高危操作需人工确认）**：工具 \`${outcome.ticket.pluginId}.${outcome.ticket.toolName}\` 属于 \`critical\` 级别，已暂停执行并签发确认票据 \`${outcome.ticket.ticketId}\`。请点击下方按钮确认后放行。`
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
    args: Record<string, unknown>
  ): Promise<
    | { status: 'executed'; result: unknown }
    | { status: 'pending_approval'; ticket: AiApprovalTicket }
    | { status: 'denied'; reason: string }
  > {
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
        });
        return { status: 'denied', reason: check.reason };
      }
    }

    // 2. Layer 5 Critical Risk Hard Interception (Human-in-the-Loop)
    if (tool.declaration.riskLevel === 'critical') {
      const now = Date.now();
      const ticket: AiApprovalTicket = {
        ticketId: `atk_${randomUUID().slice(0, 12)}`,
        sessionId: session.id,
        actorId: principal.id,
        pluginId: tool.pluginId,
        toolName: tool.declaration.name,
        riskLevel: tool.declaration.riskLevel,
        args,
        summary: `执行高危工具 ${tool.fullName}（参数：${JSON.stringify(args)}）`,
        status: 'pending',
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
      };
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
        reason: 'Critical AI tool requires explicit human confirmation',
        metadata: { args },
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

    // 3. Execute read / write tool directly
    const result = await tool.handler(args, { principal });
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
      decision: 'allow',
      metadata: { riskLevel: tool.declaration.riskLevel },
    });

    return { status: 'executed', result };
  }

  /**
   * Resolves a pending critical-tool approval ticket.
   * Strictly verifies that the confirming user IS the original actor and that the ticket is unused & unexpired.
   */
  async resolveApprovalTicket(
    ticketId: string,
    decision: 'approve' | 'reject',
    confirmingPrincipal: Principal
  ): Promise<{ ticket: AiApprovalTicket; result?: unknown }> {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) {
      throw new Error(`Approval ticket "${ticketId}" not found`);
    }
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
      throw new Error(`Approval ticket "${ticketId}" has expired`);
    }

    if (decision === 'reject') {
      ticket.status = 'rejected';
      await this.kernel.audit.record({
        workspaceId: confirmingPrincipal.workspaceId,
        actorId: confirmingPrincipal.id,
        actorType: confirmingPrincipal.type,
        pluginId: ticket.pluginId,
        action: `ai.tool.${ticket.toolName}`,
        resource: ticketId,
        decision: 'deny',
        reason: 'Rejected by human user',
      });
      return { ticket: { ...ticket } };
    }

    // Consume ticket atomically before executing to prevent replay
    ticket.status = 'consumed';
    const fullName = `${ticket.pluginId}.${ticket.toolName}`;
    const tool = this.kernel.getRegisteredTool(fullName);
    if (!tool) {
      throw new Error(`Tool "${fullName}" is no longer registered`);
    }
    if (!this.kernel.isPluginEnabledForWorkspace(confirmingPrincipal.workspaceId, tool.pluginId)) {
      throw new Error(`Plugin "${tool.pluginId}" is disabled in this workspace`);
    }

    const result = await tool.handler(ticket.args, { principal: confirmingPrincipal });
    const session = this.sessions.get(ticket.sessionId);
    if (session) {
      session.entries.push({
        id: `ent_${randomUUID().slice(0, 10)}`,
        timestamp: new Date().toISOString(),
        role: 'tool',
        content: `人工确认放行后执行成功：${JSON.stringify(result)}`,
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
      reason: 'Explicitly confirmed by human user via Human-in-the-Loop ticket',
      metadata: { args: ticket.args },
    });

    return { ticket: { ...ticket }, result };
  }
}
