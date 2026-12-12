export interface ExternalContactItem {
  id: string;
  peerHandle: string;
  peerUsername: string;
  peerDomain: string;
  peerDisplayName: string;
  note?: string;
  remark?: string;
  isRemote?: boolean;
}

export interface ContactLists {
  accepted?: ExternalContactItem[];
  pendingIncoming?: ExternalContactItem[];
  pendingOutgoing?: ExternalContactItem[];
  outgoing?: ExternalContactItem[];
  blocked?: ExternalContactItem[];
}

export function normalizeContacts(data: ContactLists) {
  return {
    accepted: data.accepted ?? [],
    incoming: data.pendingIncoming ?? [],
    outgoing: data.outgoing ?? data.pendingOutgoing ?? [],
    blocked: data.blocked ?? [],
    // Older servers support remove_contact, but not remarks or blocking.
    canManage: Array.isArray(data.blocked),
  };
}

export function filterContacts(contacts: ExternalContactItem[], query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return contacts;
  return contacts.filter((c) =>
    [c.peerDisplayName, c.peerUsername, c.peerHandle, c.peerDomain, c.remark]
      .some((field) => field?.toLowerCase().includes(q))
  );
}

export type ContactOperation = 'remark' | 'remove' | 'block' | 'unblock';

export function contactMutation(operation: ContactOperation, contactId: string, remark = '') {
  return operation === 'remark'
    ? { action: 'set_contact_remark', input: { contactId, remark: remark.trim() } }
    : { action: `${operation}_contact`, input: { contactId } };
}
