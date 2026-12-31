import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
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
it('进度表只取首列精确匹配且有标题的行，缺失时依次读剧本、节拍表和集号',async()=>{
  const name = '集名';
  await api.post('/api/projects').send({...project,name}).expect(200);
  const url = episode.replace(base,'/api/projects/'+encodeURIComponent(name));
  const title = async()=>(await api.get(url).expect(200)).body.data.title;
  fs.writeFileSync(path.join(root,name,'PROGRESS.md'),'| 动态账本 | 第01集《误命中》 |\n| 第01集 | 无标题 |\n| 第11集 | 《他集》 |');
  expect(await title()).toBe(episodeId);
  fs.writeFileSync(path.join(root,name,beat),'# 第 1 集：《节拍标题》');
  expect(await title()).toBe('节拍标题');
  fs.writeFileSync(path.join(root,name,dir,'第01集_剧本.md'),'第02集《其他》\n第01集: 《剧本标题》');
  expect(await title()).toBe('剧本标题');
  fs.appendFileSync(path.join(root,name,'PROGRESS.md'),'\n| **第 01 集** | 《进度标题》 |');
  expect(await title()).toBe('进度标题');
});
it('新季按最大季号递增，初始化专属资产、单元池和首集节拍，保护共享文件和季号',async()=>{
  const name = '多季';
  await api.post('/api/projects').send({...project,name}).expect(200);
  const url = '/api/projects/'+encodeURIComponent(name)+'/seasons';
  const folder = path.join(root,name);
  const ledger = path.join(folder,'状态库/06_实时状态账本.json');
  const raw = JSON.stringify({项目名称:name,当前季数:1,下集开场无缝衔接:{场景地点:'山门',时间:'清晨',当前局势:'封条落地'}});
  fs.writeFileSync(ledger,raw);
  fs.writeFileSync(path.join(folder,'PROGRESS.md'),'## 分集生产进度表（第一季前 5 集）\n| **第01集** | 《上季首集》 |');
  fs.writeFileSync(path.join(folder,'规则库/02_世界观与四季蓝图.md'),
    '| **第02季** | **破产重组 · 宗门查封篇** | 掌门开店 | 气运抵押 | 监管局到场 |');
  const title = '破产重组_宗门查封篇';
  for (const invalid of ['', '  ', 'a..b','a/b','a\\b','a?b']) {
    expect([400,403]).toContain((await api.post(url).send({title:invalid})).status);
  }
  for (const seasonNumber of [0,-1,1.2,null,'2']) await api.post(url).send({title,seasonNumber}).expect(400);
  const blockedRes = await api.post(url).send({title}).expect(409);
  expect(blockedRes.body.error.code).toBe('STEP_GATE_BLOCKED');
  // 模拟第 01 季全部剧集完结（账本标记第 1 季已完成 1 集、无目标集数限制）后放行开启第 02 季
  const finishedRaw = JSON.stringify({项目名称:name,当前季数:1,已完成集数:1,下集开场无缝衔接:{场景地点:'山门',时间:'清晨',当前局势:'封条落地'}});
  fs.writeFileSync(ledger,finishedRaw);
  const {body:{data}} = await api.post(url).send({title}).expect(200);
  expect(data.seasonBlueprints[0]).toMatchObject({seasonNumber:2,suggestedTitle:title,alreadyCreated:true});
  expect(data.seasons[0].episodes[0].title).toBe('上季首集');
  expect(data.seasons[1].episodes[0]).toMatchObject({episodeKey:'S02E01',title:'破产重组 · 宗门查封篇',rhythmMode:'four_beat'});
  const season = path.join(folder,'分季生产','第02季_'+title);
  for (const sub of ['场景母图','客串角色','限定道具']) expect(fs.statSync(path.join(season,'本季专属资产',sub)).isDirectory()).toBe(true);
  const first = path.join(season,'分集产出/第01集');
  for (const sub of ['视频底片','剪映成片']) expect(fs.statSync(path.join(first,sub)).isDirectory()).toBe(true);
  const pool = fs.readFileSync(path.join(season,'07_本季单元点子池与暗线排期.md'),'utf8');
  const draft = fs.readFileSync(path.join(first,'第01集_节拍表.md'),'utf8');
  for (const text of ['破产重组 · 宗门查封篇','掌门开店','气运抵押','监管局到场']) {
    expect(pool).toContain(text);
    expect(draft).toContain(text);
  }
  expect(draft).toContain('封条落地');
  expect(draft.match(/^### 第 \d 拍/gm)).toHaveLength(4);
  expect(fs.readFileSync(ledger,'utf8')).toBe(finishedRaw);
  expect((await api.post(url).send({title:'另取名',seasonNumber:2}).expect(409)).body.error.code).toBe('FILE_CONFLICT');
  expect(fs.readdirSync(path.join(folder,'分季生产'))).toHaveLength(2);
});
it('按开篇蓝图、单元和实时账本生成第02集，保留规格并要求显式覆盖',async()=>{
  const name = '接力';
  await api.post('/api/projects').send({...project,name}).expect(200);
  const url = episodes.replace(base,'/api/projects/'+encodeURIComponent(name));
  const second = url+'/'+encodeURIComponent('第02集');
  const plan = second+'/auto-beat';
  const folder = path.join(root,name);
  const created = await api.post(url).send({force:true,reason:'先建空集'}).expect(200);
  expect(created.body.data.steps[0].fileExists).toBe(false);
  await api.patch(second+'/settings').send({scriptSpec:120}).expect(200);
  fs.writeFileSync(path.join(folder,beat),[
    '| 第12集《错误》 | 第02集 | 团建 | 误读 | 误读 |',
    '| **第02集**<br>《拍碎茶杯再添五千万》 | 承接上集水洼 | 拍碎茶杯 | 再添五千万 | 并排按手印 |'
  ].join('\n'));
  fs.writeFileSync(path.join(folder,'分季生产',seasonId,'07_本季单元点子池与暗线排期.md'),[
    '| **第01–05集** | 事务所挂牌 | 绩效免息，古书震动 | 进行中 |',
    '| **单元01** | 第01–02集 | 《古帝茶杯》 | 赊红薯 | 帝剑变树枝 | 剑尊连坐 | 进行中 |'
  ].join('\n'));
  fs.writeFileSync(path.join(folder,'状态库/06_实时状态账本.json'),JSON.stringify({
    下集开场无缝衔接:{场景地点:'青石板',时间:'深夜',当前局势:'两支毛笔等签字'},
    已激活待复用回旋镖:['枯叶'],角色状态账本:[{姓名:'剑尊',身份:'担保人',欠款灵石:300}]}));
  await api.post(plan).send({overwrite:'true'}).expect(400);
  const {body:{data}} = await api.post(plan).send({}).expect(200);
  expect(data).toMatchObject({title:'拍碎茶杯再添五千万',suggestedRhythmMode:'continuity',
    episode:{title:'拍碎茶杯再添五千万',rhythmMode:'continuity',scriptSpec:120}});
  const target = path.join(folder,data.relPath);
  const text = fs.readFileSync(target,'utf8');
  for (const part of ['承接上集水洼','拍碎茶杯','再添五千万','并排按手印','古帝茶杯','赊红薯','帝剑变树枝','剑尊连坐',
    '事务所挂牌','古书震动','青石板','深夜','两支毛笔等签字','枯叶','担保人','300','合规提醒']) expect(text).toContain(part);
  const {sha256} = await import('../src/domain/files.js');
  expect(data.sha256).toBe(sha256(text));
  fs.writeFileSync(target,'人工修订');
  for (const args of [{},{overwrite:false}]) expect((await api.post(plan).send(args).expect(409)).body.error.code).toBe('FILE_CONFLICT');
  expect(fs.readFileSync(target,'utf8')).toBe('人工修订');
  await api.post(plan).send({overwrite:true}).expect(200);
  expect(fs.readFileSync(target,'utf8')).toBe(text);
  const {readState} = await import('../src/domain/runtimeStore.js');
  expect(readState(name).S01E02.history?.[0].note).toBe('先建空集');
});
it('第05集修罗场优先于单元续集，创建时自动预填，重生成保留四段剧情和三幕结构',async()=>{
  const name = '群像';
  await api.post('/api/projects').send({...project,name}).expect(200);
  const url = episodes.replace(base,'/api/projects/'+encodeURIComponent(name));
  const season = path.join(root,name,'分季生产',seasonId);
  fs.mkdirSync(path.join(season,'分集产出/第04集'));
  fs.writeFileSync(path.join(root,name,beat),'| **第05集**<br>《财务总监与绩效修罗场》 | 抱柱 | 签合同 | 扣工资 | 佛子登门 |');
  fs.writeFileSync(path.join(season,'07_本季单元点子池与暗线排期.md'),
    '| 单元02 | 第03–05集 | 《仙裙》 | 信用贷 | 验伪 | 圣女入职 | 已规划 |');
  const fifth = await api.post(url).send({force:true,reason:'试排'}).expect(200);
  expect(fifth.body.data).toMatchObject({title:'财务总监与绩效修罗场',rhythmMode:'ensemble'});
  expect(fifth.body.data.steps[0].fileExists).toBe(true);
  const {body:{data}} = await api.post(url+'/'+encodeURIComponent('第05集')+'/auto-beat').send({overwrite:true}).expect(200);
  expect(data.suggestedRhythmMode).toBe('ensemble');
  const text = fs.readFileSync(path.join(root,name,data.relPath),'utf8');
  expect(text.match(/^### 第.幕/gm)).toHaveLength(3);
  for (const part of ['抱柱','签合同','扣工资','佛子登门','圣女入职']) expect(text).toContain(part);
});
it('同集任务活跃时拒绝生成节拍，即使已确认覆盖',async()=>{
  const name = '节拍冲突';
  const {createApp} = await import('../src/index.js');
  const isolated = request(createApp());
  await isolated.post('/api/projects').send({...project,name}).expect(200);
  const url = episode.replace(base,'/api/projects/'+encodeURIComponent(name));
  const start = await isolated.post(runs).send({...run,projectId:name,step:1}).expect(200);
  const result = await isolated.post(url+'/auto-beat').send({overwrite:true}).expect(409);
  expect(result.body.error.code).toBe('RUN_ALREADY_ACTIVE');
  await isolated.get(runs+'/'+start.body.data.runId+'/stream').expect(200);
  expect(fs.existsSync(path.join(root,name,beat))).toBe(false);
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
it('未配置时自动探测但不写盘，已保存空列表不被覆盖',async()=>{
  const {body:{data}} = await api.get(profiles).expect(200);
  expect(data.map((p:{runnerType:string})=>p.runnerType)).toEqual(['dsh','agy','codex','codex']);
  for (const profile of data) expect(profile.enabled).toBe(Boolean(profile.resolvedPath));
  expect(fs.existsSync(path.join(dataRoot,'agent-profiles.json'))).toBe(false);
  await api.put(profiles).send([]).expect(200);
  expect((await api.get(profiles)).body.data).toEqual([]);
});
it('重新自动检测持久化 DSH WorkBuddy 主力、Gemini 节拍与质检、Codex 视觉生图与后期备用，手动保存保留引擎字段',async()=>{
  const {body:{data}} = await api.post(profiles+'/auto-configure').expect(200);
  expect(data).toMatchObject([
    {id:'ai-dsh-workbuddy',runnerType:'dsh',role:'primary',name:'DSH · WorkBuddy 池子',modelLabel:'DSH · WorkBuddy 池子',
      promptMode:'stdin',autoConfigured:true,timeoutSec:1800,argsTemplate:['--profile','acp']},
    {id:'ai-neon-high',runnerType:'agy',role:'qa',name:'Gemini Neon (High) · 节拍与质检',modelLabel:'Gemini Neon (High)',
      promptMode:'arg',autoConfigured:true,timeoutSec:900,argsTemplate:['-p','{{prompt}}',
        '--model','gemini-4-neon-high','--mode','accept-edits','--disable-slash-commands','--print-timeout','15m']},
    {id:'ai-codex-image',runnerType:'codex',role:'image_gen',name:'Codex 视觉生图',modelLabel:'本机 Codex',
      promptMode:'stdin',autoConfigured:true,timeoutSec:900,argsTemplate:['exec','--skip-git-repo-check','--sandbox','workspace-write','-']},
    {id:'ai-codex-post-edit',runnerType:'codex',role:'post_edit',name:'AI 后期剪辑（Codex 备用）',modelLabel:'GPT-6.3 Astra',
      promptMode:'stdin',autoConfigured:true,timeoutSec:1800,argsTemplate:['exec','--model','gpt-6.3-astra','--skip-git-repo-check','--sandbox','workspace-write','-']}
  ]);
  expect(JSON.parse(fs.readFileSync(path.join(dataRoot,'agent-profiles.json'),'utf8'))).toEqual(data);
  expect((await api.put(profiles).send(data).expect(200)).body.data).toEqual(data);
  expect((await api.get(profiles).expect(200)).body.data).toEqual(data);
  // 旧版已保存的 2 引擎列表（Gemini=primary 且无 DSH）自动平滑升级：Gemini 转为 qa、补齐 DSH WorkBuddy 为 primary
  const legacy = data.filter((p:Record<string,unknown>)=>p.id==='ai-neon-high' || p.id==='ai-codex-image')
    .map((p:Record<string,unknown>)=>p.id==='ai-neon-high'
      ? {...p,role:'primary',promptMode:'file',argsTemplate:['-p','请严格阅读并执行任务文件：{{promptFile}}','--model','gemini-4-neon-high']}
      : p);
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify(legacy));
  const upgraded = (await api.get(profiles).expect(200)).body.data;
  expect(upgraded.find((p:Record<string,unknown>)=>p.id==='ai-neon-high')).toMatchObject({id:'ai-neon-high',role:'qa',promptMode:'arg',argsTemplate:expect.arrayContaining(['{{prompt}}'])});
  expect(upgraded.some((p:Record<string,unknown>)=>p.id==='ai-codex-post-edit' && p.role==='post_edit')).toBe(true);
  expect(upgraded.some((p:Record<string,unknown>)=>p.id==='ai-dsh-workbuddy' && p.runnerType==='dsh' && p.role==='primary')).toBe(true);
});
it('拒绝非法引擎字段、危险参数、未知任务类型和未就绪的自动路由',async()=>{
  const profile = {id:'test',name:'测试',runnerType:'node',promptMode:'stdin',argsTemplate:[],timeoutSec:12,enabled:false};
  for (const invalid of [{role:'other'},{modelLabel:42},{autoConfigured:'true'},{argsTemplate:['中文指令&命令']}])
    await api.put(profiles).send([{...profile,...invalid}]).expect(400);
  await api.put(profiles).send([{...profile,role:'primary'}]).expect(200);
  await api.post(runs).send({...run,step:1,taskKind:'other'}).expect(400);
  const result = await api.post(runs).send({...run,step:1,mode:'cli'}).expect(400);
  expect(result.body.error).toMatchObject({code:'UNSUPPORTED_RUNNER',message:expect.stringContaining('重新自动检测')});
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
}, 15000);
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
  const {__settings__,...files} = states.S01E01.baselines[6];
  expect(Object.keys(files)).toHaveLength(3);
  expect(__settings__).toBe('90:four_beat');
  expect(states.S01E03.history[0].note).toBe('独立番外');
});
it('dry-run SSE 全流、断线补发、结束自动关闭，运行目录无新增',async()=>{
  const r = await api.post(runs).send(run).expect(200);
  const url = runs+'/'+r.body.data.runId+'/stream';
  const stream = events((await api.get(url).expect(200)).text);
  expect(stream.map(e=>e.type)).toEqual(['meta','mount','progress','progress','prompt','progress','stdout','stdout','stdout',
    'progress','validation','progress','done']);
  expect(stream[0].data).toMatchObject({taskKind:'general',engineLabel:'DSH · WorkBuddy 池子（演练预览）'});
  expect(stream.find(event=>event.type==='validation')?.data).toMatchObject({kind:'script',report:{passed:false}});
  expect(events((await api.get(url).set('Last-Event-ID','6')).text)).toEqual(stream.slice(6));
  expect(fs.existsSync(path.join(dataRoot,'projects',projectId,'runs'))).toBe(false);
});
it.each(['general','image_gen'])('无 profileId 的 %s 演练按序推送五阶段和引擎名称',async taskKind=>{
  const engineLabel = taskKind==='image_gen' ? '本机 Codex（演练预览）' : 'Gemini Neon (High)（演练预览）';
  const start = await api.post(runs).send({...run,step:1,taskKind}).expect(200);
  const stream = events((await api.get(runs+'/'+start.body.data.runId+'/stream').expect(200)).text);
  expect(stream[0]).toMatchObject({type:'meta',data:{taskKind,engineLabel}});
  const progress = stream.filter(event=>event.type==='progress');
  expect(progress.map(event=>[event.data.phase,event.data.percent])).toEqual([
    ['mounting',12],['prompting',24],['generating',32],['validating',92],['finalizing',100]
  ]);
  for (const event of progress) expect(event.data).toMatchObject({engineLabel,ts:expect.any(String),detail:expect.any(String)});
  expect(progress[2].data.headline).toContain(taskKind==='image_gen' ? '绘制视觉资产母图' : '规划本集笑点与节拍');
  expect(stream.at(-2)).toMatchObject({type:'progress',data:{headline:'AI 生成已完成'}});
  expect(stream.at(-1)).toMatchObject({type:'done',data:{status:'completed'}});
  if (taskKind==='image_gen') {
    const prompt = stream.find(event=>event.type==='prompt')!.data.content;
    for (const text of [dir+'/第01集_分镜表.md','状态库/05_主角团人设与视觉锚点.md','状态库/11_场景母图提示词库.md',
      '共享资产库/01_角色定妆与三视图','分季生产/'+seasonId+'/本季专属资产/场景母图','严禁修改规则库/ 与 AGENTS.md'])
      expect(prompt).toContain(text);
    expect(prompt).not.toContain(beat);
  }
});
it('演练时拒绝同集重复启动，取消后可再次启动',async()=>{
  const first = await api.post(runs).send(run).expect(200);
  const conflict = await api.post(runs).send(run).expect(409);
  expect(conflict.body.error.code).toBe('RUN_ALREADY_ACTIVE');
  const url = runs+'/'+first.body.data.runId;
  const cancelled = await api.post(url+'/cancel').expect(200);
  expect(cancelled.body.data.status).toBe('cancelled');
  const stream = events((await api.get(url+'/stream')).text);
  expect(stream.at(-2)).toMatchObject({type:'progress',data:{phase:'finalizing',headline:'AI 生成已取消'}});
  expect(stream.at(-1)?.data).toMatchObject({status:'cancelled'});
  const second = await api.post(runs).send(run).expect(200);
  await api.get(runs+'/'+second.body.data.runId+'/stream').expect(200);
});
it('挂载仅包含冻结清单和对应实测摘要',async()=>{
  const qa = (await api.get(episode+'/steps/3/mount').expect(200)).body.data;
  expect(qa.requiresIsolatedSession).toBe(true);
  expect(qa.files).toHaveLength(6);
  expect(qa.files.map((f:{relPath:string})=>f.relPath)).toContain('规则库/04_喜剧语感与热梗路由.md');
  expect(qa.extraNotes[0]).toContain('剧本实测');
  expect(qa.extraNotes.join('')).toContain('7 维审计');
  expect(qa.totalBytes).toBeGreaterThan(0);
  const media = (await api.get(episode+'/steps/5/mount').expect(200)).body.data;
  expect(media.extraNotes[0]).toContain('音色');
  const ep2Url = episodes+'/'+encodeURIComponent('第02集');
  for (const step of [1,2,3]) {
    const m = (await api.get(ep2Url+'/steps/'+step+'/mount').expect(200)).body.data;
    const rels = m.files.map((f:{relPath:string})=>f.relPath);
    expect(rels).toContain('规则库/04_喜剧语感与热梗路由.md');
    expect(rels).toContain(dir+'/第01集_剧本.md');
  }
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
it.each(['general','image_gen'])('CLI 无 profileId 时按 %s 选择自定义 Node 角色并保存实际引擎',async taskKind=>{
  const adapter = await import('../src/agents/cliAdapter.js');
  const node = {runnerType:'node',promptMode:'stdin',argsTemplate:[],timeoutSec:12,enabled:true};
  const configs = [{...node,id:'writer',name:'主创',role:'primary',modelLabel:'编剧'},
    {...node,id:'artist',name:'画师',role:'image_gen'}];
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify(configs));
  const launch = vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_id,_profile,_prompt,output,validating)=>{
    output('stdout','第一行\n正在核');
    output('stdout','对分镜\n\n');
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:[]})};
  });
  onTestFinished(()=>{launch.mockRestore();});
  const start = await api.post(runs).send({...run,step:1,mode:'cli',taskKind}).expect(200);
  const url = runs+'/'+start.body.data.runId;
  const stream = events((await api.get(url+'/stream').expect(200)).text);
  const profileId = taskKind==='general' ? 'writer' : 'artist';
  const engineLabel = taskKind==='general' ? '编剧' : '画师（视觉生图）';
  expect(launch.mock.calls[0][3].id).toBe(profileId);
  expect((await api.get(url).expect(200)).body.data).toMatchObject({taskKind,profileId,engineLabel,status:'completed'});
  expect(stream[0]).toMatchObject({type:'meta',data:{taskKind,engineLabel}});
  expect(stream.filter(event=>event.type==='progress').map(event=>event.data.phase)).toEqual([
    'mounting','prompting','generating','generating','generating','validating','finalizing']);
  expect(stream.some(event=>event.type==='progress' && event.data.detail==='正在核对分镜')).toBe(true);
  expect(stream.at(-1)).toMatchObject({type:'done',data:{status:'completed'}});
});
it('CLI 退出码为 0 但权限受限无输出或未写入目标文件时判定失败',async()=>{
  const adapter = await import('../src/agents/cliAdapter.js');
  const node = {id:'writer',name:'主创',runnerType:'node',role:'primary',promptMode:'stdin',argsTemplate:[],timeoutSec:12,enabled:true};
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify([node]));
  const ep2Dir = path.join(root,projectId,'分季生产',seasonId,'分集产出','第02集');
  fs.mkdirSync(ep2Dir,{recursive:true});
  fs.writeFileSync(path.join(ep2Dir,'第02集_节拍表.md'),'# 第02集节拍');
  await api.post(episodes+'/'+encodeURIComponent('第02集')+'/gates/approve-beat').send({approved:true}).expect(200);
  const scriptFile = path.join(ep2Dir,'第02集_剧本.md');
  if (fs.existsSync(scriptFile)) fs.unlinkSync(scriptFile);

  const launch1 = vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_id,_profile,_prompt,output,validating)=>{
    output('stderr','jetski: no output produced — a tool required the "read_file" permission so it was auto-denied.\n');
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:[]})};
  });
  onTestFinished(()=>{launch1.mockRestore();});
  const r1 = await api.post(runs).send({projectId,seasonId,episodeId:'第02集',step:2,mode:'cli'}).expect(200);
  const s1 = events((await api.get(runs+'/'+r1.body.data.runId+'/stream').expect(200)).text);
  expect(s1.at(-1)).toMatchObject({type:'done',data:{status:'failed'}});
  expect(s1.some(e=>e.type==='error' && e.data.message.includes('权限受限'))).toBe(true);
  launch1.mockRestore();

  const launch2 = vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_id,_profile,_prompt,_output,validating)=>{
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:[]})};
  });
  onTestFinished(()=>{launch2.mockRestore();});
  const r2 = await api.post(runs).send({projectId,seasonId,episodeId:'第02集',step:2,mode:'cli'}).expect(200);
  const s2 = events((await api.get(runs+'/'+r2.body.data.runId+'/stream').expect(200)).text);
  expect(s2.at(-1)).toMatchObject({type:'done',data:{status:'failed'}});
  expect(s2.some(e=>e.type==='error' && e.data.message.includes('未生成目标文件'))).toBe(true);
});
it.each(['failed','cancelled'])('CLI 定时推进不超过 86%%，%s 立即清理定时器并发送终态',async status=>{
  const adapter = await import('../src/agents/cliAdapter.js');
  const profile = {id:'node',name:'指定引擎',runnerType:'node',role:'custom',promptMode:'stdin',argsTemplate:[],timeoutSec:900,enabled:true};
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify([profile]));
  vi.useFakeTimers({toFake:['setInterval','clearInterval']});
  let close:()=>void;
  const launch = vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_id,_profile,_prompt,_output,validating)=>{
    const done = new Promise<import('../src/agents/cliAdapter.js').CliResult>(resolve=>{
      close = ()=>{validating();resolve({exitCode:1,readonlyAuditViolation:[]});};
    });
    return {stop:()=>close(),done};
  });
  onTestFinished(()=>{launch.mockRestore();vi.useRealTimers();});
  const start = await api.post(runs).send({...run,step:1,mode:'cli',profileId:'node'}).expect(200);
  const url = runs+'/'+start.body.data.runId;
  vi.advanceTimersByTime(4000*40);
  if (status==='cancelled') await api.post(url+'/cancel').expect(200);
  else close!();
  const stream = events((await api.get(url+'/stream').expect(200)).text);
  const generating = stream.filter(event=>event.type==='progress').filter(event=>event.data.phase==='generating');
  expect(generating).toHaveLength(41);
  expect(generating[1].data.percent).toBeGreaterThan(32);
  expect(Math.max(...generating.map(event=>event.data.percent))).toBe(86);
  expect(stream.at(-2)).toMatchObject({type:'progress',data:{phase:'finalizing',percent:100,
    headline:status==='failed' ? 'AI 生成失败' : 'AI 生成已取消'}});
  expect(stream.at(-1)).toMatchObject({type:'done',data:{status}});
  expect(vi.getTimerCount()).toBe(0);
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

