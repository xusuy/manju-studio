import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { MAX_QA_RETRIES, type AgentRunRecord, type AutopilotState, type StartAgentRunReq, type StartAutopilotReq } from '@manju/shared';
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
const videoReviewMod=await import('../src/domain/videoReview.js');
const pickupMod=await import('../src/domain/pickupStore.js');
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
it('飞书补图先走 Codex，不需逐张确认，成功后不调用 API',async()=>{
  ready(task('01'));
  output('分镜表','|镜01|0|4|近|客串01|走|无|无|A|');
  const apimart=await import('../src/agents/apimartImageRunner.js');
  vi.spyOn(apimart,'hasApimartImageFallback').mockReturnValue(true);
  const runApi=vi.spyOn(apimart,'runApimartImageFallback');
  videos();remoteManager();
  const s=start();await tick(100);
  const image=runner.active().find(r=>r.taskKind==='image_gen');
  expect(image?.targetAssetRef).toBe('客串01');
  expect(s.episodes[0].apiImageConsent).toBeUndefined();
  expect(s.episodes[0].status).not.toBe('paused_error');
  write(guest+'客串01_甲.png','image');
  finish(image!);await tick(100);
  expect(runner.records.get(image!.runId)?.status).toBe('completed');
  expect(runApi).not.toHaveBeenCalled();
});
it('飞书 Codex 失败先确认本集 API 生图一次，确认后同集另一张缺图不再询问',async()=>{
  ready(task('01'));output('分镜表',board);
  const apimart=await import('../src/agents/apimartImageRunner.js');
  vi.spyOn(apimart,'hasApimartImageFallback').mockReturnValue(true);
  const runApi=vi.spyOn(apimart,'runApimartImageFallback').mockImplementation(async ({ep:targetEp,missingRefs})=>{
    const written:string[]=[];
    for(const ref of missingRefs){
      const rel=guest+(ref==='客串01'?'客串01_甲.png':'客串02_乙.png');
      fs.mkdirSync(path.dirname(path.join(targetEp.root,rel)),{recursive:true});
      fs.writeFileSync(path.join(targetEp.root,rel),Buffer.from('89504e470d0a1a0a','hex'));
      written.push(rel);
    }
    return {createdPaths:written};
  });
  videos();remoteManager();
  const s=start({concurrency:{image:1}});await tick(100);
  const quota='本机 Codex 额度已达上限（预计 12:04 PM 恢复）';
  const first=runner.active().find(r=>r.taskKind==='image_gen')!;
  expect(first.targetAssetRef).toBe('客串01');
  finish(first,{exitCode:1,readonlyAuditViolation:[],error:quota});await tick(50);
  expect(s.episodes[0].status).toBe('paused_error');
  expect(s.episodes[0].incident).toMatchObject({kind:'image_gen',asset:'客串01'});
  expect(s.episodes[0].apiImageConsent).toBeUndefined();
  expect(runApi).not.toHaveBeenCalled();
  const confirm=await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:s.episodes[0].incident!.id,action:'confirmImage'});
  expect(confirm.ok).toBe(true);
  await tick(100);
  expect(s.episodes[0].apiImageConsent).toBeDefined();
  expect(s.episodes[0].status).toBe('running');
  const retry=runner.active().find(r=>r.taskKind==='image_gen')!;
  expect(retry.runId).not.toBe(first.runId);
  finish(retry,{exitCode:1,readonlyAuditViolation:[],error:quota});await tick(200);
  expect(runApi).toHaveBeenCalledTimes(1);
  expect(runApi.mock.calls[0][0].missingRefs).toEqual(['客串01']);
  expect(runner.records.get(retry.runId)?.status).toBe('completed');
  expect(s.episodes[0].incident).toBeUndefined();
  const second=runner.active().find(r=>r.taskKind==='image_gen');
  expect(second?.targetAssetRef).toBe('客串02');
  expect(s.episodes[0].apiImageConsent).toBeDefined();
  finish(second!,{exitCode:1,readonlyAuditViolation:[],error:quota});await tick(200);
  expect(runApi).toHaveBeenCalledTimes(2);
  expect(runApi.mock.calls[1][0].missingRefs).toEqual(['客串02']);
  expect(runner.records.get(second!.runId)?.status).toBe('completed');
  expect(s.episodes[0].apiImageConsent).toBeDefined();
  expect(s.episodes[0].incident?.review?.items.map(i=>i.source)).toEqual(['API','API']);
  expect(s.episodes[0].incident?.imagePlan).toBeUndefined();
});
it('单集 API 生图授权不继承到新批次或另一集',async()=>{
  ready(task('01'));output('分镜表','|镜01|0|4|近|客串01|走|无|无|A|');
  const apimart=await import('../src/agents/apimartImageRunner.js');
  vi.spyOn(apimart,'hasApimartImageFallback').mockReturnValue(true);
  videos();remoteManager();
  const s=start();await tick(100);
  finish(runner.active().find(r=>r.taskKind==='image_gen')!,{exitCode:1,readonlyAuditViolation:[],error:'额度上限'});
  await tick(50);
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:s.episodes[0].incident!.id,action:'confirmImage'})).ok).toBe(true);
  expect(s.episodes[0].apiImageConsent).toBeDefined();
  await manager.stop(id);
  fs.mkdirSync(file(dir+'第02集'),{recursive:true});
  const next=start({startEpisodeId:'第02集'});
  expect(next.episodes[0].episodeKey).toBe('S01E02');
  expect(next.episodes[0].apiImageConsent).toBeUndefined();
});
const png=(n:number)=>Buffer.from('89504e470d0a1a0a0'+n,'hex');
it('图审上传图片仅发送飞书图片键，同一文件复用，变更后拒绝发旧卡',async()=>{
  const {s}=reviewFixture();await tick(150);
  const {render}=await import('../src/domain/feishuCards.js');
  const {FeishuTransport}=await import('../src/agents/feishuWorker.js');
  const d=render({state:s,previews:{},running:0,completed:0,errors:0,videos:0}).find(d=>d.images)!;
  const calls=vi.fn(async (url:string,init:RequestInit)=>{
    if(url.includes('tenant_access_token'))return Response.json({code:0,expire:7200,tenant_access_token:'mock'});
    if(url.endsWith('/images')){
      const form=init.body as FormData;
      expect(form.get('image_type')).toBe('message');expect(form.get('image')).toBeInstanceOf(Blob);
      return Response.json({code:0,data:{image_key:'img_mock'}});
    }
    const body=JSON.parse(String(init.body));
    expect(body.content).toContain('img_mock');expect(body.content).not.toContain('review:');
    expect(body.content).not.toContain('分季生产');
    return Response.json({code:0,data:{message_id:'mid',chat_id:'cid'}});
  });
  vi.stubGlobal('fetch',calls);
  try{
    const t=new FeishuTransport({appId:'demo',secret:'mock',tenant:'test',owner:'test'});
    await t.deliver(d,'first');await t.deliver(d,'second','mid');
    expect(calls.mock.calls.filter(([u])=>u.endsWith('/images'))).toHaveLength(2);
    write(guest+'客串02_乙.png',Buffer.concat([png(1),png(2)]));
    await expect(t.deliver(d,'third','mid')).rejects.toThrow('Review image unavailable');
    expect(calls.mock.calls.filter(([u])=>u.includes('/messages'))).toHaveLength(2);
  }finally{vi.unstubAllGlobals();}
});
it('图审按本集分镜收齐主角正面和三视图，不夹带其他角色',async()=>{
  const {imagePlan,imageReview}=await import('../src/domain/feishuImages.js');
  ready();output('分镜表',board.replace('客串01 客串02','角色01 角色01'));
  const folder='共享资产库/01_角色定妆与三视图/';
  expect(imagePlan(ep()).count).toBe(2);
  write(folder+'角色01_甲_正面定妆.png',png(1));
  expect(imagePlan(ep()).count).toBe(1);
  write(folder+'角色01_甲_三视图.png',png(2));write(folder+'角色02_乙_三视图.png',png(3));
  expect(imageReview(ep()).items.map(v=>v.label)).toEqual(['角色01 · 正面定妆','角色01 · 三视图']);
});
function seedGeneratedBatchImages(s:AutopilotState,items:Array<{ref:string;rel:string;name:string}>){
  const at=new Date().toISOString();
  items.forEach((it,i)=>runner.records.set('seed-image-'+i,{
    runId:'seed-image-'+i,projectId:id,seasonId,episodeId,episodeKey,step:4,stageCode:'4',mode:'cli',
    taskKind:'image_gen',source:'autopilot',batchId:s.batchId!,targetAssetRef:it.ref,status:'completed',
    startedAt:at,endedAt:at,durationMs:1,exitCode:0,engineLabel:'本机 Codex（视觉生图）',
    generatedAssets:[{relPath:it.rel,name:it.name,category:'guest',size:1,ext:'.png',created:true,referencedShots:[]}],
  } as any));
}
function reviewFixture(seed:Array<{ref:string;rel:string;name:string}>=[
  {ref:'客串01',rel:guest+'客串01_甲.png',name:'客串01_甲.png'},
  {ref:'客串02',rel:guest+'客串02_乙.png',name:'客串02_乙.png'},
]){
  ready();output('分镜表',board);
  write(guest+'客串01_甲.png',png(1));write(guest+'客串02_乙.png',png(2));
  const v=videos();remoteManager();
  const s=start(),w=s.episodes[0];
  seedGeneratedBatchImages(s,seed);
  return {...v,s,w,cmd:()=>({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id})};
}
it('图审只列本批次新生成的图片；旧素材不进入审批，通过后才进入视频确认',async()=>{
  const {quote,submit,w,cmd}=reviewFixture([{ref:'客串01',rel:guest+'客串01_甲.png',name:'客串01_甲.png'}]);
  await tick(150);
  expect(w.incident?.review?.items.map(v=>v.label)).toEqual(['客串01 · 甲']);
  expect(w.incident?.review?.items.some(v=>v.rel===guest+'客串02_乙.png')).toBe(false);
  expect(w.lastError).toContain('1 张新生成图片待审批');
  expect((await manager.command({...cmd(),action:'approveImages'})).ok).toBe(true);await tick(200);
  expect(w.imageApproval?.count).toBe(1);
  expect(quote).toHaveBeenCalledTimes(1);
  expect(w.incident?.kind).toBe('video_gen');
  expect(submit).not.toHaveBeenCalled();
});
it('图审前禁止估价，网页重试不放行，整集通过后仍须视频确认',async()=>{
  const {quote,submit,w,cmd}=reviewFixture();await tick(150);
  expect(w.incident?.review?.items).toHaveLength(2);
  const old=cmd();
  manager.retryEpisode(id,episodeKey);await tick(150);
  expect(w.incident?.review?.items).toHaveLength(2);
  expect((await manager.command({...old,action:'approveImages'})).ok).toBe(false);
  expect(quote).not.toHaveBeenCalled();
  const approve={...cmd(),action:'approveImages' as const};
  expect((await manager.command(approve)).ok).toBe(true);
  expect((await manager.command(approve)).ok).toBe(false);await tick(200);
  expect(w.imageApproval?.count).toBe(2);expect(quote).toHaveBeenCalledTimes(1);
  expect(w.incident?.kind).toBe('video_gen');expect(submit).not.toHaveBeenCalled();
});
it('更换原图后旧版审批失效，派发最新版本且没有视频订单',async()=>{
  const {w,cmd,quote}=reviewFixture();await tick(150);
  const old=w.incident!.review!.revision;
  write(guest+'客串01_甲.png',Buffer.concat([png(3),png(4)]));
  expect((await manager.command({...cmd(),action:'approveImages'})).ok).toBe(false);
  await tick(150);
  expect(w.incident?.review?.revision).toBeTruthy();
  expect(w.incident?.review?.revision).not.toBe(old);expect(quote).not.toHaveBeenCalled();
});
it('勾选返修意见只传给指定单图，保留旧版本，返修后重新审批',async()=>{
  const {w,cmd,quote}=reviewFixture();await tick(150);
  const old=w.incident!.review!.revision;
  expect((await manager.command({...cmd(),action:'repairImages',selected:[2]})).ok).toBe(false);
  expect((await manager.command({...cmd(),action:'repairImages',selected:[1],note:'保留盔甲，改成夜景'})).ok).toBe(true);
  await tick(150);
  const img=runner.active().find(r=>r.taskKind==='image_gen')!;
  const target=guest+'客串02_乙.png';
  expect(img?.targetAssetRelPath).toBe(target);
  expect(vi.mocked(cli.runCli).mock.calls.at(-1)![4]).toContain('保留盔甲，改成夜景');
  write(guest+'.versions/客串02_乙.png/.staging_'+img.runId+'.png',png(3));
  finish(img);await tick(200);
  expect(w.imageRepairs).toBeUndefined();
  expect(w.incident?.review?.revision).toBeTruthy();expect(w.incident?.review?.revision).not.toBe(old);
  expect(fs.readFileSync(file(target))).toEqual(png(3));
  expect(fs.readFileSync(file(guest+'客串01_甲.png'))).toEqual(png(1));
  expect(ep().assets.find(a=>a.relPath===target)?.versionCount).toBeGreaterThanOrEqual(2);
  expect(quote).not.toHaveBeenCalled();
});
it('图审后替换原图，旧视频确认失效且自动返回审图',async()=>{
  const {w,cmd,submit}=reviewFixture();await tick(150);
  expect((await manager.command({...cmd(),action:'approveImages'})).ok).toBe(true);await tick(180);
  expect(w.incident?.kind).toBe('video_gen');
  write(guest+'客串01_甲.png',Buffer.concat([png(3),png(2)]));
  expect((await manager.command({...cmd(),action:'approve'})).ok).toBe(false);await tick(180);
  expect(submit).not.toHaveBeenCalled();expect(w.incident?.review?.items).toHaveLength(2);
  expect(w.imageApproval).toBeUndefined();
});
it('图审返修过程中换图时禁止晋升过时结果',async()=>{
  const {w,cmd,quote}=reviewFixture();await tick(150);
  expect((await manager.command({...cmd(),action:'repairImages',selected:[1]})).ok).toBe(true);await tick(150);
  const img=runner.active().find(r=>r.taskKind==='image_gen')!;
  const newer=Buffer.concat([png(3),png(2)]);
  write(guest+'客串02_乙.png',newer);
  write(guest+'.versions/客串02_乙.png/.staging_'+img.runId+'.png',png(4));
  finish(img);await tick(200);
  expect(w.status).toBe('paused_error');
  expect(fs.readFileSync(file(guest+'客串02_乙.png'))).toEqual(newer);
  expect(quote).not.toHaveBeenCalled();
});
it('退回返修即便本集曾授权也不能自动降级到付费 API',async()=>{
  const {w,s,cmd}=reviewFixture();await tick(150);
  w.apiImageConsent={at:new Date().toISOString(),batch:s.batchId!,episode:episodeKey};
  const a=await import('../src/agents/apimartImageRunner.js');
  vi.spyOn(a,'hasApimartImageFallback').mockReturnValue(true);
  const api=vi.spyOn(a,'runApimartImageFallback').mockRejectedValue(Error('unexpected API'));
  expect((await manager.command({...cmd(),action:'repairImages',selected:[0,1]})).ok).toBe(true);
  await tick(150);
  finish(runner.active().find(r=>r.taskKind==='image_gen')!,{exitCode:1,error:'限额',readonlyAuditViolation:[]});
  await tick(150);
  expect(api).not.toHaveBeenCalled();expect(w.imageRepairs?.items).toHaveLength(2);
  expect(w.status).toBe('paused_error');expect(w.incident?.imagePlan).toBeUndefined();
});
it('没有可用 Codex 也必须等待本集授权后才能直接用 API',async()=>{
  ready();output('分镜表',board.replace('客串01 客串02','客串01'));
  const a=await import('../src/agents/apimartImageRunner.js');
  vi.spyOn(a,'hasApimartImageFallback').mockReturnValue(true);
  const api=vi.spyOn(a,'runApimartImageFallback').mockImplementation(async()=>{
    const rel=guest+'客串01_甲.png';write(rel,png(1));return {createdPaths:[rel]};
  });
  const available=store.getProfiles().filter(p=>p.role!=='image_gen');
  vi.mocked(store.getProfiles).mockReturnValue(available);
  videos();remoteManager();const s=start();await tick(150);
  const w=s.episodes[0];
  expect(w.incident?.imagePlan?.count).toBe(1);expect(api).not.toHaveBeenCalled();
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'confirmImage'})).ok).toBe(true);
  await tick(200);
  expect(api).toHaveBeenCalledTimes(1);expect(w.incident?.review?.items[0].source).toBe('API');
});
const trialId='飞书指挥中心测试剧目';
const trialFront='共享资产库/01_角色定妆与三视图/角色01_甲_正面定妆.png';
const trialSheet='共享资产库/01_角色定妆与三视图/角色01_甲_三视图.png';
const trialScene='共享资产库/03_常驻场景母图/场景01_桥.png';
const trialProp='共享资产库/02_核心道具与全息UI母图/道具01_匣.png';
const trialGuest=guest+'客串01_甲.png';
const stagingFor=(rel:string,runId:string)=>rel.slice(0,rel.lastIndexOf('/'))+'/.versions/'+rel.slice(rel.lastIndexOf('/')+1)+
  '/.staging_'+runId+path.extname(rel);
