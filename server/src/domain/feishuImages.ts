import fs from 'node:fs';
import type {AgentRunRecord,ImageReview,ImageReviewItem,StoryboardValidationReport} from '@manju/shared';
import {digest} from './feishu.js';
import {validateEpisode,type Episode} from './pipelineState.js';
import {resolveSafeProjectPath} from '../security/pathGuard.js';
import {requireInput} from '../errors.js';

const refsOf=(board:StoryboardValidationReport)=>[...new Set(board.shots.flatMap(s=>s.resolvedAssets.map(a=>a.ref)))];
const matches=(ep:Episode,ref:string)=>ep.assets.filter(a=>a.name.replace(/^S\d+_/,'').startsWith(ref+'_')&&
  /\.(png|jpe?g|webp)$/i.test(a.name)&&!a.relPath.includes('/.versions/'));
const isFront=(a:Episode['assets'][number])=>a.category==='character_front'||a.name.includes('正面定妆');
const isSheet=(a:Episode['assets'][number])=>a.category==='character_sheet'||a.name.includes('三视图');
const boardOf=(ep:Episode)=>validateEpisode(ep,'storyboard') as StoryboardValidationReport;

export function imagePlan(ep:Episode){
  const board=boardOf(ep);
  const refs=[...new Set(board.shots.flatMap(s=>s.resolvedAssets.filter(a=>!a.existsOnDisk).map(a=>a.ref)))];
  let count=0;
  for(const ref of refs){
    if(!ref.startsWith('角色')){count++;continue;}
    const rows=matches(ep,ref);
    count+=Number(!rows.some(isFront))+Number(!rows.some(isSheet));
  }
  return {refs,count,board:ep.files[3].sha256??''};
}

// No image bytes are read on the scheduler thread. Bind the review to the exact file revision.
export function imageVersion(root:string,rel:string){
  const stat=fs.statSync(resolveSafeProjectPath(root,rel),{bigint:true});
  requireInput(stat.isFile()&&stat.size>0n,'图片不可用，请重新核对');
  return digest([root,rel,...[stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].map(String)]);
}
export function imageReview(ep:Episode,board=boardOf(ep),trial?:string[]):ImageReview{
  const items:ImageReviewItem[]=[];
  requireInput(trial?.length||!board.shots.some(s=>s.resolvedAssets.some(a=>!a.existsOnDisk)),'本集尚有素材未补齐');
  const refs=refsOf(board).sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b,'zh-CN',{numeric:true}));
  for(const ref of refs){
    const rows=matches(ep,ref);
    if(trial&&!rows.some(a=>trial.includes(a.relPath)))continue;
    const assets=ref.startsWith('角色')?[rows.find(isFront),rows.find(isSheet)]:[rows[0]];
    for(const a of assets){
      requireInput(a,'缺少可供审批的图片：'+ref);
      if((trial&&!trial.includes(a.relPath))||items.some(v=>v.rel===a.relPath))continue;
      const label=ref.startsWith('角色')?ref+' · '+(isSheet(a)?'三视图':'正面定妆'):ref+' · '+a.name.replace(/^S\d+_/,'').slice(ref.length+1).replace(/\.[^.]+$/,'');
      items.push({ref,rel:a.relPath,label,version:imageVersion(ep.root,a.relPath),source:'已有'});
    }
  }
  if(trial)requireInput(items.length===trial.length,'试审图片与原分镜不匹配');
  return {items,revision:digest([ep.files[3].sha256,items.map(v=>v.version)])};
}
/**
 * 只列出本批次新生成且被当前分镜引用的图片，供整集图审展示。
 * 旧批次已有素材不进入审批；对未引用/已移除文件的旧生成记录直接忽略，不阻塞流水线。
 */
export function imageReviewGenerated(ep:Episode,board=boardOf(ep),files:string[]):ImageReview{
  const allowed=new Set(files);
  const items:ImageReviewItem[]=[];
  for(const ref of refsOf(board).sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b,'zh-CN',{numeric:true}))){
    const rows=matches(ep,ref);
    const assets=ref.startsWith('角色')?[rows.find(isFront),rows.find(isSheet)]:[rows[0]];
    for(const a of assets){
      if(!a||!allowed.has(a.relPath)||items.some(v=>v.rel===a.relPath))continue;
      const label=ref.startsWith('角色')?ref+' · '+(isSheet(a)?'三视图':'正面定妆'):ref+' · '+a.name.replace(/^S\d+_/,'').slice(ref.length+1).replace(/\.[^.]+$/,'');
      items.push({ref,rel:a.relPath,label,version:imageVersion(ep.root,a.relPath),source:'已有'});
    }
  }
  return {items,revision:digest([ep.files[3].sha256,items.map(v=>v.version)])};
}
function rank(ref:string){return ref.startsWith('角色')?0:ref.startsWith('客串')?1:ref.startsWith('场景')?2:3;}
export function markImageSources(review:ImageReview,runs:Iterable<AgentRunRecord>,batch:string,episode:string){
  const byFile=new Map<string,AgentRunRecord>();
  for(const r of runs){
    if(r.batchId!==batch||r.episodeKey!==episode||r.status!=='completed'||r.taskKind!=='image_gen')continue;
    for(const a of r.generatedAssets??[]){
      if((byFile.get(a.relPath)?.startedAt??'')<r.startedAt)byFile.set(a.relPath,r);
    }
  }
  for(const item of review.items){
    const r=byFile.get(item.rel);
    if(r)item.source=/apimart/i.test(r.engineLabel??'')?'API':'Codex';
  }
}