it('集级设置拒绝非法类型、未知字段和闸门混写',async()=>{
  for (const body of [{},{unknown:1},{scriptSpec:'120'},{scriptSpec:91},{rhythmMode:'other'},
    {rhythmMode:null},{step1Approved:true},{scriptSpec:120,step1Approved:false},[],null]) {
    const response = await api.patch(episode+'/settings').type('json').send(JSON.stringify(body)).expect(400);
    expect(response.body.error.code).toBe('BAD_REQUEST');
  }
  await api.post(episode+'/validate/script').send({rhythmMode:'other'}).expect(400);
});

it('节拍表过期拒绝拍板，使用当前哈希可拍板',async()=>{
  const old = await put(beat,'原节拍').expect(200);
  const current = await put(beat,'新节拍').expect(200);
  const gate = episode+'/gates/approve-beat';
  await api.post(gate).send({approved:false}).expect(200);
  const conflict = await api.post(gate).send({approved:true,expectedSha256:old.body.data.sha256}).expect(409);
  expect(conflict.body.error.code).toBe('FILE_CONFLICT');
  expect((await api.get(episode)).body.data.steps[0].gateStatus).toBe('pending');
  await api.post(gate).send({approved:true,expectedSha256:current.body.data.sha256}).expect(200);
});

it('集级设置按字段合并，重新扫描按 120 秒校验并标记第 2 至 6 步待复核',async()=>{
  const id = '规格复核';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const url = episode.replace(base,projectUrl);
  const write = (relPath:string,content:string)=>api.put(projectUrl+'/file').send({relPath,content}).expect(200);
  await write(beat,'节拍表');
  await api.post(url+'/gates/approve-beat').send({approved:true}).expect(200);
  await write(dir+'/第01集_剧本.md','00:00—02:00\n**甲**（说）：“'+'字'.repeat(320)+'”');
  await write(dir+'/第01集_质检报告.md','- **审核结论**：FAIL');
  await write(dir+'/第01集_分镜表.md','分镜');
  await write(dir+'/第01集_HappyWan提示词.md','提示词');
  await api.post(url+'/gates/mark-step').send({step:6,completed:false}).expect(200);
  const state = ()=>JSON.parse(fs.readFileSync(path.join(dataRoot,'projects',id,'state.json'),'utf8')).S01E01;
  const before = state();
  expect(before).toMatchObject({step1Approved:true,qaRejectCount:1});
  expect((await api.get(url)).body.data.steps[1].status).toBe('in_progress');
  const patch = await api.patch(url+'/settings').send({scriptSpec:120}).expect(200);
  expect(patch.body.data).toMatchObject({scriptSpec:120,rhythmMode:'four_beat',qaRejectCount:1});
  const {body:{data}} = await api.get(url).expect(200);
  expect(data.steps[0].stale).toBeUndefined();
  expect(data.steps[1].status).toBe('completed');
  for (const step of data.steps.slice(1,6)) {
    expect(step.stale).toMatchObject({isStale:true,upstreamFile:'__settings__'});
  }
  await api.patch(url+'/settings').send({rhythmMode:'ensemble'}).expect(200);
  const after = state();
  expect(after).toEqual({...before,scriptSpec:120,rhythmMode:'ensemble',
    history:[...before.history,expect.objectContaining({action:'settings'}),expect.objectContaining({action:'settings'})]});
  expect((await api.get(projectUrl)).body.data.seasons[0].episodes[0].rhythmMode).toBe('ensemble');
  const validate = (body:object)=>api.post(url+'/validate/script').send(body).expect(200);
  expect((await validate({rhythmMode:'continuity'})).body.data).toMatchObject({rhythmMode:'continuity',spec:120});
  expect((await validate({spec:90})).body.data).toMatchObject({rhythmMode:'ensemble',spec:90,passed:false});
  expect((await validate({})).body.data).toMatchObject({rhythmMode:'ensemble',spec:120,passed:true});
  expect(state()).toEqual(after);
  await api.patch(url+'/settings').send({rhythmMode:'four_beat',scriptSpec:90}).expect(200);
  expect((await api.get(url)).body.data.steps[2].stale).toBeUndefined();
  await api.patch(url+'/settings').send({rhythmMode:'continuity'}).expect(200);
  expect((await api.get(url)).body.data.steps[2].stale.isStale).toBe(true);
});

