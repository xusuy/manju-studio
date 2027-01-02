import http from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import request from 'supertest';
import { beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { MediaVersionManifest } from '@manju/shared';

vi.mock('node:child_process',async importOriginal=>({
  ...await importOriginal<typeof import('node:child_process')>(),spawn:vi.fn()
}));
fs.mkdirSync('.data',{recursive:true});
const root = fs.mkdtempSync(path.resolve('.data/versions-'));
const data = path.join(root,'.runtime');
process.env.MANJU_WORKSPACE_ROOT=root;
process.env.MANJU_DATA_ROOT=data;
const seasonId='第01季_试验',episodeId='第01集',taskNo='03';
const episodeDir='分季生产/'+seasonId+'/分集产出/'+episodeId;
const videoDir=episodeDir+'/视频底片';
const log=videoDir+'/HappyWan任务记录.json';
const prompt=episodeDir+'/第01集_HappyWan提示词.md';
const asset='共享资产库/03_常驻场景母图/桥.png';
const script='工具/HappyWan视频生成客户端.py';
const png=Buffer.from('89504e470d0a1a0a00','hex'),jpeg=Buffer.from('ffd8ff00','hex');
const mp4=Buffer.from('000000146674797069736f6d','hex');
const source=['### 任务 03｜[镜01] 后缀','时长 4 秒 分辨率 720P','- @图片1：桥.png','~~~text','正文 @图片1','~~~',
  '### 任务 04｜[02+镜03]','### SKIP [镜04]'].join('\r\n').replaceAll('~~~',String.fromCharCode(96).repeat(3));
const digest=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const task={seasonId,episodeId,taskNo};
const runs='/api/agents/runs';
let api:ReturnType<typeof request>,projectId:string,base:string,versions:string,episode:string;
const file=(rel:string)=>path.join(root,projectId,rel);
function write(rel:string,content:Buffer|string) {
  fs.mkdirSync(path.dirname(file(rel)),{recursive:true});
  fs.writeFileSync(file(rel),content);
}
const read=(rel:string)=>fs.readFileSync(file(rel),'utf8');
const upload=(query:Record<string,string>,bytes:Buffer)=>api.post(versions+'/upload').query(query).type('application/octet-stream').send(bytes);
const estimate=()=>api.post(episode+'/happywan/estimate').send({taskNo,seed:17,resolution:'720p'});
const run=(extra:object={})=>api.post(runs).send({projectId,seasonId,episodeId,step:1,mode:'cli',taskKind:'video_gen',happywanTaskNo:taskNo,...extra});
const stream=(id:string)=>api.get(runs+'/'+id+'/stream').expect(200);
function child() {
  const proc=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn()});
  proc.kill.mockImplementation(()=>proc.emit('close',null));
  return proc;
}
type Child=ReturnType<typeof child>;
function mockSpawn(handle:(proc:Child,args:string[],cmd:string)=>void) {
  vi.mocked(spawn).mockImplementation((cmd,args)=>{
    const proc=child();
    setImmediate(()=>handle(proc,args as string[],cmd));
    return proc as unknown as ReturnType<typeof spawn>;
  });
}
function python(generated?:(proc:Child,dir:string)=>void,size=12) {
  write(script,'# HappyWan metaso.cn');
  mockSpawn((proc,args)=>{
    if (args.includes('--dry-run')) proc.stdout.write('请求体 '+size+' MiB\n');
    else if (args[1]==='estimate') proc.stdout.write('预估积分: 6.5\n');
    else return generated!(proc,args[args.indexOf('--output-dir')+1]);
    proc.emit('close',0);
  });
}
let createApp:typeof import('../src/index.js').createApp;
beforeAll(async()=>{
  ({createApp}=await import('../src/index.js'));
  fs.mkdirSync(data,{recursive:true});
  fs.writeFileSync(path.join(data,'agent-profiles.json'),JSON.stringify([
    {id:'artist',name:'Codex',runnerType:'codex',role:'image_gen',enabled:true,argsTemplate:['exec','-']}
  ]));
});
let seq=0;
beforeEach(()=>{
  vi.stubEnv('METASO_API_KEY','offline-test-value');
  projectId='p'+(++seq);
  base='/api/projects/'+projectId;
  versions=base+'/versions';
  episode=base+'/seasons/'+encodeURIComponent(seasonId)+'/episodes/'+encodeURIComponent(episodeId);
  write('AGENTS.md','规则');
  write(asset,png);
  write(prompt,source);
  write(episodeDir+'/第01集_分镜表.md',['01','镜02','03','04'].map(n=>'|'+n+'|0|1|近|无|动作|无|无|A|').join('\n'));
  api=request(createApp());
});
afterEach(()=>{
  vi.restoreAllMocks();
  vi.mocked(spawn).mockReset();
  vi.unstubAllEnvs();
});

it('隐式版本不落盘，按完整文件名归档，切换和删除受保护',async()=>{
  const q={relPath:asset};
  const initial=(await api.get(versions).query(q).expect(200)).body.data;
  expect(initial.versions[0]).toMatchObject({versionNo:1,source:'original',isActive:true});
  expect(fs.existsSync(path.join(path.dirname(file(asset)),'.versions'))).toBe(false);
  await api.delete(versions).send({...q,versionId:initial.activeVersionId}).expect(400);
  const updated=Buffer.concat([png,Buffer.from('new')]);
  const m:MediaVersionManifest=(await upload(q,updated).expect(200)).body.data;
  expect(m.versions).toHaveLength(2);
  expect(m.versions[0].relPath).toMatch(/\.versions\/桥\.png\/v001_\d{8}_\d{6}_[a-f0-9]{4}\.png$/);
  expect(fs.readFileSync(file(m.versions[0].relPath))).toEqual(png);
  expect(fs.readFileSync(file(asset))).toEqual(updated);
  await api.delete(versions).send({...q,versionId:m.activeVersionId}).expect(400);
  const first=m.versions[0].versionId;
  await api.post(versions+'/activate').send({...q,versionId:first}).expect(200);
  expect(fs.readFileSync(file(asset))).toEqual(png);
  await api.delete(versions).send({...q,versionId:m.activeVersionId}).expect(200);
  expect(fs.existsSync(file(m.versions[1].relPath))).toBe(false);
  const assets=(await api.get(base+'/assets')).body.data.scenes;
  expect(assets).toHaveLength(1);
  expect(assets[0]).toMatchObject({versionCount:1,activeVersionNo:1,url:expect.stringMatching(/\?v=\d+/)});
});

