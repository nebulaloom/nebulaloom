import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ledger = JSON.parse(readFileSync(new URL('../apps/mobile/android/version-codes.json', import.meta.url), 'utf8'));

// A version name can have several Play builds. Only the separately allocated
// direct code may appear in the GitHub APK or its updater manifest.
export function directVersionCode(raw, rows = ledger) {
  const version = raw.replace(/^v/i, '');
  let last = 0;
  const direct = new Map();
  for (const row of rows) {
    if (!['direct', 'play'].includes(row.channel) || !Number.isSafeInteger(row.code) ||
        row.code <= last || row.code > 2_100_000_000) throw new Error('Invalid or reused Android version code');
    if (row.channel === 'direct') {
      if (direct.has(row.version)) throw new Error('Duplicate direct Android release');
      direct.set(row.version, row.code);
    }
    last = row.code;
  }
  if (direct.has(version)) return direct.get(version);
  // Keep historical version-sync fixtures reproducible, but never guess a new allocation.
  const [major, minor, patch] = version.split('-')[0].split('.').map(Number);
  const legacy = major * 10000 + minor * 100 + patch;
  if (minor < 100 && patch < 100 && legacy < ledger[0].code) return Math.max(1, legacy);
  throw new Error(`Allocate a unique direct Android code for ${version} in version-codes.json first`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(directVersionCode(process.argv[2] || ''));
}
