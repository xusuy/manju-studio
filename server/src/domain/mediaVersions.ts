import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type { MediaVersionItem, MediaVersionManifest } from '@manju/shared';
import { ApiError, found, requireInput } from '../errors.js';
import { checkSegment, projectRoot, resolveSafeProjectPath } from '../security/pathGuard.js';
import { list, readFile, sha256 } from './files.js';
import { syncVoiceMasterFromVideo } from './voiceExtractor.js';

const images = /^(?:共享资产库\/(?:01_角色定妆与三视图|02_核心道具与全息UI母图|03_常驻场景母图)|分季生产\/第\d+季(?:_[^/]+)?\/本季专属资产\/(?:场景母图|客串角色|限定道具))$/;
const videos = /^分季生产\/第\d+季(?:_[^/]+)?\/分集产出\/第\d+集\/(?:视频底片|剪映成片)$/;
const logName = 'HappyWan任务记录.json';
type Metadata = Record<string,unknown>;
type Records = Record<string,Metadata>;
type VersionInfo = Pick<MediaVersionItem,'source'|'resolution'|'seed'|'durationSec'|'note'|'meta'>;

export function mediaTarget(id:string, rel:string) {
  requireInput(typeof rel==='string');
  const root = projectRoot(id);
  const dir = path.posix.dirname(rel), name = path.posix.basename(rel);
  const image = images.test(dir) && /\.(png|jpe?g|webp)$/i.test(name);
  if ((!image && !(videos.test(dir) && /\.mp4$/i.test(name))) || rel!==dir+'/'+name || rel.includes('\\'))
    throw new ApiError(403,'PATH_FORBIDDEN','仅支持指定资产目录中的图片或视频底片');
  resolveSafeProjectPath(root,rel,{forWrite:true});
  const taskNo = !image ? /^任务(\d{2})_/.exec(name)?.[1] : undefined;
  const key = taskNo ? '任务'+taskNo : name;
  const folder = dir+'/.versions/'+key;
  const manifest = resolveSafeProjectPath(root,folder+'/manifest.json',{forWrite:true});
  return {id,root,dir,name,rel,image,taskNo,key,folder,manifest};
}
type Target = ReturnType<typeof mediaTarget>;

export function assertTargetContainerExists(t:Target) {
  const season = /^分季生产\/(第\d+季(?:_[^/]+)?)/.exec(t.dir)?.[1];
  if (season && !fs.lstatSync(resolveSafeProjectPath(t.root,'分季生产/'+season),{throwIfNoEntry:false})?.isDirectory()) {
    throw new ApiError(404,'NOT_FOUND','目标季目录不存在，请先创建新季');
  }
  const ep = /^(分季生产\/第\d+季(?:_[^/]+)?\/分集产出\/第\d+集)/.exec(t.dir)?.[1];
  if (ep && !fs.lstatSync(resolveSafeProjectPath(t.root,ep),{throwIfNoEntry:false})?.isDirectory()) {
    throw new ApiError(404,'NOT_FOUND','目标剧集目录不存在，请先创建剧集');
  }
}

export function mediaUrl(id:string,rel:string) {
  return '/api/media/'+[id,...rel.split('/')].map(encodeURIComponent).join('/');
}

export function checkFormat(bytes:Buffer,name:string) {
  const ext = path.extname(name).toLowerCase();
  const valid = ext==='.png' ? bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a' :
    ext==='.jpg' || ext==='.jpeg' ? bytes.subarray(0,3).toString('hex')==='ffd8ff' :
    ext==='.webp' ? bytes.toString('latin1',0,4)==='RIFF' && bytes.toString('latin1',8,12)==='WEBP' :
    ext==='.mp4' && bytes.length>=12 && bytes.toString('latin1',4,8)==='ftyp';
  requireInput(valid,'媒体文件头与扩展名不一致');
}

