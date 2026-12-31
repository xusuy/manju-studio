import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { MAX_QA_RETRIES, type AgentRunRecord, type StartAgentRunReq, type StartAutopilotReq } from '@manju/shared';
import type { CliResult } from '../src/agents/cliAdapter.js';
import type { Episode } from '../src/domain/pipelineState.js';

vi.mock('node:child_process',async original=>({
  ...await original<typeof import('node:child_process')>(),spawn:vi.fn(),spawnSync:vi.fn()
}));
fs.mkdirSync('.data',{recursive:true});
const root=fs.mkdtempSync(path.resolve('.data/autopilot-'));
process.env.MANJU_WORKSPACE_ROOT=root;
process.env.MANJU_DATA_ROOT=path.join(root,'.runtime');
const {Runner}=await import('../src/agents/runner.js');
const {AutopilotManager}=await import('../src/agents/autopilot.js');
const cli=await import('../src/agents/cliAdapter.js');
const hw=await import('../src/agents/happywanRunner.js');
const store=await import('../src/domain/runtimeStore.js');
const scanner=await import('../src/domain/projectScanner.js');
const media=await import('../src/domain/mediaVersions.js');
const {validateEpisode}=await import('../src/domain/pipelineState.js');
const {createApp}=await import('../src/index.js');
const seasonId='第01季_测试',episodeId='第01集',episodeKey='S01E01';
const dir='分季生产/'+seasonId+'/分集产出/';
const clips=dir+episodeId+'/视频底片/';
const script='### 【第1拍】00:00—01:30\n**系统广播**（说）：“出发”';
const board='|镜01|0|4|近|客串01 客串02|走|无|无|A|';
const pass='- **审核结论**：PASS';
const fail='- **审核结论**：FAIL';
const picture='共享资产库/03_常驻场景母图/桥.png';
const guest='分季生产/'+seasonId+'/本季专属资产/客串角色/';
const mp4=Buffer.from('000000146674797069736f6d','hex');
const task=(n:string,asset='桥.png')=>[
  '### 任务 '+n+' [镜'+n+']','时长 4 秒 分辨率 720P','- @图片1：'+asset,'~~~text',
  '【概要】','【参考素材绑定】@图片1','【整体设定】3D非真人，保留画面','【分镜设计】推镜','~~~'
].join('\n').replaceAll('~~~',String.fromCharCode(96).repeat(3));
let id:string,seq=0,runner:InstanceType<typeof Runner>,manager:InstanceType<typeof AutopilotManager>;
const file=(rel:string)=>path.join(root,id,rel);
function write(rel:string,text:string|Buffer) {
  fs.mkdirSync(path.dirname(file(rel)),{recursive:true});
  fs.writeFileSync(file(rel),text);
}
const output=(name:string,content:string,ep=episodeId)=>write(dir+ep+'/'+ep+'_'+name+'.md',content);
const ep=()=>scanner.getEpisode(id,seasonId,episodeId);
const tick=async (ms=50)=>vi.advanceTimersByTimeAsync(ms);
const run=(extra:Partial<StartAgentRunReq>={})=>runner.start({projectId:id,seasonId,episodeId,step:1,mode:'cli',...extra});
const start=(extra:Partial<StartAutopilotReq>={})=>manager.start(id,{seasonId,mode:'single_episode',startEpisodeId:episodeId,...extra});
const ok:CliResult={exitCode:0,readonlyAuditViolation:[]};
const pending=new Map<string,(result:CliResult)=>void>();
function finish(r:AgentRunRecord,result=ok) {
  expect(pending.has(r.runId)).toBe(true);
  pending.get(r.runId)!({...result});
}
function ready(prompts=task('01'),ledger=true) {
  output('节拍表','开场');
  output('剧本',script);
  output('质检报告',pass);
  output('分镜表',board.replace('客串01 客串02','无'));
  output('HappyWan提示词',prompts);
  write(picture,'image');
  if (ledger) {
    write(scanner.ledgerPath,'{"已完成集数":1}');
    store.saveState(id,episodeKey,{step6Committed:true,ledgerScriptSha256:ep().files[1].sha256});
  }
}
function videos() {
  const quote=vi.spyOn(hw,'prepareAutoHappywanJob').mockImplementation(async (e:Episode,taskNo)=>({
    ready:true,estimatedCredits:1.23,confirmToken:'mock',seed:7,promptSha256:e.files[4].sha256,
    binding:taskNo,expiresAt:new Date(Date.now()+600000).toISOString(),
    summary:'预估',taskNo,shotLabel:'镜01',resolution:'720p',durationSec:4,missingAssets:[],scriptExists:true,apiKeyConfigured:true
  }));
  const confirm=vi.spyOn(hw,'confirmHappywanTask').mockImplementation((_e,input)=>({
    result:{resolution:'720p',seed:7,taskNo:input.happywanTaskNo!}
  } as ReturnType<typeof hw.confirmHappywanTask>));
  const submit=vi.spyOn(hw,'runHappywanTask').mockImplementation(()=>new Promise(()=>{}));
  return {quote,confirm,submit};
}
beforeEach(()=>{
  vi.useFakeTimers();
  pending.clear();
  id='p'+(++seq);
  write(scanner.ledgerPath,'{"当前季数":1,"已完成集数":0}');
  write('工具/HappyWan视频生成客户端.py','# HappyWan metaso.cn');
  write('工具/剪映草稿构建工具.py','# test');
  fs.mkdirSync(file(clips),{recursive:true});
  scanner.discoverProjects();
  vi.spyOn(store,'getProfiles').mockReturnValue((['primary','image_gen','post_edit'] as const).map(role=>({
    id:role,role,name:role,enabled:true,runnerType:role==='primary'?'agy':'codex',argsTemplate:[],promptMode:'stdin',timeoutSec:10
  })));
  vi.spyOn(hw,'keyConfigured').mockReturnValue(true);
  vi.spyOn(cli,'runCli').mockImplementation((_e,_step,runId)=>{
    const done=new Promise<CliResult>(resolve=>pending.set(runId,resolve));
    return {stop:()=>pending.get(runId)!(ok),done};
  });
  runner=new Runner();
  manager=new AutopilotManager(runner);
});
afterEach(()=>{
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function remoteManager(){
  const update=vi.fn();
  const link={enabled:true,update,status:()=>({state:'online' as const,pending:0,updatedAt:new Date().toISOString()})};
  runner=new Runner();
  manager=new AutopilotManager(runner,[],link);
  return update;
}
it('飞书模式先审批再提交，重复确认无效，网页读取相同状态',async()=>{
  ready();const {submit}=videos();
  const update=remoteManager();
  const s=start();await tick(100);
  expect(submit).not.toHaveBeenCalled();
  const w=s.episodes[0];
  expect(update.mock.calls.at(-1)![0].previews[w.incident!.id].items[0].taskNo).toBe('01');
  const command={project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'approve' as const};
  expect(update.mock.calls.at(-1)![0].previews[command.revision].cost).toBe(123);
  expect(manager.getSnapshot(id).autopilot.episodes[0].incident?.id).toBe(command.revision);
  const results=await Promise.all([manager.command(command),manager.command(command)]);
  expect(results.map(r=>r.ok)).toEqual([true,false]);
  await tick(100);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(s.batchSpentCreditsCents).toBe(123);
  expect((await manager.command(command)).ok).toBe(false);
});
it('飞书按本集一次确认两条，按并发槽提交且不重复授权',async()=>{
  ready(task('01')+'\n'+task('02'));
  const {submit,quote}=videos(),update=remoteManager();
  const s=start({concurrency:{video:2}});await tick(150);
  const w=s.episodes[0],revision=w.incident!.id;
  const preview=update.mock.calls.at(-1)![0].previews[revision];
  expect(preview).toMatchObject({cost:246,items:[{taskNo:'01',cost:123},{taskNo:'02',cost:123}]});
  expect(quote).toHaveBeenCalledTimes(2);
  expect(submit).not.toHaveBeenCalled();
  const command={project:id,batch:s.batchId!,episode:episodeKey,revision,action:'approve' as const};
  expect((await manager.command(command)).ok).toBe(true);
  await tick(200);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(s.batchSpentCreditsCents).toBe(246);
  expect(w.incident).toBeUndefined();
  expect((await manager.command(command)).ok).toBe(false);
});
it.each([false,true])('飞书单槽排队超过原报价期限后只允许原清单和原素材，变更=%s',async changed=>{
  ready(task('01')+'\n'+task('02'));
  const {submit,quote}=videos();
  const original=quote.getMockImplementation()!;
  let done!:()=>void;
  submit.mockImplementationOnce(()=>new Promise<void>(resolve=>{done=resolve;}));
  remoteManager();
  const s=start({concurrency:{video:1}});await tick(100);
  const w=s.episodes[0];
  const c={project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'approve' as const};
  expect((await manager.command(c)).ok).toBe(true);
  await tick(150);
  expect(submit).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now()+15*60000);
  if(changed)quote.mockImplementation(async(...args)=>({...await original(...args),binding:'different-asset'}));
  write(clips+'任务01_镜01.mp4',mp4);
  done();await tick(200);
  expect(submit.mock.calls.map(args=>args[2].happywanTaskNo)).toEqual(changed?['01']:['01','02']);
  expect(s.batchSpentCreditsCents).toBe(changed?123:246);
  if(changed)expect(w.lastError).toContain('重新估价');
  else expect(w.incident).toBeUndefined();
});
it('飞书整集估价期间暂停，迟到的结果不能发出确认',async()=>{
  ready(task('01')+'\n'+task('02'));
  const {submit,quote}=videos();
  const original=quote.getMockImplementation()!;
  let resume!:()=>void;
  quote.mockImplementationOnce(async(...args)=>{
    await new Promise<void>(done=>{resume=done;});
    return original(...args);
  });
  remoteManager();const s=start();await tick(100);
  manager.pause(id);resume();await tick(100);
  expect(s.episodes[0].incident).toBeUndefined();
  expect(quote).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
});
it('飞书一条缺素材时不把其他正片拆成零散确认',async()=>{
  ready(task('01')+'\n'+task('02','缺少.png'));
  const {submit,quote}=videos();remoteManager();
  const s=start();await tick(100);
  expect(s.episodes[0].status).toBe('paused_error');
  expect(quote).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});
it('飞书整集报价超过上限时不先提交第一条',async()=>{
  ready(task('01')+'\n'+task('02'));
  const {submit}=videos();remoteManager();
  const s=start({maxEpisodeCredits:2});await tick(100);
  expect(s.episodes[0].incident?.budget).toEqual({episode:246,batch:246});
  expect(submit).not.toHaveBeenCalled();
});
it('飞书确认后重新估价涨价，旧授权不提交、不占款',async()=>{
  ready();const {submit,quote}=videos();let price=1;
  quote.mockImplementation(async(e:Episode,taskNo)=>({
    ready:true,estimatedCredits:price++,confirmToken:'mock',seed:7,promptSha256:e.files[4].sha256,binding:taskNo,
    summary:'预估',taskNo,shotLabel:'镜01',resolution:'720p',durationSec:4,missingAssets:[],scriptExists:true,apiKeyConfigured:true,
    expiresAt:new Date(Date.now()+600000).toISOString()}));
  remoteManager();const s=start();await tick(100);const w=s.episodes[0];
  const result=await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'approve'});
  expect(result.ok).toBe(true);await tick(100);
  expect(w.lastError).toContain('重新估价');expect(s.batchSpentCreditsCents).toBe(0);expect(submit).not.toHaveBeenCalled();
});
it('飞书旧批次、网页暂停和过期恢复指令不能跨范围执行',async()=>{
  ready();remoteManager();const s=start();
  const pause={project:id,batch:s.batchId!,revision:s.commandRevision!,action:'pause' as const};
  expect((await manager.command({...pause,batch:'stale'})).ok).toBe(false);
  expect((await manager.command(pause)).ok).toBe(true);
  expect(s.status).toBe('paused');
  const resume={...pause,action:'resume' as const,revision:s.commandRevision!};
  manager.resume(id);manager.pause(id);
  expect((await manager.command(resume)).ok).toBe(false);
  expect(s.status).toBe('paused');
});
it('超预算只调整明确金额，不直接发起视频',async()=>{
  ready();const {submit}=videos();remoteManager();const s=start({maxEpisodeCredits:1});await tick(100);
  const w=s.episodes[0];expect(w.status).toBe('paused_budget');
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'budget'})).ok).toBe(true);
  expect(s.config?.maxEpisodeCredits).toBe(1.23);expect(submit).not.toHaveBeenCalled();
});
it('阻塞返修意见限定本集，修改输入后旧操作必须失效',async()=>{
  ready();output('质检报告',fail);remoteManager();
  const s=start();await tick();const first=runner.active()[0];finish(first);await tick(100);
  const w=s.episodes[0];expect(w.status).toBe('paused_error');
  const c={project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'note' as const,note:'修正台词逻辑'};
  output('剧本',script+'新版本');
  expect((await manager.command(c)).ok).toBe(false);
  expect(w.status).toBe('paused_error');
});

