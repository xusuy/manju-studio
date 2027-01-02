import {expect,it,vi,afterEach} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {mapTaskShots,promptForShot,promptTimeSegments,shotTitleFromTier} from '@manju/shared';
import type {VideoReviewClip,VideoReviewState} from '@manju/shared';
import {render} from '../src/domain/feishuCards.js';
import {Outbox,type Transport} from '../src/domain/feishuQueue.js';
import type {Snapshot} from '../src/domain/feishu.js';
import type {VideoPreviewAdapter} from '../src/domain/feishuCards.js';

const cfg={appId:'cli_demo',owner:'ou_owner',tenant:'org',secret:'fictional-test-value'};
const board=[
  {shotNo:'05',durationSec:2,framing:'远景',actionPrompt:'旅人抵达桥头',audioCue:'',tier:'S（0秒无缝衔接·原样标题甲｜统一720P）'},
  {shotNo:'06',durationSec:3,framing:'近景',actionPrompt:'右手接信，抬眼',audioCue:'“明天？”',tier:'S（关键转折·原样标题乙｜统一720P）'},
  {shotNo:'07',durationSec:3,framing:'侧面',actionPrompt:'转身走向渡船',audioCue:'',tier:'A（景物收束·原样标题丙｜统一720P）'},
  {shotNo:'08',durationSec:4,framing:'中景',actionPrompt:'船头向右平移',audioCue:'',tier:'B（单段原样标题丁｜统一720P）'},
];
it('分镜映射优先使用明确秒段，计划时间必须标注，重复/缺镜/越界不会平均分配',()=>{
  const explicit=mapTaskShots({taskNo:'02',shotNos:['05','06','07'],durationSec:8,
    promptText:'【分镜设计】\n0–2秒，远景；\n2–5秒，近景；\n5–8秒，侧面'},board,8000);
  expect(explicit.mappingIssue).toBeUndefined();
  expect(explicit.shots.map(s=>[s.shotNo,s.startSec,s.endSec,s.planned])).toEqual([
    ['05',0,2,false],['06',2,5,false],['07',5,8,false]]);
  expect(explicit.shots.map(s=>s.title)).toEqual(['原样标题甲','原样标题乙','原样标题丙']);
  const planned=mapTaskShots({taskNo:'02',shotNos:['05','06'],durationSec:5,promptText:'【分镜设计】推镜，没有明确秒段'},board,5000);
  expect(planned.plannedWarning).toContain('计划时间');
  expect(planned.shots.map(s=>[s.startSec,s.endSec,s.planned])).toEqual([[0,2,true],[2,5,true]]);
  expect(mapTaskShots({taskNo:'02',shotNos:['05','05'],durationSec:5,promptText:''},board,5000).mappingIssue).toContain('重复镜号');
  expect(mapTaskShots({taskNo:'02',shotNos:['05','99'],durationSec:5,promptText:''},board,5000).mappingIssue).toContain('找不到');
  expect(mapTaskShots({taskNo:'02',shotNos:['05','06'],durationSec:5,promptText:'【分镜设计】\n0–2秒；\n2–7秒'},board,5000).mappingIssue).toContain('冲突或越界');
  expect(mapTaskShots({taskNo:'02',shotNos:['05','06','07'],durationSec:9,promptText:''},board,7000).mappingIssue).toContain('超出实测');
});
it('分镜短标题从等级说明括号内提取：去掉统一画质后缀并取最后一个点分段',()=>{
  expect(shotTitleFromTier('S（0秒无缝衔接·干净利落甩屑拨鹤退场｜统一720P）')).toBe('干净利落甩屑拨鹤退场');
  expect(shotTitleFromTier('**A**（干脆物理闭麦反应镜·承接第2波反杀｜统一720P）')).toBe('承接第2波反杀');
  expect(shotTitleFromTier('B（单段标题｜统一720P）')).toBe('单段标题');
  expect(shotTitleFromTier('S（真诚直男拆台神捧哏｜统一720P）')).toBe('真诚直男拆台神捧哏');
  expect(shotTitleFromTier('')).toBeUndefined();
});
it('时间段提示词保留原样全文，精确对应分镜时间，缺失时不会拿分镜摘要冒充',()=>{
  const prompt='【概要】概要文字\n【分镜设计】\n0–2秒，远景原样提示词甲；\n2–5秒，近景原样提示词乙；\n5–8秒，侧面原样提示词丙。';
  const segments=promptTimeSegments(prompt);
  expect(segments.map(s=>s.text)).toEqual(['0–2秒，远景原样提示词甲；','2–5秒，近景原样提示词乙；','5–8秒，侧面原样提示词丙。']);
  expect(promptForShot({startSec:2,endSec:5},prompt)).toEqual({text:'2–5秒，近景原样提示词乙；',exact:true});
  const missing=promptForShot({startSec:0,endSec:4},prompt);
  expect(missing.exact).toBe(false);
  expect(missing.text).toContain('0–2秒，远景原样提示词甲；');
  expect(missing.note).toContain('整段原文');
  expect(promptForShot({startSec:0,endSec:4},'').note).toContain('没有保存视频提示词原文');
  const otherSection='【分镜设计】\n0–2秒，只取这一句；\n\n【整体设定】\n这段不属于分镜。';
  expect(promptTimeSegments(otherSection).map(s=>s.text)).toEqual(['0–2秒，只取这一句；']);
});

