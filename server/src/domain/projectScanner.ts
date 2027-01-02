import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_MEDIA_EXTS, MAX_QA_RETRIES, PIPELINE_STAGES, type AgentRunRecord, type EpisodeDetail,
  type EpisodePostEditInfo, type MediaAssetCategory, type MediaAssetItem, type PostEditCueSheet,
  type ProjectAssetsPayload, type ProjectDetail, type ScreenOrientation, type SeasonBlueprint, type SeasonSummary } from '@manju/shared';
import { WORKSPACE_ROOT } from '../config.js';
import { found } from '../errors.js';
import { checkSegment, projectRoot, registerProjects, resolveSafeProjectPath, sensitive } from '../security/pathGuard.js';
import { readState } from './runtimeStore.js';
import { listPickups } from './pickupStore.js';
import { buildSteps, circuitBlocked, episodeScriptConfig, expand, type Episode } from './pipelineState.js';
import { mediaUrl, versionSummary } from './mediaVersions.js';
import { list, readFile } from './files.js';

export const ledgerPath = '状态库/06_实时状态账本.json';
export const sharedDirs = ['01_角色定妆与三视图','02_核心道具与全息UI母图','03_常驻场景母图','04_角色音色母带','05_音效与配乐库'];
export const seasonDirs = ['场景母图','客串角色','限定道具'];
export const pad = (n:number) => String(n).padStart(2,'0');

function resolveEpisodeTitle(progress:string, episodeId:string, episodeNumber:number, files:Episode['files']) {
  const number = '第\\s*0?'+episodeNumber+'\\s*集';
  const row = new RegExp('^[ \\t]*\\|\\s*\\*{0,2}'+number+'\\*{0,2}\\s*\\|[^\\r\\n]*?《([^》\\r\\n]+)》','m');
  const heading = new RegExp(number+'[：:\\s]*《([^》]+)》');
  return progress.match(row)?.[1] ?? files[1].content.match(heading)?.[1] ?? files[0].content.match(heading)?.[1] ?? episodeId;
}

export function tableRows(markdown:string) {
  return markdown.split(/\r?\n/).map(line=>line.trim()).filter(line=>line.startsWith('|'))
    .map(line=>line.slice(1).replace(/\|$/,'').split('|').map(cell=>cell.replaceAll('**','').trim()));
}

function parseSeasonNumber(label:string) {
  const value = label.match(/第\s*([一二三四]|\d+)\s*季/)?.[1];
  if (value) return Number(value) || '一二三四'.indexOf(value)+1;
}

function seasonBlueprints(root:string, seasons:SeasonSummary[]):SeasonBlueprint[] {
  const rows = tableRows(readFile(root,'规则库/02_世界观与四季蓝图.md').content);
  const result:SeasonBlueprint[] = [];
  for (const row of rows) {
    const [label,positioning,coreConflict,subPlot,cliffhanger] = row;
    const seasonNumber = parseSeasonNumber(label);
    if (row.length !== 5 || !seasonNumber || !Number.isSafeInteger(seasonNumber)) continue;
    const suggestedTitle = positioning.replace(/[^\p{Script=Han}a-zA-Z0-9]+/gu,'_').replace(/^_|_$/g,'');
    result.push({seasonNumber,suggestedTitle,positioning,coreConflict,subPlot,cliffhanger,
      alreadyCreated:seasons.some(s=>s.seasonNumber===seasonNumber)});
  }
  return result;
}

function parseOrientationHint(text:string):ScreenOrientation | undefined {
  if (!text) return undefined;
  if (/竖屏|9\s*[:：]\s*16|1080\s*[×xX*]\s*1920|portrait/i.test(text)) return 'portrait';
  if (/横屏|16\s*[:：]\s*9|1920\s*[×xX*]\s*1080|landscape/i.test(text)) return 'landscape';
  return undefined;
}

