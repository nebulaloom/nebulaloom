import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('accepts only a single verified direct APK certificate in older and scheme-labelled apksigner output', () => {
  const script = readFileSync('scripts/verify-direct-apk.sh', 'utf8');
  const guard = script.slice(script.indexOf('if ! printf'), script.indexOf('META=$('));
  const cert = '02e8aa8a21081200f2f1bdecb177117684678605b515bb4e769480c1780784c8';
  expect(script).toContain(`CERT=${cert}`);
  expect(guard).toContain('certs != 1');
  const count = 'Number of signers: 1';
  const legacy = `Signer #1 certificate SHA-256 digest: ${cert}`;
  const scheme = `V3.0 Signer: certificate SHA-256 digest: ${cert}`;
  for (const row of [legacy, scheme]) {
    execFileSync('bash', ['-ec', guard], { env: { ...process.env, CERT: cert, SIG: `${count}\n${row}` } });
  }
  for (const SIG of ['', count, scheme, `${count}\n${legacy}\n${scheme}`, `Number of signers: 2\n${scheme}`,
    `${count}\n${scheme.replace(cert, 'f'.repeat(64))}`, `${count}\n${scheme.replace('certificate', 'public key')}`]) {
    expect(spawnSync('bash', ['-ec', guard], { env: { ...process.env, CERT: cert, SIG } }).status).not.toBe(0);
  }
});