it('图片头、原扩展名、上传扩展名一致，允许 JPEG 与 WEBP',async()=>{
  await upload({relPath:asset},jpeg).expect(400);
  await upload({relPath:asset,fileName:'x.jpg'},png).expect(400);
  await upload({relPath:asset.replace('.png','.jpg')},jpeg).expect(200);
  await upload({relPath:asset.replace('.png','.webp')},Buffer.from('RIFF1234WEBP')).expect(200);
  await upload(task,png).expect(400);
  await upload({relPath:videoDir+'/散片.mp4'},mp4).expect(200);
  expect(fs.existsSync(file(videoDir+'/.versions/散片.mp4/manifest.json'))).toBe(true);
});
it.each(['规则库/a.png','共享资产库/04_角色音色母带/a.png',asset+'/../a.png',videoDir+'/a.png',asset.replace('桥','.versions/桥')])
  ('拒绝白名单外 %s',async relPath=>{await upload({relPath},png).expect(403);});
it.each(['a/.versions/a.json','a\\.VERSIONS\\a.md',log])('拒绝通用写入 %s',async relPath=>{
  await api.put(base+'/file').send({relPath,content:'{}'}).expect(403);
});
it('损坏的任务记录不被覆盖，主文件不变',async()=>{
  write(log,'{');
  write(videoDir+'/任务03_old.mp4',mp4);
  await upload(task,mp4).expect(400);
  expect(read(log)).toBe('{');
  expect(fs.readdirSync(file(videoDir))).toHaveLength(2);
});
it('接管全部旧底片，投影上传记录后可恢复旧元数据，保留其他任务',async()=>{
  const a='任务03_480p.mp4',b='任务03_720p.mp4';
  write(videoDir+'/'+a,mp4);
  write(videoDir+'/'+b,Buffer.concat([mp4,png]));
  const old={output_file:b,task_id:'remote',duration:4,usage:10};
  write(log,JSON.stringify({'03':old,'04':{task_id:'other'}}));
  const m:MediaVersionManifest=(await upload({...task,resolution:'1080p',note:'手工'},mp4).expect(200)).body.data;
  expect(m.versions.map(v=>v.mainFileName)).toEqual([a,b,'任务03_1080p.mp4']);
  expect(m.versions.every(v=>v.relPath.includes('/.versions/任务03/v'))).toBe(true);
  expect(JSON.parse(read(log))).toEqual({'任务03_1080p':{output_file:'任务03_1080p.mp4',source:'upload',note:'手工',resolution:'1080p'},'04':{task_id:'other'}});
  expect(fs.readdirSync(file(videoDir)).filter(n=>n.endsWith('.mp4'))).toEqual(['任务03_1080p.mp4']);
  await api.post(versions+'/activate').send({...task,versionId:m.versions[1].versionId}).expect(200);
  expect(JSON.parse(read(log))['任务03_720p']).toEqual(old);
  const report=(await api.post(episode+'/validate/happywan').send({})).body.data;
  expect(report.tasks[0]).toMatchObject({videoRelPath:videoDir+'/'+b,videoPosterUrl:expect.stringContaining('&poster=1'),
    videoVersionCount:3,activeVersionNo:2,videoDurationSec:4,promptText:'正文 @图片1',shotNos:['镜01']});
});
it('模拟 manifest 替换失败时回滚主图',async()=>{
  const rename=fs.renameSync;
  vi.spyOn(fs,'renameSync').mockImplementation((a,b)=>{
    if (String(b).endsWith('manifest.json')) throw new Error('test write failure');
    rename(a,b);
  });
  await upload({relPath:asset},Buffer.concat([png,png])).expect(500);
  expect(fs.readFileSync(file(asset))).toEqual(png);
  expect((await api.get(versions).query({relPath:asset})).body.data.versions).toHaveLength(1);
  expect(fs.readdirSync(path.join(path.dirname(file(asset)),'.versions','桥.png'))).toEqual([]);
});
it('413 不被转成 400',async()=>{
  await api.put(base+'/file').send({relPath:'a.md',content:'x'.repeat(110000)}).expect(413);
});

it('映射强制哈希、禁止清空、非法镜号及 SKIP，保留正文、换行和基线',async()=>{
  const patch=(shotNos:string[],expectedSha256?:string)=>api.patch(episode+'/happywan/mapping').send({taskNo,shotNos,expectedSha256});
  await patch(['02']).expect(400);
  await patch(['02'],'old').expect(409);
  for (const shots of [[],['镜02','03'],['04'],['99'],['2x']]) await patch(shots,digest(source)).expect(400);
  const state=path.join(data,'projects',projectId,'state.json');
  fs.mkdirSync(path.dirname(state),{recursive:true});
  const baseline=JSON.stringify({S01E01:{baselines:{5:{original:'keep'}}}});
  fs.writeFileSync(state,baseline);
  const result=(await patch(['2','镜01','02'],digest(source)).expect(200)).body.data;
  expect(read(prompt)).toBe(source.replace('[镜01]','[镜01+镜02]').replace('[02+镜03]','[镜03]'));
  expect(result.sha256).toBe(digest(read(prompt)));
  expect(result.report.tasks[0].shotNos).toEqual(['镜01','镜02']);
  expect(fs.readFileSync(state,'utf8')).toBe(baseline);
});