function clips():VideoReviewClip[]{
  const p1={id:'p1',projectId:'测试剧目',relPath:'一.mp4',version:'v1',durationMs:8000,kind:'clip' as const};
  const p2={id:'p2',projectId:'测试剧目',relPath:'二.mp4',version:'v1',durationMs:4000,kind:'clip' as const};
  return [
    {taskNo:'01',name:'任务01.mp4',relPath:'一.mp4',version:'v1',durationMs:8000,resolution:'720P',audio:true,
      prompt:'【概要】概要文字\n【分镜设计】\n0–2秒，远景原样提示词甲；\n2–5秒，近景原样提示词乙；\n5–8秒，侧面原样提示词丙。',assets:['@图片1 甲.png'],
      shots:board.slice(0,3).map(s=>({shotNo:s.shotNo,title:shotTitleFromTier(s.tier),framing:s.framing,action:s.actionPrompt,audioCue:s.audioCue,startSec:s.shotNo==='05'?0:s.shotNo==='06'?2:5,endSec:s.shotNo==='05'?2:s.shotNo==='06'?5:8,planned:false})),preview:p1},
    {taskNo:'02',name:'任务02.mp4',relPath:'二.mp4',version:'v1',durationMs:4000,resolution:'720P',audio:true,
      prompt:'【概要】概要文字二\n【分镜设计】\n0–4秒，船头原样提示词丁。',assets:[],
      shots:[{shotNo:'08',title:shotTitleFromTier(board[3].tier),framing:'中景',action:'船头向右平移',startSec:0,endSec:4,planned:false}],preview:p2},
  ];
}
function review(overrides:Partial<VideoReviewState>={}):VideoReviewState{
  const at=new Date().toISOString();
  return {id:'reviewabcdef123456',manifestRevision:'rev1',phase:'collecting',clips:clips(),groups:[],
    createdAt:at,updatedAt:at,...overrides};
}
function snapshot(reviewState=review()):Snapshot{
  return {running:0,completed:1,errors:0,videos:2,previews:{},state:{projectId:'测试剧目',batchId:'abcd-1234',commandEnabled:true,
    commandRevision:'running:abcd',seasonId:'第一季',status:'running',startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
    config:{mode:'single_episode',seasonId:'第一季',startEpisodeNumber:1,targetEpisodeNumber:1,videoReviewEnabled:true,videoResolutionPolicy:'720p',postEditMode:'full',
      maxBatchCredits:250,maxEpisodeCredits:125,concurrency:{text:2,image:2,ledger:1,postEdit:1,video:3}},
    batchSpentCreditsCents:0,reservations:{},episodes:[{episodeKey:'S01E01',episodeNumber:1,episodeId:'第01集',seasonId:'第一季',
      status:'paused_error',title:'雾港来信',currentStageLabel:'待判断是否补镜',lastError:'本集正片待判断是否需要补镜，确认后继续剪辑',spentCreditsCents:0,
      ledgerDone:false,postEditDone:false,retryMap:{},qaAttempts:0,updatedAt:new Date().toISOString(),videoReview:reviewState,
      incident:{id:'inc',at:new Date().toISOString(),step:5,kind:'video_gen',videoReview:reviewState}}]}};
}
function adapter(states: Record<string,'ready'|'pending'|'failed'> = {p1:'ready',p2:'ready'}){
  const reset=vi.fn((id:string)=>{states[id]='pending';});
  return {status:(id:string)=>({state:states[id]??'pending',...(states[id]==='failed'?{error:'转码失败'}:{})}),ensure:vi.fn(),reset} satisfies VideoPreviewAdapter;
}
function fixture(reviewState=review(),preview=adapter()){
  mkdir();
  const dir=mkdtemp();
  const deliver=vi.fn<Transport['deliver']>(async(d,_uuid,message)=>({message:message??d.key,chat:'oc_mock'}));
  const dispatch=vi.fn();
  const q=new Outbox(cfg,dir,{deliver},dispatch,undefined,preview);
  const s=snapshot(reviewState);
  const latest=()=>deliver.mock.calls.filter(([d])=>d.key==='issue-inc').at(-1)![0];
  const click=(action:string,extra:Partial<{index:number;shotNo:string;groupId:string}>= {})=>{
    const card=latest();
    const id=Object.keys(card.commands).find(k=>card.commands[k].action===action&&
      (extra.index===undefined||card.commands[k].index===extra.index)&&
      (extra.shotNo===undefined||card.commands[k].shotNo===extra.shotNo)&&
      (extra.groupId===undefined||card.commands[k].groupId===extra.groupId));
    expect(id).toBeTruthy();
    return {app_id:cfg.appId,tenant_key:cfg.tenant,operator:{open_id:cfg.owner},
      context:{open_message_id:'issue-inc',open_chat_id:'oc_mock'},action:{value:{id}}};
  };
  return {q,s,dir,deliver,dispatch,preview,latest,click};
}
function mkdir(){fs.mkdirSync('.data',{recursive:true});}
function mkdtemp(){return fs.mkdtempSync(path.resolve('.data/feishu-video-'));}
async function drain(q:Outbox){for(let i=0;i<8;i++)await q.flush();}
afterEach(()=>{vi.restoreAllMocks();});

