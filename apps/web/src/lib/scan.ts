export type ScanTarget =
  | { kind: 'team'; invite: string; domain: string }
  | { kind: 'project'; invite: string; domain: string }
  | { kind: 'contact'; handle: string };

function validDomain(domain: string) {
  const [host, port, ...extra] = domain.split(':');
  return (
    !extra.length &&
    (port === undefined || (/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535)) &&
    host.length <= 253 &&
    host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  );
}

export function teamQrValue(code: string, domain?: string) {
  return domain ? `https://${domain}/?inviteCode=${encodeURIComponent(code)}` : code;
}

export function projectQrValue(code: string, domain?: string) {
  return domain ? `https://${domain}/?projectInvite=${encodeURIComponent(code)}` : code;
}

// Deliberately narrower than the server's free-form invite parser. Never open a scanned URL.
export function parseScan(raw: string): ScanTarget | null {
  const text = raw.trim().toLowerCase();
  if (text.length > 512) return null;
  const card = /^(?:nlc:)?@([a-z0-9._-]{2,64})(?:@([^@]+))?$/.exec(text);
  if (card && (!card[2] || validDomain(card[2]))) {
    return { kind: 'contact', handle: text.replace(/^nlc:/, '') };
  }
  const projectLink =
    /^https?:\/\/([^/?#]+)\/?\?(?:projectinvite|projectcode)=([^&]+)$/.exec(text) ??
    /^nl-proj:\/\/([^/]+)\/(.+)$/.exec(text);
  if (projectLink) {
    const pCode = (projectLink[2] ?? '').toUpperCase();
    const pDomain = projectLink[1] ?? '';
    if (/^PRJ-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(pCode) && validDomain(pDomain)) {
      return { kind: 'project', invite: `${pCode}@${pDomain}`, domain: pDomain };
    }
    return null;
  }
  const link =
    /^https?:\/\/([^/?#]+)\/?\?(?:invitecode|fedinvite)=([^&]+)$/.exec(text) ??
    /^nl-fed:\/\/([^/]+)\/(.+)$/.exec(text);
  const bare = /^([^@]+)(?:@([^@]+))?$/.exec(text);
  const code = (link?.[2] ?? bare?.[1] ?? '').toUpperCase();
  const domain = link?.[1] ?? bare?.[2] ?? '';
  if (!link && /^PRJ-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) && (!domain || validDomain(domain))) {
    return { kind: 'project', invite: domain ? `${code}@${domain}` : code, domain };
  }
  if (!/^NL-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) || (domain && !validDomain(domain))) return null;
  return { kind: 'team', invite: domain ? `${code}@${domain}` : code, domain };
}

export interface ContactLookup {
  found: boolean;
  user?: { userId: string | null; handle: string; displayName: string };
  contactStatus?: string | null;
}

export function verifiedUser(result: ContactLookup, handle: string, selfId: string, home?: string) {
  const expected = handle.includes('@', 1) ? handle : `${handle}@${home || 'local'}`;
  const user = result.user;
  return result.found &&
    user &&
    user.userId !== selfId &&
    user.handle.toLowerCase() === expected.toLowerCase()
    ? user
    : null;
}