function detectProjectOrientation(root:string, ledger:Record<string,unknown>):{
  orientation:ScreenOrientation;
  aspectRatio:'16:9' | '9:16';
} {
  const explicit = [ledger.画幅方向, ledger.画面比例, ledger.画幅, ledger.视频画幅, ledger.成片画幅]
    .filter((v):v is string => typeof v === 'string')
    .join(' ');
  const fromExplicit = parseOrientationHint(explicit);
  if (fromExplicit) return {orientation:fromExplicit, aspectRatio:fromExplicit==='portrait' ? '9:16' : '16:9'};

  const fromStyle = parseOrientationHint(String(ledger.视觉路线 ?? ''));
  if (fromStyle) return {orientation:fromStyle, aspectRatio:fromStyle==='portrait' ? '9:16' : '16:9'};

  const specDocs = [
    '规则库/09_分镜与3D视觉规范.md',
    '规则库/11_视频提示词构建规范.md',
    '规则库/01_合规与审片红线.md',
    'AGENTS.md',
  ];
  let portraitScore = 0, landscapeScore = 0;
  for (const rel of specDocs) {
    const content = readFile(root, rel).content;
    if (!content) continue;
    portraitScore += (content.match(/竖屏|9\s*[:：]\s*16|1080\s*[×xX*]\s*1920/g) ?? []).length;
    landscapeScore += (content.match(/横屏|16\s*[:：]\s*9|1920\s*[×xX*]\s*1080/g) ?? []).length;
  }
  const orientation:ScreenOrientation = portraitScore > landscapeScore ? 'portrait' : 'landscape';
  return {orientation, aspectRatio:orientation==='portrait' ? '9:16' : '16:9'};
}

export function discoverProjects() {
  const entries:[string,string][] = [];
  for (const f of fs.readdirSync(WORKSPACE_ROOT,{withFileTypes:true})) {
    if (!f.isDirectory() || f.name.startsWith('.') || /^studio$/i.test(f.name) || sensitive(f.name)) continue;
    const root = path.join(WORKSPACE_ROOT,f.name);
    if (['AGENTS.md',ledgerPath].some(rel => fs.statSync(resolveSafeProjectPath(root,rel),{throwIfNoEntry:false})?.isFile()))
      entries.push([f.name,root]);
  }
  registerProjects(entries);
  return entries.map(([id])=>id);
}

export function readLedger(root:string) {
  const {content:raw,sha256,exists} = readFile(root,ledgerPath);
  const parsed:Record<string,unknown> = exists ? JSON.parse(raw.replace(/^\uFEFF/,'')) : {};
  return {raw,sha256,parsed};
}

function media(id:string, dir:string, category:MediaAssetCategory):MediaAssetItem[] {
  const root = projectRoot(id);
  const dirAbs = resolveSafeProjectPath(root, dir);
  const dirStat = fs.statSync(dirAbs, { throwIfNoEntry: false });
  if (!dirStat?.isDirectory()) return [];
  const entries = fs.readdirSync(dirAbs, { withFileTypes: true }).filter(f => !f.isSymbolicLink() && !sensitive(f.name));
  // Check once per directory which versioned keys exist under .versions/ to avoid redundant manifest lookups
  let versionKeys: Set<string> | null = null;
  const hasVersionsDir = entries.some(e => e.isDirectory() && e.name.toLowerCase() === '.versions');
  if (hasVersionsDir) {
    const vAbs = path.join(dirAbs, '.versions');
    try {
      versionKeys = new Set(fs.readdirSync(vAbs, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name));
    } catch {
      versionKeys = null;
    }
  }
  const result:MediaAssetItem[] = [];
  for (const entry of entries) {
    const name = entry.name;
    if (name.toLowerCase()==='.versions') continue;
    const ext = path.extname(name).toLowerCase();
    const relPath = dir+'/'+name;
    if (entry.isDirectory() && category === 'evidence') result.push(...media(id,relPath,category));
    if (!entry.isFile() || !ALLOWED_MEDIA_EXTS.some(e=>e===ext) || (category === 'video_clip' && ext !== '.mp4')) continue;
    checkSegment(name);
    const actual = category === 'character_front' && name.includes('三视图') ? 'character_sheet'
      : category === 'prop' && name.startsWith('道具UI_') ? 'ui_board' : category;
    const {size,mtimeMs} = fs.statSync(path.join(dirAbs, name));
    const url = mediaUrl(id,relPath)+'?v='+mtimeMs;
    const versioned = category==='video_clip' || (category!=='voice' && category!=='sfx' && category!=='evidence' && ['.png','.jpg','.jpeg','.webp'].includes(ext));
    let vMeta: { versionCount?: number; activeVersionNo?: number } = {};
    if (versioned) {
      const taskNo = category === 'video_clip' ? /^任务(\d{2})_/.exec(name)?.[1] : undefined;
      const vKey = taskNo ? '任务'+taskNo : name;
      vMeta = versionKeys?.has(vKey) ? versionSummary(id, relPath) : { versionCount: 1, activeVersionNo: 1 };
    }
    result.push({id:relPath,name,relPath,category:actual,ext,size,url,posterUrl:ext==='.mp4' ? url+'&poster=1' : undefined,
      ...vMeta});
  }
  return result;
}