it('运行时拒绝修改本集设置，挂载、提示词与演练报告沿用已保存的规格',async()=>{
  const id = '规格演练';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const url = episode.replace(base,projectUrl);
  await api.put(projectUrl+'/file').send({relPath:beat,content:'开场'}).expect(200);
  await api.post(url+'/gates/approve-beat').send({approved:true}).expect(200);
  await api.patch(url+'/settings').send({rhythmMode:'ensemble',scriptSpec:120}).expect(200);
  const note = '120s · 修罗场连贯流（快口硬上限 410 字';
  for (const step of [1,2,3]) {
    const mount = await api.get(url+'/steps/'+step+'/mount').expect(200);
    expect(mount.body.data.extraNotes.join('')).toContain(note);
  }
  const start = await api.post(runs).send({...run,projectId:id}).expect(200);
  const conflict = await api.patch(url+'/settings').send({scriptSpec:90}).expect(409);
  expect(conflict.body.error.code).toBe('RUN_ALREADY_ACTIVE');
  const stream = events((await api.get(runs+'/'+start.body.data.runId+'/stream').expect(200)).text);
  expect(stream.find(e=>e.type==='prompt')?.data.content).toContain(note);
  expect(stream.find(e=>e.type==='validation')?.data).toMatchObject({kind:'script',report:{spec:120,rhythmMode:'ensemble'}});
  expect((await api.get(url)).body.data.scriptSpec).toBe(120);
});