it('全局共享编剧、补图、视频槽位，支持动态缩小，禁止越过安全上限',async()=>{
  ready();
  const second='第02集',third='第03集';
  for (const name of [second,third]) fs.mkdirSync(file(dir+name));
  const a=run(),b=run({episodeId:second,source:'autopilot'});
  expect(()=>run({episodeId:third})).toThrow(/槽位/);
  expect(()=>runner.setConcurrencyLimits({text:3})).toThrow();
  runner.setConcurrencyLimits({text:1});
  await runner.cancel(a.runId);
  expect(()=>run({episodeId:third})).toThrow(/槽位/);
  await runner.cancel(b.runId);
  const img={taskKind:'image_gen' as const};
  const i=run(img),j=run({...img,episodeId:second});
  expect(()=>run({...img,episodeId:third})).toThrow(/槽位/);
  await runner.cancel(i.runId);
  await runner.cancel(j.runId);
  videos();
  const video=(no:string)=>run({taskKind:'video_gen',happywanTaskNo:no});
  for (const n of ['01','02','03','04']) video(n);
  expect(()=>video('05')).toThrow(/槽位/);
  expect(runner.getSlots().video).toEqual({used:4,max:4});
});

it('同集不同编号并发，跨集同资产加锁，只归属自己的差异',async()=>{
  ready();
  output('分镜表',board);
  output('分镜表',board,'第02集');
  const image={taskKind:'image_gen' as const,targetAssetRef:'客串01'};
  const a=run(image);
  expect(()=>run({...image,episodeId:'第02集'})).toThrow(/资源/);
  expect(()=>run({...image,targetAssetRef:'客串03'})).toThrow(/缺失资产/);
  run({...image,targetAssetRef:'客串02'});
  write(guest+'客串01_甲.png','one');
  write(guest+'客串02_乙.png','two');
  finish(a);
  await tick(1);
  expect(runner.records.get(a.runId)?.generatedAssets?.map(v=>v.name)).toEqual(['客串01_甲.png']);
});

