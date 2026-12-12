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