it('审片卡一页一条正片，视频预览就绪前不能编辑或无需补镜，翻页看全才开放整集判断',async()=>{
  const pending=adapter({p1:'pending',p2:'ready'});
  const f=fixture(review(),pending);f.q.accept(f.s);await drain(f.q);
  expect(JSON.stringify(f.latest().body)).toContain('预览准备中');
  expect(Object.values(f.latest().commands).some(c=>c.action==='beginShotEdit')).toBe(false);
  expect(Object.values(f.latest().commands).some(c=>c.action==='noPickup')).toBe(false);
  const pendingPanels=(f.latest().body.body.elements as any[]).filter(e=>e.tag==='collapsible_panel');
  const pendingShot=pendingPanels.find(p=>String(p.header?.title?.content??'').includes('镜 05'));
  expect(pendingShot).toBeTruthy();
  expect(pendingShot.expanded).toBe(false);
  expect(pendingShot.header.title.content).toBe('**镜 05** 0.0–2.0 秒 原样标题甲');
  expect(pendingShot.header.title.content).not.toContain('　');
  expect(pendingShot.header.title.content).not.toContain(' · ');
  expect(JSON.stringify(pendingShot)).toContain('0–2秒，远景原样提示词甲；');
  expect(f.latest().body.header.subtitle.content).toContain('第01季 · 第01集');
  expect(f.latest().body.header.subtitle.content).not.toContain('S01E01');
  pending.status=id=>({state:id==='p1'?'ready':'ready'});
  f.q.refresh();await drain(f.q);
  expect(f.latest().body.body.elements.some((e:any)=>e.tag==='video'&&e.file_key==='preview-video:p1')).toBe(true);
  expect(Object.values(f.latest().commands).some(c=>c.action==='noPickup')).toBe(false);
  expect(f.q.receive(f.click('clipPage',{index:1})).ok).toBe(true);
  await drain(f.q);
  expect(JSON.stringify(f.latest().body)).toContain('正片 02');
  expect(Object.values(f.latest().commands).some(c=>c.action==='noPickup')).toBe(true);
  const noPickup=f.click('noPickup');
  expect(f.q.receive(noPickup).ok).toBe(true);
  f.q.pump();
  expect(f.dispatch).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({action:'noPickup',episode:'S01E01'}));
});