it('V1 无规格指纹的基线或已有产物在切换时长、节奏后提示第 2 至 6 步复核',async()=>{
  const id = '旧集复核';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const url = episode.replace(base,projectUrl);
  const {body:{data}} = await api.put(projectUrl+'/file').send({relPath:beat,content:'开场'}).expect(200);
  const {saveState,readState} = await import('../src/domain/runtimeStore.js');
  const legacy = {[beat]:data.sha256};
  const baselines = {2:legacy,3:legacy,4:legacy,5:legacy,6:legacy};
  saveState(id,'S01E01',{baselines});
  const original = (await api.get(url).expect(200)).body.data.steps;
  for (const step of original) expect(step.stale).toBeUndefined();
  const expected = {isStale:true,reason:'剧作规格或节奏模式已变更，请复核',upstreamFile:'剧作规格配置'};
  for (const settings of [{scriptSpec:120},{scriptSpec:90,rhythmMode:'ensemble'}]) {
    const {body:{data:{steps}}} = await api.patch(url+'/settings').send(settings).expect(200);
    for (const step of steps.slice(1,6)) {
      expect(step.stale).toEqual(expected);
      expect(step.badges).toEqual([{tone:'warn',label:'待复核'}]);
    }
    expect(steps[0].stale).toBeUndefined();
    expect(steps[6].stale).toBeUndefined();
    expect(readState(id).S01E01.baselines).toEqual(baselines);
  }
  fs.writeFileSync(path.join(root,id,dir,'第01集_质检报告.md'),'- **审核结论**：PASS');
  saveState(id,'S01E01',{rhythmMode:'ensemble',baselines:{2:{}}});
  const steps = (await api.get(url).expect(200)).body.data.steps;
  expect(steps[2].stale).toEqual(expected);
  for (const index of [1,3,4,5]) expect(steps[index].stale).toBeUndefined();
  const acked = (await api.post(url+'/gates/ack-stale').send({steps:[3]}).expect(200)).body.data.steps;
  expect(acked[2].stale).toBeUndefined();
  await api.post(url+'/gates/ack-stale').send({steps:[1]}).expect(400);
});

