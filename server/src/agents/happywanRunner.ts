import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AgentRunRecord, HappyWanEstimateResult, HappyWanValidationReport, StartAgentRunReq } from '@manju/shared';
import { DATA_ROOT } from '../config.js';
import { ApiError, requireInput } from '../errors.js';
import { resolveSafeProjectPath } from '../security/pathGuard.js';
import { list, sha256 } from '../domain/files.js';
import { taskHeadings } from '../validators/happywanValidator.js';
import { commitGeneratedVersion, mediaTarget } from '../domain/mediaVersions.js';
import { validateEpisode, type Episode } from '../domain/pipelineState.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { saveRun } from '../domain/runtimeStore.js';

type Resolution = HappyWanEstimateResult['resolution'];
const confirmations = new Map<string,{binding:string;expires:number;seed:number;resolution:Resolution;promptSha256:string}>();

function keyConfigured(root:string) {
  const configured = /^(?!(?:sk-)?(?:your[_-]|placeholder|example|x+$)|请|替换|填入|<)[^\s"'#]+$/i;
  if (configured.test(process.env.METASO_API_KEY?.trim() ?? '')) return true;
  const file = path.join(root,'.env');
  if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) return false;
  return fs.readFileSync(file,'utf8').split(/\r?\n/).some(line=>
    /^\s*(?:export\s+)?METASO_API_KEY\s*=/.test(line) &&
    configured.test(line.slice(line.indexOf('=')+1).split('#')[0].trim().replace(/^["']|["']$/g,'')));
}

function collectProjectAssets(ep:Episode) {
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
  for (const r of roots) walk(r);
  return index;
}

function taskMediaRefs(content:string,taskNo:string) {
  const headings = taskHeadings(content);
  for (const [i,m] of headings.entries()) {
    if (m[1]!==taskNo) continue;
    const block = content.slice(m.index,headings[i+1]?.index).split(/^## /m)[0];
    const setup = block.split('```')[0].replace(/[`*]/g,'');
    return [...setup.matchAll(/^\s*[-*]\s*@(?:图片|音频|视频)\d+\s*[：:]\s*([^\r\n（(]+?\.\w+)/gmi)]
      .map(hit=>hit[1].trim());
  }
  return [];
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
  const refs = [...new Set([...task.assets.map(a=>a.fileName),...taskMediaRefs(ep.files[4].content,taskNo)])];
  const assets = refs.map(name=>{
    const rel = assetIndex.get(name);
    return rel ? [name,rel,sha256(fs.readFileSync(resolveSafeProjectPath(ep.root,rel)))] : [name,null];
  });
  const assetFingerprint = sha256(JSON.stringify(assets));
  const binding = sha256(JSON.stringify([projectId,seasonId,episodeId,taskNo,res,seed,ep.files[4].sha256,assetFingerprint]));
  const args = [resolveSafeProjectPath(ep.root,ep.files[4].relPath),'--tasks',taskNo,'--resolution',res];
  const result:HappyWanEstimateResult = {taskNo,shotLabel:task.shots,resolution:res,durationSec:task.durationSec,seed,
    missingAssets:refs.filter(name=>!assetIndex.has(name)),ready:false,scriptExists,
    apiKeyConfigured:keyConfigured(ep.root),summary:'未找到 HappyWan 客户端，可手动上传视频'};
  return {script,args,binding,result};
}
type Prepared = ReturnType<typeof prepare>;

async function invoke(ep:Episode,job:Prepared,command:'run'|'estimate',extra:string[],
  onLine:(line:string)=>void,signal?:AbortSignal) {
  const child = spawn('python',[job.script,command,...job.args,...extra],{cwd:ep.root,windowsHide:true,
    env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUNBUFFERED:'1'},stdio:['ignore','pipe','pipe']});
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
          if (/Bearer|METASO_API_KEY|Authorization|https?:|HTTPError|Response\b|Traceback/i.test(line)) return;
          try { onLine(line); }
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
  const code = await invoke(ep,job,'run',['--dry-run'],line=>{
    const size = line.match(/(\d+(?:\.\d+)?)\s*Mi?B\b/i);
    if (size) result.payloadSizeMb=Math.max(result.payloadSizeMb ?? 0,Number(size[1]));
    if (/缺失|缺少|找不到|不存在|未找到|missing/i.test(line) && !/缺失\s*[:：]?\s*0|missing\s*[:=]?\s*0/i.test(line)) {
      const file = line.match(/[^/\\\s:："']+\.(?:png|jpe?g|webp|wav|mp3|m4a)/i)?.[0] ?? '未解析的参考素材';
      if (!result.missingAssets.includes(file)) result.missingAssets.push(file);
    }
  },signal);
  result.ready = code===0 && !result.missingAssets.length && (result.payloadSizeMb ?? 0)<=64;
  result.summary = result.missingAssets.length ? '缺少参考素材' : (result.payloadSizeMb ?? 0)>64 ? '请求体超过 64 MiB' :
    code!==0 ? 'HappyWan 预检失败' : result.apiKeyConfigured ? '预检通过' : '预检通过，未配置 API 密钥';
  return code;
}

export async function estimateHappywanTask(ep:Episode,taskNo:string,resolution?:Resolution,seed?:number,dryRunOnly=false) {
  const job = prepare(ep,taskNo,resolution,seed);
  const {result,binding} = job;
  if (!result.scriptExists) return result;
  await preflight(ep,job);
  if (dryRunOnly || !result.ready || !result.apiKeyConfigured) return result;
  const code = await invoke(ep,job,'estimate',[],line=>{
    const credits = line.match(/(?:积分|credits?)\D{0,16}(\d+(?:\.\d+)?)/i) ?? line.match(/(\d+(?:\.\d+)?)\s*(?:积分|credits?)/i);
    if (credits) result.estimatedCredits=Number(credits[1]);
  });
  if (code!==0 || result.estimatedCredits===undefined) {
    result.ready=false;
    result.summary='无法取得预估积分';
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
  if (entry && (entry.binding!==job.binding || !job.result.apiKeyConfigured || !job.result.scriptExists)) throw conflict;
  requireInput(job.result.scriptExists,'未找到 HappyWan 客户端');
  return job;
}

export function saveHappywanJob(record:AgentRunRecord,{resolution,seed}:HappyWanEstimateResult) {
  const file = path.join(DATA_ROOT,'projects',record.projectId,'happywan-jobs',record.runId,'job.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file+'.tmp',JSON.stringify({...record,resolution,seed},null,2));
  fs.renameSync(file+'.tmp',file);
}

export async function runHappywanTask(ep:Episode,job:Prepared,record:AgentRunRecord,signal:AbortSignal,
  progress:(message:string)=>void,stderr:(message:string)=>void) {
  const {taskNo,seed,resolution} = job.result;
  if (record.mode==='dry-run') {
    record.exitCode=(await preflight(ep,job,signal)) ?? undefined;
    progress(job.result.summary);
    if (!signal.aborted) requireInput(job.result.ready,job.result.summary);
    return;
  }
  const dir = path.join(DATA_ROOT,'projects',record.projectId,'happywan-jobs',record.runId);
  saveHappywanJob(record,job.result);
  const code = await invoke(ep,job,'run',['--seed',String(seed),'--output-dir',dir,'--overwrite'],line=>{
    const id = line.match(/\btask_id\s*=\s*([\w.-]+)/)?.[1];
    const status = line.match(/\bstatus\s*=\s*([\w-]+)/)?.[1];
    if (id) {
      record.remoteTaskId=id;
      saveHappywanJob(record,job.result);
      saveRun(record);
      progress('task_id = '+id);
    }
    if (line.includes('[SUBMIT]')) progress('[SUBMIT] 提交视频任务');
    if (status) progress('status='+status);
    if (line.includes('已下载')) progress('已下载');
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
      commitGeneratedVersion(t,bytes,{source:'happywan',seed,resolution,meta:{...meta,output_file:name}});
    });
  }
  if (signal.aborted) stderr('已停止本地轮询，若远端任务已创建（task_id）请以远端状态为准');
  else requireInput(code===0,'HappyWan 视频生成失败');
}
