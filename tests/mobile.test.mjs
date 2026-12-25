import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {startServer} from '../src/server.mjs';
import { createOfflineDemoProject } from '../src/project-store.mjs';
import {fileURLToPath} from 'node:url';

const slug='mobile-demo';
const cli=fileURLToPath(new URL('../bin/video-pub.mjs',import.meta.url));
test('offline mobile-push CLI, API, QR and browser lock',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'local-mobile-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const capture=path.join(root,'payload.json');
  const url='https://example.invalid/p/'+'a'.repeat(43);
  process.env.MOBILE_DROP_CLI=path.join(root,'stub.mjs');
  fs.writeFileSync(process.env.MOBILE_DROP_CLI,`import fs from 'node:fs';
    export function push(opts) {
      fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify(opts));
      return {url:${JSON.stringify(url)}};
    }`);
  await createOfflineDemoProject({rootDir:root,slug});
  const srv=await startServer({port:0,rootDir:root,studioOutputsDir:path.join(root,'empty')});
  t.after(()=>srv.close());
  const output=execFileSync(process.execPath,[cli,'mobile-push',slug,'--root-dir',root],{encoding:'utf8'});
  assert.equal(output.trim(),url);
  const payload=JSON.parse(fs.readFileSync(capture));
  assert.equal(payload.slug,slug);
  assert.match(payload.media[0],/9x16/);
  assert.ok(payload.title && payload.body && fs.existsSync(payload.cover));
  const post=(action,confirmed=true,origin=srv.url)=>fetch(srv.url+'/api/projects/'+slug+'/'+action,{
    method:'POST',headers:{'Content-Type':'application/json',Origin:origin},
    body:JSON.stringify({confirmedPrivacyCheck:confirmed})
  });
  assert.equal((await post('prepare-xhs-helper')).status,410);
  assert.equal((await post('prepare-xhs-helper',false)).status,410);
  assert.equal((await post('mobile-push',false)).status,400);
  assert.equal((await post('mobile-push',true,'https://example.invalid')).status,403);
  const result=await (await post('mobile-push')).json();
  assert.equal(result.url,url);
  assert.match(result.qr,/^data:image\/svg\+xml;base64,/);
  assert.deepEqual(JSON.parse(fs.readFileSync(capture)),payload);
});

test('old browser entry has no registered script or site permission',()=>{
  const dir=new URL('../extensions/xhs-video-helper/',import.meta.url);
  const manifest=JSON.parse(fs.readFileSync(new URL('manifest.json',dir)));
  assert.equal(manifest.background,undefined);
  assert.equal(manifest.content_scripts,undefined);
  assert.deepEqual(manifest.host_permissions,[]);
  const app=fs.readFileSync(new URL('../src/web/app.js',import.meta.url),'utf8');
  assert.doesNotMatch(app,/prepare-xhs-helper|XHS_HELPER_FILL/);
  assert.match(app,/mobile-push/);
});

test('优先竖屏，仅横屏仍允许取件，支持指定有效期', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mobile-video-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  await createOfflineDemoProject({rootDir:root,slug});
  const output=execFileSync(process.execPath,[cli,'check',slug,'--root-dir',root],{encoding:'utf8'});
  assert.match(output,/小红书（mobile-drop）/);
  const diagnosis=JSON.parse(execFileSync(process.execPath,[cli,'doctor','--root-dir',root,'--studio-dir',path.join(root,'empty')],{encoding:'utf8'}));
  assert.equal(diagnosis.xiaohongshu.automatic,false);
  assert.equal(diagnosis.xhsVideoHelper,undefined);
  const project=path.join(root,'projects',slug,'project.json');
  const capture=path.join(root,'stub.mjs');
  fs.writeFileSync(capture,"export function push(opts){return opts;}");
  process.env.MOBILE_DROP_CLI=capture;
  const {mobilePush}=await import('../src/mobile.mjs');
  assert.match((await mobilePush(root,slug)).media[0],/9x16/);
  const manifest=JSON.parse(fs.readFileSync(project));
  delete manifest.assets['video-portrait'];
  fs.writeFileSync(project,JSON.stringify(manifest));
  const p=await mobilePush(root,slug);
  assert.match(p.media[0],/16x9/);
  const result=JSON.parse(execFileSync(process.execPath,[cli,'mobile-push',slug,'--root-dir',root,'--json','--ttl-days','12'],{encoding:'utf8'}));
  assert.equal(result.ttlDays,12);
  assert.match(result.media[0],/16x9/);
});