it('双图缺正面不能放行，补图指令明确只补正面',()=>{
  ready();
  output('分镜表',board.replace('客串01 客串02','角色01'));
  write('共享资产库/01_角色定妆与三视图/角色01_甲_三视图.png','sheet');
  expect(validateEpisode(ep(),'storyboard')).toMatchObject({issues:expect.arrayContaining([
    expect.objectContaining({message:expect.stringContaining('缺少正面定妆')})
  ])});
  run({step:4,taskKind:'image_gen',targetAssetRef:'角色01'});
  expect(vi.mocked(cli.runCli).mock.calls.at(-1)![4]).toContain('仅补齐正面定妆');
});

it('只读审计硬阻断，进度通知有序，结束清理',async()=>{
  ready();
  const events:string[]=[];
  runner.onChange(e=>events.push(e.kind));
  const r=run({step:3});
  expect(runner.latestProgress.has(r.runId)).toBe(true);
  output('质检报告',fail);
  finish(r,{exitCode:0,readonlyAuditViolation:['规则库/禁止.md']});
  await tick(1);
  expect(runner.records.get(r.runId)?.status).toBe('failed');
  expect(store.readState(id)[episodeKey].baselines).toBeUndefined();
  expect(events[0]).toBe('started');
  expect(events).toContain('progress');
  expect(events.at(-1)).toBe('finished');
  expect(runner.latestProgress.size).toBe(0);
});

it('账本与分镜早分叉，账本串行，进度文件变化不能代替完成集数',async()=>{
  ready('',false);
  output('分镜表','');
  output('质检报告',pass,'第02集');
  const ledger=run({step:6});
  run({step:4,skipAutoImageGen:true});
  expect(()=>run({step:6,episodeId:'第02集'})).toThrow(/槽位|资源/);
  write('PROGRESS.md','已更新');
  finish(ledger);
  await tick(1);
  expect(runner.records.get(ledger.runId)?.errorMessage).toContain('已完成集数不足');
  expect(store.readState(id)[episodeKey]).toBeUndefined();
});

it('回写记录剧本哈希，只建下一集一次且跳过大纲节拍；本集超支不阻塞下一集',async()=>{
  ready(task('01'),false);
  output('分镜表','');
  videos();
  const s=start({mode:'until_episode',targetEpisodeNumber:2,maxEpisodeCredits:1});
  await tick();
  expect(runner.active().map(r=>r.step)).toEqual([6,4]);
  expect(runner.active()[1].skipAutoImageGen).toBe(true);
  write(scanner.ledgerPath,'{"已完成集数":1}');
  finish(runner.active()[0]);
  await tick(100);
  expect(store.readState(id)[episodeKey].ledgerScriptSha256).toBe(ep().files[1].sha256);
  expect(s.episodes.map(w=>w.episodeNumber)).toEqual([1,2]);
  expect(runner.active().some(r=>r.episodeId==='第02集' && r.step===1)).toBe(true);
  output('分镜表',board.replace('客串01 客串02','无'));
  finish(runner.active().find(r=>r.step===4)!);
  await tick(100);
  expect(s.episodes[0].status).toBe('paused_budget');
  expect(s.episodes[1].status).toBe('running');
  expect(scanner.scanProject(id).episodes).toHaveLength(2);
},15000);

it('分镜完成后拆包补图与编译并发，单张就绪单任务放行',async()=>{
  ready('');
  output('分镜表',board);
  const {submit}=videos();
  start();
  await tick();
  expect(runner.active().map(r=>r.targetAssetRef ?? r.step)).toEqual(['客串01','客串02',5]);
  output('HappyWan提示词',task('01','客串01_甲.png')+'\n'+task('02','客串02_乙.png'));
  finish(runner.active()[2]);
  await tick();
  expect(submit).not.toHaveBeenCalled();
  write(guest+'客串01_甲.png','image');
  finish(runner.active().find(r=>r.targetAssetRef==='客串01')!);
  await tick();
  expect(submit.mock.calls.map(args=>args[2].happywanTaskNo)).toEqual(['01']);
  expect(runner.active().some(r=>r.targetAssetRef==='客串02')).toBe(true);
},10000);


it('并发估价锁内按分占款，预算只够一条时不多扣',async()=>{
  ready(task('01')+'\n'+task('02'));
  const {submit,quote}=videos();
  const s=start({maxBatchCredits:2.45});
  await tick();
  expect(quote).toHaveBeenCalledTimes(2);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(s.episodes[0]).toMatchObject({status:'paused_budget',spentCreditsCents:123});
  expect(store.readAutopilotState(id)?.batchSpentCreditsCents).toBe(123);
  expect(Object.values(s.reservations)).toHaveLength(1);
});

