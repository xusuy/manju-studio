import fs from 'node:fs';
import path from 'node:path';
import { billed } from './feishu.js';
import { happywanCommand } from '../agents/happywanCommand.js';
import { collectProjectAssets } from '../agents/happywanRunner.js';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import {promisify} from 'node:util';
import {execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type {
  HappyWanEstimateResult,
  HappyWanValidationReport,
  PickupAssetBinding,
  StoryboardValidationReport,
  VideoPickupItem,
} from '@manju/shared';
import { ApiError, found, requireInput } from '../errors.js';
import { checkSegment, resolveSafeProjectPath } from '../security/pathGuard.js';
import { withProjectLock } from './projectWriteLock.js';
import { getProfiles } from './runtimeStore.js';
import { runOneShotCli } from '../agents/cliAdapter.js';
import { normalizeShot } from '../validators/happywanValidator.js';
import { validateEpisode, type Episode } from './pipelineState.js';
import type { Runner } from '../agents/runner.js';

const PICKUP_CREDITS_PER_SEC: Record<'480p' | '720p' | '1080p', number> = {
  '480p': 20.46,
  '720p': 39.78,
  '1080p': 79.56,
};

const activePickupProcs = new Map<string, { stop: () => void }>();

function encodeMediaUrl(projectId: string, relPath: string, mtimeMs?: number): string {
  const encoded = relPath.split('/').map(encodeURIComponent).join('/');
  return `/api/media/${encodeURIComponent(projectId)}/${encoded}${mtimeMs ? `?v=${mtimeMs}` : ''}`;
}

function pickupsRootRel(episodeDir: string) {
  return `${episodeDir}/视频底片/补镜`;
}

function pickupsIndexRel(episodeDir: string) {
  return `${pickupsRootRel(episodeDir)}/pickups.json`;
}

function hydratePickup(projectId: string, root: string, item: VideoPickupItem): VideoPickupItem {
  const next: VideoPickupItem = { ...item };
  if (next.prevFrameRelPath) {
    const abs = resolveSafeProjectPath(root, next.prevFrameRelPath);
    const st = fs.statSync(abs, { throwIfNoEntry: false });
    next.prevFrameUrl = st?.isFile() ? encodeMediaUrl(projectId, next.prevFrameRelPath, st.mtimeMs) : undefined;
  }
  if (next.afterFrameRelPath) {
    const abs = resolveSafeProjectPath(root, next.afterFrameRelPath);
    const st = fs.statSync(abs, { throwIfNoEntry: false });
    next.afterFrameUrl = st?.isFile() ? encodeMediaUrl(projectId, next.afterFrameRelPath, st.mtimeMs) : undefined;
  }
  if (next.videoRelPath) {
    const abs = resolveSafeProjectPath(root, next.videoRelPath);
    const st = fs.statSync(abs, { throwIfNoEntry: false });
    if (st?.isFile()) {
      const base = encodeMediaUrl(projectId, next.videoRelPath, st.mtimeMs);
      next.videoUrl = base;
      next.videoPosterUrl = `${base}${base.includes('?') ? '&' : '?'}poster=1`;
    } else {
      next.videoUrl = undefined;
      next.videoPosterUrl = undefined;
    }
  }
  // If a pickup was running before server restart, keep its remoteTaskId visible as failed/interrupted-recoverable
  if (next.status === 'running' && !activePickupProcs.has(next.pickupId)) {
    next.status = next.videoUrl ? 'ready' : 'failed';
    if (!next.videoUrl && !next.errorMessage) {
      next.errorMessage = next.remoteTaskId
        ? '服务重启导致轮询中断，可点击「续查云端拉片」无损恢复'
        : '生成中断，请重新提交';
    }
  }
  return next;
}

export function readPickupsRaw(root: string, episodeDir: string): VideoPickupItem[] {
  const indexAbs = resolveSafeProjectPath(root, pickupsIndexRel(episodeDir));
  if (!fs.lstatSync(indexAbs, { throwIfNoEntry: false })?.isFile()) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(indexAbs, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(raw) ? (raw as VideoPickupItem[]) : [];
  } catch {
    return [];
  }
}

export function writePickupsRaw(root: string, episodeDir: string, items: VideoPickupItem[]): void {
  const dirAbs = resolveSafeProjectPath(root, pickupsRootRel(episodeDir), { forWrite: true });
  fs.mkdirSync(dirAbs, { recursive: true });
  const indexAbs = resolveSafeProjectPath(root, pickupsIndexRel(episodeDir), { forWrite: true });
  const tmp = `${indexAbs}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(items, null, 2), 'utf8');
  fs.renameSync(tmp, indexAbs);
}

export function listPickups(projectId: string, root: string, episodeDir: string): VideoPickupItem[] {
  return readPickupsRaw(root, episodeDir)
    .map((item) => hydratePickup(projectId, root, item))
    .sort((a, b) => a.taskNo.localeCompare(b.taskNo) || a.startSec - b.startSec || b.createdAt.localeCompare(a.createdAt));
}

async function extractFrameToPng(videoAbs:string,sec:number,out:string){
  fs.mkdirSync(path.dirname(out),{recursive:true});
  const safeSec=Math.max(0,Number.isFinite(sec)?sec:0);
  try{
    await promisify(execFile)('ffmpeg',['-nostdin','-loglevel','error','-y','-ss',safeSec.toFixed(3),
      '-i',videoAbs,'-frames:v','1','-q:v','2',out],{windowsHide:true,timeout:15000});
    return fs.existsSync(out);
  }catch{return false;}
}

async function probeDurationSec(videoAbs:string){
  try{
    const {stdout}=await promisify(execFile)('ffprobe',['-v','error','-show_entries','format=duration',
      '-of','default=noprint_wrappers=1:nokey=1',videoAbs],{windowsHide:true,timeout:10000,encoding:'utf8'});
    const val=Number.parseFloat(stdout.trim());
    return Number.isFinite(val)&&val>0?Math.round(val*1000)/1000:undefined;
  }catch{return undefined;}
}

function parseAssetsFromPrompt(promptMarkdown: string): PickupAssetBinding[] {
  const setup = promptMarkdown.split('```')[0].replace(/[`*]/g, '');
  const list: PickupAssetBinding[] = [];
  for (const m of setup.matchAll(/^\s*[-*]\s*(@(?:图片|音频)\d+)\s*[：:]\s*([^\r\n（(]+?\.\w+)/gmi)) {
    const [, slot, fileName] = m;
    list.push({
      slot,
      fileName: fileName.trim(),
      kind: slot.startsWith('@音频') ? 'audio' : 'image',
    });
  }
  return list;
}

function normalizeShotList(shotNo?: string, shotNos?: string[]): string[] {
  const raw = Array.isArray(shotNos) && shotNos.length > 0
    ? shotNos
    : shotNo
    ? shotNo.split(/[+、,，\s]+/)
    : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of raw) {
    const trimmed = String(s || '').trim();
    if (!trimmed) continue;
    const norm = normalizeShot(trimmed);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function fmtCompactSec(v: number): string {
  const rounded = Math.round(v * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function extractSpokenDialogues(audioCue?: string): string[] {
  if (!audioCue) return [];
  const cleaned = audioCue
    .replace(/【(?:音效|BGM|配乐|背景音|画外音效)】[^。\n\r]*/g, ' ')
    .replace(/音效_[\u4e00-\u9fa5A-Za-z0-9_]+[^。\n\r]*/g, ' ');
  const quotes: string[] = [];
  for (const m of cleaned.matchAll(/[「“]([^」”]+)[」”]/g)) {
    const q = m[1].trim();
    if (q) quotes.push(q);
  }
  return quotes;
}

function buildSlimPromptMarkdown(params: {
  ep: Episode;
  pickupId: string;
  taskNo: string;
  shotNo?: string;
  shotNos?: string[];
  startSec: number;
  endSec: number;
  durationSec: number;
  resolution: '480p' | '720p' | '1080p';
  instruction: string;
  usePrevFrame: boolean;
  prevFrameFileName?: string;
  selectedAssetFileNames?: string[];
}): { promptMarkdown: string; assets: PickupAssetBinding[]; parentAssetCount: { images: number; audios: number } } {
  const { ep, taskNo, shotNo, shotNos, startSec, endSec, durationSec, resolution, instruction, usePrevFrame, prevFrameFileName, selectedAssetFileNames } = params;
  const wan = validateEpisode(ep, 'happywan') as HappyWanValidationReport;
  const board = validateEpisode(ep, 'storyboard') as StoryboardValidationReport;
  const parentTask = found(wan.tasks.find((t) => !t.isSkip && t.taskNo === taskNo), `未找到任务 ${taskNo}`);
  const parentImages = parentTask.assets.filter((a) => a.kind === 'image');
  const parentAudios = parentTask.assets.filter((a) => a.kind === 'audio');
  const parentAssetCount = { images: parentImages.length, audios: parentAudios.length };

  const normShots = normalizeShotList(shotNo, shotNos);
  const shotObjs = normShots
    .map((sn) => board.shots.find((s) => normalizeShot(s.shotNo) === sn))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));
  const shotRangeLabel = normShots.length > 0 ? normShots.join('+') : undefined;
  const isMultiShot = normShots.length > 1 || shotObjs.length > 1;

  // Slim images & audios across ALL selected contiguous shots, OR honor explicit user selection
  let selectedImages = parentImages;
  let selectedAudios = parentAudios;
  if (Array.isArray(selectedAssetFileNames)) {
    const allowed = new Set(selectedAssetFileNames.map((n) => String(n).trim()).filter(Boolean));
    selectedImages = parentImages.filter((a) => allowed.has(a.fileName));
    selectedAudios = parentAudios.filter((a) => allowed.has(a.fileName));
  } else if (shotObjs.length > 0) {
    const refCodes = new Set(
      shotObjs.flatMap((s) => s.assetRefs.filter((r) => !r.startsWith('道具UI_')))
    );
    const filteredImg = parentImages.filter((a) =>
      [...refCodes].some((code) => a.fileName.startsWith(`${code}_`))
    );
    if (filteredImg.length > 0) selectedImages = filteredImg;

    const combinedAudioCue = shotObjs.map((s) => `${s.audioCue} ${s.actionPrompt}`).join('\n');
    const isExplicitSilent = /无对白|全场沉默|闭口沉默|仅音效|纯动作/.test(combinedAudioCue);
    const spokenQuotes = shotObjs.flatMap((s) => extractSpokenDialogues(s.audioCue));
    const filteredAud = parentAudios.filter((a) => {
      const charName = a.fileName.replace(/^音色_|\.\w+$/g, '');
      return combinedAudioCue.includes(a.fileName) || (charName && combinedAudioCue.includes(charName));
    });
    const hasDialogue = !isExplicitSilent && spokenQuotes.length > 0;
    selectedAudios = hasDialogue ? (filteredAud.length > 0 ? filteredAud : parentAudios) : [];
  }

  // Build final renumbered asset list
  const assets: PickupAssetBinding[] = [];
  let imgIdx = 1;
  if (usePrevFrame && prevFrameFileName) {
    assets.push({
      slot: `@图片${imgIdx++}`,
      fileName: prevFrameFileName,
      kind: 'image',
    });
  }
  for (const img of selectedImages) {
    assets.push({
      slot: `@图片${imgIdx++}`,
      fileName: img.fileName,
      kind: 'image',
    });
  }
  let audIdx = 1;
  for (const aud of selectedAudios) {
    assets.push({
      slot: `@音频${audIdx++}`,
      fileName: aud.fileName,
      kind: 'audio',
    });
  }

  const cleanRefs = (raw: string) =>
    raw
      .replace(/@(?:图片|音频)\d+\s*/g, '')
      .replace(/[（(]\s*[、，,]*\s*[)）]/g, '')
      .trim();

  // Extract ALL overlapping sub-segments from parent task's 【分镜设计】
  const parentDesign = parentTask.promptText.split('【分镜设计】')[1]?.trim() ?? '';
  const designLines = parentDesign.split(/\r?\n/).filter((l) => l.trim());
  const matchedEntries: Array<{ s: number; e: number; body: string }> = [];
  for (const line of designLines) {
    const m = line.match(/^([\d.]+)\s*[–—\-~～]\s*([\d.]+)\s*秒/);
    if (m) {
      const s = Number(m[1]);
      const e = Number(m[2]);
      const overlap = Math.min(endSec, e) - Math.max(startSec, s);
      if (overlap > 0.3) {
        matchedEntries.push({
          s,
          e,
          body: cleanRefs(line.replace(/^[\d.]+\s*[–—\-~～]\s*[\d.]+\s*秒[，,、：:\s]*/, '')),
        });
      }
    }
  }

  const uploadLines = assets.length > 0
    ? assets.map((a) => {
        if (a.fileName === prevFrameFileName) {
          return `  - \`${a.slot}\`：\`${a.fileName}\`（原片入点 ${startSec.toFixed(1)}s 前接帧，用于锁定环境光影、机位色调与衔接状态）`;
        }
        if (a.kind === 'audio') {
          const spk = a.fileName.replace(/^音色_|\.\w+$/g, '');
          return `  - \`${a.slot}\`：\`${a.fileName}\`（${spk} 音色参考）`;
        }
        return `  - \`${a.slot}\`：\`${a.fileName}\``;
      })
    : ['  - （无额外参考素材）'];

  const bindLines = assets.length > 0
    ? assets.map((a) => {
        if (a.fileName === prevFrameFileName) {
          return `${a.slot} 仅提供环境光影、色温与室内材质氛围参考；本段构图、景别与人物站位严格以【分镜设计】为准，严禁复制前接帧的人物静态位置、旧构图或画面穿帮。`;
        }
        if (a.kind === 'audio') {
          const spk = a.fileName.replace(/^音色_|\.\w+$/g, '');
          return `${a.slot} 用于${spk}的音色参考，按分镜中的新台词生成对白。`;
        }
        const label = a.fileName.replace(/\.\w+$/, '').replace(/_/g, ' ');
        return `${a.slot} 提供${label}的3D外观与材质参考。`;
      })
    : ['本段不挂载额外参考素材，完全按文字分镜生成。'];

  const audioDirective = assets
    .filter((a) => a.kind === 'audio')
    .map((a) => `沿用 ${a.slot} 的声线音色`)
    .join('、');

  const fixLine = instruction.trim()
    ? `【本次局部补镜重点修正】：${instruction.trim()}。`
    : '';

  // Build 【分镜设计】 body (re-based to 0..durationSec when spanning multiple shots!)
  let storyboardDesignBlock: string;
  if (matchedEntries.length >= 2) {
    const rebased = matchedEntries.map((entry, idx) => {
      const relS = Math.max(0, Math.round((entry.s - startSec) * 10) / 10);
      const rawE = Math.round((entry.e - startSec) * 10) / 10;
      const relE =
        idx === matchedEntries.length - 1
          ? Math.max(relS + 0.5, durationSec)
          : Math.min(durationSec, Math.max(relS + 0.5, rawE));
      return `${fmtCompactSec(relS)}–${fmtCompactSec(relE)}秒，${entry.body}`;
    });
    storyboardDesignBlock = [fixLine, ...rebased].filter(Boolean).join('\n');
  } else if (isMultiShot && shotObjs.length >= 2) {
    let acc = 0;
    const synthLines = shotObjs.map((s, idx) => {
      const segS = acc;
      acc += s.durationSec || Math.max(2, Math.round(durationSec / shotObjs.length));
      const segE = idx === shotObjs.length - 1 ? Math.max(segS + 0.5, durationSec) : Math.min(durationSec, acc);
      const quotes = extractSpokenDialogues(s.audioCue);
      const body = cleanRefs(s.actionPrompt || '承接上一镜自然推进动作与表情。');
      const hasQ = /[「“][^」”]+[」”]/.test(body);
      const qSuffix =
        !hasQ && quotes.length > 0
          ? ` ${audioDirective ? audioDirective + '，' : ''}清晰说出：「${quotes.join(' ')}」口型与新生成的对白精准同步。`
          : '';
      return `${fmtCompactSec(segS)}–${fmtCompactSec(segE)}秒，${s.framing ? `${s.framing}，` : ''}${body}${qSuffix}`;
    });
    storyboardDesignBlock = [fixLine, ...synthLines].filter(Boolean).join('\n');
  } else {
    const primaryShot = shotObjs[0];
    const cleanedSegment =
      matchedEntries[0]?.body ||
      cleanRefs(primaryShot?.actionPrompt || '承接上一帧画面自然推进本镜核心动作与微表情。');
    const dialogueQuotes = primaryShot ? extractSpokenDialogues(primaryShot.audioCue) : [];
    const hasQuoteInBody = /[「“][^」”]+[」”]/.test(cleanedSegment);
    const dialogueSuffix =
      !hasQuoteInBody && dialogueQuotes.length > 0
        ? ` ${audioDirective ? audioDirective + '，' : ''}以零混响清晰干声说出：「${dialogueQuotes.join(' ')}」口型与新生成的对白精准同步。`
        : '';
    storyboardDesignBlock = `${primaryShot?.framing ? `${primaryShot.framing}：` : ''}${fixLine}${cleanedSegment}${dialogueSuffix}`;
  }

  const shortFixSummary = instruction.trim().split(/\r?\n/)[0]?.trim().slice(0, 90) || '';
  const shotLabel = shotRangeLabel ? `补镜·任务${taskNo}·${shotRangeLabel}` : `补镜·任务${taskNo}`;
  const promptMarkdown = [
    `### 任务 01｜对应镜号：[${shotLabel}]（局部补镜 · 覆轨区间 ${startSec.toFixed(1)}s—${endSec.toFixed(1)}s）`,
    '',
    `- **生成设置**：画幅 \`16:9\` ｜ 自定义时长 \`${durationSec}\` 秒 ｜ 分辨率 \`${resolution.toUpperCase()}\` ｜ 音轨 \`开启\``,
    '- **上传清单（严格按序上传）**：',
    ...uploadLines,
    `- **剪映后期联动备注**：${isMultiShot ? `连续 ${normShots.length} 镜局部补拍` : '局部补镜片段'}，自动挂载至剪映专业版「01B_补镜覆轨」${startSec.toFixed(1)}s—${endSec.toFixed(1)}s 处覆盖原片瑕疵，原主视频一刀不切。`,
    '',
    '```text',
    '【概要】',
    `${shotRangeLabel ? `${shotRangeLabel} ` : ''}${isMultiShot ? '连续多镜局部补拍修正' : '局部补拍修正镜头'}：${shortFixSummary || shotObjs[0]?.framing || '修正原片局部画面与动作瑕疵并保持前后衔接自然'}。`,
    '',
    '【参考素材绑定】',
    ...bindLines,
    '',
    '【整体设定】',
    `3D国漫次世代CG风格，虚幻引擎5电影级布光与写实材质，严格保持与原片一致的光影色调与构图比例。人物服饰与随身饰物严格归属，严禁跨人串挂道具；同框角色交互取物时必须由该角色本人连着肩膀的手臂自然前伸完成，严禁人物静止站立又从画面边缘凭空伸入多余第三只手或画外手臂；同框群演与路人五官脸型、年龄、性别、体型、发型发髻与神态细节各不相同，严禁复制粘贴同一张模板脸或与主角撞脸；表演精致克制、严禁夸张崩坏鬼脸，非真人摄影，非2D赛璐璐手绘。无对白字幕、界面文字与水印，无配乐，${selectedAudios.length > 0 ? '保留自然物理音效与零混响清晰人声' : '仅保留自然物理与环境音效、无多余对白人声'}。`,
    '',
    '【分镜设计】',
    storyboardDesignBlock,
    '```',
    '',
  ].join('\n');

  return { promptMarkdown, assets, parentAssetCount };
}

function keyConfigured(root: string): boolean {
  const configured = /^(?!(?:sk-)?(?:your[_-]|placeholder|example|x+$)|请|替换|填入|<)[^\s"'#]+$/i;
  if (configured.test(process.env.METASO_API_KEY?.trim() ?? '')) return true;
  const file = path.join(root, '.env');
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .some(
      (line) =>
        /^\s*(?:export\s+)?METASO_API_KEY\s*=/.test(line) &&
        configured.test(line.slice(line.indexOf('=') + 1).split('#')[0].trim().replace(/^["']|["']$/g, ''))
    );
}

export async function createPickupDraft(
  ep: Episode,
  input: {
    taskNo: string;
    shotNo?: string;
    shotNos?: string[];
    startSec: number;
    endSec: number;
    durationSec?: number;
    resolution?: '480p' | '720p' | '1080p';
    instruction?: string;
    usePrevFrame?: boolean;
    selectedAssetFileNames?: string[];
  }
): Promise<VideoPickupItem> {
  const { taskNo, shotNo, shotNos } = input;
  const selectedAssetFileNames = Array.isArray(input.selectedAssetFileNames)
    ? input.selectedAssetFileNames.filter((x): x is string => typeof x === 'string')
    : undefined;
  requireInput(typeof taskNo === 'string' && /^\d{2}$/.test(taskNo), '任务号格式须为两位数字');
  const startSec = Math.max(0, Math.round(Number(input.startSec) * 10) / 10);
  const endSec = Math.round(Number(input.endSec) * 10) / 10;
  requireInput(Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec + 0.3, '出点必须大于入点至少 0.3 秒');
  const spanSec = endSec - startSec;
  const durationSec = input.durationSec !== undefined
    ? Math.max(2, Math.min(30, Math.round(Number(input.durationSec))))
    : Math.max(2, Math.min(30, Math.ceil(spanSec)));
  const resolution = input.resolution ?? '720p';
  requireInput(['480p', '720p', '1080p'].includes(resolution), '分辨率仅支持 480p / 720p / 1080p');
  const instruction = String(input.instruction ?? '').trim();
  const usePrevFrame = input.usePrevFrame === true;
  const normShots = normalizeShotList(shotNo, shotNos);

  const parentClip = ep.detail.videoClips.find((c) => c.name.startsWith(`任务${taskNo}_`));
  requireInput(Boolean(parentClip), `任务 ${taskNo} 尚未生成主视频，无法局部补镜`);
  const parentAbs = resolveSafeProjectPath(ep.root, parentClip!.relPath);

  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const pickupId = `pk_${stamp}_${randomBytes(2).toString('hex')}`;
  const pickupDirRel = `${pickupsRootRel(ep.episodeDir)}/${pickupId}`;
  const pickupDirAbs = resolveSafeProjectPath(ep.root, pickupDirRel, { forWrite: true });
  fs.mkdirSync(pickupDirAbs, { recursive: true });

  const prevFileName = `${pickupId}_prev.png`;
  const afterFileName = `${pickupId}_after.png`;
  const prevRel = `${pickupDirRel}/${prevFileName}`;
  const afterRel = `${pickupDirRel}/${afterFileName}`;
  const prevOk = await extractFrameToPng(parentAbs, Math.max(0, startSec - 0.08), resolveSafeProjectPath(ep.root, prevRel, { forWrite: true }));
  const afterOk = await extractFrameToPng(parentAbs, endSec + 0.08, resolveSafeProjectPath(ep.root, afterRel, { forWrite: true }));

  const { promptMarkdown, assets, parentAssetCount } = buildSlimPromptMarkdown({
    ep,
    pickupId,
    taskNo,
    shotNo,
    shotNos: normShots,
    startSec,
    endSec,
    durationSec,
    resolution,
    instruction,
    usePrevFrame: usePrevFrame && prevOk,
    prevFrameFileName: prevOk ? prevFileName : undefined,
    selectedAssetFileNames,
  });

  const promptRel = `${pickupDirRel}/pickup_prompt.md`;
  fs.writeFileSync(resolveSafeProjectPath(ep.root, promptRel, { forWrite: true }), promptMarkdown, 'utf8');

  const now = new Date().toISOString();
  const item: VideoPickupItem = {
    pickupId,
    taskNo,
    shotNo: normShots.length > 0 ? normShots.join('+') : undefined,
    shotNos: normShots.length > 0 ? normShots : undefined,
    startSec,
    endSec,
    durationSec,
    resolution,
    instruction,
    usePrevFrame: usePrevFrame && prevOk,
    prevFrameRelPath: prevOk ? prevRel : undefined,
    afterFrameRelPath: afterOk ? afterRel : undefined,
    promptMarkdown,
    assets,
    parentAssetCount,
    adopted: false,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };

  await withProjectLock(ep.detail.projectId, () => {
    const items = readPickupsRaw(ep.root, ep.episodeDir);
    items.push(item);
    writePickupsRaw(ep.root, ep.episodeDir, items);
  });

  return hydratePickup(ep.detail.projectId, ep.root, item);
}

export async function updatePickupItem(
  ep: Episode,
  pickupId: string,
  patch: {
    shotNo?: string;
    shotNos?: string[];
    startSec?: number;
    endSec?: number;
    durationSec?: number;
    resolution?: '480p' | '720p' | '1080p';
    instruction?: string;
    usePrevFrame?: boolean;
    promptMarkdown?: string;
    adopted?: boolean;
    rebuildPrompt?: boolean;
    selectedAssetFileNames?: string[];
  }
): Promise<VideoPickupItem> {
  checkSegment(pickupId);
  return withProjectLock(ep.detail.projectId, async () => {
    const items = readPickupsRaw(ep.root, ep.episodeDir);
    const idx = items.findIndex((x) => x.pickupId === pickupId);
    const cur = found(items[idx], '补镜记录不存在');
    const pickupDirRel = `${pickupsRootRel(ep.episodeDir)}/${pickupId}`;
    const promptRel = `${pickupDirRel}/pickup_prompt.md`;

    requireInput(!activePickupProcs.has(pickupId),'生成时不能修改补镜草稿');
    const next: VideoPickupItem = { ...cur };
    if (patch.shotNos !== undefined || patch.shotNo !== undefined) {
      const normShots = normalizeShotList(patch.shotNo, patch.shotNos);
      next.shotNos = normShots.length > 0 ? normShots : undefined;
      next.shotNo = normShots.length > 0 ? normShots.join('+') : undefined;
    }
    if (patch.startSec !== undefined) next.startSec = Math.max(0, Math.round(Number(patch.startSec) * 10) / 10);
    if (patch.endSec !== undefined) next.endSec = Math.round(Number(patch.endSec) * 10) / 10;
    requireInput(next.endSec > next.startSec + 0.3, '出点必须大于入点至少 0.3 秒');
    if (patch.durationSec !== undefined) {
      next.durationSec = Math.max(2, Math.min(30, Math.round(Number(patch.durationSec))));
    }
    if (patch.resolution !== undefined) {
      requireInput(['480p', '720p', '1080p'].includes(patch.resolution), '分辨率无效');
      next.resolution = patch.resolution;
    }
    if (patch.instruction !== undefined) next.instruction = String(patch.instruction).trim();
    if (patch.usePrevFrame !== undefined) next.usePrevFrame = Boolean(patch.usePrevFrame);
    if (patch.adopted !== undefined) next.adopted = Boolean(patch.adopted);

    // Re-extract frames if start/end changed
    if (patch.startSec !== undefined || patch.endSec !== undefined) {
      const parentClip = ep.detail.videoClips.find((c) => c.name.startsWith(`任务${next.taskNo}_`));
      if (parentClip) {
        const parentAbs = resolveSafeProjectPath(ep.root, parentClip.relPath);
        const prevRel = `${pickupDirRel}/${pickupId}_prev.png`;
        const afterRel = `${pickupDirRel}/${pickupId}_after.png`;
        if (await extractFrameToPng(parentAbs, Math.max(0, next.startSec - 0.08), resolveSafeProjectPath(ep.root, prevRel, { forWrite: true }))) {
          next.prevFrameRelPath = prevRel;
        }
        if (await extractFrameToPng(parentAbs, next.endSec + 0.08, resolveSafeProjectPath(ep.root, afterRel, { forWrite: true }))) {
          next.afterFrameRelPath = afterRel;
        }
      }
    }

    const explicitAssets = Array.isArray(patch.selectedAssetFileNames)
      ? patch.selectedAssetFileNames.filter((x): x is string => typeof x === 'string')
      : undefined;

    if (patch.rebuildPrompt || explicitAssets !== undefined) {
      const rebuilt = buildSlimPromptMarkdown({
        ep,
        pickupId,
        taskNo: next.taskNo,
        shotNo: next.shotNo,
        shotNos: next.shotNos,
        startSec: next.startSec,
        endSec: next.endSec,
        durationSec: next.durationSec,
        resolution: next.resolution,
        instruction: next.instruction,
        usePrevFrame: next.usePrevFrame && Boolean(next.prevFrameRelPath),
        prevFrameFileName: next.prevFrameRelPath ? path.basename(next.prevFrameRelPath) : undefined,
        selectedAssetFileNames: explicitAssets,
      });
      next.promptMarkdown = rebuilt.promptMarkdown;
      next.assets = rebuilt.assets;
      next.parentAssetCount = rebuilt.parentAssetCount;
    } else if (patch.promptMarkdown !== undefined) {
      next.promptMarkdown = patch.promptMarkdown;
      next.assets = parseAssetsFromPrompt(patch.promptMarkdown);
    } else if (patch.durationSec !== undefined || patch.resolution !== undefined) {
      // Keep header duration/resolution synced in pickup_prompt.md
      next.promptMarkdown = next.promptMarkdown
        .replace(/自定义时长\s*`\d+`\s*秒/, `自定义时长 \`${next.durationSec}\` 秒`)
        .replace(/分辨率\s*`(?:480P|720P|1080P)`/i, `分辨率 \`${next.resolution.toUpperCase()}\``);
    }

    fs.writeFileSync(resolveSafeProjectPath(ep.root, promptRel, { forWrite: true }), next.promptMarkdown, 'utf8');
    next.updatedAt = new Date().toISOString();
    items[idx] = next;
    writePickupsRaw(ep.root, ep.episodeDir, items);
    return hydratePickup(ep.detail.projectId, ep.root, next);
  });
}

export async function aiPolishPickupPrompt(
  ep: Episode,
  pickupId: string,
  instructionOverride?: string
): Promise<VideoPickupItem> {
  checkSegment(pickupId);
  const items = readPickupsRaw(ep.root, ep.episodeDir);
  const cur = found(items.find((x) => x.pickupId === pickupId), '补镜记录不存在');
  const instruction = (instructionOverride ?? cur.instruction).trim();
  requireInput(Boolean(instruction), '请先输入本次局部补镜需要修正的内容');

  const enabled = getProfiles().filter((p) => p.enabled);
  const primary =
    enabled.find((p) => p.role === 'primary' && p.runnerType === 'dsh') ??
    enabled.find((p) => p.runnerType === 'dsh') ??
    enabled.find((p) => p.role === 'primary') ??
    enabled.find((p) => p.runnerType === 'agy');
  if (!primary) throw new ApiError(400, 'UNSUPPORTED_RUNNER', '未检测到可用的 DSH WorkBuddy / 主控 AI 引擎');

  const pickupDirRel = `${pickupsRootRel(ep.episodeDir)}/${pickupId}`;
  const promptRel = `${pickupDirRel}/pickup_prompt.md`;
  const promptAbs = resolveSafeProjectPath(ep.root, promptRel);
  const absStr = promptAbs.replace(/\\/g, '/');

  const aiPrompt = [
    '你是 HappyWan 局部补镜（Pickup Shot）视频提示词专家。',
    `请直接调用文件读取工具（如 read_file / Read）读取当前补镜提示词草案（绝对路径：${absStr}），结合导演的局部修正需求，精修其中的四段式正文（【概要】【参考素材绑定】【整体设定】【分镜设计】），然后调用文件写入工具（如 write_file / Write）原位覆写该文件。`,
    `导演本次修正需求：${instruction}`,
    `硬约束：① 严禁增删或改乱「生成设置」和「上传清单」里的 @图片N / @音频N 文件名与顺序；② 正文必须逐一引用全部 @图片N 和 @音频N，严禁泄漏 16:9 / 720P / 总时长等规格参数；③ 穿戴饰物/工牌/道具归属必须写清排他约束（如「仅某角色佩戴、其余角色无该饰物」），彻底根除串挂道具；④ 防分身手/第三只手铁律：若存在 @图片1 前接帧，仅允许将其绑定为「光影色温参考」，严禁绑定为「构图锚点」；同框角色伸手拿取/递交物品时，必须明确写清该角色本人连着肩膀的手臂自然伸出并收回身前（严禁把同一角色双手写死扶在台面又描写「伸手抽走至画面边缘」，严禁画面边缘凭空伸入第三只手）；⑤ 保留原有台词逐字不改、零混响清晰干声；⑥ 严禁运行终端命令或读写项目外路径。`,
  ].join('\n');

  const runRes = await runOneShotCli(ep.root, primary, aiPrompt, 180_000);
  if (runRes.exitCode !== 0) {
    throw new ApiError(500, 'INTERNAL_ERROR', `AI 精修补镜提示词失败：${runRes.stderr.slice(-200) || `退出码 ${runRes.exitCode}`}`);
  }
  const updatedText = fs.readFileSync(promptAbs, 'utf8');
  return updatePickupItem(ep, pickupId, { instruction, promptMarkdown: updatedText });
}

export async function estimatePickup(
  ep: Episode,
  pickupId: string,
  resolution?: '480p' | '720p' | '1080p',
  seed = randomInt(0, 2147483647)
): Promise<HappyWanEstimateResult> {
  checkSegment(pickupId);
  const items = readPickupsRaw(ep.root, ep.episodeDir);
  const cur = found(items.find((x) => x.pickupId === pickupId), '补镜记录不存在');
  const res = resolution ?? cur.resolution;
  const script = resolveSafeProjectPath(ep.root, '工具/HappyWan视频生成客户端.py');
  const scriptExists = fs.lstatSync(script, { throwIfNoEntry: false })?.isFile() === true;
  const promptAbs = resolveSafeProjectPath(ep.root, `${pickupsRootRel(ep.episodeDir)}/${pickupId}/pickup_prompt.md`);
  const result: HappyWanEstimateResult = {
    taskNo: cur.taskNo,
    shotLabel: cur.shotNo ? `补镜·${cur.shotNo}` : `补镜·任务${cur.taskNo}`,
    resolution: res,
    durationSec: cur.durationSec,
    seed,
    missingAssets: [],
    ready: false,
    scriptExists,
    apiKeyConfigured: keyConfigured(ep.root),
    summary: '未找到 HappyWan 客户端',
  };
  if (!scriptExists) return result;

  const output = await new Promise<{ code: number | null; text: string }>((resolve) => {
    const child = spawn('python', [script, 'estimate', promptAbs, '--tasks', 'all', '--resolution', res], {
      cwd: ep.root, timeout:60000,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    child.stdout.on('data', (d) => { text += String(d); });
    child.stderr.on('data', (d) => { text += String(d); });
    child.once('close', (code) => resolve({ code, text }));
    child.once('error', () => resolve({ code: 1, text: '无法启动 Python 客户端' }));
  });

  const points = output.text.match(/预估积分\s*[：:]\s*([\d.]+)/)?.[1];
  const mib = output.text.match(/请求体体积\s*[：:]\s*([\d.]+)\s*MiB/i)?.[1];
  const miss = [...output.text.matchAll(/(?:图片|音频|视频)缺失\s*[：:]\s*([^\r\n]+)/g)].map((m) => m[1].trim());
  if (points) result.estimatedCredits = Number(points);
  if (mib) result.payloadSizeMb = Number(mib);
  if (miss.length) result.missingAssets = miss;
  result.ready = output.code === 0 && result.apiKeyConfigured && result.missingAssets.length === 0;
  result.summary = result.ready
    ? result.estimatedCredits !== undefined
      ? `局部补镜 ${cur.durationSec} 秒 · 预估 ${result.estimatedCredits} 积分`
      : `局部补镜 ${cur.durationSec} 秒 · 预检通过`
    : result.missingAssets.length > 0
    ? `缺少参考素材：${result.missingAssets.join('、')}`
    : !result.apiKeyConfigured
    ? '未配置 METASO_API_KEY'
    : '补镜预检失败，请核对提示词与素材';
  return result;
}

// Bind the on-disk prompt, frame bytes, referenced assets and client implementation.
export async function pickupProof(ep:Episode,item:VideoPickupItem){
  const dir=pickupsRootRel(ep.episodeDir)+'/'+item.pickupId;
  const file=(rel:string)=>resolveSafeProjectPath(ep.root,rel);
  const prompt=await fs.promises.readFile(file(dir+'/pickup_prompt.md'),'utf8');
  requireInput(prompt===item.promptMarkdown,'补镜提示词已变化，请重新汇总');
  const tasks=[...prompt.matchAll(/^### 任务 (\d+)｜/gm)];
  const duration=Number(prompt.match(/自定义时长\s*\x60(\d+)\x60\s*秒/)?.[1]);
  const refs=prompt.split('**上传清单')[1]?.split('**剪映后期联动备注')[0]??'';
  const names=[...refs.matchAll(/\x60(@(?:图片|音频|视频)\d+)\x60：\x60([^\x60]+)\x60/g)].map(m=>[m[1],m[2]]);
  requireInput(tasks.length===1&&tasks[0][1]==='01'&&duration===item.durationSec&&
    JSON.stringify(names)===JSON.stringify(item.assets.map(a=>[a.slot,a.fileName])),
    '补镜任务数量、时长或上传清单不一致，请重新汇总');
  const client=await fs.promises.readFile(file('工具/HappyWan视频生成客户端.py'),'utf8');
  const models=[...client.matchAll(/["']model["']\s*:\s*["']([^"']+)["']/g)];
  requireInput(models.length>0&&models.every(m=>m[1]==='happywan'),'本机生成客户端模型待核实，禁止提交');
  const hash=createHash('sha256').update(JSON.stringify([client,prompt,item.taskNo,item.shotNos,item.instruction,
    item.startSec,item.endSec,item.durationSec,item.resolution,item.usePrevFrame,item.assets]));
  const paths=new Set([item.prevFrameRelPath,item.afterFrameRelPath].filter((v):v is string=>!!v));
  let index:Map<string,string>|undefined;
  for(const a of item.assets){
    checkSegment(a.fileName);
    const local=dir+'/'+a.fileName;
    const rel=fs.existsSync(file(local))?local:(index??=collectProjectAssets(ep)).get(a.fileName);
    paths.add(found(rel,'补镜参考素材已缺失，请重新汇总'));
  }
  for(const rel of paths){
    const h=createHash('sha256');
    for await(const chunk of fs.createReadStream(file(rel)))h.update(chunk);
    hash.update(JSON.stringify([rel,h.digest('hex')]));
  }
  return hash.digest('hex');
}

export async function startPickupGeneration(
  ep: Episode,
  pickupId: string,
  options?: { resolution?: '480p' | '720p' | '1080p'; seed?: number; dryRunOnly?: boolean; runner?: Runner;
    authorize?:(item:VideoPickupItem)=>Promise<void>;estimatedCreditsCents?:number;
    source?:'manual'|'autopilot'; batchId?:string; onRunStart?:(runId:string)=>void }
): Promise<VideoPickupItem> {
  checkSegment(pickupId);
  if (activePickupProcs.has(pickupId)) {
    throw new ApiError(409, 'RUN_ALREADY_ACTIVE', '该补镜任务正在生成中');
  }
  const script = resolveSafeProjectPath(ep.root, '工具/HappyWan视频生成客户端.py');
  requireInput(fs.lstatSync(script, { throwIfNoEntry: false })?.isFile() === true, '未找到 HappyWan 生成脚本');
  requireInput(options?.dryRunOnly || keyConfigured(ep.root), '未配置 METASO_API_KEY');

  const pickupDirRel = `${pickupsRootRel(ep.episodeDir)}/${pickupId}`;
  const pickupDirAbs = resolveSafeProjectPath(ep.root, pickupDirRel, { forWrite: true });
  const promptAbs = resolveSafeProjectPath(ep.root, `${pickupDirRel}/pickup_prompt.md`);
  const seed = options?.seed ?? randomInt(0, 2147483647);

  let targetItem!: VideoPickupItem;
  await withProjectLock(ep.detail.projectId, async () => {
    const items = readPickupsRaw(ep.root, ep.episodeDir);
    const idx = items.findIndex((x) => x.pickupId === pickupId);
    const cur = found(items[idx], '补镜记录不存在');
    requireInput(!activePickupProcs.has(pickupId),'补镜已在生成');
    if(options?.source==='autopilot'){
      requireInput(!!options.authorize&&cur.status==='draft'&&!cur.videoRelPath&&!cur.remoteTaskId,'补镜状态变化或授权缺失');
      await options.authorize!(cur);
    }
    const res = options?.resolution ?? cur.resolution;
    cur.resolution = res;
    cur.seed = seed;
    cur.status = 'running';
    cur.errorMessage = undefined;
    cur.remoteTaskId = undefined;cur.billedCents=undefined;cur.remoteTerminalStatus=undefined;
    cur.updatedAt = new Date().toISOString();
    items[idx] = cur;
    writePickupsRaw(ep.root, ep.episodeDir, items);
    targetItem = { ...cur };
  });

  const { args, env } = happywanCommand(script, 'run', [
    promptAbs,
    '--tasks',
    'all',
    '--resolution',
    targetItem.resolution,
    '--seed',
    String(seed),
    '--output-dir',
    pickupDirAbs,
    '--overwrite',
  ]);
  if (options?.dryRunOnly) args.push('--dry-run');

  const child = spawn('python', args, {
    cwd: ep.root,
    windowsHide: true,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let cancelled = false;
  const stopChild = () => {
    cancelled = true;
    child.kill();
  };
  activePickupProcs.set(pickupId, { stop: stopChild });

  const parentTaskNo = String(targetItem.taskNo).padStart(2, '0');
  const rangeText = `${targetItem.startSec.toFixed(1)}s–${targetItem.endSec.toFixed(1)}s`;
  const pickupLabel = `补镜 · 任务${parentTaskNo} (${rangeText})`;
  const rate = PICKUP_CREDITS_PER_SEC[targetItem.resolution] ?? PICKUP_CREDITS_PER_SEC['720p'];
  const estimatedCreditsCents = Math.round(targetItem.durationSec * rate * 100);
  const tracker = !options?.dryRunOnly && options?.runner
    ? options.runner.trackExternalRun({
        projectId: ep.detail.projectId,
        seasonId: ep.detail.seasonId,
        episodeId: ep.detail.episodeId,
        episodeKey: ep.detail.episodeKey,
        step: 5,
        taskKind: 'video_gen',
        engineLabel: 'HappyWan（局部补镜）',
        source: options?.source ?? 'manual',
        batchId: options?.batchId,
        happywanTaskNo: parentTaskNo,
        targetAssetRef: pickupLabel,
        estimatedCreditsCents:options?.estimatedCreditsCents??estimatedCreditsCents,
        slotKey: 'video',
        initialLabel: '正在提交补镜请求…',
        initialDetail: `提交局部补镜（${targetItem.resolution.toUpperCase()} · ${targetItem.durationSec}秒）`,
        stop: stopChild,
      })
    : undefined;
  if (tracker) options?.onRunStart?.(tracker.runId);

  let remoteTaskId: string | undefined;
  let lastErrorLine = '';
  let progressPct = 10;
  const handleLine = (line: string) => {
    if (/Bearer|METASO_API_KEY|Authorization|https?:/i.test(line)) return;
    const tid = line.match(/\btask_id\s*=\s*([A-Za-z0-9_.-]+)/)?.[1];
    if (tid && tid !== remoteTaskId) {
      remoteTaskId = tid;
      progressPct = Math.max(progressPct, 20);
      tracker?.updateProgress(progressPct, '已提交云端补镜任务，等待算力分配…', {
        label: '云端补镜排队中',
        remoteTaskId: tid,
        phase: 'generating',
      });
      void withProjectLock(ep.detail.projectId, () => {
        const items = readPickupsRaw(ep.root, ep.episodeDir);
        const hit = items.find((x) => x.pickupId === pickupId);
        if (hit) {
          hit.remoteTaskId = tid;
          hit.updatedAt = new Date().toISOString();
          writePickupsRaw(ep.root, ep.episodeDir, items);
        }
      });
    } else if (/status\s*=\s*(?:queued|pending)/i.test(line)) {
      progressPct = Math.max(progressPct, 26);
      tracker?.updateProgress(progressPct, '云端排队等待算力中…', {
        label: '云端补镜排队中',
        phase: 'generating',
      });
    } else if (/status\s*=\s*(?:running|processing)/i.test(line)) {
      progressPct = Math.min(86, Math.max(progressPct + 6, 38));
      tracker?.updateProgress(progressPct, '云端正在渲染补镜画面…', {
        label: '云端补镜渲染中',
        phase: 'generating',
      });
    } else if (/downloading|下载|已保存|saved/i.test(line)) {
      progressPct = Math.max(progressPct, 92);
      tracker?.updateProgress(progressPct, '补镜成片已出，正在下载归档…', {
        label: '归档补镜底片',
        phase: 'finalizing',
      });
    }
    if (/error|fail|缺失|异常|终止|未匹配|失败/i.test(line)) lastErrorLine = line.trim().slice(0, 220);
  };

  for (const stream of [child.stdout, child.stderr]) {
    const rl = createInterface({ input: stream });
    rl.on('line', handleLine);
  }

  child.once('error',()=>{lastErrorLine='无法启动补镜客户端';});
  child.once('close', (code) => {
    void withProjectLock(ep.detail.projectId, async () => {
      const items = readPickupsRaw(ep.root, ep.episodeDir);
      const hit = items.find((x) => x.pickupId === pickupId);
      activePickupProcs.delete(pickupId);
      let finalStatus: 'completed' | 'failed' | 'cancelled' = 'failed';
      let finalError: string | undefined;
      if (!hit) {
        tracker?.finish(cancelled ? 'cancelled' : 'failed', cancelled ? '已手动取消补镜任务' : '补镜记录不存在');
        return;
      }
      if(remoteTaskId){
        try{
          const ledger=JSON.parse(fs.readFileSync(path.join(pickupDirAbs,'HappyWan任务记录.json'),'utf8'));
          const row=Object.values(ledger as Record<string,{task_id:string;usage?:unknown;status:string}>).find(x=>x.task_id===remoteTaskId);
          hit.billedCents=billed(row?.usage);
          if(row?.status==='failed'||row?.status==='cancelled')hit.remoteTerminalStatus=row.status;
        }catch{/* 没有可验证的回执时保留预估，不把预估写成实扣 */}
      }
      if (cancelled) {
        hit.status = 'failed';
        hit.errorMessage = '已手动取消补镜任务';
        finalStatus = 'cancelled';
        finalError = hit.errorMessage;
      } else if (options?.dryRunOnly) {
        hit.status = code === 0 ? 'draft' : 'failed';
        if (code !== 0) hit.errorMessage = lastErrorLine || `预检失败（退出码 ${code}）`;
        finalStatus = code === 0 ? 'completed' : 'failed';
        finalError = hit.errorMessage;
      } else if (code === 0) {
        const mp4 = fs.readdirSync(pickupDirAbs).find((f) => f.toLowerCase().endsWith('.mp4'));
        if (mp4) {
          const mp4Rel = `${pickupDirRel}/${mp4}`;
          hit.videoRelPath = mp4Rel;
          hit.actualDurationSec = await probeDurationSec(path.join(pickupDirAbs, mp4));
          hit.status = 'ready';
          hit.adopted = true;
          hit.errorMessage = undefined;
          finalStatus = 'completed';
        } else {
          hit.status = 'failed';
          hit.errorMessage = '生成已结束但未找到输出视频文件';
          finalStatus = 'failed';
          finalError = hit.errorMessage;
        }
      } else {
        hit.status = 'failed';
        hit.errorMessage = lastErrorLine || `补镜生成失败（退出码 ${code}）`;
        finalStatus = 'failed';
        finalError = hit.errorMessage;
      }
      hit.updatedAt = new Date().toISOString();
      writePickupsRaw(ep.root, ep.episodeDir, items);
      tracker?.finish(finalStatus, finalError,{billedCents:hit.billedCents,remoteTerminalStatus:hit.remoteTerminalStatus});
    });
  });

  return hydratePickup(ep.detail.projectId, ep.root, targetItem);
}

export async function recoverPickup(ep: Episode, pickupId: string): Promise<VideoPickupItem> {
  checkSegment(pickupId);
  const items = readPickupsRaw(ep.root, ep.episodeDir);
  const cur = found(items.find((x) => x.pickupId === pickupId), '补镜记录不存在');
  requireInput(Boolean(cur.remoteTaskId), '该补镜尚无云端任务号，请直接重新生成');
  const script = resolveSafeProjectPath(ep.root, '工具/HappyWan视频生成客户端.py');
  const pickupDirRel = `${pickupsRootRel(ep.episodeDir)}/${pickupId}`;
  const pickupDirAbs = resolveSafeProjectPath(ep.root, pickupDirRel, { forWrite: true });

  const pyCode = [
    'import json, sys',
    'from pathlib import Path',
    'sys.path.insert(0, str(Path(sys.argv[1]).parent))',
    'import HappyWan视频生成客户端 as hw',
    'api_key = hw.load_api_key()',
    'q = hw.http_json("GET", f"/api/minimax/v2/query/video_generation/{sys.argv[2]}", api_key=api_key)',
    'obj = q.get("task") or q.get("data", q)',
    'st = str(obj.get("status") or obj.get("state") or "").lower()',
    'out = {"status": st, "usage": obj.get("usage") or {}}',
    'if st in {"succeeded", "success", "completed", "done"}:',
    '    vurl = (obj.get("content") or {}).get("url") or (obj.get("content") or {}).get("video_url") or obj.get("video_url")',
    '    if vurl:',
    '        dest = Path(sys.argv[3])',
    '        hw.download_file(vurl, dest)',
    '        out["downloaded"] = True',
    'print(json.dumps(out, ensure_ascii=False))',
  ].join('\n');

  const outMp4Name = `任务01_补镜_${cur.resolution}.mp4`;
  const outMp4Abs = path.join(pickupDirAbs, outMp4Name);
  let res;
  try{
    res=await promisify(execFile)('python',['-B','-c',pyCode,script,cur.remoteTaskId!,outMp4Abs],{
      cwd:ep.root,windowsHide:true,timeout:60000,encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}
    });
  }catch{
    throw new ApiError(500, 'INTERNAL_ERROR', '查询云端补镜状态失败，请稍后重试');
  }
  const parsed = JSON.parse((res.stdout || '{}').trim().split(/\r?\n/).at(-1) || '{}') as {
    status?: string;
    downloaded?: boolean;usage?:unknown;
  };
  return withProjectLock(ep.detail.projectId, async () => {
    const fresh = readPickupsRaw(ep.root, ep.episodeDir);
    const hit = found(fresh.find((x) => x.pickupId === pickupId), '补镜记录不存在');
    requireInput(hit.remoteTaskId===cur.remoteTaskId,'补镜云端任务已变化');
    if (parsed.downloaded && fs.existsSync(outMp4Abs)) {
      hit.billedCents=billed(parsed.usage)??hit.billedCents;
      hit.videoRelPath = `${pickupDirRel}/${outMp4Name}`;
      hit.actualDurationSec = await probeDurationSec(outMp4Abs);
      hit.status = 'ready';
      hit.adopted = true;
      hit.errorMessage = undefined;
    } else if (parsed.status === 'failed' || parsed.status === 'cancelled') {
      hit.status = 'failed';
      hit.remoteTerminalStatus=parsed.status;
      hit.errorMessage = `云端补镜任务已终止（${parsed.status}）`;
    } else {
      hit.errorMessage = `云端仍在生成中（${parsed.status || 'queued'}），请稍后再点续查`;
    }
    hit.updatedAt = new Date().toISOString();
    writePickupsRaw(ep.root, ep.episodeDir, fresh);
    return hydratePickup(ep.detail.projectId, ep.root, hit);
  });
}

export async function deletePickup(ep: Episode, pickupId: string): Promise<{ deleted: true; pickupId: string }> {
  checkSegment(pickupId);
  activePickupProcs.get(pickupId)?.stop();
  activePickupProcs.delete(pickupId);
  return withProjectLock(ep.detail.projectId, () => {
    const items = readPickupsRaw(ep.root, ep.episodeDir);
    const next = items.filter((x) => x.pickupId !== pickupId);
    writePickupsRaw(ep.root, ep.episodeDir, next);
    const pickupDirAbs = resolveSafeProjectPath(ep.root, `${pickupsRootRel(ep.episodeDir)}/${pickupId}`, {
      forWrite: true,
    });
    fs.rmSync(pickupDirAbs, { recursive: true, force: true });
    return { deleted: true as const, pickupId };
  });
}
