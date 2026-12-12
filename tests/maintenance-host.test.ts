import {it,expect} from 'vitest';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
it('restores previous image after failed health probe, refuses unverified backups and preserves operator config',()=>{
 const dir=mkdtempSync(join(tmpdir(),'nl-upgrade-'));
 try {
  const env={...process.env,STACK_DIR:dir,PATH:dir+':'+process.env.PATH};
  const original='KEEP=yes\nNEBULALOOM_IMAGE=old:1\n';
  writeFileSync(join(dir,'.env'),original);
  writeFileSync(join(dir,'docker'),`#!/bin/sh
case "$1" in
 image) echo sha256:111;;
 inspect) echo sha256:999;;
 compose) echo "$NEBULALOOM_IMAGE" >> "$STACK_DIR/events";;
 exec) test -f "$STACK_DIR/healthy";;
esac\n`,{mode:0o700});
  writeFileSync(join(dir,'sleep'),'#!/bin/sh\nexit 0\n',{mode:0o700});
  const call=()=>spawnSync('bash',['deploy/cloud-ha/scripts/upgrade-cloud.sh','new:2'],{env}).status;
  expect(call()).not.toBe(0);expect(existsSync(join(dir,'events'))).toBe(false);
  const {mkdirSync}=require('node:fs');mkdirSync(join(dir,'scripts'));
  writeFileSync(join(dir,'scripts/backup-cloud.sh'),'#!/bin/sh\nexit 0\n',{mode:0o700});
  expect(call()).not.toBe(0);expect(readFileSync(join(dir,'events'),'utf8')).toBe('new:2\nsha256:999\n');
  expect(readFileSync(join(dir,'.env'),'utf8')).toBe(original);
  writeFileSync(join(dir,'healthy'),'ok');expect(call()).toBe(0);
  expect(readFileSync(join(dir,'.env'),'utf8')).toBe(original.replace('old:1','new:2'));
 } finally {rmSync(dir,{recursive:true,force:true})}
});
it('host executes only its selected image and ignores untrusted request contents',async()=>{
 const {mkdirSync}=await import('node:fs');const {spawn}=await import('node:child_process');
 const dir=mkdtempSync(join(tmpdir(),'nl-host-'));const queue=join(dir,'queue');mkdirSync(queue);mkdirSync(join(dir,'scripts'));
 try {
  writeFileSync(join(dir,'docker'),`#!/bin/sh
case "$1" in
 image) echo sha256:123;;
 exec) echo 1.7.0;;
esac\n`,{mode:0o700});
  writeFileSync(join(dir,'scripts/backup-cloud.sh'),'exit 0\n');
  writeFileSync(join(dir,'scripts/upgrade-cloud.sh'),'echo "$1" > "$STACK_DIR/chosen"\n');
  const child=spawn('bash',['deploy/cloud-ha/scripts/arm-upgrade.sh','app:1.8.0','1.8.0'],{env:{...process.env,STACK_DIR:dir,QUEUE_DIR:queue,PATH:dir+':'+process.env.PATH}});
  const finished=new Promise(resolve=>child.once('exit',resolve));
  try {
   for(let i=0;i<60&&!existsSync(join(queue,'approved.json'))&&child.exitCode===null;i++)await new Promise(r=>setTimeout(r,80));
   expect(existsSync(join(queue,'approved.json'))).toBe(true);
   const a=JSON.parse(readFileSync(join(queue,'approved.json'),'utf8'));expect(a.from).toBe('1.7.0');
   writeFileSync(join(queue,'request-'+a.nonce),'another-image:latest');
   expect(await finished).toBe(0);expect(readFileSync(join(dir,'chosen'),'utf8').trim()).toBe('app:1.8.0');
   expect(existsSync(join(queue,'approved.json'))).toBe(false);
  }finally{if(child.exitCode===null)child.kill()}
 }finally{rmSync(dir,{recursive:true,force:true})}
});
