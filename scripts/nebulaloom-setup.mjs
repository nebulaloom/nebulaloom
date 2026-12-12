// Run on the OpenClaw host. The distribution embeds the local plugin; no package registry required.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
const ARCHIVE = '';
export function site(raw) {
  const url = new URL(raw);
  if (!/^[a-z0-9.-]+$/i.test(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname)))) {
    throw new Error('Only HTTPS site origins and HTTP localhost are supported.');
  }
  return url.origin;
}
export async function connect(origin, token, request, run) {
  const serverUrl = site(origin);
  if (!/^ocl_[a-zA-Z0-9_-]{32}$/.test(token)) throw new Error('Token format invalid');
  const response = await request(serverUrl + '/api/openclaw/v1/preflight', {
    headers: {Authorization:`Bearer ${token}`}, redirect:'error', signal:AbortSignal.timeout(12000),
  });
  if (!response.ok || !(await response.json()).bot?.id) throw new Error('Bot verification failed');
  const patch = JSON.stringify({channels:{nebulaloom:{enabled:true,serverUrl,botToken:token}}});
  run(['config','patch','--stdin','--dry-run'],patch);
  run(['config','patch','--stdin'],patch);
}
function cli(args,input,interactive=false) {
  const win=process.platform==='win32';
  if (win && args.some(a=>/[&|<>%"^!`\r\n]/.test(a))) throw new Error('Unsupported CLI path');
  const proc=spawnSync(win?'openclaw.cmd':'openclaw',win?args.map(a=>`"${a}"`):args,{
    shell:win,stdio:interactive?'inherit':'pipe',input,encoding:'utf8',windowsHide:true,
  });
  if (proc.status!==0) throw new Error(`OpenClaw ${args[0]} ${args[1]} failed`);
  return proc.stdout;
}
async function ask(prompt,hidden=false) {
  const output=new Writable({write(chunk,enc,cb){if(!hidden)process.stdout.write(chunk);cb()}});
  const rl=createInterface({input:process.stdin,output,terminal:true});
  process.stdout.write(prompt);
  try {return (await rl.question('')).trim()} finally {rl.close();if(hidden)process.stdout.write('\n')}
}
async function main(){
  if (!process.stdin.isTTY || !ARCHIVE) throw new Error('Use the downloaded installer in an interactive terminal.');
  const origin=site(process.argv[2] || await ask('站点地址 / HTTPS site: '));
  cli(['--version']);
  const inventory=JSON.parse(cli(['plugins','list','--json']));
  if(!Array.isArray(inventory.plugins)) throw new Error('Cannot read plugin list');
  const plugin=inventory.plugins.find(p=>p.id==='nebulaloom');
  if(!plugin){
    const dir=mkdtempSync(join(tmpdir(),'nebulaloom-'));
    try {
      const file=join(dir,'nebulaloom.tgz');
      writeFileSync(file,Buffer.from(ARCHIVE,'base64'),{mode:0o600});
      cli(['plugins','install',file],undefined,true);
    } finally {rmSync(dir,{recursive:true,force:true})}
  } else if(plugin.enabled===false){
    cli(['plugins','enable','nebulaloom'],undefined,true);
  }
  let current;
  try {current=JSON.parse(cli(['config','get','channels.nebulaloom','--json']))} catch { /* first install */ }
  if(Object.keys(current?.accounts||{}).length) throw new Error('Multiple accounts: use advanced configuration.');
  console.log(`目标站点 / Site: ${origin}\n仅更新 channels.nebulaloom 默认机器人 / Sets the default NebulaLoom bot. Existing default credentials will be replaced.`);
  if ((await ask('确认站点并继续？ / Confirm site and continue? [y/N] ')).toLowerCase()!=='y') return;
  const token=await ask('粘贴机器人 Token（不回显）/ Paste bot token (hidden): ',true);
  await connect(origin,token,fetch,cli);
  console.log('已验证机器人并保存配置。请返回团队查看在线状态；若仍离线，待任务结束后重启网关。\nBot verified. Check status in NebulaLoom. Restart the gateway when idle if needed.');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(e=>{console.error('安装未完成 / Setup incomplete:',e.message);process.exitCode=1});
}
