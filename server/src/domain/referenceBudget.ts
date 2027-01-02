import type { HappyWanTaskItem, MediaAssetItem } from '@manju/shared';

const MiB = 1024 * 1024;
export const referenceLimits = { target:50, review:56, max:64, images:16 } as const;
const encoded = (n:number) => 4 * Math.ceil(n / 3);
const asMiB = (n:number) => (n / MiB).toFixed(2);
const picture = /\.(?:png|jpe?g|webp|bmp|gif|heic|heif|tiff?)$/i;
export const reviewRequired = '需补参考复核';

export function referenceInstructions(step:4|5) {
  const {target,review,max,images} = referenceLimits;
  const common = [
    '【平台参考图分级与构图】按连续戏段逐镜检查谁在做什么、观众必须看清什么。先收紧取景再选图，不把在场名单、历史资产或负面提示直接并成上传清单。',
    'P0 必留可辨认主体、说话角色及其音色、身份与造型、关键动作和因果线索、特写或交互道具及剧情所需前后状态。P1 根据动作、走位、接戏和跨段连续性保留配角、场景与道具，不能只按出现次数或文件大小取舍。',
    'P2 固定陈设只有已包含在场景母图且无需独立辨认时才能由母图承载。P3 无动作的虚焦陪衬优先通过近景、机位、遮挡移出画外，保持空间关系。仍可辨认的跨任务角色和实体道具照常锁形。严禁改对白、缩时长、机械拆镜、拼人物图或删除必要参考。',
    '普通段通常 6–12 张，复杂群戏 12–16 张，无最低张数。以任务为单位去重。目标 '+target+' MiB 以内，超过 '+images+' 张或预计超过 '+review+' MiB 主动复核。图片、音频、视频按 Base64 体积合计并留正文余量。'+max+' MiB 是完整请求上限，无损压缩仅兜底。'
  ];
  return [...common,step===4
    ? '分镜仍用原九列。第 5 栏只写真实可见、需要独立参考的编号和必要后期标记。画外元素不要占位列号，动作列、景别与资产列必须同步。按合并后的戏段复查，避免给背景摆件新增补图任务。'
    : '以核定分镜为准，严禁漏传分镜要求的道具。对高密度段逐项核对绑定，先去冗余，再连续重排上传清单、绑定、整体设定和分镜正文编号，音频独立编号。若仍需超过预算，在该任务上传清单之前单列“- **参考复核**：保留…因为…，已通过…收紧构图”，用至少 12 个字写明实际必要性与取舍，不照抄占位符，勿写入模型正文。若与分镜冲突，标明需返修的镜号，不得偷偷删图。'];
}

// The scanner already has file sizes. Never read or encode media in the scheduler.
export function assetBudgetLabel(asset:MediaAssetItem) {
  return asset.relPath+(asset.size>0?'（编码后约 '+asMiB(encoded(asset.size))+' MiB）':'（大小待核）');
}

export function referenceIndex(assets:MediaAssetItem[]) {
  const sizes = new Map<string,number>();
  for (const a of assets) {
    if (!Number.isSafeInteger(a.size) || a.size<=0) continue;
    // Same-name variants can be shadowed by the season directory. Budget conservatively.
    sizes.set(a.name,Math.max(sizes.get(a.name)??0,a.size));
  }
  return sizes;
}

export function boardBudget(names:string[],sizes:Map<string,number>) {
  const refs=[...new Set(names.filter(n=>picture.test(n)))];
  const bytes=refs.reduce((n,file)=>n+encoded(sizes.get(file)??0),0);
  if(refs.length<=referenceLimits.images && bytes<=referenceLimits.review*MiB)return;
  return '单镜已有 '+refs.length+' 张参考图，已知媒体编码约 '+asMiB(bytes)+' MiB。检查画外陪衬与重复陈设，保留主体、交互和接戏。';
}