it('受理前同步拒绝释放占款，延迟只重试一次',async()=>{
  ready();
  const {confirm,submit}=videos();
  confirm.mockImplementation(()=>{throw new Error('确认失效');});
  const s=start();
  await tick();
  expect(s.reservations['S01E01:video:01'].status).toBe('released');
  expect(s.batchSpentCreditsCents).toBe(0);
  expect(confirm).toHaveBeenCalledTimes(1);
  await tick(5000);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(s.episodes[0]).toMatchObject({status:'paused_error',spentCreditsCents:0});
  expect(submit).not.toHaveBeenCalled();
});

it.each([undefined,'remote-1'])('受理不明或已返回任务号 %s，重试本集也不重复提交',async remote=>{
  ready();
  const {submit}=videos();
  submit.mockImplementation(async (_e,_job,r)=>{r.remoteTaskId=remote;throw new Error('网络断开');});
  const s=start();
  await tick(5000);
  expect(s.episodes[0].status).toBe('paused_error');
  expect(s.reservations['S01E01:video:01'].status).toBe('uncertain');
  expect(s.batchSpentCreditsCents).toBe(123);
  manager.retryEpisode(id,episodeKey);
  await tick(5000);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(s.episodes[0].status).toBe('paused_error');
});

it('估价跨越暂停、停止和新批次时丢弃旧回调',async()=>{
  ready();
  const {quote,submit}=videos();
  const result=await hw.prepareAutoHappywanJob(ep(),'01');
  let resolve!:(r:typeof result)=>void;
  quote.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
  start();
  await tick();
  manager.pause(id);
  await manager.stop(id);
  const next=start();
  resolve(result);
  await tick(1);
  expect(submit).not.toHaveBeenCalled();
  expect(next.batchSpentCreditsCents).toBe(0);
});

it('缺视频素材和全局内容门禁失败均不可估价，提示词同目录优先',async()=>{
  ready(task('01').replace('- @图片1：桥.png','- @图片1：桥.png\n- @视频1：垫片.mp4'));
  write(dir+episodeId+'/桥.png','local');
  expect(hw.collectProjectAssets(ep()).get('桥.png')).toBe(dir+episodeId+'/桥.png');
  const {quote}=videos();
  const s=start();
  await tick();
  expect(s.episodes[0].lastError).toContain('垫片.mp4');
  output('HappyWan提示词',task('01').replace('推镜','横屏 720p'));
  manager.retryEpisode(id,episodeKey);
  await tick();
  expect(s.episodes[0].status).toBe('paused_error');
  expect(quote).not.toHaveBeenCalled();
});

function mockRemoteVideo() {
  const proc=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  vi.mocked(spawn).mockImplementationOnce(()=>{
    queueMicrotask(()=>{
      proc.stdout.write(JSON.stringify({task:{status:'succeeded',content:{url:'https://example.invalid/video'}}}));
      proc.emit('close',0);
    });
    return proc as unknown as ReturnType<typeof spawn>;
  });
  return vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(mp4));
}

it('旧云端任务仅归档候选，重复恢复不查询、不下载、不改主文件和日志',async()=>{
  ready();
  const target=media.mediaTarget(id,clips+'任务01_新_720p.mp4');
  const current=media.commitGeneratedVersion(target,mp4,{source:'happywan',meta:{task_id:'new'}});
  const log=fs.readFileSync(file(clips+'HappyWan任务记录.json'),'utf8');
  const record:AgentRunRecord={runId:'old-run',projectId:id,seasonId,episodeId,episodeKey,step:5,stageCode:'4B',
    mode:'cli',taskKind:'video_gen',nonSandboxedCli:true,status:'interrupted',happywanTaskNo:'01',remoteTaskId:'old',
    startedAt:new Date(Date.now()-60000).toISOString()};
  hw.saveHappywanJob(record,{resolution:'480p',shotLabel:'镜01'});
  const fetch=mockRemoteVideo();
  const first=await hw.recoverHappywanJob(ep(),record.runId,runner.records);
  const again=await hw.recoverHappywanJob(ep(),record.runId,runner.records);
  expect(first.manifest?.activeVersionId).toBe(current.activeVersionId);
  expect(again.manifest?.versions).toHaveLength(2);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fs.readFileSync(file(target.rel))).toEqual(mp4);
  expect(fs.readFileSync(file(clips+'HappyWan任务记录.json'),'utf8')).toBe(log);
});

it('音色任务跨集同角色互斥，抽音异常拒绝成功',()=>{
  const voice=task('91').replace('镜91','音色定音·甲');
  ready(voice);
  output('HappyWan提示词',voice,'第02集');
  videos();
  const video={taskKind:'video_gen' as const,happywanTaskNo:'91'};
  run(video);
  expect(()=>run({...video,episodeId:'第02集'})).toThrow(/资源/);
  vi.mocked(spawnSync).mockReturnValueOnce({status:1,stderr:Buffer.from('ffmpeg failed')} as ReturnType<typeof spawnSync>);
  const t=media.mediaTarget(id,clips+'任务91_音色定音·甲_480p.mp4');
  expect(()=>media.commitGeneratedVersion(t,mp4,{source:'happywan'})).toThrow(/抽音失败/);
});

it('质检返修相同哈希立即暂停',async()=>{
  ready();
  output('质检报告',fail);
  const s=start();
  await tick();
  finish(runner.active()[0]);
  await tick();
  expect(s.episodes[0]).toMatchObject({status:'paused_error',qaAttempts:1});
  expect(s.episodes[0].lastError).toContain('未变化');
});

it('剧本变化后必须重新质检，连续 FAIL 不超过返修上限',async()=>{
  ready();
  output('质检报告',fail);
  const s=start();
  await tick();
  for (let i=1;i<=MAX_QA_RETRIES;i++) {
    expect(runner.active()[0].step).toBe(2);
    output('剧本',script+'\n△ '+i);
    finish(runner.active()[0]);
    await tick();
    expect(runner.active()[0].step).toBe(3);
    output('质检报告',fail+'\n'+i);
    finish(runner.active()[0]);
    await tick();
  }
  expect(s.episodes[0]).toMatchObject({status:'paused_error',qaAttempts:MAX_QA_RETRIES});
  expect(runner.active()).toHaveLength(0);
},15000);