it('120 秒修罗场的策划和剧本演练只推送本集任务目标',async()=>{
  const id = '加长集演练';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const url = episode.replace(base,projectUrl);
  await api.put(projectUrl+'/file').send({relPath:beat,content:'开场'}).expect(200);
  await api.post(url+'/gates/approve-beat').send({approved:true}).expect(200);
  await api.patch(url+'/settings').send({scriptSpec:120,rhythmMode:'ensemble'}).expect(200);
  for (const step of [1,2]) {
    const start = await api.post(runs).send({...run,projectId:id,step}).expect(200);
    const stream = events((await api.get(runs+'/'+start.body.data.runId+'/stream').expect(200)).text);
    const prompt = stream.find(e=>e.type==='prompt')!.data.content;
    if (step === 1) {
      expect(prompt).toContain('120±3 秒加长集');
      expect(prompt).toContain('自主决定本集最合适的叙事结构与节拍分布');
    } else {
      expect(prompt).toContain('120±3 秒加长集与修罗场连贯流');
      expect(prompt).toContain('2–3 自然幕');
    }
    expect(prompt).toContain('快口硬上限 410 字');
    expect(prompt).toContain('防站桩');
    expect(prompt).toContain(step === 1 ? '人工拍板' : '编写完整对白');
    expect(prompt).not.toMatch(/90±3 秒|4\s*拍/);
    expect(JSON.stringify(stream.find(e=>e.type==='mount')!.data)).not.toMatch(/90±3 秒|4\s*拍/);
  }
  const shortRes = await api.patch(url+'/settings').send({scriptSpec:70}).expect(200);
  expect(shortRes.body.data.scriptSpec).toBe(70);
});

it('图库优先本季和共享场景，再用正面定妆图补足四张，排除其他媒体',async()=>{
  const name = '封面';
  await api.post('/api/projects').send({...project,name}).expect(200);
  const season = '分季生产/'+seasonId+'/本季专属资产/场景母图/';
  const shared = '共享资产库/03_常驻场景母图/';
  const cast = '共享资产库/01_角色定妆与三视图/';
  for (const file of [season+'片段.mp4',season+'本季.JPG',shared+'共享.webp',cast+'01三视图.png',
    cast+'02正面.png',cast+'03正面.jpeg',cast+'04正面.jpg']) fs.writeFileSync(path.join(root,name,file),'');
  const {body:{data}} = await api.get('/api/projects/'+encodeURIComponent(name)).expect(200);
  expect(data.coverGallery.map((url:string)=>decodeURIComponent(url).split('/').at(-1)))
    .toEqual(['本季.JPG','共享.webp','02正面.png','03正面.jpeg']);
});

