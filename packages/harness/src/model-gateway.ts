import type { ModelConfig, Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  name?: string;
}

export interface ToolSpecForLlm {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type ModelStreamDelta =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string };

export interface ModelCompletionResult {
  content: string;
  reasoningContent?: string;
  toolCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  modelUsed: string;
  provider: ModelConfig['provider'];
}

export const GLOBAL_MODEL_SCOPE = '__global__';

const DEFAULT_DEMO_MODEL: ModelConfig = {
  id: 'builtin-demo',
  name: 'NebulaLoom 内置演示 Harness（零密钥可用）',
  provider: 'mock-demo',
  model: 'nebulaloom-local-harness-v1',
  maxTokens: 2048,
  isDefault: true,
  allowSensitiveData: true,
  workspaceId: GLOBAL_MODEL_SCOPE,
  scope: 'global',
};

/**
 * Model-Agnostic LLM Gateway with Workspace-Scoped BYOK Isolation.
 * Supports DeepSeek, OpenAI-compatible APIs, Anthropic, local Ollama, and
 * a zero-key built-in demo engine for offline evaluation.
 * Global fallback models live under `__global__`; workspace admins can configure
 * isolated per-workspace models whose API keys are encrypted under `ws:<workspaceId>:model:<id>`.
 */
export class ModelGateway {
  private readonly models = new Map<string, ModelConfig>();

  constructor(private readonly kernel: NebulaLoomKernel) {}

  async init(): Promise<void> {
    const rows = await this.kernel.db.coreQuery<{
      id: string;
      workspace_id?: string | null;
      config_json: string;
    }>('SELECT id, workspace_id, config_json FROM core_model_configs');
    for (const row of rows) {
      const cfg = JSON.parse(row.config_json) as ModelConfig;
      const wsId = (row.workspace_id || cfg.workspaceId || GLOBAL_MODEL_SCOPE).trim() || GLOBAL_MODEL_SCOPE;
      cfg.workspaceId = wsId;
      cfg.scope = wsId === GLOBAL_MODEL_SCOPE ? 'global' : 'workspace';
      this.models.set(cfg.id, cfg);
    }
    if (!this.models.has(DEFAULT_DEMO_MODEL.id)) {
      this.models.set(DEFAULT_DEMO_MODEL.id, { ...DEFAULT_DEMO_MODEL });
      await this.persistModel(DEFAULT_DEMO_MODEL);
    }
  }

  private async persistModel(config: ModelConfig): Promise<void> {
    const wsId = config.workspaceId || GLOBAL_MODEL_SCOPE;
    const normalized: ModelConfig = {
      ...config,
      workspaceId: wsId,
      scope: wsId === GLOBAL_MODEL_SCOPE ? 'global' : 'workspace',
    };
    await this.kernel.db.coreQuery(
      `INSERT INTO core_model_configs (id, workspace_id, config_json, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (id) DO UPDATE SET
         workspace_id = EXCLUDED.workspace_id,
         config_json = EXCLUDED.config_json,
         updated_at = NOW()`,
      [normalized.id, wsId, JSON.stringify(normalized)]
    );
  }

  listModels(workspaceId?: string): Array<ModelConfig & { hasApiKey: boolean }> {
    const all = [...this.models.values()].filter((m) => {
      const ownerWs = m.workspaceId || GLOBAL_MODEL_SCOPE;
      if (ownerWs === GLOBAL_MODEL_SCOPE) return true;
      return Boolean(workspaceId && ownerWs === workspaceId);
    });
    // Sort workspace-owned models first, then global models
    all.sort((a, b) => {
      const aWs = a.workspaceId && a.workspaceId !== GLOBAL_MODEL_SCOPE ? 0 : 1;
      const bWs = b.workspaceId && b.workspaceId !== GLOBAL_MODEL_SCOPE ? 0 : 1;
      if (aWs !== bWs) return aWs - bWs;
      return (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0);
    });
    return all.map((m) => ({
      ...m,
      workspaceId: m.workspaceId || GLOBAL_MODEL_SCOPE,
      scope: (m.workspaceId || GLOBAL_MODEL_SCOPE) === GLOBAL_MODEL_SCOPE ? 'global' : 'workspace',
      hasApiKey: Boolean(m.apiKeySecretRef),
    }));
  }