it('跨重启先暂停，续跑自动审批并写审计，普通任务延迟重试一次',async()=>{
  output('节拍表','开场');
  const original=start();
  vi.clearAllTimers();
  runner=new Runner();
  manager=new AutopilotManager(runner,[id]);
  expect(store.readAutopilotState(id)?.status).toBe('paused');
  const s=manager.resume(id);
  await tick();
  const state=store.readState(id)[episodeKey];
  expect(state.step1AutoApprovedBatchId).toBe(original.batchId);
  expect(state.history?.[0]).toMatchObject({action:'autopilot-approve-beat',batchId:original.batchId});
  finish(runner.active()[0],{exitCode:1,readonlyAuditViolation:[]});
  await tick(500);
  expect(runner.active()).toHaveLength(0);
  await tick(1500);
  finish(runner.active()[0],{exitCode:1,readonlyAuditViolation:[]});
  await tick(2000);
  expect(s.episodes[0].status).toBe('paused_error');
  expect([...runner.records.values()].filter(r=>r.projectId===id)).toHaveLength(2);
});

it('剪映全局串行，旧操作单不能完成，重试新单与账本双轨收口',async()=>{
  ready();
  write(clips+'任务01_镜01.mp4',mp4);
  const cue=dir+episodeId+'/剪映成片/'+episodeId+'_导剪操作单.json';
  write(cue,JSON.stringify({draftName:'旧',generatedAt:new Date(Date.now()-1000).toISOString()}));
  write(cue.replace('导剪操作单','剪映编排单'),'{}');
  write(dir+'第02集/视频底片/任务01_镜01.mp4',mp4);
  vi.mocked(spawnSync).mockReturnValue({status:0} as ReturnType<typeof spawnSync>);
  const s=start();
  await tick();
  expect(()=>run({episodeId:'第02集',taskKind:'post_edit'})).toThrow(/槽位|资源/);
  finish(runner.active()[0]);
  await tick(100);
  expect(s.episodes[0].postEditDone).toBe(false);
  await tick(1600);
  write(cue,JSON.stringify({draftName:'新',generatedAt:new Date().toISOString()}));
  finish(runner.active()[0]);
  await tick();
  expect(s.episodes[0]).toMatchObject({status:'completed',ledgerDone:true,postEditDone:true});
  expect(s.status).toBe('completed');
});

it('历史按时间和稳定游标翻页，支持关键词、集、季、状态、天数筛选',()=>{
  const r=run();
  for (let i=0;i<5;i++) runner.records.set('h'+i,{...r,runId:'h'+i,status:i===3?'failed':'completed',
    startedAt:new Date(Date.now()-i*86400000).toISOString()});
  const query={limit:2,status:'completed',episodeKey,seasonId,q:'节拍',days:7};
  const page=manager.getHistory(id,query);
  expect(page).toMatchObject({total:4,hasMore:true,nextCursor:'h1'});
  const next=manager.getHistory(id,{...query,cursor:page.nextCursor!});
  expect(next.items.map(t=>t.runId)).toEqual(['h2','h4']);
  expect(next.hasMore).toBe(false);
  expect(manager.getHistory(id,{...query,days:1}).total).toBe(2);
});

it('路由挂载、缺少能力拒绝启动、结束集号不能猜测',async()=>{
  vi.useRealTimers();
  const api=request(createApp()),base='/api/projects/'+id+'/autopilot';
  await api.get(base).expect(200);
  await api.get(base+'/history').expect(200);
  await api.post(base+'/start').send({mode:'until_episode',seasonId}).expect(400);
  vi.mocked(store.getProfiles).mockReturnValue([]);
  const res=await api.post(base+'/start').send({mode:'single_episode',seasonId}).expect(400);
  expect(res.body.error.message).toContain('执行器');
});


it('失败时即便写出看似合格的节拍也须重试，不能自动拍板',async()=>{
  start();
  await tick();
  output('节拍表','未正常收尾');
  finish(runner.active()[0],{exitCode:1,readonlyAuditViolation:[]});
  await tick(1600);
  expect(runner.active().map(r=>r.step)).toEqual([1]);
  expect(store.readState(id)[episodeKey]?.step1Approved).toBeUndefined();
});

it('估价后提示词变更时锁内拦截，不占款、不提交',async()=>{
  ready();
  const {quote,submit}=videos();
  const result=await hw.prepareAutoHappywanJob(ep(),'01');
  quote.mockImplementationOnce(async ()=>{
    output('HappyWan提示词',task('01','缺少.png'));
    return result;
  });
  const s=start();
  await tick();
  expect(s.episodes[0].waitingReason).toContain('估价后');
  expect(s.batchSpentCreditsCents).toBe(0);
  expect(submit).not.toHaveBeenCalled();
});

it('自动预检与估价签发一次性凭证，手动仍需凭证，垫片变化使其失效',async()=>{
  ready(task('01').replace('- @图片1：桥.png','- @图片1：桥.png\n- @视频1：垫片.mp4'));
  vi.stubEnv('METASO_API_KEY','offline-test-value');
  write(dir+episodeId+'/垫片.mp4',mp4);
  const commands:string[]=[];
  vi.mocked(spawn).mockImplementation((_cmd,argv)=>{
    const proc=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
    const args=argv as string[];
    commands.push(args.includes('--dry-run') ? 'dry' : args[1]);
    queueMicrotask(()=>{
      proc.stdout.write(args[1]==='estimate' ? '积分 1.23\n' : '2 MiB\n');
      proc.emit('close',0);
    });
    return proc as unknown as ReturnType<typeof spawn>;
  });
  const q=await hw.prepareAutoHappywanJob(ep(),'01','720p',4);
  expect(q).toMatchObject({ready:true,estimatedCredits:1.23,seed:4,promptSha256:ep().files[4].sha256});
  expect(commands).toEqual(['dry','estimate']);
  const input:StartAgentRunReq={projectId:id,seasonId,episodeId,mode:'cli',step:5,taskKind:'video_gen',happywanTaskNo:'01'};
  expect(()=>hw.confirmHappywanTask(ep(),input)).toThrow(/凭证/);
  write(dir+episodeId+'/垫片.mp4',Buffer.concat([mp4,mp4]));
  expect(()=>hw.confirmHappywanTask(ep(),{...input,confirmToken:q.confirmToken})).toThrow(/凭证/);
});

it('进度推送仅用内存，事件防抖并在断流时取消心跳',async()=>{
  const res=Object.assign(new EventEmitter(),{set:vi.fn(),flushHeaders:vi.fn(),write:vi.fn()});
  manager.subscribe(id,res as unknown as import('express').Response);
  const scan=vi.spyOn(scanner,'scanProject');
  run();
  const calls=scan.mock.calls.length;
  await tick(200);
  expect(res.write).toHaveBeenCalledTimes(2);
  expect(res.write.mock.calls[1][0]).toContain('"percent":32');
  expect(scan).toHaveBeenCalledTimes(calls);
  res.emit('close');
  await tick(30000);
  expect(res.write).toHaveBeenCalledTimes(2);
});