function stored(t:Target):MediaVersionManifest|undefined {
  if (!fs.existsSync(t.manifest)) return;
  const m:MediaVersionManifest = JSON.parse(fs.readFileSync(t.manifest,'utf8'));
  requireInput(m?.targetKey===t.key && Array.isArray(m.versions) && m.versions.length &&
    ((t.taskNo && m.activeVersionId===null) || m.versions.some(v=>v.versionId===m.activeVersionId)),'版本清单损坏');
  for (const v of m.versions) {
    checkSegment(v.mainFileName);
    requireInput(/^v\d{3,}_\d{8}_\d{6}_[a-f0-9]{4}\.(png|jpe?g|webp|mp4)$/i.test(v.fileName) &&
      v.relPath===t.folder+'/'+v.fileName && mediaTarget(t.id,t.dir+'/'+v.mainFileName).key===t.key,'版本路径不合法');
    v.isActive = v.versionId===m.activeVersionId;
  }
  return m;
}

const versionSummaryCache = new Map<string, { mtimeMs: number; size: number; versionCount: number; activeVersionNo: number }>();

export function versionSummary(id:string,rel:string) {
  const t = mediaTarget(id,rel);
  const st = fs.statSync(t.manifest, { throwIfNoEntry: false });
  if (!st?.isFile()) {
    versionSummaryCache.delete(t.manifest);
    return {versionCount:1,activeVersionNo:1};
  }
  const cached = versionSummaryCache.get(t.manifest);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return {versionCount:cached.versionCount,activeVersionNo:cached.activeVersionNo};
  }
  const m = stored(t);
  const summary = {versionCount:m?.versions.length ?? 1,activeVersionNo:m?.versions.find(v=>v.isActive)?.versionNo ?? 1};
  if (versionSummaryCache.size >= 600) {
    const first = versionSummaryCache.keys().next().value;
    if (first !== undefined) versionSummaryCache.delete(first);
  }
  versionSummaryCache.set(t.manifest, { mtimeMs: st.mtimeMs, size: st.size, ...summary });
  return summary;
}

function taskFiles(t:Target) {
  if (!t.taskNo) return fs.existsSync(resolveSafeProjectPath(t.root,t.rel)) ? [t.name] : [];
  return list(t.root,t.dir).filter(f=>f.isFile() && f.name.startsWith(t.key+'_') && /\.mp4$/i.test(f.name))
    .map(f=>f.name).sort();
}

function taskRecords(t:Target) {
  const log = readFile(t.root,t.dir+'/'+logName);
  let all:Records;
  try {
    all = log.exists ? JSON.parse(log.content.replace(/^\uFEFF/,'')) : {};
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError(400,'BAD_REQUEST','HappyWan 任务记录 JSON 损坏，无法接管');
    throw error;
  }
  requireInput(all && typeof all==='object' && !Array.isArray(all),'任务记录格式错误');
  const matching:Records = Object.create(null);
  for (const [key,value] of Object.entries(all)) {
    if (key===t.taskNo || key===t.key || key.startsWith(t.key+'_') ||
        (typeof value?.output_file==='string' && path.win32.basename(value.output_file).startsWith(t.key+'_'))) {
      requireInput(value && typeof value==='object' && !Array.isArray(value),'任务条目格式错误');
      matching[key]=value;
      delete all[key];
    }
  }
  return {all,matching};
}