it('脚本缺失、签名错误、重复号、SKIP 均不能触发估价',async()=>{
  expect((await estimate().expect(200)).body.data).toMatchObject({scriptExists:false,ready:false});
  write(script,'# HappyWan');
  await estimate().expect(400);
  write(script,'# HappyWan metaso.cn');
  for (const taskNo of ['SKIP','3','03,04','05']) await api.post(episode+'/happywan/estimate').send({taskNo}).expect(400);
  write(prompt,source+'\n### 任务03 [镜05]');
  await estimate().expect(400);
  expect(spawn).not.toHaveBeenCalled();
});
it('压缩后精确字节数优先于客户端四舍五入的 MiB，沿用确认种子',async()=>{
  write(script,'# HappyWan metaso.cn');
  mockSpawn((proc,args)=>{
    proc.stdout.write('[Studio PNG] before=69000000 after=67108865 changed=1 hits=0\n请求体:64.00 MiB\n');
    proc.emit('close',1);
  });
  const result=(await estimate().expect(200)).body.data;
  const args=vi.mocked(spawn).mock.calls[0][1] as string[];
  expect(args.slice(-3)).toEqual(['--seed','17','--dry-run']);
  expect(result.ready).toBe(false);
  expect(result.payloadSizeMb).toBeGreaterThan(64);
  expect(result.summary).toContain('自动无损压缩后仍超限');
  expect(result.confirmToken).toBeUndefined();
  expect(spawn).toHaveBeenCalledTimes(1);
});
it('缺素材、超出 64 MiB、占位密钥均不签发凭证',async()=>{
  python(undefined,64.1);
  expect((await estimate()).body.data.ready).toBe(false);
  python();
  write(prompt,source.replace('桥.png','缺.png'));
  expect((await estimate()).body.data).toMatchObject({ready:false,missingAssets:['缺.png']});
  write(prompt,source);
  vi.stubEnv('METASO_API_KEY','your_api_key_here');
  const r=(await estimate()).body.data;
  expect(r.apiKeyConfigured).toBe(false);
  expect(r.confirmToken).toBeUndefined();
  expect(vi.mocked(spawn).mock.calls.every(c=>c[1]?.includes('--dry-run'))).toBe(true);
});
it('演练只执行 dry-run，响应为完整记录，CLI 不允许无确认',async()=>{
  python();
  await run().expect(409);
  const record=(await run({mode:'dry-run'}).expect(200)).body.data;
  expect(record).toMatchObject({projectId,step:1,taskKind:'video_gen',happywanTaskNo:taskNo,episodeKey:'S01E01',
    status:'running',startedAt:expect.any(String),engineLabel:'HappyWan'});
  expect((await stream(record.runId)).text).toContain('预检通过');
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(vi.mocked(spawn).mock.calls[0][1]).toContain('--dry-run');
});
it.each(['prompt','asset','seed','resolution','expired'])('确认绑定变化拒绝提交 %s',async kind=>{
  python();
  const {confirmToken,expiresAt}=(await estimate().expect(200)).body.data;
  expect(confirmToken).toBeTruthy();
  if (kind==='prompt') write(prompt,source+' ');
  if (kind==='asset') write(asset,Buffer.concat([png,png]));
  if (kind==='expired') vi.spyOn(Date,'now').mockReturnValue(Date.parse(expiresAt)+1);
  const changed={happywanSeed:kind==='seed'?18:17,happywanResolution:kind==='resolution'?'480p':'720p'};
  expect((await run({...changed,confirmToken}).expect(409)).body.error.code).toBe('FILE_CONFLICT');
  expect(spawn).toHaveBeenCalledTimes(2);
});
it('一次确认只提交一次，过滤敏感输出，合并底片并保存远端任务号',async()=>{
  write(log,JSON.stringify({'04':{task_id:'existing'}}));
  python((proc,dir)=>{
    proc.stdout.write('[SUBMIT]\ntask_');
    proc.stdout.write('id = remote-1\nstatus=running\n已下载\nAuthorization: Bearer hidden\n');
    proc.stderr.write('METASO_API_KEY=hidden\nHTTPError: hidden\n');
    const name='任务03_新.mp4';
    fs.writeFileSync(path.join(dir,name),mp4);
    fs.writeFileSync(path.join(dir,'HappyWan任务记录.json'),JSON.stringify({'03':{output_file:name,task_id:'remote-1',duration:5}}));
    proc.emit('close',0);
  });
  const quote=(await estimate().expect(200)).body.data;
  expect(quote).toMatchObject({ready:true,estimatedCredits:6.5,payloadSizeMb:12,seed:17});
  const {confirmToken}=quote;
  const {runId}=(await run({confirmToken}).expect(200)).body.data;
  const text=(await stream(runId)).text;
  expect(text).toContain('remote-1');
  expect(text).toContain('已下载');
  expect(text).not.toMatch(/hidden|METASO_API_KEY|Bearer|offline-test-value/);
  const job=fs.readFileSync(path.join(data,'projects',projectId,'happywan-jobs',runId,'job.json'),'utf8');
  expect(JSON.parse(job)).toMatchObject({remoteTaskId:'remote-1',status:'completed',seed:17});
  expect(job).not.toContain(confirmToken);
  expect(JSON.parse(read(log))).toMatchObject({'任务03_720p':{task_id:'remote-1'},'04':{task_id:'existing'}});
  expect((await api.get(versions).query(task)).body.data.versions[0]).toMatchObject({source:'happywan',durationSec:5,seed:17});
  await run({confirmToken}).expect(409);
  expect(spawn).toHaveBeenCalledTimes(3);
});
it('取消保留远端任务号和 job.json，运行中拦截映射',async()=>{
  python(proc=>proc.stdout.write('task_id = remote-2\n'));
  const {confirmToken}=(await estimate()).body.data;
  const {runId}=(await run({confirmToken}).expect(200)).body.data;
  const job=path.join(data,'projects',projectId,'happywan-jobs',runId,'job.json');
  await vi.waitFor(()=>expect(JSON.parse(fs.readFileSync(job,'utf8')).remoteTaskId).toBe('remote-2'));
  await api.patch(episode+'/happywan/mapping').send({taskNo,shotNos:['01'],expectedSha256:digest(source)}).expect(409);
  await api.post(runs+'/'+runId+'/cancel').expect(200);
  expect((await stream(runId)).text).toContain('已停止本地轮询');
  expect(JSON.parse(fs.readFileSync(job,'utf8'))).toMatchObject({status:'cancelled',remoteTaskId:'remote-2'});
  expect(fs.existsSync(file(log))).toBe(false);
});

