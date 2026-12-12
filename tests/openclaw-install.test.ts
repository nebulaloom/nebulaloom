import { it, expect, vi } from 'vitest';
import { existsSync } from 'node:fs';
const file='../scripts/nebulaloom-setup.mjs';
async function setup(){expect(existsSync('scripts/nebulaloom-setup.mjs')).toBe(true);return import(file)}
it('only permits HTTPS sites or HTTP loopback and refuses credentials or command fragments',async()=>{
 const {site}=await setup();expect(site('https://example.com/')).toBe('https://example.com');expect(site('http://localhost:3100')).toBe('http://localhost:3100');
 for(const input of ['https://a:b@example.com','http://example.com','https://example.com/abc','https://example.com?x=y','https://x;echo','file:///tmp']) expect(()=>site(input)).toThrow();
});
it('checks bot identity before applying a narrowly scoped configuration via stdin, never command arguments',async()=>{
 const {connect}=await setup();const run=vi.fn(); const token='ocl_'+'A'.repeat(32);
 const fetcher=vi.fn(async()=>Response.json({ok:true,bot:{id:'bot_ocl_demo'}}));
 await connect('https://home.test',token,fetcher,run);
 expect(fetcher).toHaveBeenCalledWith('https://home.test/api/openclaw/v1/preflight',expect.objectContaining({redirect:'error',headers:{Authorization:`Bearer ${token}`}}));
 expect(run).toHaveBeenCalledTimes(2);
 expect(run.mock.calls[0][0]).toContain('--dry-run');expect(run.mock.calls[1][0]).toEqual(['config','patch','--stdin']);
 expect(JSON.parse(run.mock.calls[1][1])).toEqual({channels:{nebulaloom:{enabled:true,serverUrl:'https://home.test',botToken:token}}});
});
it('never writes config after rejection or malformed identity',async()=>{
 const {connect}=await setup();const run=vi.fn();for(const status of [401,200]) await expect(connect('https://home.test','ocl_'+'B'.repeat(32),async()=>Response.json({ok:true},{status}),run)).rejects.toThrow();expect(run).not.toHaveBeenCalled();
});
it('ships an offline archive with only the expected manifest and extension files',async()=>{
 const {readFileSync}=await import('node:fs'); const {execFileSync}=await import('node:child_process');
 const path='apps/web/public/downloads/nebulaloom-setup.mjs';expect(existsSync(path)).toBe(true);const text=readFileSync(path,'utf8');
 const data=Buffer.from(text.match(/const ARCHIVE = '([A-Za-z0-9+/=]+)'/)![1],'base64');
 expect(execFileSync('tar',['tzf','-'],{input:data,encoding:'utf8'}).trim().split('\n').sort()).toEqual(['package/README.md','package/openclaw.plugin.json','package/package.json','package/src/channel.mjs','package/src/index.mjs']);
});
it('offers an installer without placing tokens or shell syntax into the command',async()=>{
 const helper='../apps/web/src/lib/channelSetup';expect(existsSync('apps/web/src/lib/channelSetup.ts')).toBe(true);
 const {setupCommand}=await import(helper);
 expect(setupCommand('https://team.test:8443')).toBe('node nebulaloom-setup.mjs https://team.test:8443');
 for(const s of ['https://x;echo','https://test/$(echo)','http://example.com','https://token@site.test'])expect(setupCommand(s)).toBe('node nebulaloom-setup.mjs');
});
