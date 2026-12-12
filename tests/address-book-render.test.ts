import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { ExternalContactList } from '../apps/web/src/components/ExternalContactList';

// React belongs to the web workspace, not the root test package.
const webRequire = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { createElement } = webRequire('react');
const { renderToStaticMarkup } = webRequire('react-dom/server');
let en = false;
vi.mock('../apps/web/src/i18n', () => ({ useI18n: () => ({ l: (zh: string, english: string) => en ? english : zh }) }));

const props = {
  accepted: [{ id: 'friend', peerDisplayName: 'Alice', peerHandle: '@alice', remark: '同事' }],
  outgoing: [{ id: 'sent', peerDisplayName: 'Bob', peerHandle: '@bob', note: 'hello' }],
  blocked: [{ id: 'blocked', peerDisplayName: 'Carol', peerHandle: '@carol' }],
  query: '', canManage: true, onChat: vi.fn(), onChange: vi.fn(),
};

describe('external contact sidebar', () => {
  it('renders the real identity alongside the remark and keeps chat exclusive to friends', () => {
    en = false;
    const html = renderToStaticMarkup(createElement(ExternalContactList, props));
    for (const label of ['同事', 'Alice', '已发出的申请', '@bob', 'hello', '黑名单', '@carol', '解除拉黑']) expect(html).toContain(label);
    expect(html.match(/私聊/g)).toHaveLength(1);
  });

  it('supports English and hides unavailable blacklist functionality on old servers', () => {
    en = true;
    const html = renderToStaticMarkup(createElement(ExternalContactList, { ...props, canManage: false }));
    expect(html).toContain('Sent requests');
    expect(html).toContain('Update the server');
    expect(html).not.toContain('Blocked contacts');
    expect(html).not.toContain('@carol');
  });
});