it.each(['ok','audit','format'])('单图重绘只允许暂存，审计和图片头通过才晋升 %s',async kind=>{
  const adapter=await import('../src/agents/cliAdapter.js');
  let staging='',instruction='';
  vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,id,_profile,text)=>{
    instruction=text;
    staging=path.join(path.dirname(file(asset)),'.versions','桥.png','.staging_'+id+'.png');
    fs.writeFileSync(staging,kind==='format'?jpeg:Buffer.concat([png,png]));
    return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:kind==='audit'?['AGENTS.md']:[]})};
  });
  const {runId}=(await run({taskKind:'image_gen',targetAssetRelPath:asset,userInstruction:'夜间'}).expect(200)).body.data;
  await stream(runId);
  expect(instruction).toContain('夜间');
  expect(instruction).toContain('.staging_'+runId+'.png');
  expect(instruction).not.toContain('节拍表.md');
  expect(fs.existsSync(staging)).toBe(false);
  expect((await api.get(runs+'/'+runId)).body.data.status).toBe(kind==='ok'?'completed':'failed');
  expect(fs.readFileSync(file(asset))).toEqual(kind==='ok'?Buffer.concat([png,png]):png);
  expect((await api.get(versions).query({relPath:asset})).body.data.versions).toHaveLength(kind==='ok'?2:1);
});
it('共享重绘锁跨集互斥且取消后释放',async()=>{
  const adapter=await import('../src/agents/cliAdapter.js');
  vi.spyOn(adapter,'runCli').mockImplementation(()=>{
    let stop!:()=>void;
    const done=new Promise<import('../src/agents/cliAdapter.js').CliResult>(resolve=>{stop=()=>resolve({readonlyAuditViolation:[]});});
    return {stop,done};
  });
  fs.mkdirSync(file(episodeDir.replace('第01集','第02集')),{recursive:true});
  const image={taskKind:'image_gen',targetAssetRelPath:asset};
  const second={...image,episodeId:'第02集'};
  const first=await run(image).expect(200);
  await run(second).expect(409);
  await api.post(runs+'/'+first.body.data.runId+'/cancel').expect(200);
  const next=await run(second).expect(200);
  await api.post(runs+'/'+next.body.data.runId+'/cancel').expect(200);
});

it('抽帧保留 Range 和 HEAD，校验偏移，合并并发并命中缓存',async()=>{
  const video=videoDir+'/散片.mp4';
  write(video,mp4);
  const url='/api/media/'+projectId+'/'+video.split('/').map(encodeURIComponent).join('/');
  await api.head(url).expect(200).expect('Content-Length',String(mp4.length));
  await api.get(url).set('Range','bytes=1-4').expect(206).expect('Content-Length','4');
  const poster=(offset:string)=>api.get(url).query({poster:1,offset});
  for (const n of ['abc','-1','Infinity']) await poster(n).expect(400);
  const pending:Child[]=[];
  mockSpawn(proc=>pending.push(proc));
  const all=Promise.all(['999','600','2.34','5'].map(n=>poster(n).expect(200)));
  await vi.waitFor(()=>expect(pending.length).toBe(2));
  for (const proc of pending) {proc.stdout.write(jpeg);proc.emit('close',0);}
  await vi.waitFor(()=>expect(pending.length).toBe(3));
  pending[2].stdout.write(jpeg);
  pending[2].emit('close',0);
  await all;
  await poster('600').expect(200);
  expect(spawn).toHaveBeenCalledTimes(3);
  const calls=vi.mocked(spawn).mock.calls;
  expect(calls.map(c=>c[1]?.[4])).toEqual(expect.arrayContaining(['600','2.3','5']));
  write(video,Buffer.concat([mp4,mp4]));
  mockSpawn(proc=>proc.emit('error',new Error('ENOENT')));
  await poster('600').expect(404);
  expect(spawn).toHaveBeenCalledTimes(4);
});

it('上传先限并发再读请求体，连接结束释放名额',async()=>{
  const server=createApp().listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr=server.address();
  if (!addr || typeof addr==='string') throw new Error('测试服务器没有监听端口');
  const open=()=>http.request({host:'127.0.0.1',port:addr.port,method:'POST',
    path:versions+'/upload?relPath='+encodeURIComponent(asset),
    headers:{'Content-Type':'application/octet-stream','Content-Length':png.length}});
  const pending=[open(),open()];
  try {
    for (const req of pending) {
      const started=once(server,'request');
      req.flushHeaders();
      await started;
    }
    await upload({relPath:asset},png).expect(429);
    await Promise.all(pending.map(async req=>{
      const response=once(req,'response');
      req.end(png);
      const [res]=await response;
      res.resume();
      expect(res.statusCode).toBe(200);
    }));
    await upload({relPath:asset},png).expect(200);
  } finally {
    server.close();
  }
});
it('缓存超过 200 张按 mtime 淘汰，8 秒超时停止抽帧',async()=>{
  const dir=path.join(data,'posters');
  fs.mkdirSync(dir,{recursive:true});
  for (let i=0;i<200;i++) {
    const name=path.join(dir,digest(String(i))+'.jpg');
    fs.writeFileSync(name,jpeg);
    fs.utimesSync(name,100+i,100+i);
  }
  write(videoDir+'/test.mp4',mp4);
  const url='/api/media/'+projectId+'/'+videoDir.split('/').map(encodeURIComponent).join('/')+'/test.mp4?poster=1';
  mockSpawn(proc=>{proc.stdout.write(jpeg);proc.emit('close',0);});
  await api.get(url).expect(200);
  expect(fs.readdirSync(dir)).toHaveLength(200);
  expect(fs.existsSync(path.join(dir,digest('0')+'.jpg'))).toBe(false);
  let hanging:Child|undefined;
  mockSpawn(proc=>{hanging=proc;});
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try {
    const response=api.get(url+'&offset=1').expect(404).then(r=>r.status);
    await vi.waitFor(()=>expect(hanging).toBeDefined());
    vi.advanceTimersByTime(8000);
    expect(await response).toBe(404);
    expect(hanging!.kill).toHaveBeenCalledWith('SIGKILL');
  } finally {
    vi.useRealTimers();
  }
});