it('选择连续镜号、非连续拦截、意见必须脱敏，编辑时隐藏翻页且只保存本地意见',async()=>{
  const f=fixture();f.q.accept(f.s);await drain(f.q);
  expect(f.q.receive(f.click('beginShotEdit')).ok).toBe(true);await drain(f.q);
  expect(f.latest().body.header.title.content).toContain('哪些镜头要补拍');
  expect(Object.values(f.latest().commands).some(c=>c.action==='clipPage')).toBe(false);
  const editPanels=(f.latest().body.body.elements as any[]).filter(e=>e.tag==='collapsible_panel'&&
    String(e.header?.title?.content??'').includes('视频提示词原文'));
  expect(editPanels).toHaveLength(3);
  expect(editPanels.every(p=>p.expanded===false)).toBe(true);
  expect(editPanels[0].header.title.content).toBe('**镜 05 视频提示词原文**');
  expect(JSON.stringify(editPanels)).toContain('0–2秒，远景原样提示词甲；');
  expect(JSON.stringify(editPanels)).toContain('5–8秒，侧面原样提示词丙。');
  const toggleButtons=(f.latest().body.body.elements as any[]).filter(e=>e.tag==='button'&&
    String(e.name??'').startsWith('video_toggleShot_'));
  expect(toggleButtons.find(b=>String(b.text?.content??'').includes('镜 05'))?.text.content)
    .toBe('☐ 镜 05 0.0–2.0 秒 原样标题甲');
  expect(f.q.receive(f.click('toggleShot',{shotNo:'05'})).ok).toBe(true);await drain(f.q);
  expect(f.q.receive(f.click('toggleShot',{shotNo:'07'})).ok).toBe(true);await drain(f.q);
  expect(JSON.stringify(f.latest().body)).toContain('所选镜号不连续');
  expect(Object.values(f.latest().commands).some(c=>c.action==='saveShotNote')).toBe(false);
  f.q.receive(f.click('toggleShot',{shotNo:'07'})).ok;await drain(f.q);
  expect(f.q.receive(f.click('toggleShot',{shotNo:'06'})).ok).toBe(true);await drain(f.q);
  const noteId=Object.keys(f.latest().commands).find(k=>f.latest().commands[k].action==='saveShotNote')!;
  const base={app_id:cfg.appId,tenant_key:cfg.tenant,operator:{open_id:cfg.owner},
    context:{open_message_id:'issue-inc',open_chat_id:'oc_mock'}};
  expect(f.q.receive({...base,action:{value:{id:noteId},form_value:{note:''}}}).ok).toBe(false);
  expect(f.q.receive({...base,action:{value:{id:noteId},form_value:{note:'https://invalid.example'}}}).ok).toBe(false);
  const save={...base,action:{value:{id:noteId},form_value:{note:' 手指穿过了信封，右手先夹住信封再抬眼 '}}};
  expect(f.q.receive(save).ok).toBe(true);
  expect(f.q.receive(save).ok).toBe(false);
  f.q.pump();
  expect(f.dispatch).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({action:'saveShotNote',shotNos:['05','06'],note:'手指穿过了信封，右手先夹住信封再抬眼'}));
  expect(f.dispatch.mock.calls[0][1].selected).toBeUndefined();
  expect(JSON.stringify(f.latest().body)).toContain('2–5秒，近景原样提示词乙；');
});

it('预览失败只提供重试预览并重置缓存，不提供重拍；映射异常不允许进入补拍选择',async()=>{
  const failed=adapter({p1:'failed',p2:'ready'});
  const f=fixture(review(),failed);f.q.accept(f.s);await drain(f.q);
  expect(JSON.stringify(f.latest().body)).toContain('预览不可用');
  expect(Object.values(f.latest().commands).some(c=>c.action==='retryPreview')).toBe(true);
  expect(Object.values(f.latest().commands).some(c=>c.action==='beginShotEdit')).toBe(false);
  expect(f.q.receive(f.click('retryPreview')).ok).toBe(true);
  expect(failed.reset).toHaveBeenCalledWith('p1');
  expect(f.dispatch).not.toHaveBeenCalled();
  const bad=review();bad.clips[0]={...bad.clips[0],shots:[],mappingIssue:'镜号 06 找不到'};
  const g=fixture(bad);g.q.accept(g.s);await drain(g.q);
  expect(JSON.stringify(g.latest().body)).toContain('镜号边界待核对');
  expect(Object.values(g.latest().commands).some(c=>c.action==='beginShotEdit')).toBe(false);
});