it.each(['running','interrupted','failed'] as const)('手动收费任务 %s 无远端编号也须先核对',async status=>{
  ready();
  const {quote,submit}=videos();
  runner.records.set('manual',{runId:'manual',projectId:id,seasonId,episodeId,episodeKey,step:5,stageCode:'4B',
    source:'manual',mode:'cli',taskKind:'video_gen',nonSandboxedCli:true,status,happywanTaskNo:'01',
    startedAt:new Date().toISOString()});
  const s=start();
  await tick();
  expect(s.episodes[0]).toMatchObject({status:'paused_error',lastError:expect.stringContaining('核对')});
  manager.retryEpisode(id,episodeKey);
  await tick();
  expect(quote).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  expect(s.reservations).toEqual({});
});

it('其他任务和手动演练失败不拦截本条估价',async()=>{
  ready();
  const {quote}=videos();
  const r:AgentRunRecord={runId:'dry',projectId:id,seasonId,episodeId,episodeKey,step:5,stageCode:'4B',source:'manual',
    taskKind:'video_gen',mode:'dry-run',nonSandboxedCli:false,status:'failed',happywanTaskNo:'01',startedAt:new Date().toISOString()};
  runner.records.set(r.runId,r);
  runner.records.set('other',{...r,runId:'other',mode:'cli',happywanTaskNo:'02'});
  start();
  await tick();
  expect(quote).toHaveBeenCalledTimes(1);
});

it.each([
  [2,'节拍表'],[3,'剧本'],[4,'剧本'],[4,'质检报告'],[5,'剧本'],[5,'分镜表'],[3,'规格']
] as const)('Step %i 登记前拒绝执行期间变更的%s',async(step,upstream)=>{
  ready();
  const r=run({step,skipAutoImageGen:true});
  if (upstream==='规格') store.saveState(id,episodeKey,{...ep().state,rhythmMode:'ensemble'});
  else output(upstream,'已替换上游');
  fs.appendFileSync(file(ep().files[step-1].relPath),'\n新产物');
  finish(r);
  await tick(1);
  expect(runner.records.get(r.runId)).toMatchObject({status:'failed',
    errorMessage:expect.stringContaining('上游文件或规格在任务执行期间已变更，已拒绝登记旧产物')});
  expect(store.readState(id)[episodeKey].baselines?.[step]).toBeUndefined();
});

it('较新共享音色阻止恢复旧定音，首条候选可重读且不触发抽音',async()=>{
  ready();
  const wav='共享资产库/04_角色音色母带/音色_甲.wav';
  write(wav,'新母带');
  const startedAt=new Date(fs.statSync(file(wav)).mtimeMs-60000).toISOString();
  const record:AgentRunRecord={runId:'voice-old',projectId:id,seasonId,episodeId,episodeKey,step:5,stageCode:'4B',
    mode:'cli',taskKind:'video_gen',nonSandboxedCli:true,status:'interrupted',happywanTaskNo:'91',
    remoteTaskId:'old-voice',startedAt};
  hw.saveHappywanJob(record,{resolution:'480p',shotLabel:'音色定音·甲'});
  const fetch=mockRemoteVideo();
  vi.mocked(spawnSync).mockClear();
  const result=await hw.recoverHappywanJob(ep(),record.runId,runner.records);
  expect(result.manifest).toMatchObject({activeVersionId:null,versions:[{isActive:false,meta:{task_id:'old-voice'}}]});
  expect(fs.readFileSync(file(result.manifest!.versions[0].relPath))).toEqual(mp4);
  const again=await hw.recoverHappywanJob(ep(),record.runId,runner.records);
  expect(again.manifest?.versions).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(vi.mocked(spawnSync).mock.calls.some(([cmd])=>cmd==='ffmpeg')).toBe(false);
  expect(fs.readFileSync(file(wav),'utf8')).toBe('新母带');
  expect(ep().detail.videoClips).toHaveLength(0);
  expect(fs.existsSync(file(clips+'HappyWan任务记录.json'))).toBe(false);
});

it('只读违规后重试不能拍板残留节拍，重新验收通过才清除待重试标记',async()=>{
  const s=start();
  await tick();
  output('节拍表','违规残留');
  finish(runner.active()[0],{exitCode:0,readonlyAuditViolation:['规则库/只读.md']});
  await tick();
  expect(store.readAutopilotState(id)?.episodes[0]).toMatchObject({status:'paused_error',pendingRetrySteps:[1]});
  manager.retryEpisode(id,episodeKey);
  await tick();
  expect(runner.active().map(r=>r.step)).toEqual([1]);
  finish(runner.active()[0]);
  await tick();
  expect(s.episodes[0].pendingRetrySteps).toEqual([1]);
  expect(store.readState(id)[episodeKey]?.step1Approved).toBeUndefined();
  await tick(1600);
  output('节拍表','重新执行通过');
  finish(runner.active()[0]);
  await tick();
  expect(store.readAutopilotState(id)?.episodes[0].pendingRetrySteps).toEqual([]);
  expect(store.readState(id)[episodeKey].step1Approved).toBe(true);
  expect(runner.active().map(r=>r.step)).toEqual([2]);
});

it('重启识别中断时残留的 PASS 报告，续跑必须再次执行独立质检',async()=>{
  ready();
  output('质检报告','');
  start();
  await tick();
  expect(runner.active()[0].step).toBe(3);
  output('质检报告',pass);
  vi.clearAllTimers();
  runner=new Runner();
  manager=new AutopilotManager(runner,[id]);
  expect(store.readAutopilotState(id)?.episodes[0].pendingRetrySteps).toEqual([3]);
  const s=manager.resume(id);
  await tick();
  expect(runner.active().map(r=>r.step)).toEqual([3]);
  expect(s.episodes[0].pendingRetrySteps).toEqual([3]);
  output('质检报告',pass+'\n重新核对');
  finish(runner.active()[0]);
  await tick(1);
  expect(store.readAutopilotState(id)?.episodes[0].pendingRetrySteps).toEqual([]);
});

it('并行失败的步骤跨暂停与重启分别保留，完成一项不清除另一项',async()=>{
  ready('',false);
  output('分镜表','');
  start();
  await tick();
  const [ledger,story]=runner.active();
  output('分镜表',board);
  finish(story,{exitCode:0,readonlyAuditViolation:['规则库/只读.md']});
  finish(ledger,{exitCode:1,readonlyAuditViolation:[]});
  await tick();
  vi.clearAllTimers();
  runner=new Runner();
  manager=new AutopilotManager(runner,[id]);
  const s=manager.resume(id);
  manager.retryEpisode(id,episodeKey);
  await tick();
  expect(s.episodes[0].pendingRetrySteps?.slice().sort()).toEqual([4,6]);
  expect(runner.active().map(r=>r.step)).toEqual([6,4]);
  write(scanner.ledgerPath,'{"已完成集数":1}');
  finish(runner.active()[0]);
  await tick();
  expect(store.readAutopilotState(id)?.episodes[0].pendingRetrySteps).toEqual([4]);
});

