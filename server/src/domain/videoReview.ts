import fs from 'node:fs';
import type {
  HappyWanValidationReport,
  StoryboardValidationReport,
  VideoPreviewSpec,
  VideoReviewClip,
  VideoReviewGroup,
  VideoReviewShot,
  VideoReviewState,
} from '@manju/shared';
import {mapTaskShots} from '@manju/shared';
import {digest} from './feishu.js';
import {validateEpisode, type Episode} from './pipelineState.js';
import {resolveSafeProjectPath} from '../security/pathGuard.js';
import {ApiError} from '../errors.js';

const now=()=>new Date().toISOString();

export function videoVersion(root:string,rel:string){
  const stat=fs.statSync(resolveSafeProjectPath(root,rel),{bigint:true});
  if(!stat.isFile()||stat.size<=0n)throw new ApiError(409,'STEP_GATE_BLOCKED','正片视频不可用，请先核对文件');
  return digest([root,rel,...[stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].map(String)]);
}

export function previewSpec(projectId:string,relPath:string,version:string,durationMs:number,
  trim?:{startMs:number;endMs:number},kind:VideoPreviewSpec['kind']='clip'):VideoPreviewSpec{
  const trimmed=trim?{trimStartMs:Math.max(0,Math.round(trim.startMs)),trimEndMs:Math.round(trim.endMs)}:{};
  return {id:digest([projectId,relPath,version,kind,trimmed.trimStartMs??null,trimmed.trimEndMs??null]).slice(0,24),
    projectId,relPath,version,durationMs,...trimmed,kind};
}

export function rangePreviewSpec(clip:VideoReviewClip,shotNos:string[],projectId:string):VideoPreviewSpec{
  const shots=clip.shots.filter(s=>shotNos.includes(s.shotNo));
  if(!shots.length)return clip.preview;
  const start=Math.max(0,(shots[0].startSec-0.5)*1000);
  const end=Math.min(clip.durationMs,(shots[shots.length-1].endSec+0.5)*1000);
  return previewSpec(projectId,clip.relPath,clip.version,clip.durationMs,{startMs:start,endMs:end},'range');
}

/**
 * 运行在调度主进程：只做元数据、版本与分镜映射，不读视频字节、不转码。
 * 新补镜、预览缓存、阅读页和卡片操作都不进入 revision，避免补镜落盘又弹审片卡。
 */
export function buildVideoReviewManifest(ep:Episode,mainTaskNos:string[]){
  const report=validateEpisode(ep,'happywan') as HappyWanValidationReport;
  const board=validateEpisode(ep,'storyboard') as StoryboardValidationReport;
  const clips:VideoReviewClip[]=[];
  const ordered=report.tasks.filter(t=>!t.isSkip&&mainTaskNos.includes(t.taskNo));
  if(!ordered.length)throw new ApiError(409,'STEP_GATE_BLOCKED','本集没有可审的正片');
  for(const task of ordered){
    const rel=task.videoRelPath||ep.detail.videoClips.find(c=>c.name.startsWith('任务'+task.taskNo+'_'))?.relPath;
    if(!rel)throw new ApiError(409,'STEP_GATE_BLOCKED',`任务 ${task.taskNo} 的有效正片尚未齐备`);
    const meta=ep.detail.videoClips.find(c=>c.relPath===rel)?.meta;
    const measured=task.videoDurationSec??Number(meta?.duration_sec??meta?.duration??meta?.durationSec);
    const declared=Number(task.durationSec);
    const durationSec=Number.isFinite(measured)&&measured>0?measured:Number.isFinite(declared)&&declared>0?declared:0;
    if(!durationSec)throw new ApiError(409,'STEP_GATE_BLOCKED',`任务 ${task.taskNo} 的正片时长不可用`);
    const durationMs=Math.round(durationSec*1000);
    const version=videoVersion(ep.root,rel);
    const map=mapTaskShots(task,board.shots,durationMs);
    const shots=map.shots.map(shot=>({...shot}));
    const clipStart=shots[0]?.startSec??0,clipEnd=shots.at(-1)?.endSec??durationSec;
    const existingPickupCount=(ep.detail.pickups??[]).filter(p=>p.taskNo===task.taskNo&&
      p.status!=='failed'&&(map.mappingIssue?true:p.startSec<clipEnd&&p.endSec>clipStart)).length;
    const warning=[map.plannedWarning,
      Number.isFinite(measured)&&measured>0?'':`本条缺少实测片长，暂按提示词标注的 ${declared||'未知'} 秒展示，预览就绪后会核对。`
    ].filter(Boolean).join(' ')||undefined;
    clips.push({taskNo:task.taskNo,name:rel.split('/').at(-1)??rel,relPath:rel,version,durationMs,
      resolution:task.resolution||'待核实',audio:task.audioOn,prompt:task.promptText,
      assets:task.assets.map(a=>`${a.slot} ${a.fileName}`),shots,mappingIssue:map.mappingIssue,
      plannedWarning:warning,existingPickupCount,
      preview:previewSpec(ep.detail.projectId,rel,version,durationMs,undefined,'clip')});
  }
  const revision=digest(['video-review-v1',ep.detail.episodeKey,
    clips.map(c=>[c.taskNo,c.relPath,c.version,c.prompt,c.assets,c.resolution,c.audio,
      c.shots.map(s=>[s.shotNo,s.startSec,s.endSec,s.planned]),
      c.mappingIssue??'',c.durationMs])]);
  return {revision,clips};
}

export function newVideoReview(revision:string,clips:VideoReviewClip[]):VideoReviewState{
  const at=now();
  return {id:`vr_${digest([revision,at,clips.length]).slice(0,24)}`,manifestRevision:revision,
    phase:'collecting',clips,groups:[],createdAt:at,updatedAt:at};
}

export function videoQuoteFingerprint(review:VideoReviewState){
  const q=review.quote;
  return digest([review.id,review.manifestRevision,q?.quoteId,q?.expiresAt,q?.costCents,q?.items,review.groups.map(g=>[g.groupId,g.taskNo,g.shotNos,g.startSec,g.endSec,g.instruction,g.pickupId??''])]);
}

export function groupStartEnd(review:VideoReviewState,taskNo:string,shotNos:string[]){
  const clip=review.clips.find(c=>c.taskNo===taskNo);
  if(!clip)throw new ApiError(409,'STEP_GATE_BLOCKED','正片已变化，请重新核对');
  const indexes=shotNos.map(no=>clip.shots.findIndex(s=>s.shotNo===no));
  if(indexes.some(i=>i<0))throw new ApiError(409,'STEP_GATE_BLOCKED','所选镜号不属于当前正片');
  const sorted=[...indexes].sort((a,b)=>a-b);
  if(sorted.some((v,i)=>i>0&&v!==sorted[i-1]+1))
    throw new ApiError(400,'BAD_REQUEST','所选镜号不连续，请拆成两组分别保存');
  const shots=sorted.map(i=>clip.shots[i]);
  return {clip,shots,startSec:shots[0].startSec,endSec:shots.at(-1)!.endSec};
}

export function overallDurationMs(clips:VideoReviewClip[]){
  return clips.reduce((n,c)=>n+c.durationMs,0);
}

export function firstOpenGroup(groups:VideoReviewGroup[]){
  return groups.find(g=>g.state!=='ready')??groups.at(-1);
}