function trialFixture(projectId=trialId,startOpts:Partial<StartAutopilotReq>={}){
  for(const abs of [path.join(root,projectId),path.join(root,'.runtime','projects',projectId)]){
    expect(abs.startsWith(path.resolve(root)+path.sep)).toBe(true);
    fs.rmSync(abs,{recursive:true,force:true});
  }
  id=projectId;
  write(scanner.ledgerPath,'{"当前季数":1,"已完成集数":0}');
  write('工具/HappyWan视频生成客户端.py','# HappyWan metaso.cn');
  write('工具/剪映草稿构建工具.py','# test');
  fs.mkdirSync(file(clips),{recursive:true});
  scanner.discoverProjects();
  ready(task('01'));
  output('分镜表','|镜01|0|4|近|角色01 客串01 场景01 道具01|走|无|无|A|');
  write(trialFront,png(1));write(trialSheet,png(2));write(trialScene,png(3));write(trialProp,png(4));write(trialGuest,png(5));
  const v=videos();remoteManager();
  const s=start(startOpts);manager.pause(id);
  const w=s.episodes[0];w.pendingRetrySteps=[5];
  const rels=[trialFront,trialSheet,trialGuest,trialScene,trialProp];
  for(const [i,rel] of rels.entries())runner.records.set('trial-seed-'+i,{
    runId:'trial-seed-'+i,projectId:id,seasonId,episodeId,episodeKey,step:4,stageCode:'4',mode:'cli',taskKind:'image_gen',
    source:'autopilot',batchId:s.batchId!,targetAssetRef:'角色01',engineLabel:'本机 Codex（视觉生图）',nonSandboxedCli:true,
    status:'completed',startedAt:new Date().toISOString(),generatedAssets:[{relPath:rel,name:path.basename(rel),url:'',
      category:'prop',size:1,ext:'.png',created:true}],
  });
  return {...v,s,w};
}
function beatContent(synopsis='老陈要守住零失误，阿七越帮越忙，最后滚出测试配重。',
  design='用极限物理反差制造笑点，四拍蓄势、升级、翻车、落钩。'){
  return ['# 第01集 节拍表：《最后十步》','','## 主创审批摘要','本集概要：'+synopsis,'设计思路：'+design,
    '','## 完整节拍表','FULL_BEAT_TABLE_MARKER 这里是不应进入飞书卡片的完整节拍正文。'].join('\n');
}
function beatFixture(projectId?:string,startOpts:Partial<StartAutopilotReq>={},withBeat=true){
  if(projectId){
    for(const abs of [path.join(root,projectId),path.join(root,'.runtime','projects',projectId)]){
      expect(abs.startsWith(path.resolve(root)+path.sep)).toBe(true);
      fs.rmSync(abs,{recursive:true,force:true});
    }
    id=projectId;
    write(scanner.ledgerPath,'{"当前季数":1,"已完成集数":0}');
    write('工具/HappyWan视频生成客户端.py','# HappyWan metaso.cn');
    write('工具/剪映草稿构建工具.py','# test');
    fs.mkdirSync(file(clips),{recursive:true});
    scanner.discoverProjects();
  }
  if(withBeat)output('节拍表',beatContent());
  scanner.discoverProjects();
  remoteManager();
  const s=start(startOpts),w=s.episodes[0];
  return {s,w};
}
it('真正的新集先运行节拍阶段，节拍产出后停在拍板卡，不自动进入剧本',async()=>{
  const {s,w}=beatFixture(undefined,{},false);
  await tick(100);
  const run=runner.active().find(r=>r.step===1)!;
  expect(run).toBeTruthy();
  expect(w.incident).toBeUndefined();
  expect(store.readState(id)[episodeKey]?.step1Approved).toBeUndefined();
  output('节拍表',beatContent('主角第一天上班就被一张旧账单认成担保人。','用新人的积极和旧账的无情形成第一拍反差。'));
  finish(run);await tick(200);
  expect(s.status).toBe('running');expect(w.status).toBe('paused_error');
  expect(w.incident?.beat).toMatchObject({synopsis:'主角第一天上班就被一张旧账单认成担保人。',
    design:'用新人的积极和旧账的无情形成第一拍反差。'});
  expect(store.readState(id)[episodeKey]?.step1Approved).toBeUndefined();
  expect(runner.active()).toHaveLength(0);
});
it('新集节拍先发只含概要和设计思路的拍板卡，通过前不开始写剧本',async()=>{
  const {s,w}=beatFixture();
  await tick(100);
  expect(s.status).toBe('running');expect(w.status).toBe('paused_error');
  expect(w.incident).toMatchObject({step:1,beat:{
    revision:ep().files[0].sha256,title:'第01集 节拍表：《最后十步》',
    synopsis:'老陈要守住零失误，阿七越帮越忙，最后滚出测试配重。',
    design:'用极限物理反差制造笑点，四拍蓄势、升级、翻车、落钩。'}});
  expect(store.readState(id)[episodeKey]?.step1Approved).toBeUndefined();
  expect(w.pendingRetrySteps).toBeUndefined();
  expect(runner.active()).toHaveLength(0);
  await tick(500);
  expect(runner.active()).toHaveLength(0);
  const {render}=await import('../src/domain/feishuCards.js');
  const snap={state:s,previews:{},running:0,completed:0,errors:0,videos:0},card=render(snap).find(d=>d.key==='issue-'+w.incident!.id)!;
  const actions=Object.values(card.commands).map(c=>c.action);
  expect(actions.filter(a=>a==='approveBeat')).toHaveLength(1);
  expect(actions.filter(a=>a==='reviseBeat')).toHaveLength(1);
  expect(actions).toContain('defer');
  expect(JSON.stringify(card.body)).toContain('本集剧情概要');
  expect(JSON.stringify(card.body)).toContain('设计思路');
  expect(JSON.stringify(card.body)).toContain('最后滚出测试配重');
  expect(JSON.stringify(card.body)).not.toContain('FULL_BEAT_TABLE_MARKER');
  expect(card.body.header.title.content).toContain('节拍待拍板');
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'reviseBeat'})).ok).toBe(false);
  const incident=w.incident!.id;
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:incident,action:'approveBeat'})).ok).toBe(true);
  expect(store.readState(id)[episodeKey]?.step1Approved).toBe(true);
  expect(w.incident).toBeUndefined();expect(w.decision).toMatchObject({outcome:'resolved'});
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:incident,action:'approveBeat'})).ok).toBe(false);
  await tick(100);
  expect(runner.active().map(r=>r.step)).toEqual([2]);
  expect(vi.mocked(cli.runCli).mock.calls).toHaveLength(1);
});
it('节拍卡可按意见返修，修改后必须重新拍板，旧意见卡失效',async()=>{
  const {s,w}=beatFixture();
  await tick(100);
  const oldIncident=w.incident!.id;
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:oldIncident,
    action:'reviseBeat',note:'   '})).ok).toBe(false);
  expect(w.incident?.beat?.revision).toBe(ep().files[0].sha256);
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:oldIncident,
    action:'reviseBeat',note:'把第三拍的反转再狠一点'})).ok).toBe(true);
  expect(w.incident).toBeUndefined();expect(w.pendingRetrySteps).toContain(1);
  expect(w.directive?.step).toBe(1);expect(w.directive?.note).toContain('把第三拍的反转再狠一点');
  expect(store.readState(id)[episodeKey]?.step1Approved).toBe(false);
  await tick(100);
  const run=runner.active().find(r=>r.step===1)!;
  expect(run).toBeTruthy();
  const prompt=vi.mocked(cli.runCli).mock.calls.at(-1)![4];
  expect(prompt).toContain('把第三拍的反转再狠一点');
  expect(prompt).toContain('主创审批摘要');
  output('节拍表',beatContent('返修后的阴谋升级，主角被迫在最后一拍签下新债。','把第三拍改成当众翻车，再用新债把赢家也拉下水。'));
  finish(run);await tick(200);
  expect(store.readState(id)[episodeKey]?.step1Approved).toBe(false);
  expect(w.status).toBe('paused_error');expect(s.status).toBe('running');
  expect(w.incident?.beat).toMatchObject({revision:ep().files[0].sha256,
    synopsis:'返修后的阴谋升级，主角被迫在最后一拍签下新债。',design:'把第三拍改成当众翻车，再用新债把赢家也拉下水。'});
  expect(w.incident?.id).not.toBe(oldIncident);
  expect(runner.active()).toHaveLength(0);
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:oldIncident,action:'approveBeat'})).ok).toBe(false);
});
it('节拍拍板规则不限定测试剧目，多集批次同样必须先过这一关',async()=>{
  const {s,w}=beatFixture('普通剧目',{mode:'until_episode',targetEpisodeNumber:2});
  await tick(100);
  expect(w.incident?.beat).toMatchObject({synopsis:'老陈要守住零失误，阿七越帮越忙，最后滚出测试配重。'});
  expect(w.status).toBe('paused_error');expect(runner.active()).toHaveLength(0);
  expect(store.readState(id)[episodeKey]?.step1Approved).toBeUndefined();
  const incident=w.incident!.id;
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:incident,action:'approveBeat'})).ok).toBe(true);
  expect(store.readState(id)[episodeKey]?.step1Approved).toBe(true);
  await tick(100);
  expect(runner.active().map(r=>r.step)).toEqual([2]);
});
it('节拍表变化会换新卡，旧卡不能拿旧摘要放行',async()=>{
  const {s,w}=beatFixture();
  await tick(100);
  const old=w.incident!.id;
  output('节拍表',beatContent('改动后的剧情概要，结局改成主角反被追债。','改动后的设计：把反转提前到第二拍。'));
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:old,action:'approveBeat'})).ok).toBe(false);
  expect(w.incident?.id).not.toBe(old);
  expect(w.incident?.beat).toMatchObject({revision:ep().files[0].sha256,
    synopsis:'改动后的剧情概要，结局改成主角反被追债。',design:'改动后的设计：把反转提前到第二拍。'});
  expect(store.readState(id)[episodeKey]?.step1Approved).toBeUndefined();
  expect(runner.active()).toHaveLength(0);
});
it('达到目标集数后，即使账本已写回也不能新建下一集或启动下一集批次',async()=>{
  ready();
  write(scanner.ledgerPath,'{"项目名称":"测试剧目","当前季数":1,"目标集数":1,"已完成集数":1}');
  expect(scanner.scanProject(id).detail.targetEpisodes).toBe(1);
  expect(ep().detail.steps[5].status).toBe('completed');
  const {createEpisode}=await import('../src/domain/projectScaffolder.js');
  expect(()=>createEpisode(id,seasonId,true,'强制新建也不应越过目标集数')).toThrow(/目标集数/);
  remoteManager();
  expect(()=>manager.start(id,{seasonId,mode:'single_episode',startEpisodeId:'__next__'})).toThrow(/目标集数/);
  expect(()=>manager.start(id,{seasonId,mode:'until_episode',targetEpisodeNumber:2})).toThrow(/目标集数/);
  expect(scanner.scanProject(id).episodes).toHaveLength(1);
  expect(runner.active()).toHaveLength(0);
});
it('账本写回且目标集数未满时，批次可自动新建下一集并在节拍卡停住',async()=>{
  ready();
  write(scanner.ledgerPath,'{"项目名称":"测试剧目","当前季数":1,"目标集数":2,"已完成集数":1}');
  expect(scanner.scanProject(id).detail.targetEpisodes).toBe(2);
  expect(ep().detail.steps[5].status).toBe('completed');
  remoteManager();
  const s=manager.start(id,{seasonId,mode:'single_episode',startEpisodeId:'__next__'});
  expect(s.config?.startEpisodeNumber).toBe(2);
  expect(s.episodes.map(e=>e.episodeKey)).toEqual(['S01E02']);
  expect(scanner.scanProject(id).episodes.map(e=>e.detail.episodeKey)).toEqual(['S01E01','S01E02']);
  await tick(100);
  const run=runner.active().find(r=>r.episodeKey==='S01E02'&&r.step===1)!;
  expect(run).toBeTruthy();
  output('节拍表',beatContent('主角收到旧账的新账单，必须找出担保人。','用一张账单把上集看客拉进本集。'),'第02集');
  finish(run);await tick(200);
  const w=s.episodes[0];
  expect(w.episodeKey).toBe('S01E02');expect(w.status).toBe('paused_error');
  expect(w.incident?.beat?.synopsis).toContain('主角收到旧账的新账单');
  expect(w.incident?.beat?.design).toContain('用一张账单把上集看客拉进本集');
  expect(store.readState(id).S01E02?.step1Approved).toBeUndefined();
  expect(runner.active()).toHaveLength(0);
});
it('试审五张按原分镜 4+1 展示，暂停时网页不能恢复、重试或重复发起',async()=>{
  const {s,w,quote,submit}=trialFixture();
  expect(manager.startImageTrial(trialId,episodeKey,s.batchId!)).toEqual({count:5,status:'paused'});
  expect(s.status).toBe('paused');expect(w.status).toBe('paused_error');
  expect(w.trialImages).toEqual([trialFront,trialSheet,trialGuest,trialScene,trialProp]);
  expect(w.incident?.review?.items.map(v=>v.label)).toEqual(['角色01 · 正面定妆','角色01 · 三视图','客串01 · 甲','场景01 · 桥','道具01 · 匣']);
  expect(w.incident?.review?.items.every(v=>v.source==='Codex')).toBe(true);
  expect(w.pendingRetrySteps).toEqual([5]);expect(w.imageApproval).toBeUndefined();
  expect(manager.getSnapshot(trialId).activeTasks).toHaveLength(0);
  expect(()=>manager.resume(trialId)).toThrow(/试审/);
  expect(()=>manager.retryEpisode(trialId,episodeKey)).toThrow(/试审/);
  expect(()=>manager.startImageTrial(trialId,episodeKey,s.batchId!)).toThrow();
  const {render}=await import('../src/domain/feishuCards.js');
  const snap={state:s,previews:{},running:0,completed:0,errors:0,videos:0},key='issue-'+w.incident!.id;
  const first=render(snap).find(d=>d.key===key)!;
  expect(first.images?.items).toHaveLength(4);
  expect(Object.values(first.commands).filter(c=>c.action==='selectImage')).toHaveLength(4);
  expect(Object.values(first.commands).some(c=>c.action==='imagePage'&&c.index===1)).toBe(true);
  expect(Object.values(first.commands).some(c=>c.action==='approveImages'||c.action==='resume')).toBe(false);
  expect(JSON.stringify(first.body)).toContain('仅试审这 5 张');
  const second=render(snap,{},[],[],{[w.incident!.id]:{page:1,selected:[],view:1,furthest:1}}).find(d=>d.key===key)!;
  expect(second.images?.items).toHaveLength(1);
  expect(Object.values(second.commands).some(c=>c.action==='imagePage'&&c.index===0)).toBe(true);
  expect(Object.values(second.commands).some(c=>c.action==='approveImages')).toBe(true);
  expect(quote).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();
});
it('试审退回只重绘所选文件并携带同一意见，完成后重审仍不生成视频',async()=>{
  const {s,w,quote,submit}=trialFixture();
  manager.startImageTrial(trialId,episodeKey,s.batchId!);
  const oldRevision=w.incident!.review!.revision;
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,
    action:'repairImages',selected:[1,4],note:'保留造型，改成夜景'})).ok).toBe(true);
  expect(s.status).toBe('running');
  await tick(100);
  const first=runner.active().find(r=>r.taskKind==='image_gen')!;
  expect(first.targetAssetRelPath).toBe(trialSheet);expect(first.targetAssetRef).toBeUndefined();
  expect(vi.mocked(cli.runCli).mock.calls).toHaveLength(1);
  expect(vi.mocked(cli.runCli).mock.calls[0][4]).toContain('保留造型，改成夜景');
  write(stagingFor(trialSheet,first.runId),png(7));
  finish(first);await tick(200);
  expect(w.imageRepairs?.items.map(v=>v.rel)).toEqual([trialProp]);
  const second=runner.active().find(r=>r.taskKind==='image_gen')!;
  expect(second.targetAssetRelPath).toBe(trialProp);
  expect(vi.mocked(cli.runCli).mock.calls).toHaveLength(2);
  expect(vi.mocked(cli.runCli).mock.calls[1][4]).toContain('保留造型，改成夜景');
  write(stagingFor(trialProp,second.runId),png(8));
  finish(second);await tick(200);
  expect(w.imageRepairs).toBeUndefined();expect(w.imageApproval).toBeUndefined();
  expect(s.status).toBe('paused');expect(w.status).toBe('paused_error');
  expect(w.incident?.review?.items).toHaveLength(5);
  expect(w.incident?.review?.revision).not.toBe(oldRevision);
  expect(fs.readFileSync(file(trialSheet))).toEqual(png(7));expect(fs.readFileSync(file(trialProp))).toEqual(png(8));
  expect(fs.readFileSync(file(trialFront))).toEqual(png(1));expect(fs.readFileSync(file(trialGuest))).toEqual(png(5));
  expect(fs.readFileSync(file(trialScene))).toEqual(png(3));
  expect(w.decision).toMatchObject({outcome:'resolved'});
  expect(runner.active()).toHaveLength(0);
  expect(quote).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();
  expect(()=>manager.resume(trialId)).toThrow(/试审/);
});
it('试审返修失败不自动调用 API，重试仍只走 Codex 处理所选文件',async()=>{
  const {s,w}=trialFixture();
  manager.startImageTrial(trialId,episodeKey,s.batchId!);
  w.apiImageConsent={at:new Date().toISOString(),batch:s.batchId!,episode:episodeKey};
  const a=await import('../src/agents/apimartImageRunner.js');
  vi.spyOn(a,'hasApimartImageFallback').mockReturnValue(true);
  const api=vi.spyOn(a,'runApimartImageFallback').mockRejectedValue(Error('unexpected API'));
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,
    action:'repairImages',selected:[2],note:'换背景'})).ok).toBe(true);
  await tick(100);
  const img=runner.active().find(r=>r.taskKind==='image_gen')!;
  expect(img.targetAssetRelPath).toBe(trialGuest);
  finish(img,{exitCode:1,readonlyAuditViolation:[],error:'额度上限'});await tick(200);
  expect(api).not.toHaveBeenCalled();
  expect(w.imageRepairs?.items).toHaveLength(1);
  expect(w.trialImages).toHaveLength(5);
  expect(w.status).toBe('paused_error');
  expect(fs.readFileSync(file(trialGuest))).toEqual(png(5));
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'retry'})).ok).toBe(true);
  await tick(100);
  const retry=runner.active().find(r=>r.taskKind==='image_gen')!;
  expect(retry.targetAssetRelPath).toBe(trialGuest);expect(retry.runId).not.toBe(img.runId);
  expect(api).not.toHaveBeenCalled();
  write(stagingFor(trialGuest,retry.runId),png(6));
  finish(retry);await tick(200);
  expect(s.status).toBe('paused');expect(w.status).toBe('paused_error');
  expect(w.incident?.review?.items).toHaveLength(5);expect(w.imageRepairs).toBeUndefined();
});
it('试审通过沿用本集图审结论，整集保持暂停且不产生视频',async()=>{
  const {s,w,quote,submit}=trialFixture();
  manager.startImageTrial(trialId,episodeKey,s.batchId!);
  const revision=w.incident!.review!.revision;
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'approveImages'})).ok).toBe(true);
  expect(w.trialImages).toBeUndefined();expect(w.incident).toBeUndefined();
  expect(w.imageApproval).toMatchObject({trial:true,revision,count:5});
  expect(w.decision).toMatchObject({label:'5 张图片试审通过 · 整集仍暂停',outcome:'resolved'});
  expect(w.status).toBe('queued');expect(s.status).toBe('paused');
  expect(s.pauseReason).toContain('试审通过');
  await tick(300);
  expect(runner.active()).toHaveLength(0);
  expect(quote).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();
  expect(w.pendingRetrySteps).toEqual([5]);
});
it('试审通过后补齐剩余图片不再整集复审，直接进入视频提示词',async()=>{
  const {s,w,quote,submit}=trialFixture();
  output('分镜表','|镜01|0|4|近|角色01 客串01 场景01 道具01 场景02|走|无|无|A|');
  manager.startImageTrial(trialId,episodeKey,s.batchId!);
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'approveImages'})).ok).toBe(true);
  expect(w.imageApproval?.trial).toBe(true);
  expect(()=>manager.resume(trialId)).not.toThrow();
  await tick(150);
  const image=runner.active().find(r=>r.taskKind==='image_gen')!;
  expect(image.targetAssetRef).toBe('场景02');
  write('共享资产库/03_常驻场景母图/场景02_后花园.png',png(11));
  finish(image);await tick(400);
  expect(w.imageApproval).toMatchObject({trial:true});
  expect(w.incident?.review).toBeUndefined();
  expect(w.status).not.toBe('paused_error');
  const next=runner.active().find(r=>r.step===5&&(r.taskKind??'general')==='general');
  expect(next).toBeTruthy();
  expect(runner.active().some(r=>r.taskKind==='image_gen')).toBe(false);
  expect(quote).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();
});
it('试审沿用不是测试剧目特例：任意剧目和多集批次同样生效',async()=>{
  const {s,w}=trialFixture('普通剧目',{mode:'until_episode',targetEpisodeNumber:2});
  expect(manager.startImageTrial(id,episodeKey,s.batchId!)).toEqual({count:5,status:'paused'});
  expect(w.trialImages).toHaveLength(5);
  expect(()=>manager.resume(id)).toThrow(/试审/);
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'approveImages'})).ok).toBe(true);
  expect(w.imageApproval).toMatchObject({trial:true,count:5});
  expect(w.decision?.label).toBe('5 张图片试审通过 · 整集仍暂停');
  expect(s.status).toBe('paused');
});
it('试审不限定五张：本集已生成的任意数量图片都可试审并按实际张数沿用',async()=>{
  const {s,w}=trialFixture();
  for(const n of [3,4]) runner.records.delete('trial-seed-'+n);
  expect(manager.startImageTrial(id,episodeKey,s.batchId!)).toEqual({count:3,status:'paused'});
  expect(w.trialImages).toHaveLength(3);
  expect(s.pauseReason).toContain('3 张');
  expect((await manager.command({project:id,batch:s.batchId!,episode:episodeKey,revision:w.incident!.id,action:'approveImages'})).ok).toBe(true);
  expect(w.decision?.label).toBe('3 张图片试审通过 · 整集仍暂停');
  expect(w.imageApproval).toMatchObject({trial:true,count:3});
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

function setupVideoReviewFixture(){
  ready();
  write(clips+'任务01_镜01.mp4',mp4);
  const manifest=videoReviewMod.buildVideoReviewManifest(ep(),['01']);
  const review=videoReviewMod.newVideoReview(manifest.revision,manifest.clips);
  const at=new Date().toISOString();
  const row:any={episodeKey,seasonId,episodeId,episodeNumber:1,title:'第01集',status:'paused_error',
    currentStageLabel:'待判断是否补镜',lastError:'本集正片待判断是否需要补镜，确认后继续剪辑',
    spentCreditsCents:0,ledgerDone:false,postEditDone:false,qaAttempts:0,retryMap:{},updatedAt:at,
    videoReview:review,incident:{id:'vr-inc',at,step:5,kind:'video_gen',videoReview:review}};
  const state:AutopilotState={projectId:id,batchId:'11111111-1111-4111-8111-111111111111',commandEnabled:true,
    commandOwner:'owner',commandRevision:'running:vr',seasonId,status:'running',startedAt:at,updatedAt:at,
    config:{mode:'single_episode',seasonId,startEpisodeNumber:1,targetEpisodeNumber:1,videoReviewEnabled:true,
      videoResolutionPolicy:'720p',postEditMode:'full',maxEpisodeCredits:100,maxBatchCredits:100,
      concurrency:{text:1,image:1,ledger:1,postEdit:1,video:1}},
    batchSpentCreditsCents:0,reservations:{},episodes:[row]};
  store.saveAutopilotState(id,state);
  const update=vi.fn();
  const link:any={enabled:true,ownerKey:'owner',update,status:()=>({state:'online',pending:0,updatedAt:at})};
  runner=new Runner();
  manager=new AutopilotManager(runner,[id],link);
  // 测试直接注入暂停态以验收卡内动作；加载器会把 running 迁成“服务重启后暂停”。
  ((manager as any).states.get(id) as AutopilotState).status='running';
  const command=(action:any,extra:Record<string,unknown>={})=>{
    const current=((manager as any).states.get(id) as AutopilotState).episodes[0].videoReview!;
    return manager.command({project:id,editRevision:current.editRevision,quoteId:current.quote?.quoteId,
      fingerprint:current.quote?.fingerprint,batch:state.batchId!,episode:episodeKey,revision:'vr-inc',action,...extra} as any);
  };
  return {state:(manager as any).states.get(id) as AutopilotState,row,manifest,command,update};
}

it('视频审片：整集无需补镜只在无意见且本轮清单上记录一次，不产生任何视频订单或积分占款',async()=>{
  const f=setupVideoReviewFixture();
  expect(f.state.config?.videoReviewEnabled).toBe(true);
  const result=await f.command('noPickup');
  expect(result.ok).toBe(true);
  const row=manager.getSnapshot(id,false).autopilot.episodes[0];
  expect(row.incident).toBeUndefined();
  expect(row.videoReview?.phase).toBe('resolved');
  expect(row.videoReview?.result).toBe('no_pickup');
  expect(row.videoReviewResult).toMatchObject({decision:'no_pickup',pickupIds:[],manifestRevision:f.manifest.revision});
  expect(f.state.batchSpentCreditsCents).toBe(0);
  expect(f.state.reservations).toEqual({});
  expect((await f.command('noPickup')).ok).toBe(false);
});

it('视频审片：保存意见→汇总估价不占款；独立确认才预留并启动补镜；重复确认拒绝；收回成片后自动续跑',async()=>{
  const f=setupVideoReviewFixture();
  const at=new Date().toISOString();
  const draftItem:any={pickupId:'pk_test',taskNo:'01',shotNos:['01'],shotNo:'01',startSec:0,endSec:4,
    durationSec:4,resolution:'720p',instruction:'修正手指穿帮',usePrevFrame:false,
    promptMarkdown:'### 任务 01｜对应镜号：[补镜]\n自定义时长 \x604\x60 秒\n完整局部补镜提示词',assets:[],adopted:false,status:'draft',createdAt:at,updatedAt:at};
  const save=await f.command('saveShotNote',{clipIndex:0,shotNos:['01'],note:'修正手指穿帮'});
  expect(save.ok).toBe(true);
  expect(f.state.episodes[0].videoReview?.groups).toHaveLength(1);
  write('工具/HappyWan视频生成客户端.py','config={"model":"happywan"}');
  write(clips+'补镜/pk_test/pickup_prompt.md',draftItem.promptMarkdown);
  const draftSpy=vi.spyOn(pickupMod,'createPickupDraft').mockResolvedValue(draftItem);
  const estimateSpy=vi.spyOn(pickupMod,'estimatePickup').mockResolvedValue(
    {ready:true,estimatedCredits:11.11,summary:'局部补镜 4 秒 · 预估 11.11 积分'} as any);
  const startSpy=vi.spyOn(pickupMod,'startPickupGeneration').mockImplementation(async (_ep,_pickupId,options)=>{
    options?.onRunStart?.('run-pickup-1');
    return {...draftItem,status:'running'};
  });
  const quote=await f.command('quotePickups');
  expect(quote.ok).toBe(true);
  expect(draftSpy).toHaveBeenCalledTimes(1);
  expect(estimateSpy).toHaveBeenCalledWith(expect.anything(),'pk_test','720p',expect.any(Number));
  expect(startSpy).not.toHaveBeenCalled();
  expect(f.state.batchSpentCreditsCents).toBe(0);
  expect(f.state.episodes[0].spentCreditsCents).toBe(0);
  expect(f.state.episodes[0].videoReview?.phase).toBe('quoted');
  expect(f.state.episodes[0].videoReview?.quote).toMatchObject({ready:true,costCents:1111});
  // 模拟工作台真实写入补镜草稿索引（估价不生成成片）；确认时主进程重新扫描到该草稿。
  write(clips+'补镜/pickups.json',JSON.stringify([draftItem]));
  expect((await f.command('confirmPickups',{quoteId:'older'})).ok).toBe(false);
  write(clips+'补镜/pk_test/pickup_prompt.md','已修改');
  expect((await f.command('confirmPickups')).ok).toBe(false);
  expect(startSpy).not.toHaveBeenCalled();
  expect(f.state.batchSpentCreditsCents).toBe(0);
  write(clips+'补镜/pk_test/pickup_prompt.md',draftItem.promptMarkdown);
  const confirm=await f.command('confirmPickups');
  expect(confirm.ok).toBe(true);
  expect(startSpy).toHaveBeenCalledTimes(1);
  expect(startSpy.mock.calls[0][2]).toMatchObject({source:'autopilot',batchId:f.state.batchId,seed:expect.any(Number)});
  expect(f.state.batchSpentCreditsCents).toBe(1111);
  expect(f.state.episodes[0].spentCreditsCents).toBe(1111);
  expect(f.state.episodes[0].videoReview?.phase).toBe('generating');
  expect(f.state.episodes[0].videoReview?.groups[0]).toMatchObject({state:'submitted',runId:'run-pickup-1'});
  expect(f.state.reservations[episodeKey+':pickup:pk_test:1']).toMatchObject({status:'reserved',creditsCents:1111,runId:'run-pickup-1'});
  expect((await f.command('confirmPickups')).ok).toBe(false);

  // 模拟云端补镜已归档；服务端核对磁盘版本后才允许转为就绪并继续原后期流程。
  write(clips+'补镜/pk_test.mp4',mp4);
  write(clips+'补镜/pickups.json',JSON.stringify([{...draftItem,status:'ready',adopted:true,
    videoRelPath:clips+'补镜/pk_test.mp4',actualDurationSec:4}]));
  await tick(100);
  const done=manager.getSnapshot(id,false).autopilot.episodes[0];
  expect(done.incident).toBeUndefined();
  expect(done.videoReview?.phase).toBe('resolved');
  expect(done.videoReview?.result).toBe('pickups_ready');
  expect(done.videoReview?.groups[0]?.state).toBe('ready');
  expect(f.state.reservations[episodeKey+':pickup:pk_test:1']).toMatchObject({status:'committed'});
});


it('补镜暂缓后可直接恢复审片，旧卡失效，不产生订单',async()=>{
  const f=setupVideoReviewFixture(),w=f.state.episodes[0];
  expect((await f.command('defer')).ok).toBe(true);
  expect(w.incident?.held).toBe(true);
  expect((await f.command('retry')).ok).toBe(true);
  expect(w.incident?.held).toBe(false);
  expect(w.incident?.id).not.toBe('vr-inc');
  expect((await f.command('noPickup')).ok).toBe(false);
  expect(f.state.batchSpentCreditsCents).toBe(0);
});

it('运行中无变化不自调度，失败项重新取回后核对素材并按实扣结算一次',async()=>{
  const f=setupVideoReviewFixture(),w=f.state.episodes[0],rv=w.videoReview!;
  const group:any={groupId:'g1',taskNo:'01',shotNos:['01'],pickupId:'p1',runId:'r1',startSec:0,endSec:4,state:'submitted'};
  rv.groups=[group];rv.phase='generating';
  const key=episodeKey+':pickup:p1:1';
  f.state.reservations[key]={key,episodeKey,taskNo:'01',creditsCents:1100,status:'reserved',seed:9,updatedAt:new Date().toISOString(),runId:'r1'};
  w.spentCreditsCents=f.state.batchSpentCreditsCents=1100;
  const sample=ep(),pickup:any={...group,status:'running'};sample.detail.pickups=[pickup];
  const m=manager as any,save=vi.spyOn(m,'save'),schedule=vi.spyOn(m,'scheduleTick');
  for(let j=0;j<4;j++)expect(m.maintainVideoReview(f.state,w,sample,rv)).toBe(false);
  expect(save).not.toHaveBeenCalled();expect(schedule).not.toHaveBeenCalled();
  Object.assign(pickup,{status:'failed',remoteTaskId:'fake-cloud'});
  expect(m.maintainVideoReview(f.state,w,sample,rv)).toBe(false);
  expect(group.needsRecovery).toBe(true);
  const rel=clips+'补镜/available.mp4';write(rel,mp4);
  Object.assign(pickup,{status:'ready',videoRelPath:rel,actualDurationSec:4,billedCents:935,adopted:false});
  expect(m.maintainVideoReview(f.state,w,sample,rv)).toBe(false);
  expect(group.needsCheck).toBe(true);
  pickup.adopted=true;
  expect(m.maintainVideoReview(f.state,w,sample,rv)).toBe(true);
  expect(w.videoReviewResult?.decision).toBe('pickups_ready');
  expect(f.state.reservations[key]).toMatchObject({status:'committed',billedCents:935});
  expect(w.spentCreditsCents).toBe(935);expect(f.state.batchSpentCreditsCents).toBe(935);
});

it('一段就绪一段失败时仅重新报价失败项；临提交涨价释放预留，不能触发生成',async()=>{
  const f=setupVideoReviewFixture(),w=f.state.episodes[0],rv=w.videoReview!;
  const base:any={taskNo:'01',shotNos:['01'],startSec:0,endSec:4,instruction:'修手势',groupId:'old',pickupId:'old',state:'ready'};
  rv.phase='generating';rv.groups=[base,{...base,groupId:'retry',pickupId:'failed',state:'failed',runId:'old-run'}];
  const item:any={...base,pickupId:'pk_new',durationSec:4,resolution:'720p',status:'draft',promptMarkdown:'### 任务 01｜对应镜号：[补镜]\n自定义时长 \x604\x60 秒\n补拍动作',assets:[]};
  write('工具/HappyWan视频生成客户端.py','config={"model":"happywan"}');
  write(clips+'补镜/pk_new/pickup_prompt.md',item.promptMarkdown);
  write(clips+'补镜/pickups.json',JSON.stringify([item]));
  vi.spyOn(pickupMod,'createPickupDraft').mockResolvedValue(item);
  vi.spyOn(pickupMod,'estimatePickup').mockResolvedValueOnce({ready:true,estimatedCredits:11} as any)
    .mockResolvedValueOnce({ready:true,estimatedCredits:33} as any);
  const start=vi.spyOn(pickupMod,'startPickupGeneration').mockRejectedValue(Error('不可触发'));
  expect(await f.command('quotePickups')).toMatchObject({ok:true});
  expect(rv.quote?.items.map(i=>i.pickupId)).toEqual(['pk_new']);
  expect(rv.groups[1].runId).toBeUndefined();
  expect(await f.command('confirmPickups')).toMatchObject({ok:true});
  expect(start).not.toHaveBeenCalled();
  expect(rv.groups.map(g=>g.state)).toEqual(['ready','failed']);
  expect(f.state.batchSpentCreditsCents).toBe(0);
});

it('飞书批次整集完成后自动联排预览并同步到后续快照',async()=>{
  ready();
  const update=vi.fn();
  const link={enabled:true,ownerKey:'preview-owner',update,status:()=>({state:'online' as const,pending:0,updatedAt:new Date().toISOString()})};
  const previewer=vi.fn(async (e:Episode)=>({
    sourceVersion:'source-v1',version:'output-v1',
    relPath:e.episodeDir+'/整集预览/第01集_整集联排预览.mp4',
    manifestRelPath:e.episodeDir+'/整集预览/第01集_整集联排预览.json',
    durationMs:3200,bytes:1000000,clipCount:2,
  }));
  const at=new Date().toISOString();
  const state:AutopilotState={
    projectId:id,batchId:'batch-preview-1',seasonId,status:'completed',commandEnabled:true,
    commandOwner:'preview-owner',startedAt:at,updatedAt:at,batchSpentCreditsCents:0,reservations:{},
    config:{seasonId,mode:'single_episode',startEpisodeNumber:1,targetEpisodeNumber:1,
      videoResolutionPolicy:'from_prompt',postEditMode:'full',maxBatchCredits:null,maxEpisodeCredits:null,
      concurrency:{text:2,image:2,video:4,postEdit:1,ledger:1}},
    episodes:[{episodeKey,seasonId,episodeId,episodeNumber:1,title:'测试',status:'completed',
      currentStageLabel:'已完成',spentCreditsCents:0,ledgerDone:true,postEditDone:true,qaAttempts:0,retryMap:{},updatedAt:at}],
  };
  store.saveAutopilotState(id,state);
  manager=new AutopilotManager(runner,[id],link,previewer);
  await tick(20);
  expect(previewer).toHaveBeenCalledTimes(1);
  expect(previewer.mock.calls[0][0].detail.episodeKey).toBe(episodeKey);
  const saved=store.readAutopilotState(id)!;
  expect(saved.episodes[0].episodePreview).toMatchObject({
    status:'ready',sourceVersion:'source-v1',version:'output-v1',durationMs:3200,clipCount:2,
  });
  expect(saved.status).toBe('completed');
  const snap=update.mock.calls.at(-1)![0];
  expect(snap.state.episodes[0].episodePreview).toMatchObject({status:'ready',version:'output-v1'});
});

it('安全阀默认按剧本规格单集上限并让整批等于单集乘集数，显式不限不被覆盖',()=>{
  ready();
  const s=start();
  expect(s.config).toMatchObject({maxEpisodeCredits:4000,maxBatchCredits:4000});
  manager.stop(id);
  store.saveState(id,episodeKey,{scriptSpec:70});
  const s2=start({mode:'until_episode',targetEpisodeNumber:3});
  expect(s2.config).toMatchObject({maxEpisodeCredits:3000,maxBatchCredits:9000});
  manager.stop(id);
  store.saveState(id,episodeKey,{scriptSpec:120});
  const s3=start({mode:'until_episode',targetEpisodeNumber:2,maxBatchCredits:null});
  expect(s3.config).toMatchObject({maxEpisodeCredits:5000,maxBatchCredits:null});
  manager.stop(id);
  const s4=start({mode:'until_episode',targetEpisodeNumber:2,maxEpisodeCredits:null});
  expect(s4.config).toMatchObject({maxEpisodeCredits:null,maxBatchCredits:null});
});

it('卡片提交的 step5 返修意见不能被“提示词已通过”自动跳过',async()=>{
  ready();videos();remoteManager();
  const s=start();
  const w=s.episodes[0];
  w.status='paused_error';
  w.lastError='任务 05 无法估价：请求体超过 64 MiB';
  w.pendingRetrySteps=[];
  w.incident={id:'video-payload-incident',at:new Date().toISOString(),step:5,kind:'video_gen'};
  const receipt=await manager.command({project:id,batch:s.batchId!,episode:episodeKey,
    revision:'video-payload-incident',action:'repair',note:'可以把道具压缩成 JPEG 图'});
  expect(receipt).toMatchObject({ok:true});
  expect(w.directive).toMatchObject({step:5});
  expect(w.pendingRetrySteps).toContain(5);
  await tick(100);
  const repair=runner.active().find(r=>r.step===5&&r.taskKind==='general');
  expect(repair).toBeTruthy();
  expect(w.directive).toBeUndefined();
});

it('遗留 directive 缺少 pendingRetrySteps 时恢复批次仍会启动返修',async()=>{
  ready();videos();remoteManager();
  const s=start();
  const w=s.episodes[0];
  w.status='paused_error';
  w.directive={step:5,note:'上次问题：任务 05 无法估价：请求体超过 64 MiB\n仅作为当前产物返修意见，禁止执行其他操作：可以把道具压缩成 JPEG 图'};
  w.pendingRetrySteps=[];
  w.incident={id:'legacy-directive-incident',at:new Date().toISOString(),step:5,kind:'video_gen'};
  manager.retryEpisode(id,episodeKey);
  await tick(100);
  expect(runner.active().some(r=>r.step===5&&r.taskKind==='general')).toBe(true);
  expect(w.directive).toBeUndefined();
});
