import { billed } from '../domain/feishu.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentRunRecord, HappyWanEstimateResult, HappyWanRecoverResult, HappyWanValidationReport, HappyWanTaskItem, StartAgentRunReq } from '@manju/shared';
import { happywanCommand } from './happywanCommand.js';
import { DATA_ROOT } from '../config.js';
import { ApiError, found, requireInput } from '../errors.js';
import { checkSegment, resolveSafeProjectPath } from '../security/pathGuard.js';
import { list, sha256 } from '../domain/files.js';
import { taskHeadings } from '../validators/happywanValidator.js';
import { archivedHappywanVersion, readVersions, commitGeneratedVersion, mediaTarget } from '../domain/mediaVersions.js';
import { parseVoiceSeedCharacter } from '../domain/voiceExtractor.js';
import { validateEpisode, type Episode } from '../domain/pipelineState.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { saveRun } from '../domain/runtimeStore.js';

type Resolution = HappyWanEstimateResult['resolution'];
const confirmations = new Map<string,{binding:string;expires:number;seed:number;resolution:Resolution;promptSha256:string}>();

export function keyConfigured(root:string) {
  const configured = /^(?!(?:sk-)?(?:your[_-]|placeholder|example|x+$)|请|替换|填入|<)[^\s"'#]+$/i;
  if (configured.test(process.env.METASO_API_KEY?.trim() ?? '')) return true;
  const file = path.join(root,'.env');
  if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) return false;
  return fs.readFileSync(file,'utf8').split(/\r?\n/).some(line=>
    /^\s*(?:export\s+)?METASO_API_KEY\s*=/.test(line) &&
    configured.test(line.slice(line.indexOf('=')+1).split('#')[0].trim().replace(/^["']|["']$/g,'')));
}

export function collectProjectAssets(ep:Episode) {
  const roots:string[] = [ep.seasonDir+'/本季专属资产','共享资产库'];
  for (const s of list(ep.root,'分季生产')) {
    if (!s.isDirectory()) continue;
    const candidate = '分季生产/'+s.name+'/本季专属资产';
    if (!roots.includes(candidate)) roots.push(candidate);
  }
  const index = new Map<string,string>();
  function walk(dir:string) {
    for (const entry of list(ep.root,dir)) {
      if (entry.name==='.versions') continue;
      const rel = dir+'/'+entry.name;
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile() && !index.has(entry.name)) index.set(entry.name,rel);
    }
  }
  const promptDir = path.posix.dirname(ep.files[4].relPath);
  for (const entry of list(ep.root,promptDir)) {
    if (entry.isFile()) index.set(entry.name,promptDir+'/'+entry.name);
  }
  for (const r of roots) walk(r);
  return index;
}

export function taskAssets(ep:Episode,task:HappyWanTaskItem,index:Map<string,string>) {
  const content=ep.files[4].content;
  const headings=taskHeadings(content);
  const i=headings.findIndex(h=>h[1]===task.taskNo);
  const setup=content.slice(headings[i].index,headings[i+1]?.index).split(/^## |```/m)[0].replace(/[`*]/g,'');
  const bindings=[...setup.matchAll(/^\s*-?\s*(@(?:图片|音频|视频)\d+)\s*[：:]\s*([^\r\n（(]+?\.\w+)(?=\s|（|\(|$)/gmi)];
  const refs=[...new Set([...task.assets.map(a=>a.fileName),...bindings.map(m=>m[2].trim())])];
  const missing=refs.filter(name=>!index.has(name));
  for (const slot of new Set(task.promptText.match(/@(?:图片|音频|视频)\d+/g))) {
    if (!bindings.some(m=>m[1]===slot)) missing.push(slot+' 未绑定文件');
  }
  const names = [...index.keys()];
  for (const name of refs) {
    const ref = /^(?:S\d+_)?(角色\d+[A-Z]?)_/.exec(name)?.[1];
    if (!ref) continue;
    const matches = names.filter(n=>n.replace(/^S\d+_/,'').startsWith(ref+'_') && /\.(png|jpe?g|webp)$/i.test(n));
    for (const view of ['正面定妆','三视图']) {
      const exists=matches.some(n=>n.includes(view) || (view==='正面定妆' &&
        ep.assets.some(a=>a.name===n && a.category==='character_front')));
      if (!exists) missing.push(ref+' 缺少'+view);
    }
  }
  return {refs,missing};
}

export function voiceLabel(ep:Episode,taskNo:string) {
  const heading = taskHeadings(ep.files[4].content).find(m=>m[1]===taskNo)?.[2] ?? '';
  if (!/音色定音|首次开声定音/.test(heading)) return undefined;
  return heading.match(/\[(.*?)\]/)?.[1]?.trim() || heading.trim();
}

function prepare(ep:Episode,taskNo:string,resolution?:Resolution,seed=randomInt(0,2147483647)) {
  requireInput(typeof taskNo==='string' && /^\d{2}$/.test(taskNo),'需要单个两位任务号');
  const {tasks} = validateEpisode(ep,'happywan') as HappyWanValidationReport;
  const matches = tasks.filter(t=>!t.isSkip && Number(t.taskNo)===Number(taskNo));
  requireInput(matches.length===1 && matches[0].taskNo===taskNo,'任务号不存在、重复或属于 SKIP');
  const task = matches[0];
  const res = resolution===undefined ? task.resolution.toLowerCase() : resolution;
  requireInput(res==='480p' || res==='720p' || res==='1080p','分辨率无效');
  requireInput(Number.isSafeInteger(seed) && seed>=0 && seed<=2147483647,'种子无效');
  const script = resolveSafeProjectPath(ep.root,'工具/HappyWan视频生成客户端.py');
  const scriptExists = fs.lstatSync(script,{throwIfNoEntry:false})?.isFile()===true;
  if (scriptExists) {
    const header = fs.readFileSync(script,'utf8').slice(0,400);
    requireInput(header.includes('HappyWan') && header.includes('metaso.cn'),'HappyWan 客户端标识不符');
  }
  const {projectId,seasonId,episodeId} = ep.detail;
  const assetIndex = collectProjectAssets(ep);
  const {refs,missing} = taskAssets(ep,task,assetIndex);
  const assets = refs.map(name=>{
    const rel = assetIndex.get(name);
    return rel ? [name,rel,sha256(fs.readFileSync(resolveSafeProjectPath(ep.root,rel)))] : [name,null];
  });
  const assetFingerprint = sha256(JSON.stringify(assets));
  const binding = sha256(JSON.stringify([projectId,seasonId,episodeId,taskNo,res,seed,ep.files[4].sha256,assetFingerprint]));
  const args = [resolveSafeProjectPath(ep.root,ep.files[4].relPath),'--tasks',taskNo,'--resolution',res];
  const result:HappyWanEstimateResult = {taskNo,shotLabel:voiceLabel(ep,taskNo) ?? task.shots,resolution:res,durationSec:task.durationSec,seed,
    missingAssets:missing,ready:false,scriptExists,
    apiKeyConfigured:keyConfigured(ep.root),summary:'未找到 HappyWan 客户端，可手动上传视频'};
  return {script,args,binding,result};
}
type Prepared = ReturnType<typeof prepare>;

async function invoke(ep:Episode,job:Prepared,command:'run'|'estimate',extra:string[],
  onLine:(line:string)=>void,signal?:AbortSignal) {
  const {args,env} = happywanCommand(job.script,command,[...job.args,...extra]);
  const child = spawn('python',args,{cwd:ep.root,windowsHide:true,env,stdio:['ignore','pipe','pipe']});
  const stop = ()=>child.kill();
  signal?.addEventListener('abort',stop,{once:true});
  try {
    return await new Promise<number|null>((resolve,reject)=>{
      child.once('error',()=>reject(new ApiError(400,'BAD_REQUEST','无法启动 HappyWan 客户端')));
      child.once('close',resolve);
      for (const input of [child.stdout,child.stderr]) {
        const lines = createInterface({input});
        lines.on('error',reject);
        lines.on('line',line=>{
          if (/Bearer|METASO_API_KEY|Authorization|Traceback|^\s*File\s+"/i.test(line)) return;
          const sanitized = line.replace(/https?:\/\/\S+/gi,'').replace(/\s{2,}/g,' ').trim();
          if (!sanitized || /\bHTTPError\b|\bResponse\b/.test(sanitized)) return;
          try { onLine(sanitized); }
          catch (error) { stop(); reject(error); }
        });
      }
    });
  } finally {
    signal?.removeEventListener('abort',stop);
  }
}

async function preflight(ep:Episode,job:Prepared,signal?:AbortSignal) {
  const {result} = job;
  let exactBytes:number|undefined;
  const code = await invoke(ep,job,'run',['--seed',String(result.seed),'--dry-run'],line=>{
    const report = line.match(/^\[Studio PNG\] before=\d+ after=(\d+) /);
    if (report) exactBytes = Number(report[1]);
    const size = line.match(/(\d+(?:\.\d+)?)\s*Mi?B\b/i);
    if (size) result.payloadSizeMb=Math.max(result.payloadSizeMb ?? 0,Number(size[1]));
    if (/缺失|缺少|找不到|不存在|未找到|missing/i.test(line) && !/缺失\s*[:：]?\s*0|missing\s*[:=]?\s*0/i.test(line)) {
      const file = line.match(/[^/\\\s:："']+\.(?:png|jpe?g|webp|wav|mp3|m4a|mp4|mov|webm)/i)?.[0] ?? '未解析的参考素材';
      if (!result.missingAssets.includes(file)) result.missingAssets.push(file);
    }
  },signal);
  if (exactBytes!==undefined) result.payloadSizeMb=exactBytes/(1024*1024);
  result.ready = code===0 && !result.missingAssets.length && (result.payloadSizeMb ?? 0)<=64;
  result.summary = result.missingAssets.length ? '缺少参考素材' : (result.payloadSizeMb ?? 0)>64 ? (exactBytes!==undefined ? '请求体超过 64 MiB，自动无损压缩后仍超限，请检查大体积参考素材' : '请求体超过 64 MiB') :
    code!==0 ? 'HappyWan 预检失败' : result.apiKeyConfigured ? '预检通过' : '预检通过，未配置 API 密钥';
  return code;
}

let estimateChain: Promise<void> = Promise.resolve();
function withEstimateThrottle<T>(fn: () => Promise<T>): Promise<T> {
  const run = estimateChain.then(fn, fn);
  estimateChain = run.then(
    () => delay(200).catch(() => {}),
    () => delay(200).catch(() => {})
  );
  return run;
}

function summarizeEstimateFailure(hints: string[]): string {
  const joined = hints.join(' ');
  if (/\b429\b|限流|too many|rate/i.test(joined)) return '无法取得预估积分（接口限流，请稍后重试）';
  if (/\b50[0234]\b|bad gateway|service unavailable/i.test(joined)) return '无法取得预估积分（云端服务暂时繁忙）';
  if (/timeout|timed out|超时|网络请求失败|URLError|ConnectionReset|EOF/i.test(joined)) return '无法取得预估积分（网络波动或请求超时）';
  if (/\b401\b|\b403\b|unauthorized|invalid.*key/i.test(joined)) return '无法取得预估积分（API 密钥无效或无权限）';
  return '无法取得预估积分（接口响应异常）';
}

export async function estimateHappywanTask(ep:Episode,taskNo:string,resolution?:Resolution,seed?:number,dryRunOnly=false) {
  const job = prepare(ep,taskNo,resolution,seed);
  const {result,binding} = job;
  if (!result.scriptExists) return result;
  await preflight(ep,job);
  if (dryRunOnly || !result.ready || !result.apiKeyConfigured) return result;
  const maxAttempts = 3;
  let code: number | null = null;
  let hints: string[] = [];
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await delay(attempt * 1000);
    hints = [];
    result.estimatedCredits = undefined;
    code = await withEstimateThrottle(() => invoke(ep,job,'estimate',[],line=>{
      const credits = line.match(/(?:积分|credits?)\D{0,16}(\d+(?:\.\d+)?)/i) ?? line.match(/(\d+(?:\.\d+)?)\s*(?:积分|credits?)/i);
      if (credits) result.estimatedCredits=Number(credits[1]);
      else if (/HTTP\s*\d{3}|超时|网络请求失败|限流|error|fail|invalid/i.test(line)) hints.push(line.trim().slice(0,120));
    }));
    if (code===0 && result.estimatedCredits!==undefined) break;
  }
  if (code!==0 || result.estimatedCredits===undefined) {
    result.ready=false;
    result.summary=summarizeEstimateFailure(hints);
    return result;
  }
  const now = Date.now(), expires = now+600000;
  for (const [token,entry] of confirmations) if (entry.expires<=now) confirmations.delete(token);
  result.confirmToken=randomBytes(32).toString('hex');
  result.expiresAt=new Date(expires).toISOString();
  confirmations.set(result.confirmToken,{binding,expires,seed:result.seed,resolution:result.resolution,promptSha256:ep.files[4].sha256});
  result.summary='预估 '+result.estimatedCredits+' 积分';
  return result;
}

export async function prepareAutoHappywanJob(ep:Episode,taskNo:string,resolution?:Resolution,fixedSeed?:number) {
  const result = await estimateHappywanTask(ep,taskNo,resolution,fixedSeed);
  // Keep the reviewed input identity separate from the short-lived, single-use submission token.
  const binding=result.confirmToken?confirmations.get(result.confirmToken)?.binding:undefined;
  return {...result,ready:result.ready && !!binding,promptSha256:ep.files[4].sha256,...(binding?{binding}:{})};
}

export function confirmHappywanTask(ep:Episode,input:StartAgentRunReq) {
  const {happywanTaskNo,happywanResolution,happywanSeed,confirmToken} = input;
  requireInput(typeof happywanTaskNo==='string');
  const entry = input.mode==='cli' && typeof confirmToken==='string' ? confirmations.get(confirmToken) : undefined;
  const conflict = new ApiError(409,'FILE_CONFLICT','确认凭证无效或输入已变化，请重新估价确认');
  if (input.mode==='cli') {
    if (!entry || entry.expires<=Date.now()) throw conflict;
    confirmations.delete(confirmToken!);
    if (entry.promptSha256!==ep.files[4].sha256) throw conflict;
  }
  const job = prepare(ep,happywanTaskNo,happywanResolution===undefined ? entry?.resolution : happywanResolution,
    happywanSeed===undefined ? entry?.seed : happywanSeed);
  if (entry && (entry.binding!==job.binding || job.result.missingAssets.length || !job.result.apiKeyConfigured || !job.result.scriptExists)) throw conflict;
  requireInput(job.result.scriptExists,'未找到 HappyWan 客户端');
  return job;
}

export function saveHappywanJob(record:AgentRunRecord,{resolution,seed,shotLabel}:{resolution:string;seed?:number;shotLabel?:string}) {
  const file = path.join(DATA_ROOT,'projects',record.projectId,'happywan-jobs',record.runId,'job.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file+'.tmp',JSON.stringify({...record,resolution,seed,shotLabel},null,2));
  fs.renameSync(file+'.tmp',file);
}

interface RemoteStatus {
  status: HappyWanRecoverResult['remoteStatus'];
  downloadUrl?: string;
  estimatedRemainingSec?: number;
  durationSec?: number;
  resolution?: string;
  usage?: Record<string,unknown>;
  errorCode?: string;
  errorMessage?: string;
}

function formatCloudTerminalError(status: 'failed' | 'cancelled', errorCode?: string, errorMessage?: string): string {
  const detail = errorMessage?.trim();
  if (detail) {
    if (errorCode && /copyright/i.test(errorCode)) return `平台版权审核未通过：${detail}`;
    if (errorCode && /safety|policy|content|moderat|sensitive|audit/i.test(errorCode)) return `平台内容审核未通过：${detail}`;
    return `云端任务${status === 'cancelled' ? '已取消' : '失败'}：${detail}`;
  }
  return status === 'cancelled' ? '云端任务已取消' : '云端任务已终止（平台未返回具体原因）';
}

async function queryRemoteStatus(ep:Episode,remoteTaskId:string,signal?:AbortSignal):Promise<RemoteStatus> {
  const script = resolveSafeProjectPath(ep.root,'工具/HappyWan视频生成客户端.py');
  requireInput(fs.lstatSync(script,{throwIfNoEntry:false})?.isFile()===true,'未找到 HappyWan 客户端');
  const header = fs.readFileSync(script,'utf8').slice(0,400);
  requireInput(header.includes('HappyWan') && header.includes('metaso.cn'),'HappyWan 客户端标识不符');
  const chunks:string[]=[];
  const child = spawn('python',[script,'status',remoteTaskId],{cwd:ep.root,windowsHide:true,
    env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUNBUFFERED:'1'},stdio:['ignore','pipe','pipe']});
  const stop = ()=>child.kill();
  signal?.addEventListener('abort',stop,{once:true});
  try {
    const code = await new Promise<number|null>((resolve,reject)=>{
      child.once('error',()=>reject(new ApiError(400,'BAD_REQUEST','无法查询云端任务状态')));
      child.once('close',resolve);
      child.stdout.setEncoding('utf8').on('data',chunk=>chunks.push(chunk));
      child.stderr.resume();
    });
    if (code!==0) throw new Error('云端状态查询失败');
  } finally {
    signal?.removeEventListener('abort',stop);
  }
  const raw = chunks.join('').trim();
  const start = raw.indexOf('{');
  requireInput(start>=0,'云端状态响应格式异常');
  const parsed = JSON.parse(raw.slice(start)) as {task?:Record<string,unknown>};
  const task = parsed.task ?? {};
  const rawStatus = String(task.status ?? 'unknown').toLowerCase();
  const status:RemoteStatus['status'] = rawStatus==='running' || rawStatus==='queued' || rawStatus==='succeeded' ||
    rawStatus==='failed' || rawStatus==='cancelled' ? rawStatus : 'unknown';
  const content = (task.content && typeof task.content==='object' ? task.content : {}) as Record<string,unknown>;
  const downloadUrl = typeof content.url==='string' && /^https:\/\//i.test(content.url) ? content.url : undefined;
  const remaining = typeof task.estimated_remaining_seconds==='number' ? task.estimated_remaining_seconds : undefined;
  const errObj = (task.error && typeof task.error==='object' ? task.error : {}) as Record<string,unknown>;
  const errorCode = typeof errObj.code==='string' && errObj.code.trim() ? errObj.code.trim() : undefined;
  const errorMessage = typeof errObj.message==='string' && errObj.message.trim()
    ? errObj.message.trim()
    : typeof task.error==='string' && task.error.trim()
      ? task.error.trim()
      : undefined;
  return {status,downloadUrl,estimatedRemainingSec:remaining,
    durationSec:typeof task.duration==='number' ? task.duration : undefined,
    resolution:typeof task.resolution==='string' ? task.resolution.toLowerCase() : undefined,
    usage:task.usage && typeof task.usage==='object' ? task.usage as Record<string,unknown> : undefined,
    errorCode,errorMessage};
}

function archiveRemote(ep:Episode,name:string,bytes:Buffer,startedAt:string,meta:Record<string,unknown>,
  resolution:string,seed?:number,durationSec?:number) {
  const t = mediaTarget(ep.detail.projectId,ep.episodeDir+'/视频底片/'+name);
  const existing = typeof meta.task_id==='string' && archivedHappywanVersion(t,meta.task_id);
  if (existing) return existing;
  const active = readVersions(t).versions.find(v=>v.isActive);
  const started=Date.parse(startedAt);
  const character=parseVoiceSeedCharacter(String(meta.shot_label ?? '')+' '+name);
  const master=character && fs.statSync(resolveSafeProjectPath(ep.root,
    '共享资产库/04_角色音色母带/音色_'+character+'.wav'),{throwIfNoEntry:false});
  const activate = (!active || Date.parse(String(active.meta?.startedAt ?? active.createdAt))<=started) &&
    !(master && master.mtimeMs>started);
  return commitGeneratedVersion(t,bytes,{source:'happywan',activate,seed,resolution,durationSec,meta:{...meta,startedAt,output_file:name}});
}

async function downloadAndCommitRemote(ep:Episode,params:{
  taskNo:string;remoteTaskId:string;startedAt:string;resolution:string;shotLabel?:string;seed?:number;downloadUrl:string;
  durationSec?:number;usage?:Record<string,unknown>;
},signal?:AbortSignal) {
  const resp = await fetch(params.downloadUrl,{signal});
  if (!resp.ok) throw new Error('下载云端成片失败（HTTP '+resp.status+'）');
  const bytes = Buffer.from(await resp.arrayBuffer());
  const safeShot = (params.shotLabel ?? '').replace(/[\\/:*?"<>|\s]+/g,'');
  const name = safeShot ? `任务${params.taskNo}_${safeShot}_${params.resolution}.mp4` : `任务${params.taskNo}_${params.resolution}.mp4`;
  return withProjectLock(ep.detail.projectId,()=>{
    const t = mediaTarget(ep.detail.projectId,ep.episodeDir+'/视频底片/'+name);
    requireInput(t.taskNo===params.taskNo);
    return archiveRemote(ep,name,bytes,params.startedAt,{task_id:params.remoteTaskId,shot_label:params.shotLabel,
      resolution:params.resolution,duration:params.durationSec,seed:params.seed,status:'succeeded',usage:params.usage},
      params.resolution,params.seed,params.durationSec);
  });
}

function verifyVoice(ep:Episode,label?:string) {
  if (!label || !/音色定音|首次开声定音/.test(label)) return;
  const character=parseVoiceSeedCharacter(label);
  requireInput(character,'定音任务缺少角色名');
  const rel='共享资产库/04_角色音色母带/音色_'+character+'.wav';
  requireInput(fs.statSync(resolveSafeProjectPath(ep.root,rel),{throwIfNoEntry:false})?.isFile(),
    '音色定音抽音失败，缺少目标 WAV');
  return '已自动抽音归档：'+rel;
}

export async function recoverHappywanJob(ep:Episode,runId:string,records?:Map<string,AgentRunRecord>):Promise<HappyWanRecoverResult> {
  checkSegment(runId);
  const jobFile = path.join(DATA_ROOT,'projects',ep.detail.projectId,'happywan-jobs',runId,'job.json');
  if (!fs.existsSync(jobFile)) throw found(undefined);
  const job = JSON.parse(fs.readFileSync(jobFile,'utf8')) as AgentRunRecord & {resolution?:string;seed?:number;shotLabel?:string};
  requireInput(job.seasonId===ep.detail.seasonId && job.episodeId===ep.detail.episodeId &&
    typeof job.remoteTaskId==='string' && typeof job.happywanTaskNo==='string','该记录缺少可恢复的云端任务号');
  const target = mediaTarget(ep.detail.projectId,ep.episodeDir+'/视频底片/任务'+job.happywanTaskNo+'_恢复.mp4');
  const archived = archivedHappywanVersion(target,job.remoteTaskId);
  const remote:RemoteStatus = archived ? {status:'succeeded'} : await queryRemoteStatus(ep,job.remoteTaskId);
  if (remote.status==='succeeded') {
    requireInput(archived || remote.downloadUrl,'云端任务已完成但未返回下载地址');
    const res = remote.resolution ?? job.resolution ?? '720p';
    const manifest = archived ?? await downloadAndCommitRemote(ep,{
      taskNo:job.happywanTaskNo,remoteTaskId:job.remoteTaskId,startedAt:job.startedAt,resolution:res,shotLabel:job.shotLabel,
      seed:job.seed,downloadUrl:remote.downloadUrl!,durationSec:remote.durationSec,usage:remote.usage
    });
    const active = manifest.versions.some(v=>v.isActive && v.meta?.task_id===job.remoteTaskId);
    const voice=active && verifyVoice(ep,job.shotLabel);
    const updated:AgentRunRecord = {...job,billedCents:billed(remote.usage)??job.billedCents,status:'completed',exitCode:0,errorMessage:undefined,endedAt:new Date().toISOString()};
    saveHappywanJob(updated,{resolution:res,seed:job.seed,shotLabel:job.shotLabel});
    saveRun(updated);
    records?.set(runId,updated);
    return {runId,remoteTaskId:job.remoteTaskId,taskNo:job.happywanTaskNo,remoteStatus:'succeeded',
      estimatedRemainingSec:0,recovered:true,message:active ? '已归档为当前生效版本'+(voice ? '，'+voice : '') : '已归档为候选版本，保留当前成片',manifest};
  }
  const msg = remote.status==='running' || remote.status==='queued'
    ? `云端仍在渲染中${remote.estimatedRemainingSec ? `（预计还剩约 ${remote.estimatedRemainingSec} 秒）` : ''}，请稍后再点拉取`
    : remote.status==='failed' || remote.status==='cancelled'
      ? formatCloudTerminalError(remote.status,remote.errorCode,remote.errorMessage)
      : '暂无法确认云端状态，请稍后重试';
  if (remote.status==='failed' || remote.status==='cancelled') {
    const updated:AgentRunRecord = {
      ...job,
      status:'failed',
      remoteTerminalStatus:remote.status,
      remoteErrorCode:remote.errorCode,
      errorMessage:msg,
      endedAt:job.endedAt ?? new Date().toISOString(),
    };
    saveHappywanJob(updated,{resolution:remote.resolution ?? job.resolution ?? '720p',seed:job.seed,shotLabel:job.shotLabel});
    saveRun(updated);
    records?.set(runId,updated);
  }
  return {runId,remoteTaskId:job.remoteTaskId,taskNo:job.happywanTaskNo,remoteStatus:remote.status,
    estimatedRemainingSec:remote.estimatedRemainingSec,recovered:false,message:msg};
}

export async function runHappywanTask(ep:Episode,job:Prepared,record:AgentRunRecord,signal:AbortSignal,
  progress:(message:string)=>void,stderr:(message:string)=>void) {
  const {taskNo,seed,resolution,shotLabel} = job.result;
  if (record.mode==='dry-run') {
    record.exitCode=(await preflight(ep,job,signal)) ?? undefined;
    progress(job.result.summary);
    if (!signal.aborted) requireInput(job.result.ready,job.result.summary);
    return;
  }
  const dir = path.join(DATA_ROOT,'projects',record.projectId,'happywan-jobs',record.runId);
  saveHappywanJob(record,job.result);
  const submitErrors:string[] = [];
  const code = await invoke(ep,job,'run',['--seed',String(seed),'--output-dir',dir,'--overwrite'],line=>{
    const id = line.match(/\btask_id\s*=\s*([\w.-]+)/)?.[1];
    const status = line.match(/\bstatus\s*=\s*([\w-]+)/)?.[1]?.toLowerCase();
    if (id) {
      record.remoteTaskId=id;
      saveHappywanJob(record,job.result);
      saveRun(record);
      progress('已接入云端渲染队列（任务号 ' + id + '）');
    }
    if (line.includes('[SUBMIT]')) progress('正在提交视频生成请求…');
    if (status) {
      const zhStatus =
        status === 'queued'
          ? '云端排队等待算力中…'
          : status === 'running' || status === 'processing'
          ? '云端正在渲染视频画面…'
          : status === 'succeeded'
          ? '云端渲染完成，正在下载成片…'
          : status === 'failed' || status === 'cancelled'
          ? '云端任务异常，正在读取原因…'
          : '云端处理中…';
      progress(zhStatus);
    }
    if (line.includes('已下载')) progress('成片已下载，正在归档版本…');
    if (/HTTP\s*\d{3}|RuntimeError|ValueError|网络请求失败|超时|timeout|timed out|限流|失败|错误|invalid|error|message/i.test(line)) {
      submitErrors.push(line.slice(0,220));
    }
  },signal);
  record.exitCode=code ?? undefined;
  if (!signal.aborted && code===0) {
    await withProjectLock(record.projectId,()=>{
      if (signal.aborted) return;
      const log = JSON.parse(fs.readFileSync(resolveSafeProjectPath(dir,'HappyWan任务记录.json'),'utf8'));
      const entries = Object.values<Record<string,unknown>>(log).filter(r=>typeof r?.output_file==='string' &&
        path.win32.basename(r.output_file).startsWith('任务'+taskNo+'_'));
      requireInput(entries.length===1,'暂存记录缺少唯一的任务输出');
      const meta = entries[0];
      const name = path.win32.basename(String(meta.output_file));
      const t = mediaTarget(record.projectId,ep.episodeDir+'/视频底片/'+name);
      requireInput(t.taskNo===taskNo);
      const bytes = fs.readFileSync(resolveSafeProjectPath(dir,name));
      if (typeof meta.task_id==='string') {
        requireInput(!record.remoteTaskId || record.remoteTaskId===meta.task_id,'云端任务号与输出记录不一致');
        record.remoteTaskId=meta.task_id;
      }
      record.billedCents=billed(meta)??billed(meta.usage);
      archiveRemote(ep,name,bytes,record.startedAt,{...meta,task_id:record.remoteTaskId,shot_label:shotLabel},resolution,seed);
    });
    const voice=verifyVoice(ep,shotLabel);
    if (voice) progress(voice);
    return;
  }
  // 若已拿到云端 task_id 但本地轮询因网络抖动意外退出，自动容错续查直到出片并下载
  if (!signal.aborted && record.remoteTaskId) {
    progress(`本地轮询连接中断，正在自动续查云端任务 ${record.remoteTaskId}…`);
    let consecutiveErrors = 0;
    for (let attempt=0; attempt<90 && !signal.aborted; attempt++) {
      let remote:RemoteStatus;
      try {
        remote = await queryRemoteStatus(ep,record.remoteTaskId,signal);
        consecutiveErrors = 0;
      } catch (err) {
        if (signal.aborted) break;
        if (++consecutiveErrors>=5) throw new Error('轮询续查中断，保留任务号 '+record.remoteTaskId+'，请勿重复提交',{cause:err});
        progress('网络波动，正在重试续查：'+consecutiveErrors);
        await delay(8000,undefined,{signal});
        continue;
      }
      if (remote.status==='succeeded' && remote.downloadUrl) {
        record.billedCents=billed(remote.usage);
        progress('云端渲染完成，正在下载成片并归档…');
        await downloadAndCommitRemote(ep,{
          taskNo,remoteTaskId:record.remoteTaskId,startedAt:record.startedAt,resolution:remote.resolution ?? resolution,
          shotLabel,seed,downloadUrl:remote.downloadUrl,durationSec:remote.durationSec,usage:remote.usage
        },signal);
        const voice=verifyVoice(ep,shotLabel);
        if (voice) progress(voice);
        record.exitCode = 0;
        saveHappywanJob(record,job.result);
        return;
      }
      if (remote.status==='failed' || remote.status==='cancelled') {
        const reason = formatCloudTerminalError(remote.status,remote.errorCode,remote.errorMessage);
        record.remoteTerminalStatus = remote.status;
        record.remoteErrorCode = remote.errorCode;
        record.errorMessage = reason;
        saveHappywanJob(record,job.result);
        saveRun(record);
        throw new Error(reason);
      }
      progress(remote.estimatedRemainingSec
        ? `云端渲染中（预计还剩约 ${remote.estimatedRemainingSec} 秒）…`
        : remote.status === 'queued'
        ? '云端排队等待算力中…'
        : '云端正在渲染视频画面…');
      await delay(8000,undefined,{signal});
    }
  }
  if (signal.aborted) stderr('已停止本地轮询，若远端任务已创建（task_id）请以远端状态为准');
  else if (code!==0) {
    const rawDetail = submitErrors.slice(-3).join(' | ').trim().slice(0,260);
    if (!record.remoteTaskId && /\bHTTP\s*(?:400|401|403|404|413|422)\b/i.test(rawDetail)) {
      record.remoteTerminalStatus = 'failed';
      saveRun(record);
    }
    throw new Error(rawDetail ? `HappyWan 视频生成失败：${rawDetail}` : 'HappyWan 视频生成失败');
  }
}