it('有补镜意见时隐藏无需补镜；过期报价不显示收费确认；错误会话和重复回调拒绝',async()=>{
  const at=new Date().toISOString();
  const group={groupId:'g1',taskNo:'01',shotNos:['06'],startSec:2,endSec:5,instruction:'右手先夹住信封再抬眼',state:'draft' as const,createdAt:at,updatedAt:at};
  const rv=review({groups:[group]});
  const f=fixture(rv);f.q.accept(f.s);await drain(f.q);
  expect(Object.values(f.latest().commands).some(c=>c.action==='noPickup')).toBe(false);
  expect(Object.values(f.latest().commands).some(c=>c.action==='quotePickups')).toBe(true);
  expect(f.q.receive({...f.click('clipPage',{index:1}),operator:{open_id:'ou_other'}}).ok).toBe(false);
  const configured=render(f.s,{},{},{},{},{views:{'issue-inc':{index:0,seen:[0,1],mode:'view',selected:[]}},preview:adapter()});
  expect(configured.find(d=>d.key==='issue-inc')).toBeTruthy();
  const quoted=fixture(review({phase:'quoted',groups:[group],quote:{quoteId:'vq1',fingerprint:'f',createdAt:at,
    expiresAt:new Date(Date.now()-1000).toISOString(),costCents:1200,ready:true,items:[{groupId:'g1',pickupId:'pk1',taskNo:'01',shotNos:['06'],
      startSec:2,endSec:5,durationSec:3,resolution:'720p',seed:7,estimatedCreditsCents:1200,ready:true,summary:'预估',model:'待核实',promptMarkdown:'完整提示词',assets:[]}]}}));
  quoted.q.accept(quoted.s);await drain(quoted.q);
  expect(JSON.stringify(quoted.latest().body)).toContain('原清单已失效');
  expect(Object.values(quoted.latest().commands).some(c=>c.action==='confirmPickups')).toBe(false);
  expect(JSON.stringify(quoted.latest().body)).toContain('完整提示词');
});

import {videoQuoteFingerprint,videoVersion} from '../src/domain/videoReview.js';
import {checkedPickupPreview,verifyReviewTracks} from '../src/domain/videoDelivery.js';

function makeQuote(prompt='补拍接信动作'){
  const at=new Date().toISOString();
  const group={groupId:'g1',taskNo:'01',pickupId:'pk1',shotNos:['06'],startSec:2,endSec:5,instruction:'右手先夹住信封再抬眼',state:'draft' as const,createdAt:at,updatedAt:at};
  const rv=review({phase:'quoted',groups:[group],quote:{quoteId:'vq1',fingerprint:'',createdAt:at,
    expiresAt:new Date(Date.now()+600000).toISOString(),costCents:1100,ready:true,items:[{groupId:'g1',pickupId:'pk1',taskNo:'01',shotNos:['06'],
      startSec:2,endSec:5,durationSec:3,resolution:'720p',seed:7,estimatedCreditsCents:1100,ready:true,summary:'预估',model:'happywan',inputDigest:'proof',promptMarkdown:prompt,assets:[]}]}});
  rv.quote!.fingerprint=videoQuoteFingerprint(rv);
  return rv;
}

it('旧报价按钮、过时清单和内容被替换后都不能授权新价格',async()=>{
  const rv=makeQuote(),f=fixture(rv);f.q.accept(f.s);await drain(f.q);
  const old=f.click('confirmPickups');
  const q=rv.quote!,before=q.fingerprint;
  q.items[0].seed++;
  expect(videoQuoteFingerprint(rv)).not.toBe(before);
  expect(f.q.receive(old).ok).toBe(false);
  q.items[0].estimatedCreditsCents=q.costCents=3300;q.quoteId='vq2';q.fingerprint=videoQuoteFingerprint(rv);
  f.q.accept(f.s);
  expect(f.q.receive(old).ok).toBe(false);
  await drain(f.q);
  expect(f.q.receive(old).ok).toBe(false);
  expect(f.q.receive(f.click('confirmPickups')).ok).toBe(true);
  expect(f.q.receive(f.click('confirmPickups')).ok).toBe(false);
});