function videos(id:string, dir:string) {
  const clips = media(id,dir,'video_clip');
  const log = readFile(projectRoot(id),dir+'/HappyWan任务记录.json');
  if (log.exists) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(log.content);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      console.warn('任务记录 JSON 语法错误，仅展示磁盘底片',id,log.relPath);
      return clips;
    }
    if (!parsed || typeof parsed !== 'object') return clips;
    const records:Record<string,unknown>[] = Object.values(parsed);
    for (const record of records) {
      if (typeof record?.output_file !== 'string') continue;
      const name = path.win32.basename(record.output_file);
      const clip = clips.find(c => c.name === name);
      if (clip) clip.meta = {...record,output_file:name};
    }
  }
  return clips;
}

function discrepancies(progress:string, number:number, clips:MediaAssetItem[]) {
  const missing = new Set<string>();
  for (const line of progress.split(/\r?\n/)) {
    if (!/出片|已生成|已完成底片/.test(line)) continue;
    const episode = line.match(/第\s*(\d+)\s*集/);
    if (episode && +episode[1] !== number) continue;
    for (const m of line.matchAll(/镜\s*(\d+)/g)) {
      const shot = '镜'+pad(+m[1]);
      if (!clips.some(c=>c.name.includes(shot))) missing.add('PROGRESS.md 提及'+shot+'出片，磁盘缺少底片');
    }
  }
  return [...missing];
}

const HAPPYWAN_CREDITS_PER_SEC: Record<'480p' | '720p' | '1080p', number> = {
  '480p': 20.46,
  '720p': 39.78,
  '1080p': 79.56,
};