  getModel(modelId?: string, workspaceId?: string): ModelConfig {
    if (modelId) {
      const found = this.models.get(modelId);
      if (found) {
        const ownerWs = found.workspaceId || GLOBAL_MODEL_SCOPE;
        if (ownerWs !== GLOBAL_MODEL_SCOPE && workspaceId && ownerWs !== workspaceId) {
          const err = new Error('禁止跨组织访问其他团队的专属 AI 模型配置');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        return found;
      }
    }
    if (workspaceId) {
      for (const m of this.models.values()) {
        if (m.workspaceId === workspaceId && m.isDefault) return m;
      }
    }
    for (const m of this.models.values()) {
      if ((m.workspaceId || GLOBAL_MODEL_SCOPE) === GLOBAL_MODEL_SCOPE && m.isDefault) return m;
    }
    return DEFAULT_DEMO_MODEL;
  }

  async upsertModel(
    input: Omit<ModelConfig, 'apiKeySecretRef'> & { apiKey?: string; scope?: 'global' | 'workspace' },
    actor: Principal
  ): Promise<ModelConfig> {
    const isServerAdmin = Boolean(
      actor.isServerAdmin || actor.isLocalSingleUser || actor.type === 'system'
    );
    const isWsAdmin = this.kernel.isWorkspaceAdmin(actor);
    if (!isServerAdmin && (await this.kernel.getIdentityProvider().getPublicDemoConfig?.())?.deploymentMode === 'sandbox') {
      const err = new Error('体验环境仅允许站点管理员配置 AI 模型');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    if (!isServerAdmin && !isWsAdmin) {
      const err = new Error('需要组织管理员或服务器管理员权限才能配置 AI 模型');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    if (isServerAdmin) {
      this.kernel.policy.assertAllowed({
        principal: actor,
        requiredPermission: 'core.models.manage',
      });
    }

    const targetWsId =
      isServerAdmin && input.scope !== 'workspace'
        ? GLOBAL_MODEL_SCOPE
        : actor.workspaceId || 'ws_default';
    const rawId = input.id.trim();
    if (!rawId) {
      throw new Error('模型 ID 不能为空');
    }

    // Namespace workspace-owned BYOK model IDs cleanly so multiple workspaces never collide
    const wsPrefix = `${targetWsId}:`;
    const canonicalId =
      targetWsId === GLOBAL_MODEL_SCOPE
        ? rawId
        : rawId.startsWith(wsPrefix)
          ? rawId
          : `${wsPrefix}${rawId}`;

    const existingByRaw = this.models.get(rawId);
    if (
      existingByRaw &&
      targetWsId !== GLOBAL_MODEL_SCOPE &&
      (existingByRaw.workspaceId || GLOBAL_MODEL_SCOPE) !== targetWsId &&
      rawId === canonicalId
    ) {
      const err = new Error('禁止修改全服共享模型或其他组织的模型配置');
      err.name = 'PermissionDeniedError';
      throw err;
    }

    const existing = this.models.get(canonicalId);
    if (
      existing &&
      (existing.workspaceId || GLOBAL_MODEL_SCOPE) !== targetWsId &&
      !isServerAdmin
    ) {
      const err = new Error('禁止覆盖其他组织的模型配置');
      err.name = 'PermissionDeniedError';
      throw err;
    }

    let apiKeySecretRef = existing?.apiKeySecretRef;
    if (input.apiKey && input.apiKey.trim().length > 0) {
      apiKeySecretRef =
        targetWsId === GLOBAL_MODEL_SCOPE
          ? `model_key_${canonicalId}`
          : `ws:${targetWsId}:model:${canonicalId}`;
      await this.kernel.vault.setSecret('core:models', apiKeySecretRef, input.apiKey.trim());
    }

    if (input.isDefault) {
      for (const m of this.models.values()) {
        const ownerWs = m.workspaceId || GLOBAL_MODEL_SCOPE;
        if (ownerWs === targetWsId && m.isDefault && m.id !== canonicalId) {
          m.isDefault = false;
          await this.persistModel(m);
        }
      }
    }

    const saved: ModelConfig = {
      id: canonicalId,
      name: input.name.trim(),
      provider: input.provider,
      baseUrl: input.baseUrl?.trim() || undefined,
      model: input.model.trim(),
      apiKeySecretRef,
      maxTokens: input.maxTokens ?? 4096,
      isDefault: input.isDefault ?? false,
      allowSensitiveData:
        input.allowSensitiveData ??
        (input.provider === 'ollama' || input.provider === 'mock-demo'),
      workspaceId: targetWsId,
      scope: targetWsId === GLOBAL_MODEL_SCOPE ? 'global' : 'workspace',
    };

    this.models.set(saved.id, saved);
    await this.persistModel(saved);

    await this.kernel.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      action: 'harness.model.upsert',
      resource: saved.id,
      decision: 'allow',
      metadata: {
        provider: saved.provider,
        model: saved.model,
        scope: saved.scope,
        targetWorkspaceId: targetWsId,
        isDefault: saved.isDefault,
        allowSensitiveData: saved.allowSensitiveData,
      },
    });

    return saved;
  }

  async deleteModel(modelId: string, actor: Principal): Promise<void> {
    if (modelId === DEFAULT_DEMO_MODEL.id) {
      throw new Error('内置演示模型不可删除');
    }
    const existing = this.models.get(modelId);
    if (!existing) return;

    const ownerWs = existing.workspaceId || GLOBAL_MODEL_SCOPE;
    const isServerAdmin = Boolean(
      actor.isServerAdmin || actor.isLocalSingleUser || actor.type === 'system'
    );
    if (ownerWs === GLOBAL_MODEL_SCOPE) {
      if (!isServerAdmin) {
        const err = new Error('仅服务器超管可删除全服共享模型');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      this.kernel.policy.assertAllowed({
        principal: actor,
        requiredPermission: 'core.models.manage',
      });
    } else if (!isServerAdmin) {
      if (!this.kernel.isWorkspaceAdmin(actor) || actor.workspaceId !== ownerWs) {
        const err = new Error('禁止删除其他组织的专属模型配置');
        err.name = 'PermissionDeniedError';
        throw err;
      }
    }

    if (existing.apiKeySecretRef) {
      await this.kernel.vault.deleteSecret('core:models', existing.apiKeySecretRef);
    }
    this.models.delete(modelId);
    await this.kernel.db.coreQuery('DELETE FROM core_model_configs WHERE id = $1', [modelId]);
    await this.kernel.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      action: 'harness.model.delete',
      resource: modelId,
      decision: 'allow',
      metadata: { ownerWorkspaceId: ownerWs },
    });
  }