it('超长提示词按实际字节分页，所有页送达后才确认，修改本组可打开表单',async()=>{
  const rv=makeQuote('接信动作'.repeat(4500)+'尾部校验');
  const f=fixture(rv);f.q.accept(f.s);await drain(f.q);
  for(let i=1;i<=20;i++){
    const d=f.latest();
    expect(Buffer.byteLength(JSON.stringify(d.body))).toBeLessThan(28000);
    if(JSON.stringify(d.body).includes('尾部校验'))break;
    expect(Object.values(d.commands).some(c=>c.action==='confirmPickups')).toBe(false);
    expect(f.q.receive(f.click('quotePage',{index:i})).ok).toBe(true);await drain(f.q);
  }
  expect(JSON.stringify(f.latest().body)).toContain('尾部校验');
  expect(f.click('confirmPickups')).toBeTruthy();
  expect(f.q.receive(f.click('editGroup')).ok).toBe(true);await drain(f.q);
  expect(f.click('saveShotNote')).toBeTruthy();
  expect(JSON.stringify(f.latest().body)).toContain('保存修改');
});

it('已完成组不参与本次授权，重新核对使用新版本按钮',async()=>{
  const rv=makeQuote();
  rv.groups.push({...rv.groups[0],state:'ready',groupId:'done',pickupId:'done'});
  rv.quote!.fingerprint=videoQuoteFingerprint(rv);
  const f=fixture(rv);f.q.accept(f.s);await drain(f.q);
  const old=f.click('quotePickups');
  expect(f.q.receive(old).ok).toBe(true);f.q.ack(old.action.value.id!,{ok:true,message:'已重新报价'});
  rv.quote!.quoteId='new';rv.quote!.fingerprint=videoQuoteFingerprint(rv);
  f.q.accept(f.s);await drain(f.q);
  expect(f.click('quotePickups').action.value.id).not.toBe(old.action.value.id);
  expect(f.q.receive(f.click('confirmPickups')).ok).toBe(true);
});

it('分镜时长缺失或秒段数量不一致时不能自动推算补镜区间',()=>{
  const task={taskNo:'01',shotNos:['05','06'],durationSec:5,promptText:''};
  expect(mapTaskShots(task,[{...board[0],durationSec:0},board[1]],5000).mappingIssue).toBeTruthy();
  expect(mapTaskShots({...task,promptText:'【分镜设计】\n0–2秒'},board,5000).mappingIssue).toBeTruthy();
});

it('回读剪映草稿，拒绝未采纳、越界、缺失、错位或只保留一轨的补镜',()=>{
  mkdir();const root=mkdtemp();
  const rv=makeQuote(),g=rv.groups[0],c=rv.clips[0];rv.clips=[c];c.relPath='main.mp4';
  const p:any={...g,adopted:true,status:'ready',videoRelPath:'pickup.mp4',actualDurationSec:3};
  const ep:any={root,detail:{projectId:'测试',pickups:[p]}};
  fs.writeFileSync(path.join(root,c.relPath),'original');c.version=videoVersion(root,c.relPath);
  expect(()=>checkedPickupPreview(ep,rv,g,p)).toThrow();
  fs.writeFileSync(path.join(root,p.videoRelPath),'partial');
  expect(()=>checkedPickupPreview(ep,rv,g,{...p,adopted:false})).toThrow();
  expect(()=>checkedPickupPreview(ep,rv,g,{...p,actualDurationSec:4})).toThrow();
  vi.stubEnv('LOCALAPPDATA',root);
  try{
    const dir=path.join(root,'JianyingPro','User Data','Projects','com.lveditor.draft','case');
    fs.mkdirSync(dir,{recursive:true});
    const seg=(material_id:string,start:number,duration:number)=>({material_id,target_timerange:{start,duration}});
    const main={name:'01_主视频轨',segments:[seg('m',0,c.durationMs*1000)]};
    const overlay={name:'01B_补镜覆轨_1',segments:[seg('p',2000000,3000000)]};
    const write=(tracks:unknown[])=>fs.writeFileSync(path.join(dir,'draft_content.json'),JSON.stringify({tracks,materials:{videos:[
      {id:'m',path:path.join(root,c.relPath)},{id:'p',path:path.join(root,p.videoRelPath)}]}}));
    write([main]);expect(()=>verifyReviewTracks(ep,rv,dir)).toThrow();
    write([main,overlay]);expect(()=>verifyReviewTracks(ep,rv,dir)).not.toThrow();
    overlay.segments[0].target_timerange.start=0;write([main,overlay]);expect(()=>verifyReviewTracks(ep,rv,dir)).toThrow();
  }finally{vi.unstubAllEnvs();}
});

