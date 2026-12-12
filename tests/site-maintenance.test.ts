import { it, expect } from 'vitest';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createNebulaLoomServer } from '@nebulaloom/server';
it('checks server upgrade compatibility and private backup receipts without disclosing paths or accepting client-supplied evidence',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'nl-maintenance-'));
 const {app,kernel}=await createNebulaLoomServer({autoEnablePlugins:['official.auth-org','official.im'],clientUpdateDir:dir,coreVersion:'1.3.0'});
 try {
  const path='/api/admin/server-update/check';
  expect((await app.request(path)).status).toBe(401);
  const setup=await app.request('/api/auth/setup-admin',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',displayName:'Admin',password:'TestOnly123456!'})});
  const token=(await setup.json() as any).session.token;
  const get=(v:string)=>app.request(path+'?target='+encodeURIComponent(v),{headers:{authorization:`Bearer ${token}`}});
  expect((await get('latest;bad')).status).toBe(400);
  const res=await get('1.4.0');expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({version:'1.3.0',target:'1.4.0',backup:null,canApply:false,upgradeAvailable:true});
  writeFileSync(join(dir,'.backup-receipt.json'),JSON.stringify({verifiedAt:new Date().toISOString(),kind:'pg_dump',bytes:100,privatePath:'private-data'}));
  const info=await (await get('1.2.0')).json();expect(info).toMatchObject({backup:{kind:'pg_dump',fresh:true},upgradeAvailable:false});
  expect(JSON.stringify(info)).not.toContain('private-data');
  expect((await app.request('/updates/.backup-receipt.json')).status).not.toBe(200);
  writeFileSync(join(dir,'.backup-receipt.json'),JSON.stringify({verifiedAt:'2000-01-01T00:00:00Z',kind:'pg_dump',bytes:100}));
  expect(await (await get('2.0.0')).json()).toMatchObject({backup:{fresh:false},majorChange:true});
 } finally {await kernel.close();rmSync(dir,{recursive:true,force:true})}
});
it('accepts only a fresh host-approved upgrade once, without exposing the host path',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'nl-approval-'));
 const {app,kernel}=await createNebulaLoomServer({autoEnablePlugins:['official.auth-org'],clientUpdateDir:dir,upgradeQueueDir:dir,coreVersion:'1.7.0'});
 try {
  const setup=await app.request('/api/auth/setup-admin',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',displayName:'Admin',password:'TestOnly123456!'})});
  const token=(await setup.json() as any).session.token;
  const headers={authorization:`Bearer ${token}`,'content-type':'application/json'};
  const apply=(target:string)=>app.request('/api/admin/server-update/apply',{method:'POST',headers,body:JSON.stringify({target,confirm:target})});
  const get=async()=> (await app.request('/api/admin/server-update/check?target=1.8.0',{headers})).json();
  expect((await apply('1.8.0')).status).toBe(409);
  const approval={from:'1.7.0',target:'1.8.0',expiresAt:new Date(Date.now()+120000).toISOString(),nonce:'a'.repeat(32)};
  writeFileSync(join(dir,'approved.json'),JSON.stringify(approval));
  expect(await get()).toMatchObject({canApply:false});
  writeFileSync(join(dir,'.backup-receipt.json'),JSON.stringify({verifiedAt:new Date().toISOString(),kind:'pg_dump',bytes:100}));
  const report=await get();expect(report).toMatchObject({canApply:true});expect(JSON.stringify(report)).not.toContain(approval.nonce);
  expect((await apply('1.9.0')).status).toBe(409);
  const results=await Promise.all([apply('1.8.0'),apply('1.8.0')]);expect(results.map(x=>x.status).sort()).toEqual([202,409]);
  expect(await get()).toMatchObject({canApply:false,queued:true});
 }finally{await kernel.close();rmSync(dir,{recursive:true,force:true})}
});