  async testModel(
    modelId: string,
    actor?: Principal
  ): Promise<{
    ok: boolean;
    latencyMs: number;
    endpoint: string;
    reply?: string;
    error?: string;
  }> {
    const model = this.getModel(modelId, actor?.workspaceId);
    if (actor) {
      const ownerWs = model.workspaceId || GLOBAL_MODEL_SCOPE;
      const isServerAdmin = Boolean(
        actor.isServerAdmin || actor.isLocalSingleUser || actor.type === 'system'
      );
      if (ownerWs === GLOBAL_MODEL_SCOPE) {
        if (!isServerAdmin) {
          this.kernel.policy.assertAllowed({
            principal: actor,
            requiredPermission: 'core.models.manage',
          });
        }
      } else if (!isServerAdmin && (!this.kernel.isWorkspaceAdmin(actor) || actor.workspaceId !== ownerWs)) {
        const err = new Error('禁止测试其他组织的专属模型');
        err.name = 'PermissionDeniedError';
        throw err;
      }
    }
    const endpoint =
      model.provider === 'mock-demo'
        ? 'local://builtin-demo'
        : model.provider === 'anthropic'
          ? this.resolveAnthropicEndpoint(model)
          : this.resolveOpenAiEndpoint(model);

    const start = Date.now();
    try {
      const res = await this.complete({
        modelId: model.id,
        workspaceId: actor?.workspaceId,
        messages: [{ role: 'user', content: 'Reply with OK only.' }],
        tools: [],
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        endpoint,
        reply: res.content.slice(0, 120),
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        endpoint,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async discoverRemoteModels(
    input: {
      provider: ModelConfig['provider'];
      baseUrl?: string;
      apiKey?: string;
      existingModelId?: string;
    },
    workspaceId?: string
  ): Promise<{ endpoint: string; models: string[] }> {
    const base = (
      input.baseUrl?.trim() ||
      (input.provider === 'deepseek'
        ? 'https://api.deepseek.com/v1'
        : input.provider === 'ollama'
          ? 'http://127.0.0.1:11434/v1'
          : 'https://api.openai.com/v1')
    )
      .replace(/\/chat\/completions$/i, '')
      .replace(/\/+$/, '');
    const endpoint = base.endsWith('/models') ? base : `${base}/models`;

    let apiKey = input.apiKey?.trim() || null;
    if (!apiKey && input.existingModelId) {
      const existing = this.models.get(input.existingModelId);
      const ownerWs = existing?.workspaceId || GLOBAL_MODEL_SCOPE;
      if (existing && ownerWs !== GLOBAL_MODEL_SCOPE && workspaceId && ownerWs !== workspaceId) {
        const err = new Error('禁止借用其他组织的模型密钥拉取模型列表');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (existing?.apiKeySecretRef) {
        apiKey = await this.kernel.vault.getSecret('core:models', existing.apiKeySecretRef);
      }
    }

    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const res = await this.fetchWithRetry(endpoint, { headers }, 3);
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`拉取模型列表失败 (${res.status}) [${endpoint}]: ${errText.slice(0, 300)}`);
    }
    const data = (await res.json()) as { data?: Array<{ id: string }>; models?: Array<{ id?: string; name?: string }> };
    const list =
      data.data?.map((m) => m.id).filter(Boolean) ??
      data.models?.map((m) => m.id ?? m.name ?? '').filter(Boolean) ??
      [];
    return { endpoint, models: Array.from(new Set(list)) };
  }

  private resolveOpenAiEndpoint(model: ModelConfig): string {
    const raw = (
      model.baseUrl?.trim() ||
      (model.provider === 'deepseek'
        ? 'https://api.deepseek.com/v1'
        : model.provider === 'ollama'
          ? 'http://127.0.0.1:11434/v1'
          : 'https://api.openai.com/v1')
    ).replace(/\/+$/, '');
    if (raw.endsWith('/chat/completions')) {
      return raw;
    }
    return `${raw}/chat/completions`;
  }

  private resolveAnthropicEndpoint(model: ModelConfig): string {
    const raw = (model.baseUrl?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
    if (raw.endsWith('/v1/messages')) return raw;
    if (raw.endsWith('/v1')) return `${raw}/messages`;
    return `${raw}/v1/messages`;
  }

  private formatFetchError(endpoint: string, err: unknown): Error {
    const e = err as Error & {
      cause?: { code?: string; message?: string; errno?: number; hostname?: string };
    };
    const causeParts = [
      e?.cause?.code,
      e?.cause?.hostname ? `host=${e.cause.hostname}` : undefined,
      e?.cause?.message,
    ].filter(Boolean);
    const detail = causeParts.length > 0 ? ` (${causeParts.join(', ')})` : '';
    return new Error(`请求模型接口失败 [${endpoint}]: ${e?.message ?? String(err)}${detail}`);
  }

  private async fetchWithRetry(endpoint: string, init: RequestInit, retries = 3): Promise<Response> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        return await fetch(endpoint, {
          ...init,
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        lastErr = err;
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 300 * attempt));
        }
      }
    }
    throw this.formatFetchError(endpoint, lastErr);
  }