it('外部替换已接管主文件后，再次上传或切换会先无损归档外部版本',async()=>{
  const v2 = Buffer.concat([png,Buffer.from('v2')]);
  const external = Buffer.concat([png,Buffer.from('external')]);
  const v4 = Buffer.concat([png,Buffer.from('v4')]);
  const first:MediaVersionManifest = (await upload({relPath:asset},v2).expect(200)).body.data;
  expect(first.versions).toHaveLength(2);
  // 模拟用户在工作台外直接覆盖磁盘主图
  write(asset,external);
  const afterUpload:MediaVersionManifest = (await upload({relPath:asset},v4).expect(200)).body.data;
  expect(afterUpload.versions).toHaveLength(4);
  expect(afterUpload.versions.some(v=>v.sha256===digest(external) && v.source==='original')).toBe(true);
  // 再次外部修改后执行切换版本，同样先归档再切
  const external2 = Buffer.concat([png,Buffer.from('ext2')]);
  write(asset,external2);
  const afterSwitch:MediaVersionManifest = (await api.post(versions+'/activate').send({relPath:asset,versionId:afterUpload.versions[0].versionId}).expect(200)).body.data;
  expect(afterSwitch.versions).toHaveLength(5);
  expect(afterSwitch.versions.some(v=>v.sha256===digest(external2) && v.source==='original')).toBe(true);
});

it('版本上传拒绝不存在的季或剧集目录，防止绕过建季建集门禁',async()=>{
  await upload({seasonId:'第99季_未建',episodeId:'第01集',taskNo:'01',resolution:'720p'},mp4).expect(404);
  await upload({seasonId,episodeId:'第99集',taskNo:'01',resolution:'720p'},mp4).expect(404);
  await upload({relPath:'分季生产/第99季_未建/本季专属资产/场景母图/a.png'},png).expect(404);
});

it('估价 dryRunOnly 不调用远端 estimate，且 @视频1 参考素材变更使确认令牌失效',async()=>{
  write('工具/HappyWan视频生成客户端.py','# HappyWan https://metaso.cn\n');
  write('.env','METASO_API_KEY=real_test_key\n');
  const refVideo = '分季生产/'+seasonId+'/本季专属资产/限定道具/参考片段.mp4';
  write(refVideo,mp4);
  write(prompt,source.replace('- @图片1：桥.png','- @图片1：桥.png\n- @视频1：参考片段.mp4'));
  const commands:string[]=[];
  mockSpawn((proc,args)=>{
    commands.push(String(args[1]));
    proc.stdout.write(args[1]==='estimate' ? '预估积分: 18\n' : '[DRY-RUN] 1.2 MiB READY\n');
    proc.emit('close',0);
  });
  const dry = (await api.post(episode+'/happywan/estimate').send({taskNo,resolution:'720p',seed:7,dryRunOnly:true}).expect(200)).body.data;
  expect(dry.ready).toBe(true);
  expect(dry.confirmToken).toBeUndefined();
  expect(commands).toEqual(['run']);

  commands.length=0;
  const live = (await api.post(episode+'/happywan/estimate').send({taskNo,resolution:'720p',seed:7}).expect(200)).body.data;
  expect(live.confirmToken).toBeTruthy();
  expect(commands).toEqual(['run','estimate']);
  // 修改参考视频后原令牌必须失效
  write(refVideo,Buffer.concat([mp4,Buffer.from('changed')]));
  await run({happywanResolution:'720p',happywanSeed:7,confirmToken:live.confirmToken}).expect(409);
});

