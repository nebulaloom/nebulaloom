import { describe, expect, it } from 'vitest';
import { contactMutation, filterContacts, normalizeContacts } from '../apps/web/src/lib/addressBook';

const alice = {
  id: 'local-row', peerDisplayName: 'Alice 王', peerHandle: '@alice', peerUsername: 'alice',
  peerDomain: 'TEAM.example', remark: '项目联络人', note: 'request text',
};

describe('external address book', () => {
  it('searches name, handle, site and private remark, not request text', () => {
    for (const q of ['  ALIce 王 ', '@ALICE', 'team.Example', '联络', '  ']) {
      expect(filterContacts([alice], q)).toEqual([alice]);
    }
    expect(filterContacts([alice], 'request')).toEqual([]);
    expect(filterContacts([{ ...alice, remark: undefined }], '联络')).toEqual([]);
  });

  it('preserves legacy pending requests without offering unsupported writes', () => {
    expect(normalizeContacts({ accepted: [alice], pendingIncoming: [alice], pendingOutgoing: [alice] }))
      .toEqual({ accepted: [alice], incoming: [alice], outgoing: [alice], blocked: [], canManage: false });
  });

  it('prefers the new outgoing list even when empty and keeps blocked contacts separate', () => {
    expect(normalizeContacts({ pendingOutgoing: [alice], outgoing: [], blocked: [alice] }))
      .toEqual({ accepted: [], incoming: [], outgoing: [], blocked: [alice], canManage: true });
  });

  it('targets only the contact row and supports clearing a remark', () => {
    expect(contactMutation('remark', alice.id, '  朋友 ')).toEqual({ action: 'set_contact_remark', input: { contactId: alice.id, remark: '朋友' } });
    expect(contactMutation('remark', alice.id, '  ').input).toEqual({ contactId: alice.id, remark: '' });
    for (const op of ['remove', 'block', 'unblock'] as const) {
      expect(contactMutation(op, alice.id)).toEqual({ action: `${op}_contact`, input: { contactId: alice.id } });
    }
  });
});
