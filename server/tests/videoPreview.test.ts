import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

import {expect,it} from 'vitest';

it('真实 ffmpeg 预览：生成可播放副本与封面，保留整段时长并按所选区间截取衔接小样，不写回源片',async()=>{
  fs.mkdirSync('.data',{recursive:true});
  const temp=fs.mkdtempSync(path.resolve('.data/video-preview-'));
  const workspace=path.join(temp,'workspace');
  const project='预览测试剧目';
  const root=path.join(workspace,project);
  const rel='视频底片/任务01.mp4';
  const file=path.join(root,rel);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  execFileSync('ffmpeg',['-y','-loglevel','error','-f','lavfi','-i','testsrc2=size=320x180:rate=24:duration=1',
    '-f','lavfi','-i','sine=frequency=440:duration=1','-shortest','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',
    '-c:a','aac','-b:a','48k',file],{windowsHide:true,timeout:30000});
  process.env.MANJU_WORKSPACE_ROOT=workspace;
  process.env.MANJU_DATA_ROOT=path.join(temp,'runtime');
  fs.writeFileSync(path.join(root,'AGENTS.md'),'# 预览测试目录');
  const vr=await import('../src/domain/videoReview.js');
  const {VideoPreviewStore}=await import('../src/domain/videoPreview.js');
  const version=vr.videoVersion(root,rel);
  const full=vr.previewSpec(project,rel,version,1000,undefined,'clip');
  const range=vr.previewSpec(project,rel,version,1000,{startMs:250,endMs:750},'range');
  const sourceBefore=fs.statSync(file);
  const store=new VideoPreviewStore(path.join(temp,'cache'),()=>{},()=>{});
  store.ensure(full);store.ensure(range);
  const deadline=Date.now()+40000;
  while(Date.now()<deadline&&![full.id,range.id].every(id=>['ready','failed'].includes(store.status(id).state)))
    await new Promise(resolve=>setTimeout(resolve,120));
  const a=store.status(full.id),b=store.status(range.id);
  expect(a.state,JSON.stringify(a)).toBe('ready');
  expect(b.state,JSON.stringify(b)).toBe('ready');
  expect(a.durationMs!).toBeGreaterThan(850);
  expect(a.durationMs!).toBeLessThan(1150);
  expect(b.durationMs!).toBeGreaterThan(350);
  expect(b.durationMs!).toBeLessThan(800);
  const af=store.localFiles(full.id)!,bf=store.localFiles(range.id)!;
  expect(fs.statSync(af.mp4).size).toBeGreaterThan(1000);
  expect(fs.readFileSync(af.cover).subarray(0,3).toString('hex')).toBe('ffd8ff');
  expect(fs.statSync(bf.mp4).size).toBeGreaterThan(500);
  expect(sourceBefore.size).toBe(fs.statSync(file).size);
  const after=fs.statSync(file);
  expect(after.mtimeMs).toBe(sourceBefore.mtimeMs);
});
