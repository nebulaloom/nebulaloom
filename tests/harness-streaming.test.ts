import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

async function readSseEvents(res: Response): Promise<Array<Record<string, unknown>>> {
  const text = await res.text();
  const events: Array<Record<string, unknown>> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    events.push(JSON.parse(payload) as Record<string, unknown>);
  }
  return events;
}

describe('AI Studio / Harness Real-Time SSE Token Streaming', () => {
  it('streams demo engine responses incrementally as SSE text_delta + done events', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.im', 'official.oa-approval'],
    });
    try {
      const res = await bundle.app.request('/api/harness/chat/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: '你好，介绍一下你能做什么',
          modelId: 'builtin-demo',
        }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      expect(res.headers.get('x-accel-buffering')).toBe('no');

      const events = await readSseEvents(res);
      expect(events.some((e) => e.type === 'session')).toBe(true);
      const deltas = events.filter((e) => e.type === 'text_delta').map((e) => String(e.delta ?? ''));
      expect(deltas.length).toBeGreaterThan(2);
      const combined = deltas.join('');
      expect(combined).toContain('NebulaLoom');

      const doneEv = events.find((e) => e.type === 'done') as
        | { result?: { assistantMessage: string; session: { id: string } } }
        | undefined;
      expect(doneEv?.result?.session.id).toBeTruthy();
      expect(doneEv?.result?.assistantMessage).toContain('NebulaLoom');
    } finally {
      await bundle.kernel.close();
    }
  });

  it('streams OpenAI/DeepSeek reasoning_content, content tokens, and streamed tool_calls via SSE', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://mock-deepseek.local/v1/chat/completions') {
        const body = JSON.parse(String(init?.body || '{}')) as { stream?: boolean };
        expect(body.stream).toBe(true);

        const sseFrames = [
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '先分析' } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '用户请求' } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: '正在查询' } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: '当前审批单...' } }] })}\n\n`,
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_stream_1',
                      function: { name: 'official__oa-approval__list_approvals', arguments: '{' },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { arguments: '}' } }],
                },
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ];

        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const f of sseFrames) {
              controller.enqueue(encoder.encode(f));
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.im', 'official.oa-approval'],
    });
    try {
      const saveModelRes = await bundle.app.request('/api/harness/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'mock-ds-stream',
          name: 'Mock DeepSeek Stream',
          provider: 'deepseek',
          baseUrl: 'https://mock-deepseek.local/v1',
          model: 'deepseek-v4-pro',
          apiKey: 'sk-test',
          isDefault: true,
        }),
      });
      expect(saveModelRes.status).toBe(200);

      const res = await bundle.app.request('/api/harness/chat/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: '查一下审批列表',
          modelId: 'mock-ds-stream',
        }),
      });
      expect(res.status).toBe(200);

      const events = await readSseEvents(res);
      const reasoning = events
        .filter((e) => e.type === 'reasoning_delta')
        .map((e) => String(e.delta ?? ''))
        .join('');
      const text = events
        .filter((e) => e.type === 'text_delta')
        .map((e) => String(e.delta ?? ''))
        .join('');

      expect(reasoning).toBe('先分析用户请求');
      expect(text).toContain('正在查询当前审批单...');
      expect(events.some((e) => e.type === 'tool_start' && e.toolName === 'official.oa-approval.list_approvals')).toBe(true);
      expect(events.some((e) => e.type === 'tool_result' && e.status === 'executed')).toBe(true);
      const doneEv = events.find((e) => e.type === 'done') as
        | { result?: { executedTools: Array<{ toolName: string }> } }
        | undefined;
      expect(doneEv?.result?.executedTools[0]?.toolName).toBe('official.oa-approval.list_approvals');
    } finally {
      globalThis.fetch = origFetch;
      await bundle.kernel.close();
    }
  });
});