it('总步数按 5 步核心生产流程统计（剧本与质检合并），Step 6 AI 回写有效账本后自动确认完成',async()=>{
  const id = '自动账本';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const epUrl = episode.replace(base,projectUrl);
  const epDir = path.join(root,id,dir);
  fs.writeFileSync(path.join(epDir,'第01集_节拍表.md'),'# 第01集节拍');
  await api.post(epUrl+'/gates/approve-beat').send({approved:true}).expect(200);
  fs.writeFileSync(path.join(epDir,'第01集_剧本.md'),'## 二、正文\n### 【第1拍】00:00—01:30\n**甲**（说）：“核实身份，按规清算。”');
  await api.patch(epUrl+'/settings').send({rhythmMode:'continuity'}).expect(200);
  fs.writeFileSync(path.join(epDir,'第01集_质检报告.md'),'- **审核结论**：PASS');
  fs.writeFileSync(path.join(epDir,'第01集_分镜表.md'),'| 镜01 | 00:00—01:30 | 90s | 中景 | 场景01 | 人物出场 | 无 | 无 | A |');
  fs.writeFileSync(path.join(root,id,'共享资产库/03_常驻场景母图/场景01_测试.png'),'');
  fs.writeFileSync(path.join(epDir,'第01集_HappyWan提示词.md'),
    '### 任务 01｜对应镜号：[镜01]\n自定义时长 10 秒 分辨率 720P 音轨 开启\n- @图片1：场景01_测试.png\n'+
    '```text\n【概要】\n测试\n【参考素材绑定】\n@图片1\n【整体设定】\n3D国漫CG，非真人摄影，非2D，保留环境声。\n【分镜设计】\n甲说出：「核实身份，按规清算。」\n```');
  const beforeProj = (await api.get(projectUrl).expect(200)).body.data;
  expect(beforeProj.seasons[0].episodes[0]).toMatchObject({totalSteps:5,completedSteps:4});
  const adapter = await import('../src/agents/cliAdapter.js');
  const node = {id:'ledger-node',name:'账本测试节点',runnerType:'node',role:'primary',promptMode:'stdin',argsTemplate:[],timeoutSec:12,enabled:true};
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify([node]));
  const launch = vi.spyOn(adapter,'runCli').mockImplementation((epObj,_step,_id,_profile,_prompt,_output,validating)=>{
    const ledgerFile = path.join(epObj.root,'状态库/06_实时状态账本.json');
    const json = JSON.parse(fs.readFileSync(ledgerFile,'utf8'));
    json.已完成集数 = 1;
    fs.writeFileSync(ledgerFile,JSON.stringify(json,null,2));
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:[]})};
  });
  onTestFinished(()=>{launch.mockRestore();});
  const start = await api.post(runs).send({projectId:id,seasonId,episodeId,step:6,mode:'cli',profileId:'ledger-node'}).expect(200);
  const streamRes = await api.get(runs+'/'+start.body.data.runId+'/stream').expect(200);
  expect(events(streamRes.text).find(e=>e.type==='done')?.data.status).toBe('completed');
  const afterProj = (await api.get(projectUrl).expect(200)).body.data;
  expect(afterProj.seasons[0].episodes[0]).toMatchObject({totalSteps:5,completedSteps:5});
  const afterEp = (await api.get(epUrl).expect(200)).body.data;
  expect(afterEp.steps[5].status).toBe('completed');
  expect(afterEp.canCreateNextEpisode).toBe(true);
});

it('剧本独立质检 PASS 后即提前解锁定稿账本回写并可解锁下一集，无需等待分镜、提示词或视频',async()=>{
  const id = '提前回写';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const epUrl = episode.replace(base,projectUrl);
  const epDir = path.join(root,id,dir);
  fs.writeFileSync(path.join(epDir,'第01集_节拍表.md'),'# 第01集节拍');
  await api.post(epUrl+'/gates/approve-beat').send({approved:true}).expect(200);
  fs.writeFileSync(path.join(epDir,'第01集_剧本.md'),'## 二、正文\n### 【第1拍】00:00—01:30\n**甲**（说）：“核实身份，按规清算。”');
  await api.patch(epUrl+'/settings').send({rhythmMode:'continuity'}).expect(200);
  // 质检未通过前 Step 6 仍锁定
  expect((await api.get(epUrl).expect(200)).body.data.steps[5].status).toBe('locked');
  // 独立质检 PASS 后，无分镜/无提示词/无视频即可直接解锁 Step 6
  fs.writeFileSync(path.join(epDir,'第01集_质检报告.md'),'- **审核结论**：PASS');
  const unlocked = (await api.get(epUrl).expect(200)).body.data;
  expect(unlocked.steps[3].status).toBe('ready');
  expect(unlocked.steps[5].status).toBe('waiting_gate');
  await api.post(epUrl+'/gates/mark-step').send({step:6,completed:true}).expect(200);
  const nextEp = await api.post(episodes.replace(base,projectUrl)).send({}).expect(200);
  expect(nextEp.body.data.episodeNumber).toBe(2);
});

it('前三集默认 90 秒、第 4 集起默认 65–70 秒，切换目标时长时同步更新节拍表头部时长文案',async()=>{
  const id = '时长默认';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const epsUrl = episodes.replace(base,projectUrl);
  const season = path.join(root,id,'分季生产',seasonId);
  // 第 1 集默认 90s
  expect((await api.get(epsUrl+'/'+encodeURIComponent('第01集')).expect(200)).body.data.scriptSpec).toBe(90);
  // 创建第 4 集目录并写入单元池，验证自动预填默认 70（65–70 秒）
  fs.mkdirSync(path.join(season,'分集产出/第03集'),{recursive:true});
  fs.writeFileSync(path.join(season,'07_本季单元点子池与暗线排期.md'),
    '| 单元02 | 第03–05集 | 《仙裙》 | 信用贷 | 验伪 | 圣女入职 | 已规划 |');
  const ep4 = await api.post(epsUrl).send({force:true,reason:'测默认时长'}).expect(200);
  expect(ep4.body.data).toMatchObject({episodeNumber:4,scriptSpec:70});
  const ep4BeatRel = ep4.body.data.steps[0].primaryFileRelPath;
  const ep4BeatAbs = path.join(root,id,ep4BeatRel);
  expect(fs.readFileSync(ep4BeatAbs,'utf8')).toContain('65–70 秒');
  // 切到 90s 再切回 70s，节拍表头部文案实时同步
  await api.patch(epsUrl+'/'+encodeURIComponent('第04集')+'/settings').send({scriptSpec:90}).expect(200);
  expect(fs.readFileSync(ep4BeatAbs,'utf8')).toContain('90 秒');
  await api.patch(epsUrl+'/'+encodeURIComponent('第04集')+'/settings').send({scriptSpec:70}).expect(200);
  expect(fs.readFileSync(ep4BeatAbs,'utf8')).toContain('65–70 秒');
});