it('本地轮询中断后自动续查云端 task_id 并拉取成片，且支持手动 recover 接口恢复',async()=>{
  write('工具/HappyWan视频生成客户端.py','# HappyWan https://metaso.cn\n');
  write('.env','METASO_API_KEY=real_test_key\n');
  const fetchSpy = vi.spyOn(globalThis,'fetch').mockImplementation(async ()=>new Response(mp4,{status:200}));
  try {
    let statusCalls = 0;
    mockSpawn((proc,args)=>{
      if (args.includes('--dry-run')) { proc.stdout.write('[DRY-RUN] 2.0 MiB READY\n'); proc.emit('close',0); return; }
      if (args[1]==='estimate') { proc.stdout.write('预估积分: 12\n'); proc.emit('close',0); return; }
      if (args[1]==='run') {
        proc.stdout.write('[SUBMIT] task_id = remote-recover-1\n');
        proc.emit('close',1); // 模拟网络抖动导致本地轮询退出
        return;
      }
      if (args[1]==='status') {
        statusCalls++;
        proc.stdout.write(JSON.stringify({task:{id:'remote-recover-1',status:'succeeded',resolution:'720p',duration:4,
          content:{url:'https://files.metaso.cn/mock/video.mp4'},usage:{total_seconds:4}}}));
        proc.emit('close',0);
      }
    });
    const est = (await estimate().expect(200)).body.data;
    const started = (await run({happywanResolution:'720p',happywanSeed:17,confirmToken:est.confirmToken}).expect(200)).body.data;
    const sse = await stream(started.runId);
    expect(sse.text).toContain('"status":"completed"');
    expect(statusCalls).toBe(1);
    expect(fs.existsSync(file(videoDir+'/任务03_镜01_720p.mp4'))).toBe(true);

    // 验证手动 recover 接口：先返回 running，再返回 succeeded 并归档
    const manualRunId = 'manual-recover-run';
    const jobDir = path.join(data,'projects',projectId,'happywan-jobs',manualRunId);
    fs.mkdirSync(jobDir,{recursive:true});
    fs.writeFileSync(path.join(jobDir,'job.json'),JSON.stringify({
      runId:manualRunId,projectId,seasonId,episodeId,episodeKey:'S01E01',step:5,stageCode:'4B',mode:'cli',
      taskKind:'video_gen',happywanTaskNo:taskNo,remoteTaskId:'remote-manual-2',resolution:'480p',shotLabel:'镜01',
      nonSandboxedCli:true,status:'failed',startedAt:new Date().toISOString()
    }));
    let manualPhase = 0;
    mockSpawn((proc,args)=>{
      if (args[1]==='status') {
        manualPhase++;
        proc.stdout.write(JSON.stringify({task:{id:'remote-manual-2',
          status:manualPhase===1 ? 'running' : 'succeeded',estimated_remaining_seconds:manualPhase===1 ? 25 : 0,
          resolution:'480p',duration:3,content:manualPhase===1 ? {} : {url:'https://files.metaso.cn/mock/v2.mp4'}}}));
        proc.emit('close',0);
      }
    });
    const r1 = (await api.post(episode+'/happywan/recover').send({runId:manualRunId}).expect(200)).body.data;
    expect(r1).toMatchObject({recovered:false,remoteStatus:'running',estimatedRemainingSec:25});
    const r2 = (await api.post(episode+'/happywan/recover').send({runId:manualRunId}).expect(200)).body.data;
    expect(r2).toMatchObject({recovered:true,remoteStatus:'succeeded'});
    expect(fs.existsSync(file(videoDir+'/任务01_镜01_480p.mp4'))).toBe(false);
    expect(fs.existsSync(file(videoDir+'/任务03_镜01_480p.mp4'))).toBe(true);
  } finally {
    fetchSpy.mockRestore();
  }
});

it('批量补图提示词列出缺失资产编号，结束后通过差集回传新增图片与关联镜号',async()=>{
  const adapter=await import('../src/agents/cliAdapter.js');
  const sbRel=episodeDir+'/第01集_分镜表.md';
  const origSb=read(sbRel);
  const propRel='共享资产库/02_核心道具与全息UI母图/道具99_测试茶杯_三视图.png';
  let capturedPrompt='';
  try {
    write(sbRel,'| 镜01 | 00:00-00:04 | 4s | 近景 | 道具99 | 拍碎茶杯 | 无 | 碎裂声 | S |\n');
    vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_id,_profile,text)=>{
      capturedPrompt=text;
      fs.mkdirSync(path.dirname(file(propRel)),{recursive:true});
      fs.writeFileSync(file(propRel),png);
      return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:[]})};
    });
    const {runId}=(await run({step:4,taskKind:'image_gen'}).expect(200)).body.data;
    const sse=await stream(runId);
    expect(capturedPrompt).toContain('道具99（镜01）');
    expect(sse.text).toContain('"generatedAssets"');
    expect(sse.text).toContain('道具99_测试茶杯_三视图.png');
    const saved=(await api.get(runs+'/'+runId).expect(200)).body.data;
    expect(saved.generatedAssets).toEqual([
      expect.objectContaining({
        relPath:propRel,
        name:'道具99_测试茶杯_三视图.png',
        created:true,
        referencedShots:['镜01'],
      })
    ]);
  } finally {
    write(sbRel,origSb);
    fs.rmSync(file(propRel),{force:true});
  }
});

it('允许同集多个不同视频任务并行生成，但阻止同任务重复提交及主流程并发',async()=>{
  const hwRel=episodeDir+'/第01集_HappyWan提示词.md';
  const origHw=read(hwRel);
  const twoTasks=origHw+'\n\n### 任务 05｜对应镜号：[镜01]\n自定义时长 4 秒 分辨率 720P 音轨 关闭\n- @图片1：桥.png\n```text\n【概要】\n第二段。\n【参考素材绑定】\n@图片1\n【整体设定】\n3D非真人，保留画面。\n【分镜设计】\n推镜。\n```\n';
  write(hwRel,twoTasks);
  write(script,'# HappyWan metaso.cn');
  const pending:Array<{taskNo:string;finish:()=>void}>=[];
  try {
    mockSpawn((proc,args)=>{
      if (args.includes('--dry-run')) {
        proc.stdout.write('请求体 1.0 MiB\n');
        proc.emit('close',0);
        return;
      }
      if (args[1]==='estimate') {
        proc.stdout.write('预估积分: 10\n');
        proc.emit('close',0);
        return;
      }
      if (args[1]==='run') {
        const outDir=args[args.indexOf('--output-dir')+1];
        const tNo=args[args.indexOf('--tasks')+1];
        proc.stdout.write(`task_id = parallel-${tNo}\n`);
        pending.push({
          taskNo:tNo,
          finish:()=>{
            const outFile=`任务${tNo}_镜01_720p.mp4`;
            fs.mkdirSync(outDir,{recursive:true});
            fs.writeFileSync(path.join(outDir,outFile),mp4);
            fs.writeFileSync(path.join(outDir,'HappyWan任务记录.json'),JSON.stringify({
              [`任务${tNo}_720p`]:{task_id:`parallel-${tNo}`,output_file:outFile,duration:4,resolution:'720p'}
            }));
            proc.emit('close',0);
          }
        });
      }
    });
    const est03=(await api.post(episode+'/happywan/estimate').send({taskNo:'03',resolution:'720p',seed:11}).expect(200)).body.data;
    const est05=(await api.post(episode+'/happywan/estimate').send({taskNo:'05',resolution:'720p',seed:22}).expect(200)).body.data;
    const est03Dup=(await api.post(episode+'/happywan/estimate').send({taskNo:'03',resolution:'720p',seed:33}).expect(200)).body.data;

    const r03=(await run({happywanTaskNo:'03',happywanResolution:'720p',happywanSeed:11,confirmToken:est03.confirmToken}).expect(200)).body.data;
    const r05=(await run({happywanTaskNo:'05',happywanResolution:'720p',happywanSeed:22,confirmToken:est05.confirmToken}).expect(200)).body.data;

    // 同一视频任务不可重复并行提交
    await run({happywanTaskNo:'03',happywanResolution:'720p',happywanSeed:33,confirmToken:est03Dup.confirmToken}).expect(409);
    // 视频生成期间不可并行改写主流程或重编正在生片的同任务/整集提示词
    await run({step:1,taskKind:'general',mode:'dry-run',happywanTaskNo:undefined}).expect(409);
    await run({step:5,taskKind:'general',mode:'dry-run',happywanTaskNo:'03',userInstruction:'请重新编译任务 03'}).expect(409);
    await run({step:5,taskKind:'general',mode:'dry-run',happywanTaskNo:undefined,userInstruction:'请整集重新编译'}).expect(409);
    // 但允许并行单任务重编其他未生片任务的视频提示词（如任务 04）
    const recompileOther = (await run({step:5,taskKind:'general',mode:'dry-run',happywanTaskNo:'04',userInstruction:'请重新编译任务 04 的提示词'}).expect(200)).body.data;
    expect(recompileOther.happywanTaskNo).toBe('04');
    await stream(recompileOther.runId);

    await vi.waitFor(()=>expect(pending).toHaveLength(2));
    for (const p of pending) p.finish();
    const [s03,s05]=await Promise.all([stream(r03.runId),stream(r05.runId)]);
    expect(s03.text).toContain('"status":"completed"');
    expect(s05.text).toContain('"status":"completed"');
    expect(fs.existsSync(file(videoDir+'/任务03_镜01_720p.mp4'))).toBe(true);
    expect(fs.existsSync(file(videoDir+'/任务05_镜01_720p.mp4'))).toBe(true);
  } finally {
    write(hwRel,origHw);
    fs.rmSync(file(videoDir+'/任务05_镜01_720p.mp4'),{force:true});
    fs.rmSync(file(videoDir+'/.versions/任务05'),{recursive:true,force:true});
  }
});