function item(t:Target,mainFileName:string,versionNo:number,bytes:Buffer,info:VersionInfo,implicit=false):MediaVersionItem {
  const createdAt = new Date().toISOString();
  const stamp = createdAt.slice(0,19).replace(/[-:]/g,'').replace('T','_');
  const versionId = 'v'+String(versionNo).padStart(3,'0')+'_'+stamp+'_'+randomBytes(2).toString('hex');
  const fileName = implicit ? mainFileName : versionId+path.extname(mainFileName).toLowerCase();
  const relPath = (implicit ? t.dir : t.folder)+'/'+fileName;
  const url = mediaUrl(t.id,relPath)+(implicit ? '?v='+fs.statSync(resolveSafeProjectPath(t.root,relPath)).mtimeMs : '');
  const durationSec = Number(info.durationSec ?? info.meta?.duration_sec ?? info.meta?.duration);
  return {...info,durationSec:Number.isFinite(durationSec) && durationSec>0 ? durationSec : undefined,
    versionId:implicit ? 'v'+versionNo : versionId,versionNo,fileName,mainFileName,relPath,url,
    posterUrl:t.image ? undefined : url+(implicit ? '&' : '?')+'poster=1',createdAt,size:bytes.length,sha256:sha256(bytes),isActive:false};
}

function originals(t:Target,names:string[],records:Records,implicit:boolean):MediaVersionManifest {
  const versions = names.map((name,i)=>{
    const file = resolveSafeProjectPath(t.root,t.dir+'/'+name);
    const meta = Object.values(records).find(r=>typeof r.output_file==='string' && path.win32.basename(r.output_file)===name);
    const bytes = fs.readFileSync(file);
    const v = item(t,name,i+1,bytes,{source:'original',meta,
      resolution:typeof meta?.resolution==='string' ? meta.resolution : name.match(/(?:480|720|1080)p/i)?.[0],
      seed:typeof meta?.seed==='number' ? meta.seed : undefined},implicit);
    v.createdAt = fs.statSync(file).mtime.toISOString();
    return v;
  });
  const active = versions.find(v=>v.meta) ?? versions[0];
  if (active) active.isActive=true;
  return {mediaKind:t.image?'image':'video',targetKey:t.key,targetRelPath:t.dir+'/'+(active?.mainFileName ?? t.name),
    activeVersionId:active?.versionId ?? null,versions};
}

export function readVersions(t:Target) {
  return stored(t) ?? originals(t,taskFiles(t),t.taskNo ? taskRecords(t).matching : {},true);
}