it.each(['paused_budget','paused_error'])('本集先进入 %s，随后账本通过仍只解锁下一集一次',async status=>{
  ready(status==='paused_budget' ? task('01') : task('01','缺图.png'),false);
  const {submit}=videos();
  const s=start({mode:'until_episode',targetEpisodeNumber:2,maxEpisodeCredits:1});
  await tick();
  expect(s.episodes[0].status).toBe(status);
  expect(s.episodes).toHaveLength(1);
  const ledger=runner.active()[0];
  expect(ledger.step).toBe(6);
  write(scanner.ledgerPath,'{"已完成集数":1}');
  finish(ledger);
  await tick(120);
  manager.scheduleTick(id);
  await tick();
  expect(s.episodes[0]).toMatchObject({status,ledgerDone:true});
  expect(s.episodes.map(w=>w.episodeNumber)).toEqual([1,2]);
  expect(scanner.scanProject(id).episodes).toHaveLength(2);
  expect(runner.active().map(r=>[r.episodeId,r.step])).toEqual([['第02集',1]]);
  expect(submit).not.toHaveBeenCalled();
},10000);

it('刷新快照立即反映执行器启用状态，账本的活动和历史深链均指向归档',()=>{
  ready();
  vi.mocked(store.getProfiles).mockReturnValueOnce([]);
  expect(manager.getSnapshot(id).capabilities.ready).toBe(false);
  run({step:6});
  const next=manager.getSnapshot(id);
  expect(next.capabilities.ready).toBe(true);
  expect(next.activeTasks[0]).toMatchObject({taskCategory:'ledger',targetNodeId:'archive'});
  expect(manager.getHistory(id).items[0].targetNodeId).toBe('archive');
});

it('运行时更换剧本规格优先报告上游变化，不能误报旧剧本不合格',async()=>{
  ready();
  const r=run({step:2,source:'autopilot'});
  store.saveState(id,episodeKey,{...ep().state,scriptSpec:120});
  output('剧本',script+'\n△ 仍按原规格');
  finish(r);
  await tick(1);
  expect(runner.records.get(r.runId)?.errorMessage).toContain('上游文件或规格在任务执行期间已变更，已拒绝登记旧产物');
  expect(store.readState(id)[episodeKey].baselines?.[2]).toBeUndefined();
});

it('已通过初验但排队等待登记时剧本又变更，锁内仍拒绝登记质检结果',async()=>{
  ready();
  const {withProjectLock}=await import('../src/domain/projectWriteLock.js');
  const r=run({step:3});
  output('质检报告',pass+'\n本轮验收');
  await withProjectLock(id,async()=>{
    finish(r);
    await tick(1);
    expect(runner.records.get(r.runId)?.status).toBe('running');
    output('剧本',script+'\n△ 等待登记时改稿');
  });
  await tick(1);
  expect(runner.records.get(r.runId)?.errorMessage).toContain('上游文件或规格在任务执行期间已变更，已拒绝登记旧产物');
  expect(store.readState(id)[episodeKey].baselines?.[3]).toBeUndefined();
});

it('并行估价时任务 02 失败必须精准归因到任务 02，绝不误报成已启动的任务 03',async()=>{
  ready(task('01')+'\n'+task('02')+'\n'+task('03'));
  const {quote}=videos();
  quote.mockImplementation(async (e:Episode,taskNo)=>{
    if (taskNo==='02') {
      return {
        ready:false,confirmToken:undefined,seed:7,promptSha256:e.files[4].sha256,
        summary:'无法取得预估积分（接口限流，请稍后重试）',taskNo,shotLabel:'镜02',resolution:'720p',
        durationSec:4,missingAssets:[],scriptExists:true,apiKeyConfigured:true
      };
    }
    return {
      ready:true,estimatedCredits:1.23,confirmToken:'mock-'+taskNo,seed:7,promptSha256:e.files[4].sha256,
      summary:'预估',taskNo,shotLabel:'镜'+taskNo,resolution:'720p',durationSec:4,missingAssets:[],scriptExists:true,apiKeyConfigured:true
    };
  });
  const s=start();
  await tick(5000);
  expect(s.episodes[0].status).toBe('paused_error');
  expect(s.episodes[0].currentStageLabel).toBe('生片 · 任务02');
  expect(s.episodes[0].lastError).toContain('任务 02');
  expect(s.episodes[0].lastError).not.toContain('Error:');
});

it('云端明确返回审核失败（remoteTerminalStatus=failed）时释放占款、透出真实原因并允许重试',async()=>{
  ready();
  const {submit}=videos();
  let attempt=0;
  submit.mockImplementation(async (_e,_job,r)=>{
    attempt++;
    r.remoteTaskId='remote-'+attempt;
    if (attempt===1) {
      r.remoteTerminalStatus='failed';
      r.remoteErrorCode='seedance_output_video_copyright_rejected';
      throw new Error('平台版权审核未通过：生成的视频可能涉及版权限制，未通过审核');
    }
    return new Promise(()=>{});
  });
  const s=start();
  await tick(5000);
  expect(s.episodes[0].status).toBe('paused_error');
  expect(s.episodes[0].currentStageLabel).toBe('生片 · 任务01');
  expect(s.episodes[0].lastError).toContain('任务 01');
  expect(s.episodes[0].lastError).toContain('版权');
  expect(s.reservations['S01E01:video:01'].status).toBe('released');
  expect(s.batchSpentCreditsCents).toBe(0);
  expect(s.episodes[0].spentCreditsCents).toBe(0);
  manager.retryEpisode(id,episodeKey);
  await tick(200);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(s.reservations['S01E01:video:01'].status).toBe('reserved');
});

it('voiceLabel 精准提取方括号内定音标签，不把整行标题泄漏到 MP4 文件名',()=>{
  ready([
    '### 任务 91｜对应镜号：[音色定音·玄光老住持]（480P 无背景音纯干声定音 · 不计入正片时长）',
    '时长 6 秒 分辨率 480P 音轨 开启','- @图片1：桥.png','~~~text',
    '【概要】','【参考素材绑定】@图片1','【整体设定】3D非真人，无背景音','【分镜设计】朗读','~~~'
  ].join('\n').replaceAll('~~~',String.fromCharCode(96).repeat(3)));
  expect(hw.voiceLabel(ep(),'91')).toBe('音色定音·玄光老住持');
});