  private sanitizeToolName(fullName: string): string {
    return fullName.replace(/[^a-zA-Z0-9_-]/g, '__').slice(0, 64);
  }

  async complete(input: {
    modelId?: string;
    workspaceId?: string;
    messages: ChatMessage[];
    tools: ToolSpecForLlm[];
    containsSensitiveData?: boolean;
    maxTokens?: number;
  }): Promise<ModelCompletionResult> {
    const model = this.getModel(input.modelId, input.workspaceId);

    // Layer 5 AI DLP Policy: block routing sensitive enterprise data to untrusted cloud models
    if (input.containsSensitiveData && !model.allowSensitiveData) {
      const err = new Error(
        `[AI DLP Blocked] Model "${model.name}" is not approved for sensitive enterprise data. Switch to a local/private model or enable allowSensitiveData.`
      );
      err.name = 'AiDlpBlockedError';
      throw err;
    }

    if (model.provider === 'mock-demo') {
      return this.completeWithDemoEngine(model, input.messages, input.tools);
    }

    const apiKey = model.apiKeySecretRef
      ? await this.kernel.vault.getSecret('core:models', model.apiKeySecretRef)
      : null;

    if (model.provider === 'anthropic') {
      return this.callAnthropic(model, apiKey, input.messages, input.tools, input.maxTokens);
    }

    return this.callOpenAiCompatible(model, apiKey, input.messages, input.tools, input.maxTokens);
  }