it('Step 4 分镜拆解检测到缺失资产图时，后端无需人工点击自动调度视觉生图引擎补齐',async()=>{
  const adapter = await import('../src/agents/cliAdapter.js');
  const node = {runnerType:'node',promptMode:'stdin',argsTemplate:[],timeoutSec:12,enabled:true};
  const configs = [
    {...node,id:'writer',name:'主创',role:'primary',modelLabel:'Gemini Neon (High)'},
    {...node,id:'artist',name:'视觉生图',role:'image_gen',modelLabel:'本机 Codex'},
  ];
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify(configs));

  const id = '自动补图';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const epUrl = episode.replace(base,projectUrl);
  const epDir = path.join(root,id,dir);
  const guestDir = path.join(root,id,'分季生产',seasonId,'本季专属资产','客串角色');
  fs.mkdirSync(guestDir,{recursive:true});
  fs.writeFileSync(path.join(epDir,'第01集_节拍表.md'),'# 第01集节拍');
  await api.post(epUrl+'/gates/approve-beat').send({approved:true}).expect(200);
  fs.writeFileSync(path.join(epDir,'第01集_剧本.md'),'## 二、正文\n### 【第1拍】00:00—01:30\n**甲**（说）：“核实身份，按规清算。”');
  fs.writeFileSync(path.join(epDir,'第01集_质检报告.md'),'- **审核结论**：PASS');

  const launch = vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_runId,profile,_prompt,output,validating)=>{
    if (profile.role === 'primary') {
      fs.writeFileSync(
        path.join(epDir,'第01集_分镜表.md'),
        '| 镜号 | 时间轴 | 时长 | 景别 | 资产 | 动作 | UI | 音效 | 档位 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| 镜01 | 0-3s | 3s | 中景 | 客串09 | 佛子登台合十 | 无 | 禅钟 | S |\n'
      );
      output('stdout','分镜已落盘\n');
    } else if (profile.role === 'image_gen') {
      const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
      fs.writeFileSync(path.join(guestDir,'客串09_无尘佛子_正面定妆.png'),pngBytes);
      output('stdout','已绘制缺失资产 客串09\n');
    }
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:[]})};
  });
  onTestFinished(()=>{launch.mockRestore();});

  const start = await api.post(runs).send({projectId:id,seasonId,episodeId,step:4,mode:'cli',taskKind:'general'}).expect(200);
  const stream = events((await api.get(runs+'/'+start.body.data.runId+'/stream').expect(200)).text);
  expect(launch).toHaveBeenCalledTimes(2);
  expect(launch.mock.calls[0][3].role).toBe('primary');
  expect(launch.mock.calls[1][3].role).toBe('image_gen');
  expect(launch.mock.calls[1][4]).toContain('客串09');
  const doneEv = stream.at(-1);
  expect(doneEv?.data).toMatchObject({status:'completed'});
  expect(doneEv?.type).toBe('done');
  expect(doneEv?.data).toMatchObject({generatedAssets:[{name:'客串09_无尘佛子_正面定妆.png'}]});
  const validations = stream.filter(e=>e.type==='validation');
  expect(validations.at(-1)?.data.report).toHaveProperty('shots.0.resolvedAssets.0.existsOnDisk',true);
});

it('Codex 额度用尽时输出可读中文报错，且 post_edit 自动降级到 DSH（WorkBuddy 池子）完成剪映预装',async()=>{
  const adapter = await import('../src/agents/cliAdapter.js');
  const codexPost = {id:'ai-codex-post-edit',name:'AI 后期剪辑',runnerType:'codex',role:'post_edit',modelLabel:'GPT-6.3 Astra',promptMode:'stdin',argsTemplate:[],timeoutSec:60,enabled:true};
  const dshPost = {id:'ai-dsh-workbuddy',name:'DSH（WorkBuddy 池子 · 后期兜底）',runnerType:'dsh',role:'post_edit',modelLabel:'DSH · WorkBuddy',promptMode:'stdin',argsTemplate:['--profile','acp'],timeoutSec:60,enabled:true};

  const id = '后期降级测试';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const epDir = path.join(root,id,dir);
  const videoDir = path.join(epDir,'视频底片');
  fs.mkdirSync(videoDir,{recursive:true});
  fs.writeFileSync(path.join(videoDir,'任务01.mp4'),'fake-mp4');
  fs.writeFileSync(path.join(epDir,'第01集_剧本.md'),'## 二、正文\n00:00—00:30\n**甲**（说）：“开拍。”');

  // 场景 A：无 DSH 兜底时，直接返回可读中文额度提示（而非生硬的退出码 1）
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify([codexPost]));
  const launchQuota = vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_id,_profile,_prompt,output,validating)=>{
    output('stderr','OpenAI Codex v0.1\nERROR: You’ve hit your usage limit. Upgrade to Pro or try again at 2:50 PM.\n');
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:1,readonlyAuditViolation:[]})};
  });
  onTestFinished(()=>{launchQuota.mockRestore();});
  const failRun = await api.post(runs).send({projectId:id,seasonId,episodeId,step:5,mode:'cli',taskKind:'post_edit'}).expect(200);
  const failStream = events((await api.get(runs+'/'+failRun.body.data.runId+'/stream').expect(200)).text);
  expect(failStream.at(-1)?.data).toMatchObject({status:'failed'});
  const errEv = failStream.find(e=>e.type==='error');
  expect(errEv?.data.message).toContain('额度已达上限');
  expect(errEv?.data.message).toContain('2:50 PM');
  launchQuota.mockRestore();

  // 场景 B：启用 DSH WorkBuddy 时，post_edit 直接优先走 DSH 完成导剪操作单（不再浪费 Codex 额度）
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify([dshPost,codexPost]));
  const launchDshFirst = vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_id,profile,_prompt,output,validating)=>{
    if (profile.runnerType === 'dsh') {
      const cutDir = path.join(epDir,'剪映成片');
      fs.mkdirSync(cutDir,{recursive:true});
      fs.writeFileSync(path.join(cutDir,'第01集_导剪操作单.json'),JSON.stringify({draftName:'测试草稿',generatedAt:new Date().toISOString()}));
      output('stdout','[DSH] 已完成剪映编排与导剪操作单\n');
      validating();
      return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:[]})};
    }
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:1,readonlyAuditViolation:[]})};
  });
  onTestFinished(()=>{launchDshFirst.mockRestore();});
  const okRun = await api.post(runs).send({projectId:id,seasonId,episodeId,step:5,mode:'cli',taskKind:'post_edit'}).expect(200);
  const okStream = events((await api.get(runs+'/'+okRun.body.data.runId+'/stream').expect(200)).text);
  expect(launchDshFirst).toHaveBeenCalledTimes(1);
  expect(launchDshFirst.mock.calls[0][3].runnerType).toBe('dsh');
  expect(okStream.at(-1)?.data).toMatchObject({status:'completed'});
  expect((await api.get(runs+'/'+okRun.body.data.runId).expect(200)).body.data.profileId).toBe('ai-dsh-workbuddy');
});

