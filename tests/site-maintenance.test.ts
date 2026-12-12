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