// Callers hold the project lock. Stage every replacement before publishing the main file.
function publish(t:Target,m:MediaVersionManifest,v:MediaVersionItem,bytes:Buffer,names:string[],
  log:ReturnType<typeof taskRecords>|undefined,append=false,snapshots:MediaVersionItem[]=[],activate=true) {
  const main = t.dir+'/'+v.mainFileName;
  const writes:[string,Buffer|string][] = [];
  if (activate) {
    m.activeVersionId=v.versionId;
    m.targetRelPath=main;
    for (const entry of m.versions) entry.isActive=entry===v;
    writes.push([main,bytes]);
  } else {
    // 其他集可能已有较新的共享母带，本集首次归档也允许只保留候选底片。
    requireInput(m.activeVersionId || t.taskNo,'候选版本需要已有的生效版本');
  }
  writes.push([t.folder+'/manifest.json',JSON.stringify(m,null,2)]);
  if (log && activate) {
    const res = (v.resolution ?? v.mainFileName.match(/(?:480|720|1080)p/i)?.[0] ?? '720p').toLowerCase();
    const key = `任务${t.taskNo}_${res}`;
    const meta = v.source==='upload' ? {source:'upload',note:v.note,resolution:res} : v.meta;
    log.all[key]={...meta,output_file:v.mainFileName};
    writes.push([t.dir+'/'+logName,JSON.stringify(log.all,null,2)]);
  }
  const created:string[]=[];
  const staged:{file:string;tmp:string;before?:Buffer}[]=[];
  const removed:{file:string;backup:string}[]=[];
  let done=0;
  try {
    const firstTakeover = !fs.existsSync(t.manifest);
    if (firstTakeover) {
      fs.mkdirSync(path.dirname(t.manifest),{recursive:true});
      if (log && Object.keys(log.matching).length) {
        const snapshot = resolveSafeProjectPath(t.root,t.folder+'/original_'+randomUUID()+'.json');
        fs.writeFileSync(snapshot,JSON.stringify(log.matching,null,2),{flag:'wx'});
        created.push(snapshot);
      }
    }
    const toCopy = firstTakeover ? m.versions.filter(entry=>entry.source==='original') : snapshots;
    for (const old of toCopy) {
      const snapshot = resolveSafeProjectPath(t.root,old.relPath);
      fs.copyFileSync(resolveSafeProjectPath(t.root,t.dir+'/'+old.mainFileName),snapshot,fs.constants.COPYFILE_EXCL);
      created.push(snapshot);
      requireInput(sha256(fs.readFileSync(snapshot))===old.sha256,'原文件在接管时发生变化');
    }
    if (append) {
      const version = resolveSafeProjectPath(t.root,v.relPath);
      fs.writeFileSync(version,bytes,{flag:'wx'});
      created.push(version);
    }
    for (const [rel,data] of writes) {
      const file = resolveSafeProjectPath(t.root,rel,{forWrite:true});
      const tmp = resolveSafeProjectPath(t.root,rel+'.tmp',{forWrite:true});
      const before = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
      fs.writeFileSync(tmp,data,{flag:'wx'});
      staged.push({file,tmp,before});
    }
    for (const {file,tmp} of staged) {
      fs.renameSync(tmp,file);
      done++;
    }
    for (const name of activate ? names : []) {
      if (name===v.mainFileName) continue;
      const file = resolveSafeProjectPath(t.root,t.dir+'/'+name,{forWrite:true});
      const hash = sha256(fs.readFileSync(file));
      const backup = m.versions.find(entry=>entry.mainFileName===name && entry.sha256===hash);
      requireInput(backup,'底片尚未备份，拒绝清理');
      const saved = resolveSafeProjectPath(t.root,backup.relPath);
      requireInput(sha256(fs.readFileSync(saved))===backup.sha256,'备份校验失败');
      fs.unlinkSync(file);
      removed.push({file,backup:saved});
    }
  } catch (error) {
    for (const {file,backup} of removed) fs.copyFileSync(backup,file);
    for (const {file,tmp,before} of staged.slice(0,done).reverse()) {
      if (before===undefined) fs.unlinkSync(file);
      else {
        fs.writeFileSync(tmp,before,{flag:'wx'});
        fs.renameSync(tmp,file);
      }
    }
    for (const file of created) fs.unlinkSync(file);
    throw error;
  } finally {
    for (const {tmp} of staged.slice(done)) fs.rmSync(tmp,{force:true});
  }
  return m;
}

function collectUntrackedSnapshots(t:Target,m:MediaVersionManifest,names:string[],records:Records) {
  const snapshots:MediaVersionItem[] = [];
  let nextNo = Math.max(0,...m.versions.map(v=>v.versionNo));
  for (const name of names) {
    const file = resolveSafeProjectPath(t.root,t.dir+'/'+name);
    const diskBytes = fs.readFileSync(file);
    const hash = sha256(diskBytes);
    if (m.versions.some(entry=>entry.mainFileName===name && entry.sha256===hash)) continue;
    const meta = Object.values(records).find(r=>typeof r.output_file==='string' && path.win32.basename(r.output_file)===name);
    const snap = item(t,name,++nextNo,diskBytes,{source:'original',meta,
      resolution:typeof meta?.resolution==='string' ? meta.resolution : name.match(/(?:480|720|1080)p/i)?.[0],
      seed:typeof meta?.seed==='number' ? meta.seed : undefined},false);
    snap.createdAt = fs.statSync(file).mtime.toISOString();
    m.versions.push(snap);
    snapshots.push(snap);
  }
  return snapshots;
}

export function archivedHappywanVersion(t:Target,remoteTaskId:string) {
  const m = readVersions(t);
  if (m.versions.some(v=>v.meta?.task_id===remoteTaskId) ||
      Object.values(taskRecords(t).matching).some(row=>row.task_id===remoteTaskId)) return m;
}