export function reviewReferences(task:HappyWanTaskItem,setup:string,sizes:Map<string,number>) {
  const images=task.assets.filter(a=>a.kind==='image');
  const media=task.assets.map(a=>a.fileName);
  for(const m of setup.matchAll(/^\s*-?\s*@视频\d+\s*[：:]\s*([^\r\n（(]+?\.\w+)/gmi))media.push(m[1]);
  // Estimate only. Reserve envelope and Data URI overhead. The client enforces
  // the exact UTF-8 size after compression with the actual seed.
  // Reserve 1 MiB per voice that is still awaiting its seed take. This is
  // a planning allowance only. Actual submission always uses the real file.
  const voicesPending=task.assets.filter(a=>a.kind==='audio'&&!sizes.has(a.fileName)).length;
  const bytes = 256 + voicesPending*encoded(MiB) + Buffer.byteLength(JSON.stringify(task.promptText)) +
    media.reduce((sum,name)=>sum+128+encoded(sizes.get(name)??0),0);
  const incomplete=media.some(name=>!sizes.has(name));
  const high=images.length>referenceLimits.images || bytes>referenceLimits.review*MiB;
  const note=setup.split(/^\s*-\s*上传清单/m)[0].match(/^\s*-?\s*参考复核\s*[：:]\s*([^\r\n]+)/m)?.[1]?.trim();
  const reviewed=!!note && note.length>=12 && !/(?:^待填|^无$|^略$|^默认|^无需|…|\.{3})/.test(note) && /[\u4e00-\u9fff]/.test(note);
  const used=new Set(task.promptText.replace(/【参考素材绑定】[\s\S]*?(?=【整体设定】|【分镜设计】)/,'').match(/@图片\d+/g));
  const onlyBound=images.filter(a=>!used.has(a.slot)).map(a=>a.slot);
  const seen=new Set<string>();
  const duplicate:string[]=[];
  for(const a of images){
    if(seen.has(a.fileName))duplicate.push(a.slot);
    seen.add(a.fileName);
  }
  const flags:string[]=[];
  if (high) flags.push(reviewed?'已写参考复核':reviewRequired);
  if (bytes>referenceLimits.max*MiB) flags.push('压缩前可能超限，以实际预检为准');
  if (incomplete) flags.push('部分素材大小待核'+(voicesPending?'，每段待定音预留 1 MiB 原音频':''));
  if (duplicate.length) flags.push('同图重复绑定 '+duplicate.join('、'));
  if (onlyBound.length) flags.push('核对仅在绑定区出现的 '+onlyBound.join('、'));
  if (high) {
    const largest=[...images].sort((a,b)=>(sizes.get(b.fileName)??0)-(sizes.get(a.fileName)??0))
      .filter(a=>sizes.has(a.fileName)).slice(0,3);
    if(largest.length) flags.push('较大参考 '+largest.map(a=>a.slot+' '+asMiB(encoded(sizes.get(a.fileName)!))+' MiB').join('、'));
  }
  return {bytes,high,reviewed,attention:duplicate.length>0||onlyBound.length>0||(high&&!reviewed),
    show:high||bytes>referenceLimits.target*MiB||duplicate.length>0||onlyBound.length>0,
    summary:'任务 '+task.taskNo+' · '+images.length+' 张图 · '+
    (incomplete?'暂估':'预计')+asMiB(bytes)+' MiB'+(flags.length?' · '+flags.join('，'):'')};
}

export type ReferenceCheck = ReturnType<typeof reviewReferences> & {castIssue?:string};
export function outstandingReviews(report:object):string[] {
  const rows=(report as {referenceChecks?:ReferenceCheck[]}).referenceChecks??[];
  return rows.flatMap(r=>r.castIssue?[r.castIssue]:r.high&&!r.reviewed?[r.summary]:[]);
}

// Preview neighboring shots before the agent decides the final task boundaries.
// Count shared assets once and ignore post-production overlays.
export function storyboardHints(shots:readonly import('@manju/shared').StoryboardShotItem[],assets:MediaAssetItem[]){
  const sizes=referenceIndex(assets);
  const hints:string[]=[];
  for(let start=0;start<shots.length;){
    let end=start,seconds=0;
    const names=new Set<string>();
    while(end<shots.length && seconds<10){
      const shot=shots[end++];
      seconds+=shot.durationSec;
      for(const a of shot.resolvedAssets){
        if(a.name && !a.ref.startsWith('道具UI_') && !a.name.includes('绿幕') && picture.test(a.name))names.add(a.name);
      }
    }
    const bytes=[...names].reduce((sum,f)=>sum+encoded(sizes.get(f)??0),0);
    if(names.size>referenceLimits.images || bytes>referenceLimits.review*MiB)
      hints.push(shots[start].shotNo+'–'+shots[end-1].shotNo+' 共 '+names.size+' 张，已知图像约 '+asMiB(bytes)+' MiB');
    start=end;
  }
  return hints.length?['按约 10 秒相邻镜头粗查，非强制拆段，尚未计入音视频。优先复核以下范围。',...hints]:[];
}
