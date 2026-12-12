import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '../packages/server/src/app.js';
import { evaluateBaseFormula } from '../plugins/base/src/index.js';
import { extractDeterministicSummary, parseTranscriptToSegments } from '../plugins/minutes/src/index.js';

describe('v0.1.8 Combined Milestone: Multi-Base, AI Minutes, Tasks Subtasks & Global Copilot', () => {
  const bundles: ServerBundle[] = [];

  afterEach(async () => {
    while (bundles.length > 0) {
      await bundles.pop()!.kernel.close();
    }
  });

  const boot = async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.oa-approval',
        'official.tasks',
        'official.docs',
        'official.base',
        'official.calendar',
        'official.minutes',
        'official.mail',
        'official.rtc-p2p',
        'official.rtc-tytalk',
        'official.integrations',
        'official.openclaw',
        'official.automation',
      ],
      useWorkerThreadsForUntrusted: false,
    });
    bundles.push(bundle);
    const setupRes = await bundle.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'password123' }),
    });
    expect(setupRes.status).toBe(200);
    const { session } = (await setupRes.json()) as { session: { token: string } };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.token}`,
    };
    return { bundle, authHeaders };
  };

  it('evaluates Base formulas safely without eval and parses meeting transcripts deterministically', () => {
    const fields = [
      { id: 'budget', name: '预算', type: 'number' as const },
      { id: 'spent', name: '已用', type: 'number' as const },
      { id: 'prob', name: '赢单率', type: 'number' as const },
      { id: 'title', name: '名称', type: 'text' as const },
    ];
    expect(evaluateBaseFormula('{预算} - {已用}', fields, { budget: 100, spent: 37.5 })).toBe(62.5);
    expect(evaluateBaseFormula('ROUND({预算} * {赢单率} / 100, 1)', fields, { budget: 68, prob: 75 })).toBe(51);
    expect(evaluateBaseFormula('CONCAT({名称}, "-OK")', fields, { title: '星辰' })).toBe('星辰-OK');

    const segs = parseTranscriptToSegments(
      '00:12 张三: 我们决定本周五发版。\n01:05 李四: 风险是接口延时，我负责明天前完成压测。'
    );
    expect(segs).toHaveLength(2);
    expect(segs[0]!.speaker).toBe('张三');
    expect(segs[0]!.startSec).toBe(12);

    const summary = extractDeterministicSummary('发版评审会', segs);
    expect(summary.decisions.length).toBeGreaterThanOrEqual(1);
    expect(summary.risks.length).toBeGreaterThanOrEqual(1);
    expect(summary.actionItems.length).toBeGreaterThanOrEqual(1);
  });

  it('runs full Multi-Base lifecycle: templates, formulas, form submit, cross-plugin Task/Calendar/Chat links & CSV', async () => {
    const { bundle, authHeaders } = await boot();

    // 1. Starter table seeded automatically + CRM template creation
    const listRes = await bundle.app.request('/api/plugins/official.base/actions/list_tables', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { result: { tables: Array<{ id: string; name: string }> } };
    expect(listBody.result.tables.length).toBeGreaterThanOrEqual(1);

    const crmRes = await bundle.app.request('/api/plugins/official.base/actions/create_table', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ templateKey: 'crm_pipeline', name: '2026 企业大客户漏斗' }),
    });
    expect(crmRes.status).toBe(200);
    const crmBody = (await crmRes.json()) as {
      result: {
        table: { id: string };
        records: Array<{ id: string; computed: Record<string, unknown> }>;
      };
    };
    expect(crmBody.result.records.length).toBeGreaterThanOrEqual(3);
    expect(crmBody.result.records[0]!.computed.weighted).toBeTypeOf('number');

    // 2. Form submission creates record + auto computes weighted formula
    const submitRes = await bundle.app.request('/api/plugins/official.base/actions/submit_form', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        tableId: crmBody.result.table.id,
        values: { company: '极光智能工厂', stage: 'proposal', owner: 'Admin', amount: 200, prob: 60 },
      }),
    });
    expect(submitRes.status).toBe(200);
    const createdRec = (
      (await submitRes.json()) as { result: { record: { id: string; computed: { weighted: number } } } }
    ).result.record;
    expect(createdRec.computed.weighted).toBe(120);

    // 3. Cross-plugin conversions: Base record -> Task & Calendar event + Protocol v2 links
    const toTaskRes = await bundle.app.request('/api/plugins/official.base/actions/convert_to_task', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ recordId: createdRec.id }),
    });
    expect(toTaskRes.status).toBe(200);

    const toEventRes = await bundle.app.request('/api/plugins/official.base/actions/convert_to_event', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ recordId: createdRec.id }),
    });
    expect(toEventRes.status).toBe(200);

    const recDetailRes = await bundle.app.request('/api/plugins/official.base/actions/get_record', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ recordId: createdRec.id }),
    });
    expect(recDetailRes.status).toBe(200);
    const recDetail = (
      (await recDetailRes.json()) as { result: { linkedEntities: Array<{ preview?: { title: string } }> } }
    ).result;
    expect(recDetail.linkedEntities.length).toBeGreaterThanOrEqual(2);

    // 4. CSV export & AI summary
    const csvRes = await bundle.app.request('/api/plugins/official.base/actions/export_csv', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ tableId: crmBody.result.table.id }),
    });
    expect(csvRes.status).toBe(200);
    const csvBody = (await csvRes.json()) as { result: { csv: string } };
    expect(csvBody.result.csv).toContain('极光智能工厂');
  });

  it('only assigns confirmed active team members and rejects an invalid batch before creating tasks',async()=>{
    const {bundle,authHeaders}=await boot();
    const principal=(await bundle.kernel.resolvePrincipal(authHeaders.Authorization.slice(7)))!;
    const invoke=(action:string,data:Record<string,unknown>)=>bundle.kernel.invokeAction<any>('official.minutes',action,data,principal);
    const {minute}=await invoke('create_minute',{title:'Owners',transcriptText:'Lee: TODO assign owner\nKay: TODO another task'});
    const [a,b]=minute.actionItems; const minuteId=minute.id;
    await expect(invoke('dispatch_action_items',{minuteId,owners:{[a.id]:principal.id,[b.id]:'other-tenant'}})).rejects.toThrow();
    expect((await invoke('get_minute',{minuteId})).minute.actionItems.every((x:any)=>!x.dispatchedTaskId)).toBe(true);
    const result=await invoke('dispatch_action_items',{minuteId,actionItemIds:[a.id],owners:{[a.id]:principal.id}});
    const task=await bundle.kernel.invokeAction<any>('official.tasks','get_task',{taskId:result.createdTasks[0].taskId},principal);
    expect(task.task.assigneeId).toBe(principal.id);
    expect(result.minute.actionItems[0].assigneeName).toBe(principal.displayName);
    expect(result.minute.actionItems[1].dispatchedTaskId).toBeFalsy();
  });

  it('keeps dispatched work through retries, simultaneous clicks and AI refresh; reads live task status', async () => {
    const {bundle,authHeaders}=await boot();
    const post=async (action:string, body:Record<string,unknown>,plugin='minutes')=>{
      const res=await bundle.app.request(`/api/plugins/official.${plugin}/actions/${action}`,{method:'POST',headers:authHeaders,body:JSON.stringify(body)});
      expect(res.status).toBe(200);
      return (await res.json() as any).result;
    };
    const {minute}=await post('create_minute',{title:'Daily',transcriptText:'00:01 Lee: TODO urgent test follow up'});
    const minuteId=minute.id;
    const first=minute.actionItems[0];expect(first).toBeTruthy();
    const args={minuteId,actionItemIds:[first.id]};
    const results=await Promise.all([post('dispatch_action_items',args),post('dispatch_action_items',args)]);
    const tasks=(await post('list_tasks',{},'tasks')).tasks.filter((x:any)=>x.title===first.title);
    expect(tasks).toHaveLength(1);expect(tasks[0].priority).toBe('p0');
    expect(results.flatMap(r=>r.createdTasks)).toHaveLength(1);
    const taskId=tasks[0].id;
    await post('update_status',{taskId,status:'done'},'tasks');
    await post('ai_summarize_minute',{minuteId});
    const detail=await post('get_minute',{minuteId});
    expect(detail.minute.actionItems).toContainEqual(expect.objectContaining({dispatchedTaskId:taskId,taskStatus:'done'}));
    expect((await post('dispatch_action_items',{minuteId})).dispatchedCount).toBe(0);
    const actor=await bundle.kernel.resolvePrincipal(authHeaders.Authorization.slice(7));
    const limited={...actor!,roles:['member'],permissions:['minutes.read','minutes.write'],isServerAdmin:false};
    await expect(bundle.kernel.invokeAction('official.minutes','dispatch_action_items',args,limited)).rejects.toThrow();
    const restricted=await bundle.kernel.invokeAction<any>('official.minutes','get_minute',{minuteId},limited);
    expect(restricted.minute.actionItems[0].taskStatus).toBeUndefined();
  });

  it('runs AI Meeting Minutes, Tasks subtasks + calendar sync, and Global AI Copilot RAG citations', async () => {
    const { bundle, authHeaders } = await boot();

    // 1. Create AI Meeting Minute from transcript
    const minRes = await bundle.app.request('/api/plugins/official.minutes/actions/create_minute', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: '量子引擎上线评审会',
        transcriptText: [
          '00:10 王敏: 今天确认量子引擎项目在周五灰度上线。',
          '01:20 周洋: 风险点是数据库连接池峰值，我负责明天前完成压测并输出报告。',
        ].join('\n'),
      }),
    });
    expect(minRes.status).toBe(200);
    const minute = (
      (await minRes.json()) as {
        result: {
          minute: { id: string; decisions: string[]; risks: string[]; actionItems: Array<{ id: string }> };
        };
      }
    ).result.minute;
    expect(minute.decisions.length).toBeGreaterThanOrEqual(1);
    expect(minute.risks.length).toBeGreaterThanOrEqual(1);
    expect(minute.actionItems.length).toBeGreaterThanOrEqual(1);

    // 2. Batch dispatch Action Items -> Tasks & export to Docs
    const dispatchRes = await bundle.app.request('/api/plugins/official.minutes/actions/dispatch_action_items', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ minuteId: minute.id }),
    });
    expect(dispatchRes.status).toBe(200);
    const dispatchBody = (
      (await dispatchRes.json()) as { result: { dispatchedCount: number; createdTasks: Array<{ taskId: string }> } }
    ).result;
    expect(dispatchBody.dispatchedCount).toBeGreaterThanOrEqual(1);
    const taskId = dispatchBody.createdTasks[0]!.taskId;

    const exportDocRes = await bundle.app.request('/api/plugins/official.minutes/actions/export_to_doc', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ minuteId: minute.id }),
    });
    expect(exportDocRes.status).toBe(200);

    // 3. Tasks subtasks + sync_to_calendar
    const addSubRes = await bundle.app.request('/api/plugins/official.tasks/actions/add_subtask', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ taskId, title: '准备压测脚本与监控大盘' }),
    });
    expect(addSubRes.status).toBe(200);
    const subId = (
      (await addSubRes.json()) as { result: { task: { subtasks: Array<{ id: string; done: boolean }> } } }
    ).result.task.subtasks[0]!.id;

    const toggleSubRes = await bundle.app.request('/api/plugins/official.tasks/actions/toggle_subtask', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ taskId, subtaskId: subId }),
    });
    expect(toggleSubRes.status).toBe(200);
    expect(
      ((await toggleSubRes.json()) as { result: { task: { subtasks: Array<{ done: boolean }> } } }).result.task
        .subtasks[0]!.done
    ).toBe(true);

    const syncCalRes = await bundle.app.request('/api/plugins/official.tasks/actions/sync_to_calendar', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ taskId }),
    });
    expect(syncCalRes.status).toBe(200);

    // 4. Global AI Workspace Copilot (Cross-plugin RAG with grounded citations)
    const copilotRes = await bundle.app.request('/api/copilot/ask', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ question: '量子引擎上线评审会有什么风险和待办？' }),
    });
    expect(copilotRes.status).toBe(200);
    const copilotBody = (await copilotRes.json()) as {
      answer: string;
      citations: Array<{ pluginId: string; title: string; route: string }>;
    };
    expect(copilotBody.answer).toContain('量子引擎');
    expect(copilotBody.citations.length).toBeGreaterThanOrEqual(1);
    expect(copilotBody.citations.some((c) => c.pluginId === 'official.minutes' || c.pluginId === 'official.docs')).toBe(
      true
    );

    // 5. Verify /api/health reports all 14 official plugins & 16 capabilities
    const healthRes = await bundle.app.request('/api/health');
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { enabledPlugins: string[]; capabilities: string[] };
    expect(health.enabledPlugins.length).toBeGreaterThanOrEqual(14);
    expect(health.enabledPlugins).toContain('official.base');
    expect(health.enabledPlugins).toContain('official.minutes');
    expect(health.capabilities).toContain('cap:base/v1');
    expect(health.capabilities).toContain('cap:minutes/v1');
  });
});