export function commitGeneratedVersion(t:Target,bytes:Buffer,{activate=true,...info}:VersionInfo & {activate?:boolean}) {
  assertTargetContainerExists(t);
  checkFormat(bytes,t.name);
  const log = t.taskNo ? taskRecords(t) : undefined;
  const names = taskFiles(t);
  const hasManifest = fs.existsSync(t.manifest);
  const m = stored(t) ?? originals(t,names,log?.matching ?? {},false);
  const snapshots = hasManifest ? collectUntrackedSnapshots(t,m,names,log?.matching ?? {}) : [];
  const next = Math.max(0,...m.versions.map(v=>v.versionNo))+1;
  const v = item(t,t.name,next,bytes,info);
  m.versions.push(v);
  const manifest = publish(t,m,v,bytes,names,log,true,snapshots,activate);
  if (activate && !t.image) {
    const label = String(info.meta?.shot_label ?? '')+' '+v.mainFileName;
    const voice = syncVoiceMasterFromVideo(t.root,label,resolveSafeProjectPath(t.root,manifest.targetRelPath));
    if (info.source==='happywan' && /音色定音|首次开声定音/.test(label)) {
      requireInput(voice.extracted && voice.relPath && fs.existsSync(resolveSafeProjectPath(t.root,voice.relPath)),
        '音色定音抽音失败：'+(voice.error ?? '未生成目标 WAV'));
    }
  }
  return manifest;
}

export function activateVersion(t:Target,id:string) {
  assertTargetContainerExists(t);
  const m = readVersions(t);
  const v = found(m.versions.find(entry=>entry.versionId===id));
  if (v.isActive) return m;
  const bytes = fs.readFileSync(resolveSafeProjectPath(t.root,v.relPath));
  requireInput(sha256(bytes)===v.sha256,'版本内容已变化');
  checkFormat(bytes,v.mainFileName);
  const log = t.taskNo ? taskRecords(t) : undefined;
  const names = taskFiles(t);
  if (!fs.existsSync(t.manifest)) {
    const saved = originals(t,names,log?.matching ?? {},false);
    const manifest = publish(t,saved,saved.versions[v.versionNo-1],bytes,names,log);
    if (!t.image) {
      syncVoiceMasterFromVideo(t.root, v.mainFileName, resolveSafeProjectPath(t.root, manifest.targetRelPath));
    }
    return manifest;
  }
  const snapshots = collectUntrackedSnapshots(t,m,names,log?.matching ?? {});
  const manifest = publish(t,m,v,bytes,names,log,false,snapshots);
  if (!t.image) {
    syncVoiceMasterFromVideo(t.root, v.mainFileName, resolveSafeProjectPath(t.root, manifest.targetRelPath));
  }
  return manifest;
}

export function deleteVersion(t:Target,id:string) {
  const m = readVersions(t);
  const v = found(m.versions.find(entry=>entry.versionId===id));
  requireInput(!v.isActive && m.versions.length>1 && fs.existsSync(t.manifest),'不能删除生效版本或唯一版本');
  const file = resolveSafeProjectPath(t.root,v.relPath,{forWrite:true});
  const tmp = resolveSafeProjectPath(t.root,t.folder+'/manifest.json.tmp',{forWrite:true});
  m.versions=m.versions.filter(entry=>entry!==v);
  fs.writeFileSync(tmp,JSON.stringify(m,null,2),{flag:'wx'});
  const previous = fs.readFileSync(t.manifest);
  try {
    fs.renameSync(tmp,t.manifest);
    fs.unlinkSync(file);
  } catch (error) {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    else {
      fs.writeFileSync(tmp,previous,{flag:'wx'});
      fs.renameSync(tmp,t.manifest);
    }
    throw error;
  }
  return m;
}
