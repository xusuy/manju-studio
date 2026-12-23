import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { beforeAll, expect, it } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentStreamEvent } from '@manju/shared';

fs.mkdirSync('.data',{recursive:true});
const root = fs.mkdtempSync(path.resolve('.data/w-'));
const dataRoot = path.join(root,'.runtime');
process.env.MANJU_WORKSPACE_ROOT = root;
process.env.MANJU_DATA_ROOT = dataRoot;
const projectId = '灯塔',seasonId = '第01季_风暴',episodeId = '第01集';
const base = '/api/projects/'+encodeURIComponent(projectId);
const episodes = base+'/seasons/'+encodeURIComponent(seasonId)+'/episodes';
const episode = episodes+'/'+encodeURIComponent(episodeId);
const run = {projectId,seasonId,episodeId,step:2,mode:'dry-run'};
const runs = '/api/agents/runs';
const profiles = '/api/agents/profiles';
const dir = '分季生产/'+seasonId+'/分集产出/'+episodeId;
const beat = dir+'/第01集_节拍表.md';
const project = {name:projectId,seasonTitle:'风暴',visualStyle:'国漫',targetEpisodes:12,template:'standard'};
let api:ReturnType<typeof request>;
const put = (relPath:string,content:string,expectedSha256?:string)=>api.put(base+'/file').send({relPath,content,expectedSha256});
const events = (text:string):AgentStreamEvent[]=>text.split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));

beforeAll(async()=>{
  const {createApp} = await import('../src/index.js');
  api = request(createApp());
  await api.post('/api/projects').send(project).expect(200);
});