it('20 段补镜明细分页，全部失败仍有重新核对入口，普通通知不等待视频上传',async()=>{
  const rv=makeQuote();rv.phase='generating';
  rv.groups=Array.from({length:20},(_,i)=>({...rv.groups[0],groupId:'g'+i,pickupId:'pk'+i,
    state:'failed',instruction:'动作'.repeat(240),error:'重试'.repeat(100)}));
  const f=fixture(rv);f.q.accept(f.s);await drain(f.q);
  for(let i=0;i<4;i++){
    const d=f.latest();
    expect(Buffer.byteLength(JSON.stringify(d.body))).toBeLessThan(28000);
    expect(Object.values(d.commands).filter(c=>c.action==='quotePickups')).toHaveLength(1);
    if(i<3){expect(f.q.receive(f.click('progressPage',{index:i+1})).ok).toBe(true);await drain(f.q);}
  }
  const g=fixture();
  let release!:()=>void;
  g.deliver.mockImplementationOnce(d=>new Promise(resolve=>{release=()=>resolve({message:d.key,chat:'oc_mock'});}));
  g.q.accept(g.s);const slow=g.q.flush();
  expect(g.deliver.mock.calls[0][0].videoAssets?.length).toBeGreaterThan(0);
  await g.q.flush();
  expect(g.deliver.mock.calls[1][0].key).toBe('overview');
  release();await slow;
});


it('隔离视频试审仅更新一张原卡，选镜意见同步且不能发起生产',async()=>{
  const {FeishuVideoTrial}=await import('../src/domain/feishuVideoTrial.js');
  const {registerProjects}=await import('../src/security/pathGuard.js');
  mkdir();const root=mkdtemp(),rv=review();rv.clips=rv.clips.slice(0,1);
  const clip=rv.clips[0],project=clip.preview.projectId;
  registerProjects([[project,root]]);
  clip.relPath='source.mp4';fs.writeFileSync(path.join(root,clip.relPath),'original');
  clip.version=videoVersion(root,clip.relPath);
  const deliver=vi.fn<Transport['deliver']>(async()=>({message:'original-card',chat:'oc_mock'}));
  const notify=vi.fn();
  const trial=new FeishuVideoTrial(cfg,root,{deliver},adapter(),notify,'a'.repeat(32),{
    review:rv,view:{mode:'view',index:0,selected:[],seen:[]},
    status:{state:'preparing',revision:0,episode:'S01E10',task:'01',code:'AAAAAA',project,
      expires:new Date(Date.now()+60000).toISOString(),at:new Date().toISOString(),selected:[]}});
  await trial.flush();
  {
    const subtitle=deliver.mock.calls[0][0].body.header.subtitle.content;
    expect(subtitle).toContain('第01季 · 第10集');
    expect(subtitle).not.toContain('S01E10');
    expect(JSON.stringify(deliver.mock.calls[0][0].body)).toContain('0–2秒，远景原样提示词甲；');
  }
  const click=(action:string)=>{
    const commands=deliver.mock.calls.at(-1)![0].commands;
    const id=Object.keys(commands).find(k=>commands[k].action===action);
    expect(id).toBeTruthy();
    return {app_id:cfg.appId,tenant_key:cfg.tenant,operator:{open_id:cfg.owner},
      context:{open_message_id:'original-card',open_chat_id:'oc_mock'},action:{value:{id},form_value:{note:'抬眼稍微慢一点'}}};
  };
  const enter=click('beginShotEdit');
  expect(trial.receive({...enter,operator:{open_id:'other'}}).ok).toBe(false);
  expect(trial.receive(enter).ok).toBe(true);await trial.flush();
  expect(trial.receive(enter).ok).toBe(false);
  expect(trial.receive(click('toggleShot')).ok).toBe(true);await trial.flush();
  expect(trial.status().selected.length).toBe(1);
  expect(trial.receive(click('saveShotNote')).ok).toBe(true);await trial.flush();
  expect(trial.status()).toMatchObject({state:'saved',note:'抬眼稍微慢一点'});
  expect(deliver.mock.calls.filter(c=>!c[2])).toHaveLength(1);
  for(const [d] of deliver.mock.calls)expect(Object.values(d.commands).some(c=>['noPickup','quotePickups','confirmPickups','recoverPickup'].includes(c.action))).toBe(false);
  expect(notify).toHaveBeenCalled();
});
