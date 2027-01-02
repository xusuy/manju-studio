import type {VideoReviewShot} from './types.js';

export interface VideoReviewBoardShot {
  shotNo:string;
  durationSec:number;
  framing:string;
  actionPrompt:string;
  audioCue:string;
  tier?:string;
}
export interface VideoReviewTaskMapInput {
  taskNo:string;
  shotNos:string[];
  durationSec:number;
  promptText:string;
}

const normShot=(value:string)=>{
  const raw=String(value??'').trim().replace(/^镜\s*/,'');
  if(/^\d+$/.test(raw))return raw.padStart(2,'0');
  return raw;
};
const round=(n:number)=>Math.round(n*1000)/1000;
/**
 * 分镜表最后一列常见格式：S（0秒无缝衔接·干净利落甩屑拨鹤退场｜统一720P）。
 * 卡片只取能读懂的短标题：括号内去掉统一画质后缀，再取最后一个“·”分段。
 */
export function shotTitleFromTier(tier?:string):string|undefined{
  const raw=String(tier??'').replace(/\*\*/g,'').trim();
  if(!raw)return undefined;
  const match=raw.match(/[（(]([^）)]*)[）)]/s);
  let inner=match?match[1]:raw.replace(/^[SAB]\s*/i,'').trim();
  inner=inner.split(/[｜|]/)[0].trim();
  const parts=inner.split(/[·•]/).map(s=>s.trim()).filter(Boolean);
  return parts.at(-1)||undefined;
}
const DESIGN_MARKER='【分镜设计】';
export interface PromptTimeSegment {
  startSec:number;
  endSec:number;
  /** 从时间段行首到下一时间段之前的原样文本，不截断、不改写。 */
  text:string;
}
export function promptDesignText(prompt:string){
  const raw=String(prompt??'').trim();
  if(!raw)return '';
  const index=raw.lastIndexOf(DESIGN_MARKER);
  if(index<0)return '';
  const rest=raw.slice(index+DESIGN_MARKER.length).replace(/\r\n/g,'\n');
  const nextSection=/\n[ \t]*【[^】\n]{1,24}】[ \t]*(?:\n|$)/.exec(rest);
  return rest.slice(0,nextSection?nextSection.index:rest.length)
    .replace(/\n?```(?:\w+)?\s*$/,'').trim();
}
export function promptTimeSegments(prompt:string):PromptTimeSegment[]{
  const design=promptDesignText(prompt);
  if(!design)return [];
  const re=/^\s*(?:[-*]\s*)?(\d+(?:\.\d+)?)\s*(?:[–—\-~～至到])\s*(\d+(?:\.\d+)?)\s*秒/gmu;
  const matches=[...design.matchAll(re)];
  return matches.map((m,i)=>({
    startSec:Number(m[1]),endSec:Number(m[2]),
    text:design.slice(m.index??0,matches[i+1]?.index??design.length).trim(),
  }));
}
/**
 * 取某条正片内分镜对应的原样提示词。时间段精确匹配不到时，退回整段【分镜设计】
 * 并明确告知不是该分镜的单独原文；没有提示词时返回空串和说明，不拿分镜摘要冒充提示词。
 */
export function promptForShot(shot:Pick<VideoReviewShot,'startSec'|'endSec'>,prompt:string):{text:string;exact:boolean;note?:string}{
  const segments=promptTimeSegments(prompt);
  const hit=segments.find(s=>Math.abs(s.startSec-shot.startSec)<0.011&&Math.abs(s.endSec-shot.endSec)<0.011);
  if(hit)return {text:hit.text,exact:true};
  const design=promptDesignText(prompt);
  if(design)return {text:design,exact:false,note:'提示词未提供该镜号的显式分秒段，展示【分镜设计】整段原文，请核对实际画面。'};
  return {text:'',exact:false,note:'当前卡片没有保存视频提示词原文，请刷新审片卡或在工作台查看完整提示词。'};
}

/**
 * 把一条正片内的镜号映射到片内 [startSec,endSec)。
 * 优先使用本任务【分镜设计】中明确的秒段；若只有分镜时长，则按序累计并明确标成计划时间。
 * 镜号缺失/重复、显式时段冲突/越界、计划时段超出实测片长时返回 mappingIssue，禁止平均分配。
 */
export function mapTaskShots(
  task:Pick<VideoReviewTaskMapInput,'taskNo'|'shotNos'|'durationSec'|'promptText'>,
  boardShots:VideoReviewBoardShot[],
  actualDurationMs?:number
):{shots:VideoReviewShot[];mappingIssue?:string;plannedWarning?:string}{
  const requested=(task.shotNos??[]).map(normShot).filter(Boolean);
  if(!requested.length)return {shots:[],mappingIssue:`任务 ${task.taskNo} 未解析到分镜镜号，需本人校准区间`};
  if(new Set(requested).size!==requested.length)
    return {shots:[],mappingIssue:`任务 ${task.taskNo} 有重复镜号，无法安全映射片内时间`};
  const byNo=new Map<string,VideoReviewBoardShot>();
  for(const shot of boardShots){
    const no=normShot(shot.shotNo);
    if(!byNo.has(no))byNo.set(no,shot);
  }
  const missing=requested.filter(no=>!byNo.has(no));
  if(missing.length)
    return {shots:[],mappingIssue:`任务 ${task.taskNo} 的镜号 ${missing.join('、')} 在分镜表中找不到`};
  const actual=actualDurationMs&&actualDurationMs>0?actualDurationMs/1000:task.durationSec;
  if(!Number.isFinite(actual)||actual<=0)
    return {shots:[],mappingIssue:`任务 ${task.taskNo} 缺少可用的实测片长`};

  const rows=promptTimeSegments(task.promptText);
  if(rows.length===requested.length){
    let previousEnd=0;
    const mapped:VideoReviewShot[]=[];
    for(let i=0;i<requested.length;i++){
      const {startSec:start,endSec:end}=rows[i],board=byNo.get(requested[i])!;
      if(!(Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start)||start+0.001<previousEnd||end>actual+0.001){
        return {shots:[],mappingIssue:`任务 ${task.taskNo} 的提示词秒段与实测 ${round(actual)} 秒片长冲突或越界，需本人校准片内区间`};
      }
      mapped.push({shotNo:requested[i],title:shotTitleFromTier(board.tier),framing:board.framing||'',action:board.actionPrompt||'',
        audioCue:board.audioCue||'',
        startSec:round(start),endSec:round(Math.min(end,actual)),planned:false});
      previousEnd=end;
    }
    return {shots:mapped};
  }

  if(rows.length)return {shots:[],mappingIssue:'提示词秒段数与分镜数不一致，请校准各镜起止时间'};
  const durations=requested.map(no=>{
    const d=Number(byNo.get(no)?.durationSec);
    return Number.isFinite(d)&&d>0?d:0;
  });
  if(durations.includes(0))return {shots:[],mappingIssue:"缺少有效分镜时长，请先校准各镜起止时间"};
  const total=durations.reduce((a,b)=>a+b,0);
  if(total>actual+0.001)
    return {shots:[],mappingIssue:`任务 ${task.taskNo} 计划镜段共 ${round(total)} 秒，超出实测 ${round(actual)} 秒，需本人校准区间`};
  let cursor=0;
  const mapped:VideoReviewShot[]=requested.map((no,i)=>{
    const board=byNo.get(no)!,start=cursor,end=cursor+durations[i];cursor=end;
    return {shotNo:no,title:shotTitleFromTier(board.tier),framing:board.framing||'',action:board.actionPrompt||'',audioCue:board.audioCue||'',
      startSec:round(start),endSec:round(Math.min(end,actual)),planned:true};
  });
  const mismatch=rows.length>0?`提示词中的秒段数（${rows.length}）与镜号数（${requested.length}）不一致；`:'';
  return {shots:mapped,
    plannedWarning:`${mismatch}按分镜计划时长标为“计划时间”（共 ${round(total)} 秒，实测 ${round(actual)} 秒），请核对实际画面。`};
}