it('双模板和标准目录，拒绝不安全项目名',async()=>{
  const {body:{data}} = await api.get(base).expect(200);
  expect(data.stats.ruleCount).toBe(8);
  expect(data.seasons[0].episodes[0].episodeKey).toBe('S01E01');
  expect(fs.existsSync(path.join(root,projectId,dir,'剪映成片'))).toBe(true);
  const blank = await api.post('/api/projects').send({...project,name:'空白',template:'blank'}).expect(200);
  expect(blank.body.data.rules[0].size).toBeLessThan(data.rules[0].size);
  await api.post('/api/projects').send({...project,name:'../bad'}).expect(403);
  await api.post('/api/projects').send(project).expect(409);
});
it('拒绝错误的角色账本，存量异常数据不影响首页和磁盘底片',async()=>{
  const ledgerPath = '状态库/06_实时状态账本.json';
  const ledger = (await api.get(base+'/ledger')).body.data;
  const invalid = JSON.stringify({...ledger.parsed,角色状态账本:{}});
  expect((await put(ledgerPath,invalid).expect(400)).body.error.code).toBe('BAD_REQUEST');
  expect((await api.get(base+'/ledger')).body.data.sha256).toBe(ledger.sha256);
  const folder = path.join(root,projectId,dir,'视频底片');
  const log = path.join(folder,'HappyWan任务记录.json');
  fs.writeFileSync(path.join(root,projectId,ledgerPath),invalid);
  fs.writeFileSync(path.join(folder,'任务01.mp4'),'');
  fs.writeFileSync(log,'{"任务01":');
  const list = await api.get('/api/projects').expect(200);
  expect(list.body.data).toContainEqual(expect.objectContaining({projectId,featuredCharacters:[],
    stats:expect.objectContaining({videoClipCount:1})}));
  fs.writeFileSync(log,'{}');
  await put(ledgerPath,ledger.raw).expect(200);
});
it('未配置时仅提供四套禁用模板，已保存空列表不被覆盖',async()=>{
  const {body:{data}} = await api.get(profiles).expect(200);
  expect(data.map((p:{runnerType:string})=>p.runnerType)).toEqual(['codex','claude','agy','node']);
  for (const p of data) expect(p.enabled).toBe(false);
  expect(fs.existsSync(path.join(dataRoot,'agent-profiles.json'))).toBe(false);
  await api.put(profiles).send([]).expect(200);
  expect((await api.get(profiles)).body.data).toEqual([]);
});
it.each(['规则库/新规则.md','AGENTS.md','agents.MD','规则库\\01.md'])('只读锁 %s',async rel=>{
  const r = await put(rel,'改写').expect(403);
  expect(r.body.error.code).toBe('RULE_LIBRARY_READONLY');
});
it.each(['.env','.env.local','a/.git/config','key.pem','nested/secret.KEY','../bad','a\\..\\b','CON.txt','Lpt1','a.md:ads','a.','a ','a\0b','x\tb'])
('阻止危险路径 %s',async rel=>{
  await api.get(base+'/file').query({path:rel}).expect(403);
  await put(rel,'改写').expect(403);
});
it('阻止目录联接、伪造 Host、Origin 与 Referer',async()=>{
  fs.symlinkSync(path.join(root,'空白'),path.join(root,projectId,'链接'),'junction');
  await api.get(base+'/file').query({path:'链接/PROGRESS.md'}).expect(403);
  await api.get(base).set('Host','localhost.ev.il').expect(403);
  await api.post(runs).set('Origin','http://example.org').send(run).expect(403);
  await api.post(runs).set('Referer','http://localhost:3818.example.com/').send(run).expect(403);
  await api.post(runs).set('Origin','http://localhost:3818').send(run).expect(409);
});
it('并发写入只有一个能通过哈希检查',async()=>{
  const {body:{data}} = await api.get(base+'/file').query({path:'PROGRESS.md'}).expect(200);
  const writes = await Promise.all(['一','二'].map(s=>put('PROGRESS.md',s,data.sha256)));
  expect(writes.map(w=>w.status).sort()).toEqual([200,409]);
  expect(writes.find(w=>w.status===409)?.body.error.code).toBe('FILE_CONFLICT');
});
it('拍板后解锁，变更节拍提示复核',async()=>{
  await put(beat,'四拍').expect(200);
  expect((await api.post(runs).send(run).expect(409)).body.error.code).toBe('BEAT_APPROVAL_REQUIRED');
  await api.post(episode+'/gates/approve-beat').send({approved:true}).expect(200);
  await put(dir+'/第01集_剧本.md','剧本').expect(200);
  await put(beat,'修改').expect(200);
  const detail = (await api.get(episode)).body.data;
  expect(detail.steps[1].stale.isStale).toBe(true);
  expect(detail.steps[0].gateStatus).toBe('approved');
  const revoked = await api.post(episode+'/gates/approve-beat').send({approved:false}).expect(200);
  expect(revoked.body.data.steps[0]).toMatchObject({status:'waiting_gate',gateStatus:'pending'});
  expect((await api.post(runs).send(run).expect(409)).body.error.code).toBe('BEAT_APPROVAL_REQUIRED');
  await api.post(episode+'/gates/approve-beat').send({approved:true}).expect(200);
});
it('限定结论行，按报告去重，第 4 次熔断并留痕解除',async()=>{
  const qa = (n:number)=>put(dir+'/第01集_质检报告.md','全文 PASS\n- **审核结论**：FAIL\n理由 '+n).expect(200);
  for (const n of [1,2,2,3]) await qa(n);
  expect((await api.get(episode)).body.data).toMatchObject({qaRejectCount:3,circuitBreakerTripped:false});
  await qa(4);
  expect((await api.get(episode)).body.data.steps[2].status).toBe('blocked_circuit');
  expect((await api.post(runs).send({...run,step:3}).expect(409)).body.error.code).toBe('CIRCUIT_BREAKER_TRIPPED');
  await api.post(episode+'/gates/override-circuit').send({reason:''}).expect(400);
  const r = await api.post(episode+'/gates/override-circuit').send({reason:'已人工复核'}).expect(200);
  expect(r.body.data).toMatchObject({qaRejectCount:0,circuitBreakerTripped:false});
});
it('Step 3 在创建运行记录前拒绝恢复会话',async()=>{
  const flags = ['--resume','--resume=old','--continue','-c','resume','-r'];
  const configs = flags.map(flag=>({id:flag,name:'审查',runnerType:'claude',argsTemplate:[flag],
    promptMode:'stdin',timeoutSec:60,enabled:true}));
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify(configs));
  for (const profileId of flags) {
    const result = await api.post(runs).send({...run,step:3,mode:'cli',profileId}).expect(400);
    expect(result.body.error.code).toBe('BAD_REQUEST');
  }
  expect((await api.get(runs)).body.data).toEqual([]);
  await api.put(profiles).send([]).expect(200);
});
it('锁定步骤禁止启动和手动完成，允许撤销',async()=>{
  expect((await api.post(runs).send({...run,step:4}).expect(409)).body.error.code).toBe('STEP_GATE_BLOCKED');
  for (const step of [6,7]) {
    const r = await api.post(episode+'/gates/mark-step').send({step,completed:true}).expect(409);
    expect(r.body.error.code).toBe('STEP_GATE_BLOCKED');
  }
  await api.post(episode+'/gates/mark-step').send({step:7,completed:false}).expect(200);
});
it('回写和归档独立控制，下一集强制创建须留痕',async()=>{
  const blocked = await api.post(episodes).send({}).expect(409);
  expect(blocked.body.error.code).toBe('STEP_GATE_BLOCKED');
  fs.writeFileSync(path.join(root,projectId,'共享资产库','03_常驻场景母图','场景01.png'),'');
  await put(dir+'/第01集_HappyWan提示词.md',[
    '### 任务 01｜对应镜号：[镜01]','自定义时长 3 秒 分辨率 720P 音轨 关闭','- @图片1：场景01.png',
    '```text','【概要】灯塔','【参考素材绑定】@图片1','【整体设定】3D非真人，保留环境声。','【分镜设计】缓推。','```'
  ].join('\n')).expect(200);
  const ledger = (await api.get(base+'/ledger')).body.data;
  await put('状态库/06_实时状态账本.json',JSON.stringify({...ledger.parsed,已完成集数:1})).expect(200);
  expect((await api.get(episode)).body.data.steps[5].gateStatus).toBe('legacy_inferred');
  const revoked = await api.post(episode+'/gates/mark-step').send({step:6,completed:false}).expect(200);
  expect(revoked.body.data.steps[5]).toMatchObject({status:'waiting_gate',gateStatus:'pending'});
  await api.post(episodes).send({}).expect(409);
  await api.post(episode+'/gates/mark-step').send({step:6,completed:true}).expect(200);
  const archive = await api.post(episode+'/gates/mark-step').send({step:7,completed:true}).expect(200);
  expect(archive.body.data.episodeArchiveDone).toBe(true);
  expect((await api.post(episodes).send({}).expect(200)).body.data.episodeNumber).toBe(2);
  await api.post(episodes).send({force:true}).expect(409);
  await api.post(episodes).send({force:true,reason:'独立番外'}).expect(200);
  const states = JSON.parse(fs.readFileSync(path.join(dataRoot,'projects',projectId,'state.json'),'utf8'));
  expect(Object.keys(states.S01E01.baselines[6])).toHaveLength(3);
  expect(states.S01E03.history[0].note).toBe('独立番外');
});
it('dry-run SSE 全流、断线补发、结束自动关闭，运行目录无新增',async()=>{
  const r = await api.post(runs).send(run).expect(200);
  const url = runs+'/'+r.body.data.runId+'/stream';
  const stream = events((await api.get(url).expect(200)).text);
  expect(stream.map(e=>e.type)).toEqual(['meta','mount','prompt','stdout','stdout','stdout','validation','done']);
  expect(stream[6].data).toMatchObject({kind:'script',report:{passed:false}});
  expect(events((await api.get(url).set('Last-Event-ID','6')).text)).toEqual(stream.slice(6));
  expect(fs.existsSync(path.join(dataRoot,'projects',projectId,'runs'))).toBe(false);
});
it('演练时拒绝同集重复启动，取消后可再次启动',async()=>{
  const first = await api.post(runs).send(run).expect(200);
  const conflict = await api.post(runs).send(run).expect(409);
  expect(conflict.body.error.code).toBe('RUN_ALREADY_ACTIVE');
  const url = runs+'/'+first.body.data.runId;
  const cancelled = await api.post(url+'/cancel').expect(200);
  expect(cancelled.body.data.status).toBe('cancelled');
  expect(events((await api.get(url+'/stream')).text).at(-1)?.data).toMatchObject({status:'cancelled'});
  const second = await api.post(runs).send(run).expect(200);
  await api.get(runs+'/'+second.body.data.runId+'/stream').expect(200);
});
it('挂载仅包含冻结清单和对应实测摘要',async()=>{
  const qa = (await api.get(episode+'/steps/3/mount').expect(200)).body.data;
  expect(qa.requiresIsolatedSession).toBe(true);
  expect(qa.files).toHaveLength(5);
  expect(qa.extraNotes[0]).toContain('剧本实测');
  expect(qa.totalBytes).toBeGreaterThan(0);
  const media = (await api.get(episode+'/steps/5/mount').expect(200)).body.data;
  expect(media.extraNotes[0]).toContain('音色');
});
it('上一季的完成集数不解锁新季同集号',async()=>{
  const season = '第02季_新篇';
  fs.mkdirSync(path.join(root,projectId,'分季生产',season,'分集产出',episodeId),{recursive:true});
  const ledger = (await api.get(base+'/ledger')).body.data;
  await put('状态库/06_实时状态账本.json',JSON.stringify({...ledger.parsed,当前季数:1,已完成集数:9}),ledger.sha256).expect(200);
  const result = await api.get(episode.replace(encodeURIComponent(seasonId),encodeURIComponent(season))).expect(200);
  expect(result.body.data.steps[5].gateStatus).toBe('pending');
  expect(result.body.data.canCreateNextEpisode).toBe(false);
});
it('重启恢复历史 running 状态，不触碰历史 PID',async()=>{
  const folder = path.join(dataRoot,'projects',projectId,'runs');
  fs.mkdirSync(folder,{recursive:true});
  const file = path.join(folder,'history.json');
  fs.writeFileSync(file,JSON.stringify({...run,runId:'history',status:'running',pid:process.pid}));
  const {createApp} = await import('../src/index.js');
  const r = await request(createApp()).get(runs+'/history').expect(200);
  expect(r.body.data.status).toBe('interrupted');
  expect(JSON.parse(fs.readFileSync(file,'utf8')).status).toBe('interrupted');
});
it('拒绝自由执行器和非法占位符',async()=>{
  const profile = {id:'node',runnerType:'node',name:'Node',promptMode:'stdin',argsTemplate:[],timeoutSec:12,enabled:true};
  await api.put(profiles).send([{...profile,runnerType:'shell'}]).expect(400);
  await api.put(profiles).send([{...profile,argsTemplate:['{{secret}}']}]).expect(400);
});
it('真实 Node 托管进程树取消后释锁',async()=>{
  const script = path.join(root,'job.cjs');
  fs.writeFileSync(script,`const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});
    console.log('PID='+child.pid);
    require('node:fs').writeFileSync('child.pid',String(child.pid));
    setInterval(()=>{},1000);`);
  const profile = {id:'node',runnerType:'node',name:'Node',promptMode:'stdin',argsTemplate:[script],timeoutSec:12,enabled:true};
  await api.put(profiles).send([profile]).expect(200);
  const cli = {...run,mode:'cli',profileId:'node'};
  const r = await api.post(runs).send(cli).expect(200);
  const url = runs+'/'+r.body.data.runId;
  const pidFile = path.join(root,projectId,'child.pid');
  for (let i=0;i<100 && !fs.existsSync(pidFile);i++) await delay(20);
  expect(fs.existsSync(pidFile)).toBe(true);
  const pid = Number(fs.readFileSync(pidFile,'utf8'));
  expect((await api.post(runs).send(run).expect(409)).body.error.code).toBe('RUN_ALREADY_ACTIVE');
  const t = Date.now();
  await api.post(url+'/cancel').expect(200);
  expect(Date.now()-t).toBeLessThan(2000);
  expect(()=>process.kill(pid,0)).toThrow();
  const stream = events((await api.get(url+'/stream')).text);
  expect(stream.some(e=>e.type==='stdout')).toBe(true);
  expect(stream.at(-1)?.data).toMatchObject({status:'cancelled',readonlyAuditViolation:[]});
  const next = await api.post(runs).send(run).expect(200);
  await api.get(runs+'/'+next.body.data.runId+'/stream').expect(200);
},15000);
