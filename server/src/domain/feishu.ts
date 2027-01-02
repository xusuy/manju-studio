import type {AutopilotEpisodeState as Row, AutopilotState, AgentRunRecord} from '@manju/shared';
import {createHash} from 'node:crypto';

export type Action = 'pause'|'resume'|'refresh'|'details'|'defer'|'retry'|'repair'|'switch'|'recover'|'note'|'approve'|'requote'|'budget'|'confirmImage'|'restart'|'approveImages'|'repairImages'|'selectImage'|'imagePage'|'approveBeat'|'reviseBeat'
  |'progressPage'|'quotePage'|'refreshReview'|'clipPage'|'resultPage'|'previewRange'|'toggleShot'|'beginShotEdit'|'cancelShotEdit'|'editGroup'|'saveShotNote'|'removeShotNote'|'noPickup'|'quotePickups'|'confirmPickups'|'recoverPickup'|'retryPreview'|'resultSource';
export type Command = {project:string;batch:string;revision:string;episode?:string;action:Action;note?:string;selected?:number[];index?:number;view?:number;
  quoteId?:string;fingerprint?:string;editRevision?:string;clipIndex?:number;shotNo?:string;shotNos?:string[];groupId?:string;source?:'pickup'|'original'};
export type VideoPreview = {taskNo:string;prompt:string;assets:string[];duration:number;resolution:string;seed:number;cost:number;shots:string;voice:boolean};
export type Preview = {items:VideoPreview[];cost:number;expires:string;deferred?:number};
export type Snapshot = {state:AutopilotState;previews:Record<string,Preview>;running:number;completed:number;errors:number;videos:number};
export type Receipt = {ok:boolean;message:string};
export type Link = {
  enabled:boolean;
  ownerKey?:string;
  update:(snapshot:Snapshot)=>void;
  status:()=>NonNullable<import('@manju/shared').MissionControlSnapshot['feishu']>;
};
export const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const isBlocked=(e:Row)=>e.status==='paused_error'||e.status==='paused_budget';
export function scrub(s:string,limit=360){
  return s.replace(/(?:https?:\/\/|[a-z]:[\\/]|\\\\)\S+/gi,'[已隐藏]')
    .replace(/(?:bearer|[\w-]*(?:password|token|secret|api[_-]?key|authorization|cookie|密钥|密码))["'\s:=]+[^\n]*/gi,'[已隐藏]')
    .replace(/(?:sk-|t-)[A-Za-z0-9_-]{12,}/g,'[已隐藏]').slice(0,limit);
}
export function billed(usage:unknown){
  if(!usage || typeof usage!=='object')return;
  const u=usage as Record<string,unknown>;
  const cost=u.charged_credits??u.billed_credits??u.chargedCredits;
  if(typeof cost==='number' && cost>=0 && Number.isSafeInteger(Math.round(cost*100)))return Math.round(cost*100);
}
export function stats(state:AutopilotState,records:Iterable<AgentRunRecord>,previews:Record<string,Preview>):Snapshot{
  const out={state,previews,running:0,completed:0,errors:0,videos:0};
  for(const r of records){
    if(r.batchId!==state.batchId||r.projectId!==state.projectId||r.source!=='autopilot')continue;
    if(r.status==='running')out.running++;
    if(r.status==='completed'){out.completed++; if(r.taskKind==='video_gen')out.videos++;}
    if(r.status==='failed')out.errors++;
  }
  return out;
}
export function choices(s:AutopilotState,w?:Row,preview?:Preview):Action[]{
  if(!w&&s.status==='paused'&&s.episodes.some(e=>e.trialImages&&e.incident?.review))return ['refresh'];
  if(!w)return s.status==='running'?['refresh','pause']:s.status==='paused'?['resume']:s.status==='failed'?['restart']:[];
  const i=w.incident;
  if(!i||!isBlocked(w)||(s.status!=='running'&&!(s.status==='paused'&&w.trialImages&&i.review)))return [];
  if(i.review)return ['approveImages','repairImages','selectImage','imagePage'];
  if(i.held)return ['retry'];
  if(i.budget)return ['budget','defer'];
  if(i.videoReview)return ['progressPage','quotePage','refreshReview','clipPage','resultPage','previewRange','toggleShot','beginShotEdit','cancelShotEdit','editGroup','saveShotNote','removeShotNote','noPickup','quotePickups','confirmPickups','recoverPickup','retryPreview','resultSource','defer'];
  if(i.beat)return ['approveBeat','reviseBeat','defer'];
  if(i.kind==='image_gen')return i.imagePlan?['confirmImage','retry','defer']:['retry','defer'];
  if(i.kind==='video_gen'){
    const hold=s.reservations[w.episodeKey+':video:'+i.taskNo];
    if(hold && ['reserved','uncertain'].includes(hold.status))return hold.remoteTaskId?['recover','defer']:['defer'];
    if(preview){
      if(!preview.items?.length || Date.parse(preview.expires)<=Date.now() || !Number.isFinite(Date.parse(preview.expires)))return ['requote','defer'];
      if(preview.items.some(t=>{
        const r=s.reservations[w.episodeKey+':video:'+t.taskNo];
        return r && r.status!=='released';
      }))return ['requote','defer'];
      return ['approve','requote','defer'];
    }
    return /待确认|重新估价/.test(w.lastError??'')?['requote','defer']:['requote','repair','note','defer'];
  }
  if(/已提交或结果不明|占款|只读文件|权限受限|找不到本集目录/.test(w.lastError??''))return ['defer'];
  if(i.kind==='post_edit'||i.step===6)return ['retry','defer'];
  if(i.step===3 && !/熔断|返修/.test(w.lastError??''))return ['retry','defer'];
  if(!i.step)return ['retry','defer'];
  return /额度|执行器|超时|退出/.test(w.lastError??'')?['switch','retry','note','defer']:['repair','retry','note','switch','defer'];
}
export const captions:Record<Action,string>={
  pause:'暂停整批',resume:'恢复整批',restart:'复核后恢复批次',refresh:'刷新进度',details:'查看逐笔明细',
  defer:'暂缓本集',retry:'复核并续跑本集',repair:'定向返修并复验',switch:'本步骤改用 WorkBuddy',recover:'核对云端并恢复',
  note:'按我的意见返修',approve:'确认本集清单',requote:'重新估价',budget:'按显示金额追加上限',confirmImage:'确认本集允许 API 生图',
  approveImages:'整集图片通过',repairImages:'退回选中图片',selectImage:'选择返修',imagePage:'翻页',
  approveBeat:'通过节拍 · 开始写剧本',reviseBeat:'按我的意见修改节拍',
  progressPage:'补镜进度翻页',quotePage:'翻看报价',refreshReview:'重新核对素材',clipPage:'翻看正片',resultPage:'查看补镜结果',previewRange:'预览所选镜号及前后衔接',toggleShot:'选择这一镜',beginShotEdit:'选择分镜补拍',resultSource:'切换查看素材',
  cancelShotEdit:'放弃本次编辑',editGroup:'修改本组',saveShotNote:'保存意见',removeShotNote:'移出清单',
  noPickup:'整集无需补镜',quotePickups:'汇总补镜方案',confirmPickups:'确认本次补镜清单',
  recoverPickup:'核对云端并恢复',retryPreview:'重试预览'
};