it('音色定音视频提交与切换生效版本时自动抽音归档为 48kHz 单声道 WAV 母带',async()=>{
  const { spawnSync } = await import('node:child_process');
  const { commitGeneratedVersion, activateVersion, mediaTarget } = await import('../src/domain/mediaVersions.js');
  const tmp1 = path.join(data,'voice_seed_v1.mp4');
  const tmp2 = path.join(data,'voice_seed_v2.mp4');
  const mk = (out:string,freq:number) => spawnSync('ffmpeg',['-y','-f','lavfi','-i','color=c=black:s=64x64:d=1',
    '-f','lavfi','-i',`sine=frequency=${freq}:duration=1`,'-c:v','libx264','-c:a','aac','-shortest',out],{windowsHide:true});
  const r1 = mk(tmp1,440), r2 = mk(tmp2,880);
  if (r1.status!==0 || r2.status!==0) return; // skip cleanly if ffmpeg unavailable
  const voiceRel = '共享资产库/04_角色音色母带/音色_顾剑心.wav';
  const voiceAbs = file(voiceRel);
  const rel = videoDir+'/任务92_音色定音·顾剑心_480p.mp4';
  try {
    const t = mediaTarget(projectId, rel);
    const m1 = commitGeneratedVersion(t, fs.readFileSync(tmp1), {source:'happywan',resolution:'480p'});
    expect(fs.existsSync(voiceAbs)).toBe(true);
    const wav1 = fs.readFileSync(voiceAbs);
    expect(wav1.subarray(0,4).toString('ascii')).toBe('RIFF');
    expect(wav1.subarray(8,12).toString('ascii')).toBe('WAVE');
    expect(wav1.readUInt16LE(22)).toBe(1);      // mono
    expect(wav1.readUInt32LE(24)).toBe(48000);  // 48kHz
    expect(wav1.readUInt16LE(34)).toBe(16);     // 16-bit PCM

    const m2 = commitGeneratedVersion(t, fs.readFileSync(tmp2), {source:'happywan',resolution:'480p'});
    const wav2 = fs.readFileSync(voiceAbs);
    expect(wav2.equals(wav1)).toBe(false);

    // 切换回 v1 时，归档母带同步回切为 v1 的干声
    activateVersion(t, m1.activeVersionId!);
    expect(m2.versions).toHaveLength(2);
    expect(fs.readFileSync(voiceAbs).equals(wav1)).toBe(true);
  } finally {
    fs.rmSync(tmp1,{force:true});
    fs.rmSync(tmp2,{force:true});
    fs.rmSync(voiceAbs,{force:true});
    fs.rmSync(file(rel),{force:true});
    fs.rmSync(file(videoDir+'/.versions/任务92'),{recursive:true,force:true});
  }
});

