import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';
import { dryRunSandboxedPlugin, loadSandboxedPluginModule } from '@nebulaloom/kernel';
import { extractPluginArtifact } from '@nebulaloom/harness';

describe('Coding-Agent Plugin Studio: Extractor, Dry-Run Verifier, SSE Stream & Revision Revert', () => {
  it('extractPluginArtifact rejects raw chain-of-thought prose and cleanly strips <think> + prose around JS fences', () => {
    // Exact failure shape when a reasoning model dumps thinking text instead of code
    const leakedReasoning = `That's nice - deterministic fallback so plugin works without AI.
Reminders: hooks.schedule every 60s? Provide hook registration: ctx.hooks.on('schedule.tick', handler).
Let's write \`setup(ctx)\`:
\`\`\`js
async setup(ctx) {
  ctx.actions.register('messages.ingest', handler);
}
\`\`\``;

    const bad = extractPluginArtifact(leakedReasoning);
    expect(bad.code).toBeNull();

    const goodOutput = `<think>Need isolated table collected_messages and a2ui/page-v1.</think>
已为你设计微信消息归档与 AI 汇总插件，支持文字/图片/视频/文件入库、检索与提醒。

\`\`\`javascript
module.exports = definePlugin({
  manifest: { id: 'studio.test-demo', name: 'Demo', version: '1.0.0', description: 'demo' },
  async setup(ctx) {}
});
\`\`\``;

    const ok = extractPluginArtifact(goodOutput);
    expect(ok.code).toContain('module.exports = definePlugin');
    expect(ok.code).not.toContain('<think>');
    expect(ok.code).not.toContain('已为你设计');
    expect(ok.explanation).toContain('微信消息归档');
    expect(ok.inlineReasoning).toContain('collected_messages');
  });

  it('dryRunSandboxedPlugin detects missing AI tool registrations and validates a2ui/page-v1 render_page', async () => {
    const brokenToolPluginSrc = `
      module.exports = definePlugin({
        manifest: {
          id: 'studio.broken-tool',
          name: 'Broken Tool Plugin',
          version: '1.0.0',
          description: 'Declares AI tool without registering it',
          category: 'custom',
          runtime: 'sandbox-worker',
          ui: { navItems: [{ id: 'nav_1', label: 'Broken', icon: 'sparkles', route: '/custom/studio.broken-tool', order: 60 }] },
          ai: {
            tools: [{ name: 'missing_tool', description: 'not registered', riskLevel: 'read', inputSchema: { type: 'object', properties: {} } }]
          }
        },
        async setup(ctx) {
          await ctx.db.exec('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY);');
          ctx.actions.register('render_page', async () => ({
            schemaVersion: 'a2ui/page-v1',
            pluginId: ctx.pluginId,
            title: 'Broken Tool Plugin',
            items: []
          }));
        }
      });
    `;

    const mod = loadSandboxedPluginModule(brokenToolPluginSrc, 'studio.broken-tool.js');
    const report = await dryRunSandboxedPlugin(mod);
    expect(report.ok).toBe(false);
    expect(report.setupOk).toBe(true);
    expect(report.renderPageOk).toBe(true);
    expect(report.tablesCreated).toContain('items');
    expect(report.errors.some((e) => e.includes('missing_tool'))).toBe(true);
  });

  it('streams Coding-Agent generation over /api/studio/generate/stream, validates, catches security injections, and reverts revision', async () => {
    const bundle = await createNebulaLoomServer({ dataDir: 'memory://' });
    try {
      const res = await bundle.app.request('/api/studio/generate/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt:
            '我需要你写一个插件，用于定期收集电脑微信的新对话消息。消息内容不限文字、图片、视频、文件等等，合理组织好。然后用户可以查看搜索，并让AI做内容分析汇总和提醒。',
        }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');

      const sseBody = await res.text();
      const events = sseBody
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => JSON.parse(l.slice(5).trim()) as { type: string; draft?: any });

      const doneEv = events.find((e) => e.type === 'done');
      expect(doneEv?.draft).toBeTruthy();
      expect(doneEv!.draft.status).toBe('validated');
      expect(doneEv!.draft.sandboxCompileOk).toBe(true);
      expect(doneEv!.draft.scanReport.passed).toBe(true);
      expect(doneEv!.draft.dryRunReport.ok).toBe(true);
      expect(doneEv!.draft.dryRunReport.renderPageOk).toBe(true);
      expect(doneEv!.draft.dryRunReport.registeredActions).toContain('ingest_message');
      expect(doneEv!.draft.dryRunReport.registeredTools).toContain('generate_digest');
      expect(doneEv!.draft.revisions.length).toBeGreaterThanOrEqual(1);

      const draftId = doneEv!.draft.draftId as string;

      // Inject forbidden process.env -> validate must catch & fail
      const badValidateRes = await bundle.app.request(`/api/studio/drafts/${draftId}/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceCode: `${doneEv!.draft.sourceCode}\n// bad: process.env.SECRET`,
        }),
      });
      expect(badValidateRes.status).toBe(200);
      const badJson = (await badValidateRes.json()) as { draft: any };
      expect(badJson.draft.status).toBe('draft');
      expect(badJson.draft.sandboxCompileOk).toBe(false);
      expect(badJson.draft.sandboxError).toContain('SEC-003');

      // Revert back to revision v1 -> passes all 3 gates again
      const revertRes = await bundle.app.request(`/api/studio/drafts/${draftId}/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1 }),
      });
      expect(revertRes.status).toBe(200);
      const revJson = (await revertRes.json()) as { draft: any };
      expect(revJson.draft.status).toBe('validated');
      expect(revJson.draft.sandboxCompileOk).toBe(true);
      expect(revJson.draft.dryRunReport.ok).toBe(true);
    } finally {
      await bundle.kernel.close();
    }
  });
});
