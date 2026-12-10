import { afterEach, describe, expect, it } from 'vitest';
import {
  buildResourceUri,
  domainEventMatches,
  parseResourceUri,
  type DocsCapabilityV1,
  type DomainEventEnvelope,
  type TasksCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';
import { computeNextCronDate, createWorkerSandboxedPlugin, NebulaLoomKernel } from '@nebulaloom/kernel';
import { createNebulaLoomServer, type ServerBundle } from '../packages/server/src/app.js';

describe('Plugin Collaboration Protocol v2: URI, Links, Multi-Provider SPI, Domain Events, Scheduler, Intents & Sandbox RPC', () => {
  const bundles: ServerBundle[] = [];
  const kernels: NebulaLoomKernel[] = [];

  afterEach(async () => {
    while (bundles.length > 0) {
      await bundles.pop()!.kernel.close();
    }
    while (kernels.length > 0) {
      await kernels.pop()!.close();
    }
  });

  it('validates canonical Resource URIs, domain event wildcard matching & 5-field UTC cron schedule math', () => {
    const uri = buildResourceUri({
      workspaceId: 'ws_default',
      pluginId: 'official.docs',
      entityType: 'document',
      entityId: 'doc_abc123',
    });
    expect(uri).toBe('nl://ws_default/official.docs/document/doc_abc123');
    expect(parseResourceUri(uri)).toEqual({
      uri,
      workspaceId: 'ws_default',
      pluginId: 'official.docs',
      entityType: 'document',
      entityId: 'doc_abc123',
    });
    expect(parseResourceUri('http://invalid')).toBeNull();
    expect(parseResourceUri('nl://ws/only-three/parts')).toBeNull();

    expect(domainEventMatches('*', 'docs.document.created')).toBe(true);
    expect(domainEventMatches('docs.*', 'docs.document.created')).toBe(true);
    expect(domainEventMatches('docs.document.*', 'docs.document.created')).toBe(true);
    expect(domainEventMatches('tasks.*', 'docs.document.created')).toBe(false);

    const base = new Date('2026-12-10T10:02:30.000Z');
    const next5 = computeNextCronDate('*/5 * * * *', base);
    expect(next5.toISOString()).toBe('2026-12-10T10:05:00.000Z');

    const nextDaily = computeNextCronDate('30 9 * * *', new Date('2026-12-10T10:00:00.000Z'));
    expect(nextDaily.toISOString()).toBe('2026-12-11T09:30:00.000Z');
  });

  it('supports multi-provider capability routing with priority ordering & automatic fallback on plugin disable', async () => {
    const kernel = new NebulaLoomKernel();
    kernels.push(kernel);
    await kernel.init();
    const owner = (await kernel.resolvePrincipal())!;

    const pLow = definePlugin({
      manifest: {
        id: 'test.rtc-low',
        name: 'Low Priority RTC',
        version: '1.0.0',
        description: 'Fallback RTC engine',
        runtime: 'in-process-trusted',
        provides: [{ capability: 'cap:rtc/v1' }],
      },
      setup(ctx) {
        ctx.capabilities.register(
          'cap:rtc/v1',
          { providerId: 'test.rtc-low', ping: () => 'low' },
          { priority: 10, providerKey: 'low-rtc' }
        );
      },
    });
    const pHigh = definePlugin({
      manifest: {
        id: 'test.rtc-high',
        name: 'High Priority P2P RTC',
        version: '1.0.0',
        description: 'Preferred P2P RTC engine',
        runtime: 'in-process-trusted',
        provides: [{ capability: 'cap:rtc/v1' }],
      },
      setup(ctx) {
        ctx.capabilities.register(
          'cap:rtc/v1',
          { providerId: 'test.rtc-high', ping: () => 'high' },
          { priority: 100, providerKey: 'p2p-rtc' }
        );
      },
    });

    await kernel.registerPlugin(pLow, { origin: 'local' });
    await kernel.registerPlugin(pHigh, { origin: 'local' });
    await kernel.enablePlugin('test.rtc-low', owner);
    await kernel.enablePlugin('test.rtc-high', owner);

    const active = kernel.getCapability<{ ping: () => string }>('cap:rtc/v1');
    expect(active?.ping()).toBe('high');
    expect(kernel.getCapabilities('cap:rtc/v1').map((p) => p.providerKey)).toEqual([
      'p2p-rtc',
      'low-rtc',
    ]);
    expect(
      kernel.getCapabilityByProvider<{ ping: () => string }>('cap:rtc/v1', 'low-rtc')?.ping()
    ).toBe('low');

    // Disabling high-priority provider seamlessly falls back to low-priority provider
    await kernel.disablePlugin('test.rtc-high', owner);
    expect(kernel.getCapability<{ ping: () => string }>('cap:rtc/v1')?.ping()).toBe('low');
  });

  it('wires official docs/tasks/im plugins with links graph, hydrated previews, domain events, intents, scheduler & strict workspace isolation', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.docs', 'official.tasks'],
    });
    bundles.push(bundle);

    // Register a lightweight automation subscriber plugin listening to docs.* and tasks.*
    const receivedEvents: DomainEventEnvelope[] = [];
    const jobRuns: Array<{ jobKey: string; workspaceId: string; payload: Record<string, unknown> }> = [];
    const observerPlugin = definePlugin({
      manifest: {
        id: 'test.interop-observer',
        name: 'Interop Observer',
        version: '1.0.0',
        description: 'Subscribes to domain events and registers a scheduled job',
        runtime: 'in-process-trusted',
      },
      setup(ctx) {
        ctx.domainEvents.on('docs.*', (ev) => {
          receivedEvents.push(ev);
        });
        ctx.domainEvents.on('tasks.*', (ev) => {
          receivedEvents.push(ev);
        });
        ctx.actions.register('schedule_test_job', async (payload, { principal }) => {
          return ctx.scheduler.schedule({
            jobKey: String(payload.jobKey || 'digest'),
            workspaceId: principal.workspaceId,
            delayMs: 0,
            payload: { note: String(payload.note || 'hello') },
            handler: (job) => {
              jobRuns.push({ jobKey: job.jobKey, workspaceId: job.workspaceId, payload: job.payload });
            },
          });
        });
      },
    });
    await bundle.kernel.registerPlugin(observerPlugin, { origin: 'local' });

    // Initialize Admin (ws_default) & create a second isolated workspace (Team Beta)
    const setupRes = await bundle.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'password123' }),
    });
    const adminToken = ((await setupRes.json()) as { session: { token: string } }).session.token;
    const adminPrincipal = (await bundle.kernel.resolvePrincipal(adminToken))!;
    await bundle.kernel.enablePlugin('test.interop-observer', adminPrincipal);

    // 1. Verify standard Capability SPIs are registered and discoverable via /api/interop/capabilities
    const capsRes = await bundle.app.request('/api/interop/capabilities', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(capsRes.status).toBe(200);
    const capsJson = (await capsRes.json()) as {
      capabilities: string[];
      providers: Array<{ capability: string; pluginId: string }>;
    };
    expect(capsJson.capabilities).toContain('cap:docs/v1');
    expect(capsJson.capabilities).toContain('cap:tasks/v1');
    expect(capsJson.capabilities).toContain('cap:messaging/v1');

    // 2. Verify UI Intents discovery for im.message
    const intentsRes = await bundle.app.request('/api/interop/intents?acceptsType=im.message', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(intentsRes.status).toBe(200);
    const intentsJson = (await intentsRes.json()) as {
      intents: Array<{ id: string; pluginId: string }>;
    };
    expect(intentsJson.intents.map((i) => i.id)).toEqual(
      expect.arrayContaining(['save_to_docs', 'create_task_from_resource'])
    );

    // 3. Create a Doc via cap:docs/v1 SPI, then create a Task linked to it via cap:tasks/v1 SPI
    const docsCap = bundle.kernel.getCapability<DocsCapabilityV1>('cap:docs/v1')!;
    const tasksCap = bundle.kernel.getCapability<TasksCapabilityV1>('cap:tasks/v1')!;

    const spaces = await docsCap.listSpaces('ws_default');
    expect(spaces.length).toBeGreaterThan(0);

    const createdDoc = await docsCap.createDocument({
      workspaceId: 'ws_default',
      spaceId: spaces[0]!.id,
      title: 'Q4 协同架构设计方案',
      contentMarkdown: '# 核心架构\n统一插件协同协议 v2',
      authorId: adminPrincipal.id,
      authorName: adminPrincipal.displayName,
    });
    expect(createdDoc.uri).toBe(`nl://ws_default/official.docs/document/${createdDoc.id}`);

    const createdTask = await tasksCap.createTask({
      workspaceId: 'ws_default',
      title: '评审 Q4 协同架构设计方案',
      creatorId: adminPrincipal.id,
      creatorName: adminPrincipal.displayName,
      sourceUri: createdDoc.uri,
    });
    expect(createdTask.uri).toBe(`nl://ws_default/official.tasks/task/${createdTask.id}`);

    // 4. Query bidirectional links from the Doc URI with hydrated EntityPreview cards!
    const linksRes = await bundle.app.request(
      `/api/interop/links?uri=${encodeURIComponent(createdDoc.uri)}&includePreviews=true`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    expect(linksRes.status).toBe(200);
    const linksJson = (await linksRes.json()) as {
      links: Array<{
        fromUri: string;
        toUri: string;
        relation: string;
        fromPreview?: { title: string; icon?: string } | null;
        toPreview?: { title: string; icon?: string } | null;
      }>;
    };
    expect(linksJson.links.length).toBeGreaterThanOrEqual(1);
    const edge = linksJson.links.find((l) => l.fromUri === createdTask.uri && l.toUri === createdDoc.uri);
    expect(edge).toBeDefined();
    expect(edge!.relation).toBe('generated_from');
    expect(edge!.fromPreview?.title).toBe('评审 Q4 协同架构设计方案');
    expect(edge!.toPreview?.title).toBe('Q4 协同架构设计方案');

    // 5. Verify durable domain events were captured both by live subscriber and /api/interop/events
    expect(receivedEvents.some((e) => e.type === 'docs.document.created')).toBe(true);
    expect(receivedEvents.some((e) => e.type === 'tasks.task.created')).toBe(true);

    const eventsRes = await bundle.app.request('/api/interop/events?typePrefix=tasks.', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(eventsRes.status).toBe(200);
    const eventsJson = (await eventsRes.json()) as { events: DomainEventEnvelope[] };
    expect(eventsJson.events.some((e) => e.resourceUri === createdTask.uri)).toBe(true);

    // 6. Verify persistent workspace-scoped scheduler runs due jobs & tracks runCount
    await bundle.kernel.invokeAction(
      'test.interop-observer',
      'schedule_test_job',
      { jobKey: 'digest_once', note: 'weekly-summary' },
      adminPrincipal
    );
    const executed = await bundle.kernel.scheduler.runDueJobsNow(new Date(Date.now() + 5000));
    expect(executed).toBe(1);
    expect(jobRuns).toHaveLength(1);
    expect(jobRuns[0]).toEqual({
      jobKey: 'digest_once',
      workspaceId: 'ws_default',
      payload: { note: 'weekly-summary' },
    });

    const jobsRes = await bundle.app.request('/api/interop/jobs', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const jobsJson = (await jobsRes.json()) as {
      jobs: Array<{ jobKey: string; status: string; runCount: number }>;
    };
    const digestJob = jobsJson.jobs.find((j) => j.jobKey === 'digest_once');
    expect(digestJob?.status).toBe('completed');
    expect(digestJob?.runCount).toBe(1);

    // 7. Strict cross-workspace isolation on /api/interop/links & /api/interop/preview
    const betaRes = await bundle.app.request('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'Team Beta' }),
    });
    expect(betaRes.status).toBe(201);
    // Admin is now switched into Team Beta -> accessing ws_default doc URI MUST be denied!
    const crossLinks = await bundle.app.request(
      `/api/interop/links?uri=${encodeURIComponent(createdDoc.uri)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    expect(crossLinks.status).toBe(403);

    const crossPreview = await bundle.app.request(
      `/api/interop/preview?uri=${encodeURIComponent(createdDoc.uri)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    expect(crossPreview.status).toBe(404);
  });

  it('bridges capabilities.call, links, domainEvents & scheduler safely into Worker-thread sandboxed plugins with User ∩ Plugin permission enforcement', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.docs'],
      useWorkerThreadsForUntrusted: true,
    });
    bundles.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    const sandboxCode = `
      definePlugin({
        manifest: {
          id: 'community.meeting-scribe',
          name: 'Sandboxed Meeting Scribe',
          version: '1.0.0',
          description: 'Creates docs via cap:docs/v1 RPC, links URIs, emits events & schedules jobs from an isolated worker thread',
          runtime: 'sandbox-worker',
          consumes: [{ capability: 'cap:docs/v1', required: true }],
          permissions: { declare: [], request: ['docs.write', 'docs.read'] },
        },
        setup(ctx) {
          ctx.actions.register('publish_minutes', async (payload, { principal }) => {
            const doc = await ctx.capabilities.call(
              'cap:docs/v1',
              'createDocument',
              [{
                workspaceId: principal.workspaceId,
                title: payload.title,
                contentMarkdown: payload.markdown,
                authorId: principal.id,
                authorName: principal.displayName,
              }],
              principal
            );
            const sourceUri = 'nl://' + principal.workspaceId + '/community.meeting-scribe/session/sess_1';
            const link = await ctx.links.link({
              fromUri: doc.uri,
              toUri: sourceUri,
              relation: 'minutes_of',
              label: payload.title,
              principal,
            });
            const ev = await ctx.domainEvents.emit({
              type: 'scribe.minutes.published',
              resourceUri: doc.uri,
              principal,
              data: { docId: doc.id, title: doc.title },
            });
            await ctx.scheduler.schedule({
              jobKey: 'followup_ping',
              workspaceId: principal.workspaceId,
              delayMs: 0,
              payload: { docId: doc.id },
              handler: async (job) => {
                await ctx.domainEvents.emit({
                  type: 'scribe.followup.triggered',
                  workspaceId: job.workspaceId,
                  data: { docId: job.payload.docId },
                });
              },
            });
            return { doc, link, eventId: ev.eventId };
          });
        },
      });
    `;

    const workerPlugin = createWorkerSandboxedPlugin(sandboxCode, { actionTimeoutMs: 4000 });
    await bundle.kernel.registerPlugin(workerPlugin, { origin: 'local' });

    // 1. Enable WITHOUT granting docs.write -> capability RPC must be blocked by User ∩ Plugin intersection!
    await bundle.kernel.enablePlugin('community.meeting-scribe', owner, {
      grantedPermissions: [],
    });
    await expect(
      bundle.kernel.invokeAction(
        'community.meeting-scribe',
        'publish_minutes',
        { title: 'Blocked Minutes', markdown: 'nope' },
        owner
      )
    ).rejects.toThrow(/docs\.write/);

    // 2. Re-enable WITH docs.write + docs.read -> full cross-thread interop succeeds!
    await bundle.kernel.disablePlugin('community.meeting-scribe', owner);
    await bundle.kernel.enablePlugin('community.meeting-scribe', owner, {
      grantedPermissions: ['docs.write', 'docs.read'],
    });

    const res = await bundle.kernel.invokeAction<{
      doc: { id: string; uri: string; title: string };
      link: { id: string; relation: string };
      eventId: string;
    }>(
      'community.meeting-scribe',
      'publish_minutes',
      { title: '沙箱插件生成的会议纪要', markdown: '# 决策\n批准协议 v2 上线' },
      owner
    );
    expect(res.doc.title).toBe('沙箱插件生成的会议纪要');
    expect(res.link.relation).toBe('minutes_of');

    // Verify scheduled job callback inside the Worker thread executes and emits its follow-up domain event!
    const ran = await bundle.kernel.scheduler.runDueJobsNow(new Date(Date.now() + 5000));
    expect(ran).toBe(1);
    const followupEvents = await bundle.kernel.listDomainEvents({
      workspaceId: 'ws_default',
      typePrefix: 'scribe.followup.',
    });
    expect(followupEvents).toHaveLength(1);
    expect(followupEvents[0]!.data.docId).toBe(res.doc.id);
  });
});
