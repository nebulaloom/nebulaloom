import {existsSync,readFileSync,statSync} from 'node:fs';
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

// The host holds the reviewed image reference. The application can only signal a short-lived nonce.
export function approvedUpgrade(dir:string|undefined, version:string, target:string) {
  if(!dir) return null;
  const approval=readMetadata(dir,'approved.json');
  const remaining=Date.parse(String(approval?.expiresAt))-Date.now();
  if(!approval || approval.from!==version || approval.target!==target || !(remaining>0 && remaining<=900000) ||
     typeof approval.nonce!=='string'|| !/^[a-f0-9]{32}$/.test(approval.nonce))return null;
  const path=join(dir,`request-${approval.nonce}`);
  return {path,queued:existsSync(path)};
}