  /**
   * Streams tokens incrementally from DeepSeek / OpenAI-compatible / Anthropic / Ollama / Demo models.
   * Emits `text` and `reasoning` deltas via `onDelta` while also assembling any streamed tool calls.
   */
  async completeStream(input: {
    modelId?: string;
    workspaceId?: string;
    messages: ChatMessage[];
    tools: ToolSpecForLlm[];
    containsSensitiveData?: boolean;
    maxTokens?: number;
    signal?: AbortSignal;
    onDelta?: (event: ModelStreamDelta) => void;
  }): Promise<ModelCompletionResult> {
    const model = this.getModel(input.modelId, input.workspaceId);

    // Layer 5 AI DLP Policy
    if (input.containsSensitiveData && !model.allowSensitiveData) {
      const err = new Error(
        `[AI DLP Blocked] Model "${model.name}" is not approved for sensitive enterprise data. Switch to a local/private model or enable allowSensitiveData.`
      );
      err.name = 'AiDlpBlockedError';
      throw err;
    }

    if (model.provider === 'mock-demo') {
      const demo = this.completeWithDemoEngine(model, input.messages, input.tools);
      const text = demo.content;
      const chunkSize = 14;
      for (let i = 0; i < text.length; i += chunkSize) {
        if (input.signal?.aborted) break;
        const delta = text.slice(i, i + chunkSize);
        input.onDelta?.({ type: 'text', delta });
        await new Promise((r) => setTimeout(r, 16));
      }
      return demo;
    }

    const apiKey = model.apiKeySecretRef
      ? await this.kernel.vault.getSecret('core:models', model.apiKeySecretRef)
      : null;

    if (model.provider === 'anthropic') {
      return this.callAnthropicStream(
        model,
        apiKey,
        input.messages,
        input.tools,
        input.onDelta,
        input.signal,
        input.maxTokens
      );
    }

    return this.callOpenAiCompatibleStream(
      model,
      apiKey,
      input.messages,
      input.tools,
      input.onDelta,
      input.signal,
      input.maxTokens
    );
  }

  private buildStreamSignal(external?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(180_000);
    if (!external) return timeout;
    if (typeof AbortSignal.any === 'function') {
      return AbortSignal.any([external, timeout]);
    }
    return external;
  }