it('局部补镜外部任务接入 Runner 后实时进入任务生产大厅并在完成后归档到历史记录',()=>{
  ready();
  const stop = vi.fn();
  const tracker = runner.trackExternalRun({
    projectId: id,
    seasonId,
    episodeId,
    episodeKey,
    step: 5,
    taskKind: 'video_gen',
    engineLabel: 'HappyWan（局部补镜）',
    happywanTaskNo: '03',
    targetAssetRef: '补镜 · 任务03 (0.0s–5.2s)',
    estimatedCreditsCents: 19890,
    slotKey: 'video',
    initialLabel: '正在提交补镜请求…',
    initialDetail: '提交局部补镜（720P · 5秒）',
    stop,
  });

  const snap1 = manager.getSnapshot(id);
  expect(snap1.slots.video.used).toBe(1);
  expect(snap1.activeTasks).toHaveLength(1);
  expect(snap1.activeTasks[0]).toMatchObject({
    runId: tracker.runId,
    taskLabel: '补镜 · 任务03 (0.0s–5.2s)',
    taskCategory: 'video',
    targetNodeId: 'video:03',
    status: 'running',
    percent: 5,
  });

  tracker.updateProgress(52, '云端正在渲染补镜画面…', { remoteTaskId: 'hw-pk-1', label: '云端补镜渲染中' });
  const snap2 = manager.getSnapshot(id);
  expect(snap2.activeTasks[0].percent).toBe(52);
  expect(snap2.activeTasks[0].detail).toBe('云端正在渲染补镜画面…');
  expect(snap2.activeTasks[0].remoteTaskId).toBe('hw-pk-1');

  tracker.finish('completed');
  const snap3 = manager.getSnapshot(id);
  expect(snap3.slots.video.used).toBe(0);
  expect(snap3.activeTasks).toHaveLength(0);
  expect(snap3.recentEvents.some(e => e.runId === tracker.runId && e.status === 'completed')).toBe(true);
  expect(snap3.todayStats.creditsUsedCents).toBeGreaterThanOrEqual(19890);
});

it('已完结历史集豁免新规追溯降级与共享账本待复核，未完结新集仍严格校验',()=>{
  ready();
  // 写入一条会触发新规 UNNUMBERED_ASSET 报错的分镜表（未编号固定道具）
  output('分镜表', '|镜01|0|4|近|本季限定道具·防蓝光千里眼|走|无|无|A|');
  // 共享账本在 Step 6 后发生变更（模拟后续剧集更新全局账本）
  store.saveState(id, episodeKey, {
    step6Committed: true,
    baselines: { 6: { '状态库/06_实时状态账本.json': 'old-hash-from-ep1' } },
  });

  // 1) 未预装剪映草稿（未完结）：第 4 步必须被新规拦截（in_progress / fail），但第 6 步不因共享账本变动误报待复核
  const unfinished = ep();
  expect(unfinished.detail.steps[3].status).toBe('in_progress');
  expect(unfinished.detail.steps[3].validationStatus).toBe('fail');
  expect(unfinished.detail.steps[5].stale).toBeUndefined();
  expect((validateEpisode(unfinished, 'storyboard', undefined, undefined, undefined, { allowHistoricalExempt: true }) as { passed: boolean }).passed).toBe(false);

  // 2) 写入剪映导剪操作单（已完结历史集）：第 4 步自动豁免追溯报错，不降级，仅带中性「历史完结豁免」徽章
  write(dir + episodeId + '/剪映成片/' + episodeId + '_导剪操作单.json', JSON.stringify({
    draftName: '测试剧_S01E01_第01集',
    generatedAt: new Date().toISOString(),
    totalDurationSec: 68.5,
  }));
  const finished = ep();
  expect(finished.detail.steps[3].status).toBe('completed');
  expect(finished.detail.steps[3].validationStatus).toBe('pass');
  expect(finished.detail.steps[3].badges).toContainEqual({ tone: 'neutral', label: '历史完结豁免' });
  expect(finished.detail.steps[5].stale).toBeUndefined();
  // 只读检视历史集时不报红，但显式传入编辑内容（重修校验）仍严格按最新规则执行
  expect((validateEpisode(finished, 'storyboard', undefined, undefined, undefined, { allowHistoricalExempt: true }) as { passed: boolean }).passed).toBe(true);
  expect((validateEpisode(finished, 'storyboard', '|镜01|0|4|近|本季限定道具·防蓝光千里眼|走|无|无|A|', undefined, undefined, { allowHistoricalExempt: true }) as { passed: boolean }).passed).toBe(false);
});

it('历史流水线接口自动归档停止批次、支持按 batchId 查任务明细并回填历史运行记录',async()=>{
  ready();
  // 模拟一个早期未写入 autopilot-batches.json 的历史批次（仅存在于 runs 记录中）
  const legacyBatchId = 'legacy-batch-001';
  const legacyRun: AgentRunRecord = {
    runId: 'legacy-run-1',
    projectId: id,
    seasonId,
    episodeId,
    episodeKey,
    step: 5,
    stageCode: '4B',
    mode: 'cli',
    taskKind: 'video_gen',
    source: 'autopilot',
    batchId: legacyBatchId,
    happywanTaskNo: '01',
    engineLabel: 'HappyWan',
    nonSandboxedCli: false,
    estimatedCreditsCents: 15912,
    status: 'completed',
    startedAt: '2026-12-28T01:00:00.000Z',
    endedAt: '2026-12-28T01:05:00.000Z',
    durationMs: 300000,
  };
  runner.records.set(legacyRun.runId, legacyRun);

  // 启动并停止一个新批次
  const s = start({ videoResolutionPolicy: '720p', maxBatchCredits: 5000 });
  const activeBatchId = s.batchId!;
  await manager.stop(id, false);

  const batches = manager.getBatches(id);
  expect(batches.length).toBeGreaterThanOrEqual(2);
  const stoppedBatch = batches.find(b => b.batchId === activeBatchId);
  const legacyBatch = batches.find(b => b.batchId === legacyBatchId);
  expect(stoppedBatch).toBeDefined();
  expect(stoppedBatch?.status).toBe('stopped');
  expect(stoppedBatch?.config?.videoResolutionPolicy).toBe('720p');
  expect(legacyBatch).toBeDefined();
  expect(legacyBatch?.inferredFromRuns).toBe(true);
  expect(legacyBatch?.batchSpentCreditsCents).toBe(15912);

  // 按 batchId 过滤任务明细
  const legacyHistory = manager.getHistory(id, { batchId: legacyBatchId });
  expect(legacyHistory.items).toHaveLength(1);
  expect(legacyHistory.items[0].batchId).toBe(legacyBatchId);
});
