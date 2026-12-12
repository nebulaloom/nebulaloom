import { createRequire } from 'node:module';
import { decodePixels } from '../apps/web/src/lib/scanImage';
import { describe, expect, it } from 'vitest';
import { parseScan, teamQrValue, verifiedUser } from '../apps/web/src/lib/scan';

describe('scan trust boundary', () => {
  const code = 'NL-1234-ABCD';
  it('round trips local and federated team invitations without losing the destination', () => {
    expect(parseScan(teamQrValue(code))).toEqual({ kind: 'team', invite: code, domain: '' });
    for (const raw of [
      teamQrValue(code, 'work.test:8443'),
      `nl-fed://work.test:8443/${code}`,
      `${code}@work.test:8443`,
      `https://work.test:8443/?fedInvite=${code}`,
    ]) {
      expect(parseScan(raw)).toEqual({
        kind: 'team',
        invite: `${code}@work.test:8443`,
        domain: 'work.test:8443',
      });
    }
  });
  it('recognizes existing contact cards and explicit handles', () => {
    expect(parseScan(' nlc:@Alice@Example.org ')).toEqual({ kind: 'contact', handle: '@alice@example.org' });
    expect(parseScan('@alice')).toEqual({ kind: 'contact', handle: '@alice' });
  });
  it.each([
    '',
    'hello',
    'javascript:alert(1)',
    'https://other.test',
    `https://good.test@bad.test/?inviteCode=${code}`,
    `https://work.test/?inviteCode=${code}&autoFedJoin=1`,
    `https://work.test/?inviteCode=${code}&inviteCode=${code}`,
    `https://work.test/meeting?inviteCode=${code}`,
    'nlc:@alice@evil.test/path',
    'nlc:@alice@evil.test:99999',
    'nlc:@alice@bad..example',
    'nlc:@alice@local\n@bob',
    'x'.repeat(2000),
  ])('rejects unsupported or ambiguous input: %.40s', (raw) => expect(parseScan(raw)).toBeNull());
  it('never offers a request for an unverified, mismatched or self identity', () => {
    const user = { userId: 'id', handle: '@alice@work.test', displayName: 'Alice' };
    const lookup = { found: true, user };
    expect(verifiedUser(lookup, user.handle, 'other', 'work.test')).toEqual(user);
    expect(verifiedUser(lookup, '@alice', 'other', 'work.test')).toEqual(user);
    expect(verifiedUser(lookup, '@alice@other.test', 'other', 'work.test')).toBeNull();
    expect(verifiedUser(lookup, user.handle, 'id', 'work.test')).toBeNull();
    expect(verifiedUser({ ...lookup, found: false }, user.handle, 'other', 'work.test')).toBeNull();
  });
});

const qr = createRequire(new URL('../apps/web/package.json', import.meta.url))('qrcode');
it.each(['nlc:@alice@work.test', teamQrValue('NL-1234-ABCD', 'work.test')])(
  'decodes the generated QR for %s',
  (value) => {
    const { modules } = qr.create(value);
    const width = (modules.size + 8) * 5;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    for (let y = 0; y < modules.size * 5; y++) {
      for (let x = 0; x < modules.size * 5; x++) {
        const i = ((20 + y) * width + x + 20) * 4;
        if (modules.get(Math.floor(y / 5), Math.floor(x / 5))) data.fill(0, i, i + 3);
      }
    }
    expect(decodePixels({ data, width, height: width })).toBe(value);
  },
);
