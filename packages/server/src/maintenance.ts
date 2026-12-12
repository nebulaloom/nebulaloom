import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';

export const stableVersion = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

function readMetadata(dir:string|null, file:string) {
  if (!dir) return null;
  try {
    const path=join(dir,file);
    if(statSync(path).size>65536) return null;
    return JSON.parse(readFileSync(path,'utf8')) as Record<string,unknown>;
  } catch {return null;}
}

export function readSiteMetadata(dir:string|null) {
  const version = readMetadata(dir,'latest.json')?.version;
  const mirrorVersion = typeof version==='string' && stableVersion.test(version) ? version : null;
  const receipt=readMetadata(dir,'.backup-receipt.json');
  const when=typeof receipt?.verifiedAt==='string' ? Date.parse(receipt.verifiedAt) : NaN;
  const age=Date.now()-when;
  const kind=receipt?.kind;
  const bytes=receipt?.bytes;
  const backup=Number.isFinite(age) && age>=0 && typeof bytes==='number' && Number.isSafeInteger(bytes) && bytes>0 &&
    (kind==='pg_dump' || kind==='pglite_archive') ? {kind,bytes,verifiedAt:new Date(when).toISOString(),fresh:age<86400000} : null;
  return {mirrorVersion,backup};
}
