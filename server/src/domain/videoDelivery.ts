import fs from 'node:fs';
import path from 'node:path';
import type {VideoReviewGroup,VideoReviewState,VideoPickupItem} from '@manju/shared';
import type {Episode} from './pipelineState.js';
import {found,requireInput} from '../errors.js';
import {previewSpec,videoVersion} from './videoReview.js';
import {resolveSafeProjectPath} from '../security/pathGuard.js';

export function checkedPickupPreview(ep:Episode,review:VideoReviewState,g:VideoReviewGroup,p:VideoPickupItem){
  const parent=found(review.clips.find(c=>c.taskNo===g.taskNo),'找不到补镜对应的原片');
  requireInput(videoVersion(ep.root,parent.relPath)===parent.version,'原片已换版，请核对补镜');
  requireInput(p.pickupId===g.pickupId&&p.taskNo===g.taskNo&&p.status==='ready'&&p.adopted&&p.videoRelPath,
    '补镜尚未采纳或缺少成片，请核对素材');
  const ms=Math.round(Number(p.actualDurationSec)*1000);
  requireInput(ms>0&&Math.abs(p.startSec-g.startSec)<0.001&&Math.abs(p.endSec-g.endSec)<0.001&&
    ms<=Math.round((g.endSec-g.startSec)*1000)+1&&g.startSec>=0&&g.startSec*1000+ms<=parent.durationMs+1,
    '补镜实测时长或落点越界，请校准素材后再核对');
  const rel=p.videoRelPath!;
  const version=videoVersion(ep.root,rel);
  requireInput(!g.videoPreview||g.videoPreview.version===version,'补镜文件已换版，请核对');
  return previewSpec(ep.detail.projectId,rel,version,ms,undefined,'pickup');
}

type Segment={material_id:string;target_timerange:{start:number;duration:number};source_timerange?:{start:number;duration:number}};
type Draft={tracks:{name:string;segments:Segment[]}[];materials:{videos:{id:string;path:string}[]}};
export function verifyReviewTracks(ep:Episode,review:VideoReviewState,dir:string){
  const base=path.join(found(process.env.LOCALAPPDATA,'本机剪映目录不可用'),'JianyingPro','User Data','Projects','com.lveditor.draft');
  const rel=path.relative(base,path.resolve(dir));
  requireInput(rel&&!rel.startsWith('..')&&!path.isAbsolute(rel),'草稿不在本机剪映目录');
  const file=resolveSafeProjectPath(base,rel.replaceAll('\\','/')+'/draft_content.json');
  requireInput(fs.statSync(file).size<=64*1024*1024,'草稿过大，需人工核对');
  const draft=JSON.parse(fs.readFileSync(file,'utf8')) as Draft;
  const norm=(v:string)=>path.resolve(v).toLowerCase();
  const materials=new Map(draft.materials.videos.filter(m=>m.path).map(m=>[m.id,norm(m.path)]));
  function segments(track:string,source:string){
    const expected=norm(resolveSafeProjectPath(ep.root,source));
    return draft.tracks.filter(t=>t.name===track||t.name?.startsWith(track+'_')).flatMap(t=>t.segments)
      .filter(s=>materials.get(s.material_id)===expected);
  }
  for(const c of review.clips){
    const main=found(segments('01_主视频轨',c.relPath).find(s=>
      Math.abs(s.target_timerange.duration-c.durationMs*1000)<50000&&!(s.source_timerange?.start)),
      '剪映缺少完整原片，任务 '+c.taskNo);
    for(const g of review.groups.filter(g=>g.taskNo===c.taskNo)){
      const p=checkedPickupPreview(ep,review,g,found(ep.detail.pickups?.find(x=>x.pickupId===g.pickupId)));
      const start=main.target_timerange.start+g.startSec*1e6;
      requireInput(segments('01B_补镜覆轨',p.relPath).some(s=>
        Math.abs(s.target_timerange.start-start)<2000&&Math.abs(s.target_timerange.duration-p.durationMs*1000)<2000&&
        s.target_timerange.start+s.target_timerange.duration<=main.target_timerange.start+main.target_timerange.duration+2000),
        '剪映补镜覆轨缺失或位置错误，任务 '+c.taskNo+' 镜 '+g.shotNos.join('、'));
    }
  }
}