it('AI 编排路由：节拍(Step1)与质检(Step3)走 Gemini，出图走 Codex，写剧本/优化/分镜/提示词/账本/后期走 DSH WorkBuddy',async()=>{
  const adapter = await import('../src/agents/cliAdapter.js');
  const dshPrimary = {id:'ai-dsh-workbuddy',name:'DSH · WorkBuddy 池子',runnerType:'dsh',role:'primary',modelLabel:'DSH · WorkBuddy 池子',promptMode:'stdin',argsTemplate:['--profile','acp'],timeoutSec:60,enabled:true};
  const geminiQa = {id:'ai-neon-high',name:'Gemini Neon (High) · 节拍与质检',runnerType:'agy',role:'qa',modelLabel:'Gemini Neon (High)',promptMode:'arg',argsTemplate:['-p','{{prompt}}'],timeoutSec:60,enabled:true};
  const codexImg = {id:'ai-codex-image',name:'Codex 视觉生图',runnerType:'codex',role:'image_gen',modelLabel:'本机 Codex',promptMode:'stdin',argsTemplate:[],timeoutSec:60,enabled:true};
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify([dshPrimary,geminiQa,codexImg]));

  const id = 'AI编排路由测试';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const epDir = path.join(root,id,dir);
  fs.writeFileSync(path.join(epDir,'第01集_节拍表.md'),'### 第 1 拍\n开场');
  fs.writeFileSync(path.join(epDir,'第01集_剧本.md'),'## 二、正文\n### 【第1拍】00:00—01:30\n△ 起势\n**甲**（说）：“出发。”');
  fs.writeFileSync(path.join(epDir,'第01集_质检报告.md'),'- **审核结论**：PASS');
  fs.writeFileSync(path.join(epDir,'第01集_分镜表.md'),'|镜01|0|4|近|场景01|推进|无|无|S|');
  fs.writeFileSync(path.join(epDir,'第01集_HappyWan提示词.md'),'### 任务 01｜对应镜号：[镜01]\n自定义时长 4 秒 分辨率 720P 音轨 关闭');
  const pickedRunners: Record<string,string> = {};
  const spy = vi.spyOn(adapter,'runCli').mockImplementation((_ep,step,_id,profile,_prompt,_out,validating)=>{
    pickedRunners[`${step}:${profile.role}:${profile.runnerType}`] = profile.id;
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:0,readonlyAuditViolation:[]})};
  });
  onTestFinished(()=>{spy.mockRestore();});

  const cases: Array<{step:number;taskKind:'general'|'image_gen';expectRunner:string}> = [
    {step:1,taskKind:'general',expectRunner:'agy'},
    {step:2,taskKind:'general',expectRunner:'dsh'},
    {step:3,taskKind:'general',expectRunner:'agy'},
    {step:4,taskKind:'general',expectRunner:'dsh'},
    {step:4,taskKind:'image_gen',expectRunner:'codex'},
    {step:5,taskKind:'general',expectRunner:'dsh'},
    {step:6,taskKind:'general',expectRunner:'dsh'},
  ];
  for (const c of cases) {
    spy.mockClear();
    const res = await api.post(runs).send({projectId:id,seasonId,episodeId,step:c.step,mode:'cli',taskKind:c.taskKind,skipAutoImageGen:true}).expect(200);
    await api.get(runs+'/'+res.body.data.runId+'/stream').expect(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][3].runnerType).toBe(c.expectRunner);
  }
});

it('视觉生图 Codex 失败时绝不降级到 DSH，而是自动切至本机 APIMart 生图平台完成补图',async()=>{
  const adapter = await import('../src/agents/cliAdapter.js');
  const apimart = await import('../src/agents/apimartImageRunner.js');
  const codexImg = {id:'ai-codex-image',name:'Codex 视觉生图',runnerType:'codex',role:'image_gen',modelLabel:'本机 Codex',promptMode:'stdin',argsTemplate:[],timeoutSec:60,enabled:true};
  const dshPost = {id:'ai-dsh-workbuddy',name:'DSH（WorkBuddy 池子 · 后期兜底）',runnerType:'dsh',role:'post_edit',modelLabel:'DSH · WorkBuddy',promptMode:'stdin',argsTemplate:['--profile','acp'],timeoutSec:60,enabled:true};
  fs.writeFileSync(path.join(dataRoot,'agent-profiles.json'),JSON.stringify([codexImg,dshPost]));

  const id = '生图APIMart兜底';
  await api.post('/api/projects').send({...project,name:id}).expect(200);
  const projectUrl = '/api/projects/'+encodeURIComponent(id);
  const epUrl = episode.replace(base,projectUrl);
  const epDir = path.join(root,id,dir);
  const guestDir = path.join(root,id,'分季生产',seasonId,'本季专属资产','客串角色');
  fs.mkdirSync(guestDir,{recursive:true});
  fs.writeFileSync(path.join(epDir,'第01集_节拍表.md'),'# 第01集节拍');
  await api.post(epUrl+'/gates/approve-beat').send({approved:true}).expect(200);
  fs.writeFileSync(path.join(epDir,'第01集_剧本.md'),'## 二、正文\n### 【第1拍】00:00—01:30\n**甲**（说）：“核实身份，按规清算。”');
  fs.writeFileSync(path.join(epDir,'第01集_质检报告.md'),'- **审核结论**：PASS');
  fs.writeFileSync(
    path.join(epDir,'第01集_分镜表.md'),
    '| 镜号 | 时间轴 | 时长 | 景别 | 资产 | 动作 | UI | 音效 | 档位 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| 镜01 | 0-3s | 3s | 中景 | 客串10 | 佛子现身 | 无 | 禅钟 | S |\n'
  );

  const launch = vi.spyOn(adapter,'runCli').mockImplementation((_ep,_step,_id,_profile,_prompt,output,validating)=>{
    output('stderr','ERROR: You’ve hit your usage limit. try again at 3:15 PM.\n');
    validating();
    return {stop:vi.fn(),done:Promise.resolve({exitCode:1,readonlyAuditViolation:[]})};
  });
  const hasKey = vi.spyOn(apimart,'hasApimartImageFallback').mockReturnValue(true);
  const runFallback = vi.spyOn(apimart,'runApimartImageFallback').mockImplementation(async ({ep:targetEp,missingRefs,onLog})=>{
    expect(missingRefs).toContain('客串10');
    const rel = `${targetEp.seasonDir}/本季专属资产/客串角色/客串10_佛子_正面定妆.png`;
    fs.writeFileSync(path.join(targetEp.root,rel),Buffer.from('89504e470d0a1a0a0000000d49484452','hex'));
    onLog('[APIMart 兜底] 已生成测试图片\n');
    return {createdPaths:[rel]};
  });
  onTestFinished(()=>{launch.mockRestore();hasKey.mockRestore();runFallback.mockRestore();});

  const start = await api.post(runs).send({projectId:id,seasonId,episodeId,step:4,mode:'cli',taskKind:'image_gen',targetAssetRef:'客串10'}).expect(200);
  const stream = events((await api.get(runs+'/'+start.body.data.runId+'/stream').expect(200)).text);
  // 仅调用 1 次 CLI（Codex），绝不调用 DSH，转而调用 APIMart 兜底成功
  expect(launch).toHaveBeenCalledTimes(1);
  expect(launch.mock.calls[0][3].runnerType).toBe('codex');
  expect(runFallback).toHaveBeenCalledTimes(1);
  expect(stream.at(-1)?.data).toMatchObject({status:'completed'});
  const done=stream.at(-1);
  expect(done?.type==='done'&&done.data.generatedAssets).toHaveLength(1);
  expect((await api.get(runs+'/'+start.body.data.runId).expect(200)).body.data.engineLabel).toContain('APIMart');
});
