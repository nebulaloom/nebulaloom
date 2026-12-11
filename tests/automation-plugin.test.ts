import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildResourceUri } from '@nebulaloom/protocol';
import { describeCronHuman, parseScheduleFromPrompt } from '../plugins/automation/src/templates.js';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('Programmable Automation & Custom Business-Script Plugin (official.automation)', () => {
  const bundles: ServerBundle[] = [];

  afterEach(async () => {
    while (bundles.length > 0) {
      await bundles.pop()?.kernel.close();
    }
  });

  it('supports sandboxed JS transforms with persistent KV, security/SSRF guards, domain-event triggers, cron scheduler, HMAC webhooks, human approval pause/resume, and AI generation', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.docs',
        'official.tasks',
        'official.automation',
      ],
      useWorkerThreadsForUntrusted: false,
    });
    bundles.push(bundle);
    const { app, kernel } = bundle;

    // Setup admin & authenticate
    const localOwner = (await kernel.resolvePrincipal())!;
    const adminSetup = await kernel.invokeAction<{ token: string; principal: { id: string } }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: 'Admin', password: 'AdminPassword123!' },
      localOwner
    );
    const admin = (await kernel.resolvePrincipal(adminSetup.token))!;

    // 1. Multi-step pipeline: JS Sandbox Transform (with persistent state KV + utils) -> Condition -> Docs + IM Card
    const createRes = await kernel.invokeAction<{
      flow: { id: string; name: string };
    }>(
      'official.automation',
      'create_flow',
      {
        name: '订单指标汇总归档流',
        description: '验证自定义 JS 沙箱脚本、持久化状态 KV、条件过滤与跨插件归档',
        triggerType: 'manual',
        triggerConfig: {
          samplePayload: {
            orders: [
              { region: '华东', amount: 1500 },
              { region: '华南', amount: 2500 },
            ],
          },
        },
        steps: [
          {
            id: 'calc',
            name: '聚合订单指标',
            kind: 'script',
            config: {
              code: `function run({ trigger, state, utils }) {
                const orders = Array.isArray(trigger.orders) ? trigger.orders : [];
                const total = utils.sum(orders, 'amount');
                const counter = Number(state.get('runCounter') || 0) + 1;
                state.set('runCounter', counter);
                console.log('Computed total:', total, 'counter:', counter);
                return {
                  total,
                  counter,
                  table: utils.markdownTable(['区域', '金额'], orders.map((o) => [o.region, o.amount])),
                };
              }`,
            },
          },
          {
            id: 'check_gt',
            name: '金额门槛过滤',
            kind: 'condition',
            config: { path: 'steps.calc.output.total', operator: 'gte', value: 1000 },
          },
          {
            id: 'save_doc',
            name: '归档汇总文档',
            kind: 'plugin_action',
            config: {
              preset: 'docs.create_document',
              title: '订单汇总 #{{steps.calc.output.counter}}',
              contentMarkdown: '合计：{{steps.calc.output.total}}\n\n{{steps.calc.output.table}}',
            },
          },
          {
            id: 'notify_im',
            name: '发群卡片播报',
            kind: 'plugin_action',
            config: {
              preset: 'im.send_card',
              channelId: 'chn_general',
              title: '订单汇总 #{{steps.calc.output.counter}}',
              summary: '总金额 ¥{{steps.calc.output.total}}',
            },
          },
        ],
      },
      admin
    );
    const flowId = createRes.flow.id;

    // Verify Protocol v2 EntityPreview for the flow
    const flowUri = buildResourceUri({
      workspaceId: admin.workspaceId,
      pluginId: 'official.automation',
      entityType: 'flow',
      entityId: flowId,
    });
    const preview = await kernel.resolveEntityPreview(flowUri, admin);
    expect(preview?.title).toBe('订单汇总归档流'.replace('订单汇总归档流', '订单指标汇总归档流'));
    expect(preview?.badge).toBe('自动化运行中');

    // Dry-run does NOT mutate KV state or write docs
    const dryRun = await kernel.invokeAction<{ run: { status: string; stepLogs: Array<{ output?: unknown }> } }>(
      'official.automation',
      'run_flow',
      { flowId, dryRun: true },
      admin
    );
    expect(dryRun.run.status).toBe('succeeded');
    expect((dryRun.run.stepLogs[0]?.output as { counter: number }).counter).toBe(1);
    const detailAfterDry = await kernel.invokeAction<{ state: Record<string, unknown> }>(
      'official.automation',
      'get_flow',
      { flowId },
      admin
    );
    expect(detailAfterDry.state.runCounter).toBeUndefined();

    // Live run #1 and #2: persistent KV increments 1 -> 2, and links doc -> flow!
    const liveRun1 = await kernel.invokeAction<{
      run: { status: string; errorMessage?: string; stepLogs: Array<{ output?: unknown; logs?: string[] }> };
    }>('official.automation', 'run_flow', { flowId, dryRun: false }, admin);
    expect(liveRun1.run.errorMessage).toBeNull();
    expect(liveRun1.run.status).toBe('succeeded');
    expect((liveRun1.run.stepLogs[0]?.output as { total: number; counter: number })).toMatchObject({
      total: 4000,
      counter: 1,
    });
    expect(liveRun1.run.stepLogs[0]?.logs?.[0]).toContain('Computed total: 4000');

    const createdDocUri = (liveRun1.run.stepLogs[2]?.output as { uri?: string })?.uri;
    expect(createdDocUri).toBeTruthy();

    const liveRun2 = await kernel.invokeAction<{
      run: { status: string; stepLogs: Array<{ output?: unknown }> };
    }>('official.automation', 'run_flow', { flowId, dryRun: false }, admin);
    expect((liveRun2.run.stepLogs[0]?.output as { counter: number }).counter).toBe(2);

    // Condition skip path (amount < 1000)
    const skippedRun = await kernel.invokeAction<{ run: { status: string } }>(
      'official.automation',
      'run_flow',
      { flowId, payload: { orders: [{ region: '测试', amount: 100 }] } },
      admin
    );
    expect(skippedRun.run.status).toBe('skipped');

    // 2. Sandbox Security: block process/require & infinite loops cleanly
    await expect(
      kernel.invokeAction(
        'official.automation',
        'test_script',
        { code: 'function run() { return process.env; }' },
        admin
      )
    ).rejects.toThrow(/process/i);

    await expect(
      kernel.invokeAction(
        'official.automation',
        'test_script',
        { code: 'function run() { while(true) {} }' },
        admin
      )
    ).rejects.toThrow(/timed out|Script execution/i);

    // 3. SSRF Egress Guard on HTTP step
    const ssrfFlow = await kernel.invokeAction<{ flow: { id: string } }>(
      'official.automation',
      'create_flow',
      {
        name: 'SSRF 拦截验证流',
        triggerType: 'manual',
        steps: [
          {
            id: 'evil_http',
            name: '尝试探测云元数据',
            kind: 'http_request',
            config: { method: 'GET', url: 'http://169.254.169.254/latest/meta-data' },
          },
        ],
      },
      admin
    );
    const ssrfRun = await kernel.invokeAction<{ run: { status: string; errorMessage?: string } }>(
      'official.automation',
      'run_flow',
      { flowId: ssrfFlow.flow.id },
      admin
    );
    expect(ssrfRun.run.status).toBe('failed');
    expect(ssrfRun.run.errorMessage).toMatch(/SSRF/i);

    // 4. Cross-Plugin Domain Event Auto-Trigger (`tasks.task.created`)
    const evFlow = await kernel.invokeAction<{ flow: { id: string } }>(
      'official.automation',
      'create_flow',
      {
        name: '新任务自动建跟进文档',
        triggerType: 'domain_event',
        triggerConfig: { eventPattern: 'tasks.task.created' },
        steps: [
          {
            id: 'make_doc',
            name: '生成任务方案文档',
            kind: 'plugin_action',
            config: {
              preset: 'docs.create_document',
              title: '任务方案：{{trigger.data.title}}',
              contentMarkdown: '关联任务 ID：{{trigger.data.taskId}}',
            },
          },
        ],
      },
      admin
    );

    await kernel.invokeAction(
      'official.tasks',
      'create_task',
      { title: '自动化联动验证任务', priority: 'high' },
      admin
    );
    // Allow async domain event listener to settle
    await new Promise((r) => setTimeout(r, 120));
    const evRuns = await kernel.invokeAction<{ runs: Array<{ status: string; triggerSource: string }> }>(
      'official.automation',
      'list_runs',
      { flowId: evFlow.flow.id },
      admin
    );
    expect(evRuns.runs.length).toBeGreaterThanOrEqual(1);
    expect(evRuns.runs[0]?.triggerSource).toBe('domain_event');
    expect(evRuns.runs[0]?.status).toBe('succeeded');

    // 5. Persistent Scheduler Trigger (`ctx.scheduler`)
    const schedFlow = await kernel.invokeAction<{ flow: { id: string } }>(
      'official.automation',
      'create_flow',
      {
        name: '周期定时统计任务',
        triggerType: 'schedule',
        triggerConfig: { intervalMs: 1000 },
        steps: [
          {
            id: 'tick',
            name: '记录定时计数',
            kind: 'script',
            config: { code: `function run() { return { ok: true, ticked: true }; }` },
          },
        ],
      },
      admin
    );
    await kernel.db.coreQuery(
      `UPDATE core_scheduled_jobs SET next_run_at = NOW() - INTERVAL '5 seconds' WHERE plugin_id = 'official.automation'`
    );
    await kernel.scheduler.runDueJobsNow();
    const schedRuns = await kernel.invokeAction<{ runs: Array<{ status: string; triggerSource: string }> }>(
      'official.automation',
      'list_runs',
      { flowId: schedFlow.flow.id },
      admin
    );
    expect(schedRuns.runs.some((r) => r.triggerSource === 'schedule' && r.status === 'succeeded')).toBe(true);

    // 6. HMAC-SHA256 Signed Inbound Webhook (`POST /api/automation/hooks/:token`)
    const whCreated = await kernel.invokeAction<{
      flow: { id: string };
      webhookToken: string;
      webhookPath: string;
    }>(
      'official.automation',
      'create_flow',
      {
        name: '外部 Webhook 数据清洗',
        triggerType: 'webhook',
        requireHmac: true,
        steps: [
          {
            id: 'clean',
            name: '清洗外部数据',
            kind: 'script',
            config: {
              code: `function run({ trigger }) { return { doubled: Number(trigger.value || 0) * 2 }; }`,
            },
          },
        ],
      },
      admin
    );
    const rawBody = JSON.stringify({ value: 21 });
    // Unsigned request -> 401
    const unsignedRes = await app.request(whCreated.webhookPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
    });
    expect(unsignedRes.status).toBe(401);

    // Valid HMAC-SHA256 signed request -> 200
    const ts = String(Date.now());
    const sig = `sha256=${createHmac('sha256', whCreated.webhookToken).update(`${ts}.${rawBody}`).digest('hex')}`;
    const signedRes = await app.request(whCreated.webhookPath, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NebulaLoom-Timestamp': ts,
        'X-NebulaLoom-Signature-256': sig,
      },
      body: rawBody,
    });
    expect(signedRes.status).toBe(200);
    const signedBody = (await signedRes.json()) as { ok: boolean; output: { doubled: number } };
    expect(signedBody.ok).toBe(true);
    expect(signedBody.output.doubled).toBe(42);

    // 7. Human-in-the-Loop Approval Gate: Pause -> Approve -> Resume
    const gateFlow = await kernel.invokeAction<{ flow: { id: string } }>(
      'official.automation',
      'create_flow',
      {
        name: '人工审批门禁流程',
        triggerType: 'manual',
        steps: [
          {
            id: 'prep',
            name: '准备审批数据',
            kind: 'script',
            config: { code: `function run() { return { title: '批准后自动建的待办' }; }` },
          },
          {
            id: 'gate',
            name: '等待群聊人工确认',
            kind: 'approval_gate',
            config: { channelId: 'chn_general', title: '确认建待办', summary: '请批准继续' },
          },
          {
            id: 'after_gate',
            name: '创建正式待办',
            kind: 'plugin_action',
            config: { preset: 'tasks.create_task', title: '{{steps.prep.output.title}}', priority: 'high' },
          },
        ],
      },
      admin
    );
    const paused = await kernel.invokeAction<{ run: { id: string; status: string } }>(
      'official.automation',
      'run_flow',
      { flowId: gateFlow.flow.id },
      admin
    );
    expect(paused.run.status).toBe('waiting_approval');

    const resumed = await kernel.invokeAction<{
      run: { status: string; stepLogs: Array<{ stepId: string; status: string }> };
    }>(
      'official.automation',
      'respond_approval',
      { runId: paused.run.id, decision: 'approve' },
      admin
    );
    expect(resumed.run.status).toBe('succeeded');
    expect(resumed.run.stepLogs.some((s) => s.stepId === 'after_gate' && s.status === 'ok')).toBe(true);

    // 8. AI Natural Language Flow Generation
    const genRes = await kernel.invokeAction<{
      draft: { name: string; triggerType: string; steps: Array<{ kind: string }> };
    }>(
      'official.automation',
      'generate_flow_from_prompt',
      { prompt: '每天早上9点汇总高优待办并AI总结发群同时存档知识库' },
      admin
    );
    expect(genRes.draft.triggerType).toBe('schedule');
    expect(genRes.draft.steps.some((s) => s.kind === 'script')).toBe(true);
    expect(genRes.draft.steps.some((s) => s.kind === 'ai_process')).toBe(true);
  });

  it('parses natural-language schedules (ZH/EN), serves recommended tasks & live connectors, and auto-creates runnable scheduled flows from composer prompts', async () => {
    // 1. Natural-language schedule parser + UTC/CST round-trip
    const fri8pm = parseScheduleFromPrompt('我要创建一个定时任务，【每周五晚上 8 点】帮我监控主流手机价格', 480);
    expect(fri8pm.detected).toBe(true);
    expect(fri8pm.cronExpr).toBe('0 12 * * 5');
    expect(fri8pm.labelZh).toBe('每周五 20:00');
    expect(describeCronHuman(fri8pm.cronExpr, 480).zh).toBe('每周五 20:00');

    const mon6am = parseScheduleFromPrompt('每周一早上 6 点推送早报', 480);
    expect(mon6am.cronExpr).toBe('0 22 * * 0'); // UTC Sun 22:00 == CST Mon 06:00
    expect(describeCronHuman(mon6am.cronExpr, 480).zh).toBe('每周一 06:00');

    const weekday930 = parseScheduleFromPrompt('每个工作日早上 9 点半汇总待办', 480);
    expect(weekday930.cronExpr).toBe('30 1 * * 1-5');
    expect(weekday930.labelZh).toBe('工作日 09:30');

    const every30m = parseScheduleFromPrompt('每 30 分钟检查一次服务状态', 480);
    expect(every30m.cronExpr).toBe('*/30 * * * *');

    const enFri = parseScheduleFromPrompt('Create a task every Friday at 8pm for weekly summary', 480);
    expect(enFri.detected).toBe(true);
    expect(enFri.cronExpr).toBe('0 12 * * 5');

    // 2. Live Hub actions: recommendedTasks, connectors, and 1-step composer autoCreate
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.im', 'official.docs', 'official.tasks', 'official.automation'],
      useWorkerThreadsForUntrusted: false,
    });
    bundles.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    const tplRes = await bundle.kernel.invokeAction<{
      templates: unknown[];
      recommendedTasks: Array<{ id: string; title: string; suggestedPrompt: string }>;
    }>('official.automation', 'list_templates', {}, owner);
    expect(tplRes.recommendedTasks.length).toBeGreaterThanOrEqual(8);
    expect(tplRes.recommendedTasks.some((r) => r.id === 'rec_price_monitor')).toBe(true);

    const connRes = await bundle.kernel.invokeAction<{
      connectors: Array<{ id: string; active: boolean }>;
      models: Array<{ id: string }>;
    }>('official.automation', 'list_connectors', {}, owner);
    expect(connRes.connectors.find((c) => c.id === 'sandbox')?.active).toBe(true);
    expect(connRes.connectors.find((c) => c.id === 'docs')?.active).toBe(true);
    expect(connRes.connectors.find((c) => c.id === 'im')?.active).toBe(true);
    expect(connRes.models.length).toBeGreaterThanOrEqual(1);

    const autoCreated = await bundle.kernel.invokeAction<{
      flow: {
        id: string;
        name: string;
        enabled: boolean;
        triggerType: string;
        triggerConfig: { cronExpr?: string; scheduleLabel?: string };
        steps: Array<{ id: string; kind: string; config: Record<string, unknown> }>;
      };
      parsedSchedule?: { cronExpr: string; zh: string };
    }>(
      'official.automation',
      'generate_flow_from_prompt',
      {
        prompt: '我要创建一个定时任务，【每周五晚上 8 点】帮我监控关注清单价格变化并结合企业知识库对比，推送总结到团队群。',
        useSandbox: true,
        useKnowledgeBase: true,
        skills: ['docs', 'im'],
        channelId: 'chn_general',
        timezoneOffsetMinutes: 480,
        autoCreate: true,
      },
      owner
    );
    expect(autoCreated.flow.enabled).toBe(true);
    expect(autoCreated.flow.triggerType).toBe('schedule');
    expect(autoCreated.flow.triggerConfig.cronExpr).toBe('0 12 * * 5');
    expect(autoCreated.parsedSchedule?.zh).toBe('每周五 20:00');
    expect(autoCreated.flow.steps.some((s) => s.config.preset === 'docs.search_documents')).toBe(true);
    expect(autoCreated.flow.steps.some((s) => s.kind === 'script')).toBe(true);
    expect(autoCreated.flow.steps.some((s) => s.kind === 'ai_process')).toBe(true);

    // Immediately execute the auto-created scheduled task!
    const runRes = await bundle.kernel.invokeAction<{
      run: { status: string; errorMessage?: string | null };
    }>('official.automation', 'run_flow', { flowId: autoCreated.flow.id, dryRun: false }, owner);
    expect(runRes.run.errorMessage).toBeNull();
    expect(runRes.run.status).toBe('succeeded');

    // Regression: LLM-generated im.send_message using alias field (`content`), omitted `.output`,
    // or empty resolved template falls back cleanly to previous AI step text instead of failing.
    const aliasFlow = await bundle.kernel.invokeAction<{ flow: { id: string } }>(
      'official.automation',
      'create_flow',
      {
        name: '能力介绍助手回归测试',
        triggerType: 'manual',
        steps: [
          {
            id: 'gen_intro',
            name: '生成能力说明',
            kind: 'ai_process',
            config: { prompt: '请用一句话介绍 NebulaLoom 自动化流能力' },
          },
          {
            id: 'push_alias',
            name: '推送能力介绍(别名字段)',
            kind: 'plugin_action',
            config: {
              preset: 'im.send_message',
              channelId: 'chn_general',
              content: '{{steps.gen_intro.content}}',
            },
          },
          {
            id: 'push_fallback',
            name: '推送能力介绍(兜底前序输出)',
            kind: 'plugin_action',
            config: {
              preset: 'im.send_message',
              channelId: 'chn_general',
              text: '{{steps.gen_intro.output.missing_key}}',
            },
          },
        ],
      },
      owner
    );
    const aliasRun = await bundle.kernel.invokeAction<{
      run: {
        status: string;
        errorMessage?: string | null;
        stepLogs: Array<{ stepId: string; status: string; output?: Record<string, unknown> }>;
      };
    }>('official.automation', 'run_flow', { flowId: aliasFlow.flow.id, dryRun: true }, owner);
    expect(aliasRun.run.errorMessage).toBeNull();
    expect(aliasRun.run.status).toBe('succeeded');
    expect(String(aliasRun.run.stepLogs[1]?.output?.text ?? '')).not.toBe('');
    expect(String(aliasRun.run.stepLogs[1]?.output?.text ?? '')).not.toContain('[object Object]');
    expect(String(aliasRun.run.stepLogs[2]?.output?.text ?? '')).not.toBe('');
  });
});