it('扫描 05_音效与配乐库、剪映导剪操作单与 1080P 成片多版本上传',async()=>{
  const sfxRel = '共享资产库/05_音效与配乐库/音效_唱片急停.wav';
  const outDirRel = `分季生产/${seasonId}/分集产出/第01集/剪映成片`;
  const cueRel = `${outDirRel}/第01集_导剪操作单.json`;
  const finalRel = `${outDirRel}/第01集_成片_1080p.mp4`;
  try {
    write(sfxRel, Buffer.from('RIFF0000WAVEfmt '));
    write(cueRel, JSON.stringify({
      episodeId:'第01集',
      generatedAt:'2026-12-25T21:30:00',
      mode:'full',
      draftName:'测试剧_S01E01_第01集',
      draftDir:'C:\\JianyingDrafts\\测试剧_S01E01_第01集',
      totalDurationSec:90.2,
      stats:{videoSubclips:12,backupClips:2,uiOverlays:3,subtitles:10,fxTexts:2,ttsClips:0,autoSfxFromLibrary:1,cueMarkers:4},
      roughCutTips:[{taskNo:'01',timeRange:'00:00-00:27',tip:'检查切镜气口'}],
      cueMarkers:[{startSec:14.8,category:'sfx',title:'唱片急停',jianyingKeyword:'唱片急停'}]
    }));
    const assetsRes = await api.get(`/api/projects/${encodeURIComponent(projectId)}/assets`).expect(200);
    expect(assetsRes.body.data.sfx).toEqual([
      expect.objectContaining({name:'音效_唱片急停.wav',category:'sfx',relPath:sfxRel})
    ]);

    // 上传 1080P 剪映成片 v1 与 v2，并切换生效版本
    const v1 = Buffer.concat([mp4, Buffer.from('final_v1')]);
    const v2 = Buffer.concat([mp4, Buffer.from('final_v2')]);
    const m1:MediaVersionManifest = (await upload({relPath:finalRel,resolution:'1080p',note:'初版'},v1).expect(200)).body.data;
    const m2:MediaVersionManifest = (await upload({relPath:finalRel,resolution:'1080p',note:'精修'},v2).expect(200)).body.data;
    expect(m2.versions).toHaveLength(2);
    expect(m2.versions.find(v=>v.isActive)?.versionNo).toBe(2);

    const epRes = await api.get(`/api/projects/${encodeURIComponent(projectId)}/seasons/${encodeURIComponent(seasonId)}/episodes/${encodeURIComponent('第01集')}`).expect(200);
    expect(epRes.body.data.postEdit).toMatchObject({
      draftReady:true,
      finalFilmVersionCount:2,
      finalFilm:expect.objectContaining({name:'第01集_成片_1080p.mp4',relPath:finalRel}),
      cueSheet:expect.objectContaining({draftName:'测试剧_S01E01_第01集',totalDurationSec:90.2})
    });

    await api.post(versions+'/activate').send({relPath:finalRel,versionId:m1.activeVersionId}).expect(200);
    expect(fs.readFileSync(file(finalRel)).equals(v1)).toBe(true);
  } finally {
    fs.rmSync(file(sfxRel),{force:true});
    fs.rmSync(file(outDirRel),{recursive:true,force:true});
  }
});

it('post_edit 任务在无底片时被门禁拦截，有底片时可走演练并返回后期剪辑引擎标签',async()=>{
  const epClipRel = videoDir+'/任务01_镜01_720p.mp4';
  const existingClips = fs.existsSync(file(videoDir)) ? fs.readdirSync(file(videoDir)).filter(f=>f.endsWith('.mp4')) : [];
  if (existingClips.length === 0) {
    await run({step:6,taskKind:'post_edit',mode:'dry-run',happywanTaskNo:undefined,postEditMode:'rough_only'}).expect(409);
    write(epClipRel, mp4);
  }
  try {
    const started = (await run({step:6,taskKind:'post_edit',mode:'dry-run',happywanTaskNo:undefined,postEditMode:'rough_only'}).expect(200)).body.data;
    expect(started).toMatchObject({taskKind:'post_edit',engineLabel:'DSH · WorkBuddy 池子（演练预览）'});
    const s = await stream(started.runId);
    expect(s.text).toContain('"status":"completed"');
  } finally {
    if (existingClips.length === 0) fs.rmSync(file(epClipRel),{force:true});
  }
});

it('局部补镜支持创建瘦身草案、更新/切换剪映 01B 挂载、随集扫描与删除清理',async()=>{
  const epClipRel = videoDir+'/任务03_镜01+镜02_720p.mp4';
  write(epClipRel, mp4);
  try {
    const draft = (await api.post(episode+'/pickups/draft').send({
      taskNo:'03',
      shotNo:'镜01',
      startSec:1.0,
      endSec:4.5,
      durationSec:4,
      resolution:'720p',
      instruction:'主角胸前严禁佩戴工牌',
      usePrevFrame:false,
    }).expect(200)).body.data;
    expect(draft).toMatchObject({
      taskNo:'03',
      shotNo:'镜01',
      startSec:1,
      endSec:4.5,
      durationSec:4,
      resolution:'720p',
      adopted:false,
      status:'draft',
    });
    expect(draft.promptMarkdown).toContain('主角胸前严禁佩戴工牌');
    expect(draft.promptMarkdown).toContain('自定义时长 `4` 秒');

    // Episode detail hydrates pickups list
    const epRes = await api.get(episode).expect(200);
    expect(epRes.body.data.pickups).toEqual(
      expect.arrayContaining([expect.objectContaining({pickupId:draft.pickupId, taskNo:'03'})])
    );

    // Update instruction & toggle adopted, including multi-shot contiguous pickup (镜01+镜02)
    const updated = (await api.patch(episode+'/pickups/'+draft.pickupId).send({
      shotNos:['镜01','镜02'],
      startSec:0,
      endSec:8,
      adopted:true,
      durationSec:8,
      instruction:'连续两镜改用 8 秒精修',
      rebuildPrompt:true,
    }).expect(200)).body.data;
    expect(updated).toMatchObject({
      shotNo:'镜01+镜02',
      shotNos:['镜01','镜02'],
      adopted:true,
      durationSec:8,
      instruction:'连续两镜改用 8 秒精修',
    });
    expect(updated.promptMarkdown).toContain('自定义时长 `8` 秒');
    expect(updated.promptMarkdown).toContain('连续 2 镜局部补拍');
    expect(updated.promptMarkdown).toContain('镜01+镜02');

    // Delete removes index & directory
    await api.delete(episode+'/pickups/'+draft.pickupId).expect(200);
    const listAfter = (await api.get(episode+'/pickups').expect(200)).body.data;
    expect(listAfter.some((x:{pickupId:string})=>x.pickupId===draft.pickupId)).toBe(false);
  } finally {
    fs.rmSync(file(epClipRel),{force:true});
    fs.rmSync(file(videoDir+'/补镜'),{recursive:true,force:true});
  }
});