function positiveNum(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function calcHappyWanCredits(params: {
  meta?: Record<string, unknown>;
  resolution?: string;
  durationSec?: number;
  fileName?: string;
  source?: string;
}): { credits: number; durationSec: number } {
  const { meta, resolution, durationSec, fileName, source } = params;
  const usage = meta?.usage && typeof meta.usage === 'object' ? (meta.usage as Record<string, unknown>) : undefined;
  const sec =
    positiveNum(usage?.output_seconds) ??
    positiveNum(usage?.total_seconds) ??
    positiveNum(meta?.duration) ??
    positiveNum(meta?.duration_sec) ??
    positiveNum(meta?.durationSec) ??
    positiveNum(durationSec) ??
    0;
  if (source === 'upload' || meta?.source === 'upload') return { credits: 0, durationSec: sec };
  const direct =
    positiveNum(meta?.credit_cost) ??
    positiveNum(meta?.creditCost) ??
    positiveNum(meta?.credits) ??
    positiveNum(meta?.totalCreditCost);
  if (direct !== undefined) return { credits: Math.round(direct * 100) / 100, durationSec: sec };
  const resText =
    (typeof meta?.resolution === 'string' ? meta.resolution : '') ||
    resolution ||
    fileName ||
    '';
  const m = resText.match(/(480|720|1080)p/i);
  const res = m ? (`${m[1]}p` as keyof typeof HAPPYWAN_CREDITS_PER_SEC) : undefined;
  if (!res || sec <= 0) return { credits: 0, durationSec: sec };
  return { credits: Math.round(sec * HAPPYWAN_CREDITS_PER_SEC[res] * 100) / 100, durationSec: sec };
}

function summarizeEpisodeVideoMetrics(
  root: string,
  episodeDir: string,
  videoClips: MediaAssetItem[],
  pickups: ReturnType<typeof listPickups>,
  postEdit: EpisodePostEditInfo
): { totalCredits?: number; totalDurationSec?: number } {
  let creditsSum = 0;
  let mainDurSum = 0;

  // 1. Scan .versions manifests so all generated historical versions are included in totalCredits
  const versionsDirRel = `${episodeDir}/视频底片/.versions`;
  const manifestKeys = new Set<string>();
  for (const entry of list(root, versionsDirRel)) {
    if (!entry.isDirectory()) continue;
    const mf = readFile(root, `${versionsDirRel}/${entry.name}/manifest.json`);
    if (!mf.exists || !mf.content.trim()) continue;
    try {
      const parsed = JSON.parse(mf.content.replace(/^\uFEFF/, '')) as {
        targetKey?: string;
        versions?: Array<{
          source?: string;
          resolution?: string;
          durationSec?: number;
          mainFileName?: string;
          fileName?: string;
          meta?: Record<string, unknown>;
        }>;
      };
      manifestKeys.add(parsed.targetKey || entry.name);
      if (Array.isArray(parsed.versions)) {
        for (const v of parsed.versions) {
          creditsSum += calcHappyWanCredits({
            meta: v.meta,
            resolution: v.resolution,
            durationSec: v.durationSec,
            fileName: v.mainFileName || v.fileName,
            source: v.source,
          }).credits;
        }
      }
    } catch {
      // ignore corrupted version manifest
    }
  }

  // 2. Active video clips (credits for clips without manifests + fallback main-story duration)
  for (const clip of videoClips) {
    const taskMatch = /^任务(\d{2})_/.exec(clip.name);
    const key = taskMatch ? `任务${taskMatch[1]}` : clip.name;
    const info = calcHappyWanCredits({ meta: clip.meta, fileName: clip.name });
    if (!manifestKeys.has(key)) {
      creditsSum += info.credits;
    }
    const isVoiceSeed = /^任务9\d_/.test(clip.name) || /音色定音|首次开声定音/.test(clip.name);
    if (!isVoiceSeed) {
      mainDurSum += info.durationSec;
    }
  }

  // 3. Ready pickup clips
  for (const pk of pickups) {
    if (pk.status !== 'ready') continue;
    creditsSum += calcHappyWanCredits({
      resolution: pk.resolution,
      durationSec: pk.durationSec,
      fileName: pk.videoRelPath,
    }).credits;
  }

  const cueDur = positiveNum(postEdit.cueSheet?.totalDurationSec);
  const resolvedDur = cueDur ?? (mainDurSum > 0 ? mainDurSum : undefined);
  const totalCredits = creditsSum > 0 ? Math.round(creditsSum * 100) / 100 : undefined;
  const totalDurationSec = resolvedDur !== undefined ? Math.round(resolvedDur * 10) / 10 : undefined;
  return { totalCredits, totalDurationSec };
}

function scanPostEdit(projectId:string, root:string, episodeDir:string, episodeId:string, videoClips:MediaAssetItem[], promptContent:string):EpisodePostEditInfo {
  const outputDirRelPath = `${episodeDir}/剪映成片`;
  const finalFilmRelPath = `${outputDirRelPath}/${episodeId}_成片_1080p.mp4`;
  const cueFile = readFile(root, `${outputDirRelPath}/${episodeId}_导剪操作单.json`);
  let cueSheet: PostEditCueSheet | null = null;
  if (cueFile.exists && cueFile.content.trim()) {
    try {
      const parsed = JSON.parse(cueFile.content.replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed === 'object' && typeof parsed.draftName === 'string') {
        cueSheet = parsed as PostEditCueSheet;
      }
    } catch {
      cueSheet = null;
    }
  }
  const outputVideos = media(projectId, outputDirRelPath, 'video_clip');
  const finalFilm = outputVideos.find(v => v.name === `${episodeId}_成片_1080p.mp4`) ?? outputVideos[0] ?? null;
  const mainClips = videoClips.filter(c => !/^任务9\d_/.test(c.name) && !c.name.includes('音色定音'));
  const taskMatches = [...promptContent.matchAll(/^###\s*任务\s*(\d{2})\b([^\r\n]*)/gm)];
  const nonSkipMainTasks = taskMatches.filter(m => {
    const no = Number(m[1]);
    const rest = m[2] ?? '';
    return no < 90 && !/SKIP|音色定音/i.test(rest);
  });
  const mainVideoTotalCount = nonSkipMainTasks.length || mainClips.length;
  const draftReady = Boolean(cueSheet?.draftName);
  return {
    draftReady,
    cueSheet,
    finalFilm,
    finalFilmRelPath: finalFilm?.relPath ?? finalFilmRelPath,
    finalFilmVersionCount: finalFilm?.versionCount ?? 0,
    outputDirRelPath,
    mainVideoReadyCount: mainClips.length,
    mainVideoTotalCount,
  };
}

export function scanProject(projectId:string, active:AgentRunRecord[] = []) {
  const root = projectRoot(projectId);
  const ledger = readLedger(root).parsed;
  const progress = readFile(root,'PROGRESS.md').content;
  const states = readState(projectId);
  const rules = list(root,'规则库').filter(f=>f.isFile() && f.name.endsWith('.md')).map(({name})=>{
    const relPath = '规则库/'+name;
    return {name,relPath,size:fs.statSync(resolveSafeProjectPath(root,relPath)).size,readOnly:true as const};
  });
  const shared = sharedDirs.map((dir,i)=>media(projectId,'共享资产库/'+dir,(['character_front','prop','scene_shared','voice','sfx'] as const)[i]));
  const [characters,propsAndUi,scenes,voices,sfx] = shared;
  const evidences = media(projectId,'确权证物库','evidence');
  const seasonAssets:MediaAssetItem[] = [], clips:MediaAssetItem[] = [];
  const episodes:Episode[] = [];
  const seasons:SeasonSummary[] = [];
  const projectName = String(ledger.项目名称 ?? projectId);
  const currentSeason = Number(ledger.当前季数 ?? 1);
  const currentScenes:MediaAssetItem[] = [];
  for (const dir of list(root,'分季生产')) {
    const m = /^第(\d+)季(?:_(.+))?$/.exec(dir.name);
    if (!dir.isDirectory() || !m) continue;
    const seasonNumber = +m[1], seasonId = dir.name, seasonDir = '分季生产/'+seasonId;
    // 同一份进度日志中，各季的分集表都从第 01 集开始。
    const seasonProgress = progress.split(/(?=^#{1,6}\s)/m).filter(section=>{
      const number = parseSeasonNumber(section.match(/^#{1,6}\s+(.+)/)?.[1] ?? '');
      return number === undefined || number === seasonNumber;
    }).join('');
    const local = seasonDirs.flatMap((d,i)=>media(projectId,seasonDir+'/本季专属资产/'+d,(['scene_season','guest','season_prop'] as const)[i]));
    seasonAssets.push(...local);
    if (seasonNumber === currentSeason) currentScenes.push(...local.filter(a=>a.category==='scene_season'));
    const season:SeasonSummary = {seasonNumber,seasonId,title:m[2] ?? seasonId,episodes:[],seasonAssetCount:local.length};
    seasons.push(season);
    const dirs = list(root,seasonDir+'/分集产出').filter(d=>d.isDirectory() && /^第\d+集$/.test(d.name))
      .sort((a,b)=>a.name.localeCompare(b.name,'zh',{numeric:true}));
    for (const [i,entry] of dirs.entries()) {
      const episodeId = entry.name, episodeNumber = Number(episodeId.slice(1,-1));
      const episodeKey = 'S'+pad(seasonNumber)+'E'+pad(episodeNumber);
      const episodeDir = seasonDir+'/分集产出/'+episodeId;
      const state = states[episodeKey] ?? {};
      const {spec:scriptSpec,rhythmMode} = episodeScriptConfig(state, episodeNumber);
      const files = PIPELINE_STAGES.map(s=>readFile(root,expand(s.outputTemplate!,{episodeDir,seasonDir})));
      const videoClips = videos(projectId,episodeDir+'/视频底片');
      clips.push(...videoClips);
      const pickups = listPickups(projectId,root,episodeDir);
      const postEdit = scanPostEdit(projectId,root,episodeDir,episodeId,videoClips,files[4]?.content ?? '');
      const run = active.find(r=>r.projectId===projectId && r.episodeKey===episodeKey);
      const title = resolveEpisodeTitle(seasonProgress,episodeId,episodeNumber,files);
      const detail:EpisodeDetail = {projectId,projectName,seasonId,seasonNumber,seasonTitle:season.title,episodeId,episodeNumber,
        episodeKey,title,rhythmMode,scriptSpec,steps:[],qaRejectCount:state.qaRejectCount ?? 0,maxQaRetries:MAX_QA_RETRIES,
        circuitBreakerTripped:circuitBlocked(state),videoClips,pickups,postEdit,progressDiscrepancies:discrepancies(progress,episodeNumber,videoClips),
        projectSharedEvidences:evidences,episodeArchiveDone:!!state.step7Archived,activeRunId:run?.runId,
        nextEpisodeId:dirs[i+1]?.name,canCreateNextEpisode:false};
      const ep:Episode = {root,seasonDir,episodeDir,ledger,state,files,assets:[...shared.flat(),...local],detail};
      episodes.push(ep);
      detail.steps = buildSteps(ep,run?.step);
      detail.canCreateNextEpisode = !detail.nextEpisodeId && detail.steps[5].status === 'completed';
      if (!detail.canCreateNextEpisode) detail.nextEpisodeBlockReason = detail.nextEpisodeId ? '下一集已存在' : '请先确认账本与进度回写';
      const stageDone = [
        detail.steps[0].status==='completed',
        detail.steps[1].status==='completed' && detail.steps[2].status==='completed',
        detail.steps[3].status==='completed',
        detail.steps[4].status==='completed',
        detail.steps[5].status==='completed',
      ];
      const videoMetrics = summarizeEpisodeVideoMetrics(root, episodeDir, videoClips, pickups, postEdit);
      season.episodes.push({episodeId,episodeNumber,episodeKey,title,rhythmMode,scriptSpec,totalSteps:stageDone.length,
        completedSteps:stageDone.filter(Boolean).length,
        currentStep:detail.steps.slice(0,6).find(s=>s.status!=='completed')?.step ?? 6,stepStatuses:detail.steps.map(s=>s.status),
        hasVideoClip:!!videoClips.length,
        videoReadyCount:postEdit.mainVideoReadyCount,
        videoTotalCount:postEdit.mainVideoTotalCount,
        postEditReady:postEdit.draftReady,
        storyboardAssetReady:detail.steps[3].assetReadiness==='ready',
        totalCredits:videoMetrics.totalCredits,
        totalDurationSec:videoMetrics.totalDurationSec});
    }
  }
  seasons.sort((a,b)=>a.seasonNumber-b.seasonNumber);
  const allScenes = [...scenes,...seasonAssets.filter(a=>a.category==='scene_season')];
  const hook = ledger.下集开场无缝衔接 as Record<string,string> | undefined;
  const cast = (Array.isArray(ledger.角色状态账本) ? ledger.角色状态账本 : []) as {姓名:string;身份:string;欠款灵石?:number;当前衣着?:string}[];
  const covers = [...currentScenes,...scenes,...characters.filter(a=>a.category==='character_front')]
    .filter(a=>['.png','.jpg','.jpeg','.webp'].includes(a.ext)).map(a=>mediaUrl(projectId,a.relPath));
  const completedEpisodes = Number(ledger.已完成集数 ?? 0);
  const targetEpisodes = Number(ledger.目标集数 ?? 0) || Number(progress.match(/总目标[^\d\n]*(\d+)\s*集/)?.[1] ?? 0);
  const lastSeason = seasons.at(-1);
  let canCreateNextSeason = true;
  let nextSeasonBlockReason: string | undefined;
  if (lastSeason) {
    const doneInLast = lastSeason.episodes.filter(e=>e.stepStatuses[5]==='completed').length;
    const seasonTarget = lastSeason.seasonNumber === currentSeason && targetEpisodes > 0 ? targetEpisodes : 0;
    const finished = lastSeason.episodes.length > 0 && doneInLast === lastSeason.episodes.length &&
      (seasonTarget === 0 || doneInLast >= seasonTarget);
    if (!finished) {
      canCreateNextSeason = false;
      nextSeasonBlockReason = seasonTarget > 0
        ? `第 ${pad(lastSeason.seasonNumber)} 季尚未完结（已完成 ${doneInLast} / ${seasonTarget} 集），需上一季完结后方可开启新一季`
        : `第 ${pad(lastSeason.seasonNumber)} 季尚有未完成回写的剧集（已完成 ${doneInLast} / ${lastSeason.episodes.length} 集），需上一季完结后方可开启新一季`;
    }
  }
  const {orientation, aspectRatio} = detectProjectOrientation(root, ledger);
  const detail:ProjectDetail = {projectId,name:projectName,visualStyle:String(ledger.视觉路线 ?? ''),orientation,aspectRatio,currentSeason,
    coverGallery:[...new Set(covers)].slice(0,4),seasonBlueprints:seasonBlueprints(root,seasons),
    canCreateNextSeason,nextSeasonBlockReason,
    completedEpisodes,targetEpisodes,
    updatedAt:String(ledger.最近更新日期 ?? fs.statSync(root).mtime.toISOString()),ledgerSummary:ledger,rules,seasons,
    heroSceneUrl:(allScenes.find(a=>a.name.startsWith('场景01A')) ?? allScenes[0])?.url,
    heroVideoUrl:clips[0]?.url,heroVideoName:clips[0]?.name,
    nextEpisodeHook:hook && {location:hook.场景地点,time:hook.时间,situation:hook.当前局势},
    featuredCharacters:cast.map(c=>{
      const images = characters.filter(a=>a.name.includes('_'+c.姓名+'_'));
      const variant = c.当前衣着?.match(/状态([A-Z])/)?.[1];
      const photo = (category:MediaAssetCategory) => (images.find(a=>a.category===category && variant && a.name.includes(variant+'_')) ??
        images.find(a=>a.category===category))?.url;
      return {name:c.姓名,role:c.身份,debt:c.欠款灵石,frontUrl:photo('character_front'),sheetUrl:photo('character_sheet')};
    }),stats:{characterCount:characters.filter(a=>a.category==='character_front').length,propAndUiCount:propsAndUi.length,
      sceneCount:allScenes.length,voiceCount:voices.length,videoClipCount:clips.length,evidenceCount:evidences.length,ruleCount:rules.length},
    progressDiscrepancies:episodes.flatMap(ep=>ep.detail.progressDiscrepancies)};
  function assets(seasonId?:string):ProjectAssetsPayload {
    if (seasonId) found(seasons.find(s=>s.seasonId===seasonId));
    return {characters,propsAndUi,scenes,voices,sfx,evidences,seasonAssets:seasonId ?
      seasonAssets.filter(a=>a.relPath.startsWith('分季生产/'+seasonId+'/')) : seasonAssets};
  }
  return {detail,episodes,assets};
}

export function scanProjectRules(projectId:string) {
  const root = projectRoot(projectId);
  const dirAbs = resolveSafeProjectPath(root, '规则库');
  if (!fs.statSync(dirAbs, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(dirAbs, { withFileTypes: true })
    .filter(f => !f.isSymbolicLink() && !sensitive(f.name) && f.isFile() && f.name.endsWith('.md'))
    .map(({name}) => {
      checkSegment(name);
      return { name, relPath: '规则库/' + name, size: fs.statSync(path.join(dirAbs, name)).size, readOnly: true as const };
    });
}

export function scanProjectAssets(projectId:string, seasonId?:string):ProjectAssetsPayload {
  const root = projectRoot(projectId);
  const shared = sharedDirs.map((dir,i)=>media(projectId,'共享资产库/'+dir,(['character_front','prop','scene_shared','voice','sfx'] as const)[i]));
  const [characters,propsAndUi,scenes,voices,sfx] = shared;
  const evidences = media(projectId,'确权证物库','evidence');
  const seasonDirsFound = list(root,'分季生产').filter(d=>d.isDirectory() && /^第(\d+)季(?:_(.+))?$/.test(d.name));
  if (seasonId) found(seasonDirsFound.find(d=>d.name===seasonId));
  const targetSeasons = seasonId ? seasonDirsFound.filter(d=>d.name===seasonId) : seasonDirsFound;
  const seasonAssets:MediaAssetItem[] = [];
  for (const dir of targetSeasons) {
    const seasonDir = '分季生产/'+dir.name;
    seasonAssets.push(...seasonDirs.flatMap((d,i)=>media(projectId,seasonDir+'/本季专属资产/'+d,(['scene_season','guest','season_prop'] as const)[i])));
  }
  return {characters,propsAndUi,scenes,voices,sfx,evidences,seasonAssets};
}

export function getEpisode(id:string, seasonId:string, episodeId:string, active:AgentRunRecord[] = []):Episode {
  const root = projectRoot(id);
  const m = found(/^第(\d+)季(?:_(.+))?$/.exec(seasonId) ?? undefined);
  if (!/^第\d+集$/.test(episodeId)) found(undefined);
  const seasonNumber = +m[1];
  const seasonTitle = m[2] ?? seasonId;
  const seasonDir = '分季生产/'+seasonId;
  const epDirs = list(root, seasonDir+'/分集产出')
    .filter(d=>d.isDirectory() && /^第\d+集$/.test(d.name))
    .sort((a,b)=>a.name.localeCompare(b.name,'zh',{numeric:true}));
  const idx = epDirs.findIndex(d=>d.name===episodeId);
  if (idx < 0) found(undefined);
  const ledger = readLedger(root).parsed;
  const progress = readFile(root,'PROGRESS.md').content;
  const states = readState(id);
  const shared = sharedDirs.map((dir,i)=>media(id,'共享资产库/'+dir,(['character_front','prop','scene_shared','voice','sfx'] as const)[i]));
  const local = seasonDirs.flatMap((d,i)=>media(id,seasonDir+'/本季专属资产/'+d,(['scene_season','guest','season_prop'] as const)[i]));
  const evidences = media(id,'确权证物库','evidence');
  const projectName = String(ledger.项目名称 ?? id);
  const seasonProgress = progress.split(/(?=^#{1,6}\s)/m).filter(section=>{
    const number = parseSeasonNumber(section.match(/^#{1,6}\s+(.+)/)?.[1] ?? '');
    return number === undefined || number === seasonNumber;
  }).join('');
  const episodeNumber = Number(episodeId.slice(1,-1));
  const episodeKey = 'S'+pad(seasonNumber)+'E'+pad(episodeNumber);
  const episodeDir = seasonDir+'/分集产出/'+episodeId;
  const state = states[episodeKey] ?? {};
  const {spec:scriptSpec,rhythmMode} = episodeScriptConfig(state, episodeNumber);
  const files = PIPELINE_STAGES.map(s=>readFile(root,expand(s.outputTemplate!,{episodeDir,seasonDir})));
  const videoClips = videos(id,episodeDir+'/视频底片');
  const pickups = listPickups(id,root,episodeDir);
  const postEdit = scanPostEdit(id,root,episodeDir,episodeId,videoClips,files[4]?.content ?? '');
  const run = active.find(r=>r.projectId===id && r.episodeKey===episodeKey);
  const title = resolveEpisodeTitle(seasonProgress,episodeId,episodeNumber,files);
  const detail:EpisodeDetail = {projectId:id,projectName,seasonId,seasonNumber,seasonTitle,episodeId,episodeNumber,
    episodeKey,title,rhythmMode,scriptSpec,steps:[],qaRejectCount:state.qaRejectCount ?? 0,maxQaRetries:MAX_QA_RETRIES,
    circuitBreakerTripped:circuitBlocked(state),videoClips,pickups,postEdit,progressDiscrepancies:discrepancies(progress,episodeNumber,videoClips),
    projectSharedEvidences:evidences,episodeArchiveDone:!!state.step7Archived,activeRunId:run?.runId,
    nextEpisodeId:epDirs[idx+1]?.name,canCreateNextEpisode:false};
  const ep:Episode = {root,seasonDir,episodeDir,ledger,state,files,assets:[...shared.flat(),...local],detail};
  detail.steps = buildSteps(ep,run?.step);
  detail.canCreateNextEpisode = !detail.nextEpisodeId && detail.steps[5].status === 'completed';
  if (!detail.canCreateNextEpisode) detail.nextEpisodeBlockReason = detail.nextEpisodeId ? '下一集已存在' : '请先确认账本与进度回写';
  return ep;
}