  private async callOpenAiCompatibleStream(
    model: ModelConfig,
    apiKey: string | null,
    messages: ChatMessage[],
    tools: ToolSpecForLlm[],
    onDelta?: (event: ModelStreamDelta) => void,
    signal?: AbortSignal,
    maxTokensOverride?: number
  ): Promise<ModelCompletionResult> {
    const endpoint = this.resolveOpenAiEndpoint(model);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const wireToOriginal = new Map<string, string>();
    const wireTools = tools.map((t) => {
      const wireName = this.sanitizeToolName(t.name);
      wireToOriginal.set(wireName, t.name);
      return {
        type: 'function',
        function: {
          name: wireName,
          description: t.description,
          parameters: t.parameters,
        },
      };
    });

    const isReasonerModel = /deepseek-reasoner/i.test(model.model);
    const body: Record<string, unknown> = {
      model: model.model.trim(),
      stream: true,
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        ...(m.name ? { name: this.sanitizeToolName(m.name) } : {}),
      })),
      max_tokens: maxTokensOverride ?? model.maxTokens ?? 4096,
    };

    if (wireTools.length > 0 && !isReasonerModel) {
      body.tools = wireTools;
    }

    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: this.buildStreamSignal(signal),
      });
    } catch (err) {
      throw this.formatFetchError(endpoint, err);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Model API error (${res.status}) [${endpoint}]: ${errText.slice(0, 400)}`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    // Graceful fallback when an OpenAI-compatible gateway ignores `stream: true` and returns JSON
    if (contentType.includes('application/json') || !res.body) {
      const data = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
          };
        }>;
      };
      const msg = data.choices?.[0]?.message;
      if (msg?.reasoning_content) onDelta?.({ type: 'reasoning', delta: msg.reasoning_content });
      const text = msg?.content || '';
      if (text) onDelta?.({ type: 'text', delta: text });
      const toolCalls = (msg?.tool_calls ?? []).map((tc) => {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
        return {
          id: tc.id,
          name: wireToOriginal.get(tc.function.name) ?? tc.function.name,
          arguments: parsedArgs,
        };
      });
      return {
        content: text,
        reasoningContent: msg?.reasoning_content || undefined,
        toolCalls,
        modelUsed: model.model,
        provider: model.provider,
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoningContent = '';
    const toolCallMap = new Map<number, { id: string; name: string; argsText: string }>();

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') return;
      let chunk: {
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      try {
        chunk = JSON.parse(dataStr) as typeof chunk;
      } catch {
        return;
      }
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) return;

      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
        reasoningContent += delta.reasoning_content;
        onDelta?.({ type: 'reasoning', delta: delta.reasoning_content });
      }
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        onDelta?.({ type: 'text', delta: delta.content });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const cur = toolCallMap.get(idx) ?? {
            id: tc.id || `tc_${Date.now()}_${idx}`,
            name: '',
            argsText: '',
          };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.argsText += tc.function.arguments;
          toolCallMap.set(idx, cur);
        }
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          processLine(line);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const toolCalls = [...toolCallMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, tc]) => {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.argsText || '{}') as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
        return {
          id: tc.id,
          name: wireToOriginal.get(tc.name) ?? tc.name,
          arguments: parsedArgs,
        };
      })
      .filter((tc) => Boolean(tc.name));

    return {
      content,
      reasoningContent: reasoningContent || undefined,
      toolCalls,
      modelUsed: model.model,
      provider: model.provider,
    };
  }

  private async callAnthropicStream(
    model: ModelConfig,
    apiKey: string | null,
    messages: ChatMessage[],
    tools: ToolSpecForLlm[],
    onDelta?: (event: ModelStreamDelta) => void,
    signal?: AbortSignal,
    maxTokensOverride?: number
  ): Promise<ModelCompletionResult> {
    const endpoint = this.resolveAnthropicEndpoint(model);
    const systemPrompt = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const convMessages = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      }));

    const wireToOriginal = new Map<string, string>();
    const wireTools = tools.map((t) => {
      const wireName = this.sanitizeToolName(t.name);
      wireToOriginal.set(wireName, t.name);
      return {
        name: wireName,
        description: t.description,
        input_schema: t.parameters,
      };
    });

    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
          'anthropic-version': '2023-06-01',
          ...(apiKey ? { 'x-api-key': apiKey } : {}),
        },
        body: JSON.stringify({
          model: model.model.trim(),
          stream: true,
          max_tokens: maxTokensOverride ?? model.maxTokens ?? 4096,
          system: systemPrompt || undefined,
          messages: convMessages,
          tools: wireTools.length > 0 ? wireTools : undefined,
        }),
        signal: this.buildStreamSignal(signal),
      });
    } catch (err) {
      throw this.formatFetchError(endpoint, err);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Anthropic API error (${res.status}) [${endpoint}]: ${errText.slice(0, 400)}`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json') || !res.body) {
      const data = (await res.json()) as {
        content?: Array<
          | { type: 'text'; text: string }
          | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
        >;
      };
      const textParts: string[] = [];
      const toolCalls: ModelCompletionResult['toolCalls'] = [];
      for (const block of data.content ?? []) {
        if (block.type === 'text') {
          textParts.push(block.text);
          onDelta?.({ type: 'text', delta: block.text });
        }
        if (block.type === 'tool_use') {
          toolCalls.push({
            id: block.id,
            name: wireToOriginal.get(block.name) ?? block.name,
            arguments: block.input ?? {},
          });
        }
      }
      return {
        content: textParts.join('\n'),
        toolCalls,
        modelUsed: model.model,
        provider: model.provider,
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoningContent = '';
    const toolBlocks = new Map<number, { id: string; name: string; argsText: string }>();

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        return;
      }
      if (ev.type === 'content_block_start') {
        const idx = Number(ev.index ?? 0);
        const block = ev.content_block as { type?: string; id?: string; name?: string } | undefined;
        if (block?.type === 'tool_use') {
          toolBlocks.set(idx, {
            id: block.id || `tc_${Date.now()}_${idx}`,
            name: block.name || '',
            argsText: '',
          });
        }
      } else if (ev.type === 'content_block_delta') {
        const idx = Number(ev.index ?? 0);
        const delta = ev.delta as {
          type?: string;
          text?: string;
          thinking?: string;
          partial_json?: string;
        } | undefined;
        if (delta?.type === 'text_delta' && delta.text) {
          content += delta.text;
          onDelta?.({ type: 'text', delta: delta.text });
        } else if (delta?.type === 'thinking_delta' && delta.thinking) {
          reasoningContent += delta.thinking;
          onDelta?.({ type: 'reasoning', delta: delta.thinking });
        } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
          const cur = toolBlocks.get(idx);
          if (cur) cur.argsText += delta.partial_json;
        }
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          processLine(line);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const toolCalls = [...toolBlocks.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, tb]) => {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tb.argsText || '{}') as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
        return {
          id: tb.id,
          name: wireToOriginal.get(tb.name) ?? tb.name,
          arguments: parsedArgs,
        };
      })
      .filter((tc) => Boolean(tc.name));

    return {
      content,
      reasoningContent: reasoningContent || undefined,
      toolCalls,
      modelUsed: model.model,
      provider: model.provider,
    };
  }

  private async callOpenAiCompatible(
    model: ModelConfig,
    apiKey: string | null,
    messages: ChatMessage[],
    tools: ToolSpecForLlm[],
    maxTokensOverride?: number
  ): Promise<ModelCompletionResult> {
    const endpoint = this.resolveOpenAiEndpoint(model);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    // Build bijective tool-name map so OpenAI/DeepSeek strict `^[a-zA-Z0-9_-]{1,64}$` constraint passes
    const wireToOriginal = new Map<string, string>();
    const wireTools = tools.map((t) => {
      const wireName = this.sanitizeToolName(t.name);
      wireToOriginal.set(wireName, t.name);
      return {
        type: 'function',
        function: {
          name: wireName,
          description: t.description,
          parameters: t.parameters,
        },
      };
    });

    const isReasonerModel = /deepseek-reasoner/i.test(model.model);
    const body: Record<string, unknown> = {
      model: model.model.trim(),
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        ...(m.name ? { name: this.sanitizeToolName(m.name) } : {}),
      })),
      max_tokens: maxTokensOverride ?? model.maxTokens ?? 4096,
    };

    if (wireTools.length > 0 && !isReasonerModel) {
      body.tools = wireTools;
    }

    const res = await this.fetchWithRetry(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Model API error (${res.status}) [${endpoint}]: ${errText.slice(0, 400)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
      }>;
    };

    const msg = data.choices?.[0]?.message;
    const toolCalls = (msg?.tool_calls ?? []).map((tc) => {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
      return {
        id: tc.id,
        name: wireToOriginal.get(tc.function.name) ?? tc.function.name,
        arguments: parsedArgs,
      };
    });

    return {
      content: msg?.content || '',
      reasoningContent: msg?.reasoning_content || undefined,
      toolCalls,
      modelUsed: model.model,
      provider: model.provider,
    };
  }

  private async callAnthropic(
    model: ModelConfig,
    apiKey: string | null,
    messages: ChatMessage[],
    tools: ToolSpecForLlm[],
    maxTokensOverride?: number
  ): Promise<ModelCompletionResult> {
    const endpoint = this.resolveAnthropicEndpoint(model);
    const systemPrompt = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const convMessages = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      }));

    const wireToOriginal = new Map<string, string>();
    const wireTools = tools.map((t) => {
      const wireName = this.sanitizeToolName(t.name);
      wireToOriginal.set(wireName, t.name);
      return {
        name: wireName,
        description: t.description,
        input_schema: t.parameters,
      };
    });

    const res = await this.fetchWithRetry(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
      },
      body: JSON.stringify({
        model: model.model.trim(),
        max_tokens: maxTokensOverride ?? model.maxTokens ?? 4096,
        system: systemPrompt || undefined,
        messages: convMessages,
        tools: wireTools.length > 0 ? wireTools : undefined,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Anthropic API error (${res.status}) [${endpoint}]: ${errText.slice(0, 400)}`);
    }

    const data = (await res.json()) as {
      content?: Array<
        | { type: 'text'; text: string }
        | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
      >;
    };

    const textParts: string[] = [];
    const toolCalls: ModelCompletionResult['toolCalls'] = [];
    for (const block of data.content ?? []) {
      if (block.type === 'text') textParts.push(block.text);
      if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: wireToOriginal.get(block.name) ?? block.name,
          arguments: block.input ?? {},
        });
      }
    }

    return {
      content: textParts.join('\n'),
      toolCalls,
      modelUsed: model.model,
      provider: model.provider,
    };
  }

  /**
   * Deterministic offline demo harness so users can test tool discovery,
   * cross-plugin execution, and critical Human-in-the-Loop approval without an API key.
   */
  private completeWithDemoEngine(
    model: ModelConfig,
    messages: ChatMessage[],
    tools: ToolSpecForLlm[]
  ): ModelCompletionResult {
    const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const lower = lastUserMsg.toLowerCase();
    const hasTool = (name: string) => tools.some((t) => t.name === name);

    // 1. Critical approval execution intent (triggers Layer 5 Human-in-the-Loop!)
    if (
      (lower.includes('批准') || lower.includes('通过审批') || lower.includes('approve')) &&
      hasTool('official.oa-approval.decide_approval')
    ) {
      const idMatch = lastUserMsg.match(/(apr_[a-zA-Z0-9_-]+)/);
      return {
        content: '正在请求执行高危操作：批准审批单（将由安全内核触发人工确认拦截）。',
        toolCalls: [
          {
            id: `tc_${Date.now()}`,
            name: 'official.oa-approval.decide_approval',
            arguments: {
              approvalId: idMatch?.[1] ?? 'latest',
              decision: 'approved',
              comment: '由 AI Harness 发起批准请求',
            },
          },
        ],
        modelUsed: model.model,
        provider: model.provider,
      };
    }

    // 2. Create approval intent
    if (
      (lower.includes('发起审批') || lower.includes('请假') || lower.includes('报销') || lower.includes('create approval')) &&
      hasTool('official.oa-approval.create_approval')
    ) {
      const amountMatch = lastUserMsg.match(/(\d+(?:\.\d+)?)\s*(?:元|块|rmb|cny|usd)?/i);
      const isExpense = lower.includes('报销') || lower.includes('采购');
      return {
        content: '我将调用 OA 审批插件为你发起申请，并在群聊中同步交互审批卡片。',
        toolCalls: [
          {
            id: `tc_${Date.now()}`,
            name: 'official.oa-approval.create_approval',
            arguments: {
              type: isExpense ? 'expense' : 'leave',
              title: isExpense ? 'AI 协助发起的报销/采购申请' : 'AI 协助发起的请假申请',
              amount: amountMatch ? Number(amountMatch[1]) : 0,
              reason: lastUserMsg,
            },
          },
        ],
        modelUsed: model.model,
        provider: model.provider,
      };
    }

    // 3. List pending approvals
    if (
      (lower.includes('待审批') || lower.includes('审批列表') || lower.includes('pending')) &&
      hasTool('official.oa-approval.list_approvals')
    ) {
      return {
        content: '正在查询当前工作区的审批单记录...',
        toolCalls: [
          {
            id: `tc_${Date.now()}`,
            name: 'official.oa-approval.list_approvals',
            arguments: {},
          },
        ],
        modelUsed: model.model,
        provider: model.provider,
      };
    }

    // 4. Send message in IM
    if (
      (lower.includes('发消息') || lower.includes('群里说') || lower.includes('通知群') || lower.includes('send message')) &&
      hasTool('official.im.send_message')
    ) {
      return {
        content: '正在通过 IM 插件发送消息...',
        toolCalls: [
          {
            id: `tc_${Date.now()}`,
            name: 'official.im.send_message',
            arguments: {
              text: `[AI 助手转达] ${lastUserMsg}`,
            },
          },
        ],
        modelUsed: model.model,
        provider: model.provider,
      };
    }

    // 5. Generic helpful overview of discovered plugin tools
    const toolListText =
      tools.length > 0
        ? tools.map((t) => `- \`${t.name}\`：${t.description}`).join('\n')
        : '（当前尚未启用暴露 AI 工具的业务插件，请在插件中心启用 IM 或 OA 审批插件）';

    return {
      content:
        `你好！我是 NebulaLoom 内置 AI Harness（当前模型：${model.name}）。\n\n` +
        `我已按你的权限自动发现以下可用业务插件工具：\n${toolListText}\n\n` +
        `你可以直接对我说：\n` +
        `1. 「帮我发起一笔 3500 元的服务器采购报销审批」\n` +
        `2. 「查一下当前有哪些待审批」\n` +
        `3. 「批准审批单 latest」（体验内核级 **Critical 高危操作人工确认拦截**）\n` +
        `4. 或前往 **Plugin Studio**，用自然语言现场生成并安装一个全新的业务插件！`,
      toolCalls: [],
      modelUsed: model.model,
      provider: model.provider,
    };
  }
}
