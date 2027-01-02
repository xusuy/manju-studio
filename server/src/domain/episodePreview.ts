import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import type {EpisodePreviewBuild, HappyWanValidationReport} from '@manju/shared';
import {resolveSafeProjectPath} from '../security/pathGuard.js';
import {validateHappywan} from '../validators/happywanValidator.js';
import {voiceLabel} from '../agents/happywanRunner.js';
import {videoVersion} from './videoReview.js';
import type {Episode} from './pipelineState.js';

/** 预览版本包含编码策略；策略升级后旧缓存会被重新生成。 */
const RENDERER = 'episode-concat-preview-v1';
const PREVIEW_DIR = '整集预览';
const MANIFEST_SCHEMA = 'manju.episode-preview/1';
const MAX_BYTES = 30 * 1024 * 1024;
const TARGET_BYTES = 27 * 1024 * 1024;
const RETRY_TARGET_BYTES = 21 * 1024 * 1024;

export interface EpisodePreviewClip {
  taskNo: string;
  shotNos: string[];
  relPath: string;
  version: string;
}

export interface EpisodePreviewPlan {
  sourceVersion: string;
  clips: EpisodePreviewClip[];
}

interface ProbeInfo {
  durationMs: number;
  width: number;
  height: number;
  hasAudio: boolean;
  videoCodec: string;
}

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const mbText = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + ' MB';
const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

function fitDimensions(width: number, height: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {width: even(width * scale), height: even(height * scale)};
}

function cleanError(stderr: string) {
  return stderr.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' | ')
    .replace(/[A-Za-z]:[\\/][^\s"']+/g, '[路径]').slice(0, 240);
}

function run(exe: string, args: string[], timeoutMs: number): Promise<{stdout: string; stderr: string}> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exe, args, {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    } catch (error) {
      reject(new Error('无法启动 ' + exe + '：' + (error instanceof Error ? error.message : String(error))));
      return;
    }
    if (!child || !child.stdout || !child.stderr) {
      reject(new Error('无法启动 ' + exe));
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve({stdout, stderr});
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < 8 * 1024 * 1024) stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 64 * 1024) stderr = stderr.slice(-32 * 1024);
    });
    child.once('error', (error: Error) => finish(new Error('无法启动 ' + exe + '：' + error.message)));
    child.once('close', (code: number | null) => {
      if (code === 0) finish();
      else {
        const tail = cleanError(stderr);
        finish(new Error(exe + ' 退出码 ' + (code ?? '未知') + (tail ? '：' + tail : '')));
      }
    });
    timer = setTimeout(() => {
      child.kill();
      finish(new Error(exe + ' 执行超时'));
    }, timeoutMs);
    timer.unref?.();
  });
}

async function probeVideo(file: string): Promise<ProbeInfo> {
  const result = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-i', file], 15000);
  let parsed: any;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error('正片探测结果不可读');
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams as Array<Record<string, unknown>> : [];
  const video = streams.find(stream => stream.codec_type === 'video');
  if (!video) throw new Error('正片缺少视频流');
  const duration = Number(parsed.format?.duration ?? video.duration);
  const width = Number(video.width);
  const height = Number(video.height);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('正片时长不可用');
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error('正片尺寸不可用');
  return {
    durationMs: Math.round(duration * 1000),
    width,
    height,
    hasAudio: streams.some(stream => stream.codec_type === 'audio'),
    videoCodec: String(video.codec_name ?? ''),
  };
}

/** 只取当前正片任务（不含定音/补镜/SKIP），并按首个镜号排序；不改写任何源片段。 */
export function planEpisodePreview(ep: Episode): EpisodePreviewPlan {
  const prompt = ep.files[4]?.content ?? '';
  if (!prompt.trim()) throw new Error('本集视频提示词不存在，暂不能联排正片');
  const report = validateHappywan(prompt, ep.assets, [], [], ep.detail.videoClips) as HappyWanValidationReport;
  const main = report.tasks.filter(task => !task.isSkip && !voiceLabel(ep, task.taskNo));
  if (!main.length) throw new Error('本集没有可联排的正片任务');
  const ordered = main.map((task, index) => {
    const first = Math.min(...task.shotNos
      .map(no => Number(String(no).replace(/\D/g, '')))
      .filter(Number.isFinite));
    return {task, index, first: Number.isFinite(first) ? first : Number.MAX_SAFE_INTEGER};
  }).sort((a, b) => a.first - b.first || a.index - b.index);
  const missing = ordered.filter(({task}) => !task.videoRelPath).map(({task}) => task.taskNo);
  if (missing.length) throw new Error('正片片段尚未齐备：任务 ' + missing.join('、'));
  const clips: EpisodePreviewClip[] = ordered.map(({task}) => {
    const relPath = task.videoRelPath!;
    let version: string;
    try {
      version = videoVersion(ep.root, relPath);
    } catch {
      throw new Error('正片片段不可用：任务 ' + task.taskNo);
    }
    return {taskNo: task.taskNo, shotNos: [...task.shotNos], relPath, version};
  });
  const sourceVersion = sha(JSON.stringify([
    RENDERER, ep.detail.projectId, ep.detail.seasonId, ep.detail.episodeKey,
    clips.map(clip => [clip.taskNo, clip.shotNos, clip.relPath, clip.version]),
  ]));
  return {sourceVersion, clips};
}

function sourcePaths(ep: Episode) {
  const dirRel = ep.episodeDir.replace(/\/+$/, '') + '/' + PREVIEW_DIR;
  const base = ep.detail.episodeId + '_整集联排预览';
  const relPath = dirRel + '/' + base + '.mp4';
  return {
    dirRel,
    dirAbs: resolveSafeProjectPath(ep.root, dirRel, {forWrite: true}),
    relPath,
    outAbs: resolveSafeProjectPath(ep.root, relPath, {forWrite: true}),
    coverRelPath: dirRel + '/' + base + '.jpg',
    coverAbs: resolveSafeProjectPath(ep.root, dirRel + '/' + base + '.jpg', {forWrite: true}),
    manifestRelPath: dirRel + '/' + base + '.json',
    manifestAbs: resolveSafeProjectPath(ep.root, dirRel + '/' + base + '.json', {forWrite: true}),
  };
}

function cleanupPrefix(dir: string, prefix: string) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix)) fs.rmSync(path.join(dir, name), {force: true});
    }
  } catch { /* best effort */ }
}

async function encodePreview(args: {
  dir: string;
  tempFile: string;
  probed: Array<{abs: string; info: ProbeInfo}>;
  expectedMs: number;
  targetBytes: number;
}) {
  const {dir, tempFile, probed, expectedMs, targetBytes} = args;
  const audioKbps = expectedMs > 180000 ? 96 : 128;
  const videoBitrate = (target: number) => {
    const totalKbps = target * 8 / (expectedMs / 1000) / 1000;
    return Math.max(300, Math.min(6000, Math.floor((totalKbps - audioKbps - 24) * 0.96)));
  };
  let maxSide = 1280;
  let kbps = videoBitrate(targetBytes);
  if (kbps < 900) {
    maxSide = 960;
    kbps = videoBitrate(targetBytes);
  }
  if (kbps < 450) {
    maxSide = 640;
    kbps = videoBitrate(targetBytes);
  }
  const sourceWidth = Math.max(...probed.map(p => p.info.width));
  const sourceHeight = Math.max(...probed.map(p => p.info.height));
  const {width, height} = fitDimensions(sourceWidth, sourceHeight, maxSide);
  const filter: string[] = [];
  probed.forEach((p, index) => {
    filter.push(
      `[${index}:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=24,format=yuv420p,setpts=PTS-STARTPTS[v${index}]`
    );
    if (p.info.hasAudio) {
      filter.push(
        `[${index}:a:0]aresample=48000:async=1:first_pts=0,` +
        `aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${index}]`
      );
    } else {
      filter.push(
        `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${(p.info.durationMs / 1000).toFixed(3)},` +
        `asetpts=PTS-STARTPTS[a${index}]`
      );
    }
  });
  filter.push(probed.map((_, index) => `[v${index}][a${index}]`).join('') +
    `concat=n=${probed.length}:v=1:a=1[v][a]`);
  const passLog = path.join(dir, `.preview-log-${process.pid}-${Date.now()}`);
  const input = probed.flatMap(p => ['-i', p.abs]);
  const common = [
    '-hide_banner', '-y', '-nostdin', ...input,
    '-filter_complex', filter.join(';'),
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast',
    '-b:v', `${kbps}k`,
    '-maxrate', `${Math.min(16000, Math.round(kbps * 1.8))}k`,
    '-bufsize', `${Math.min(32000, Math.round(kbps * 3.6))}k`,
    '-pix_fmt', 'yuv420p',
  ];
  try {
    await run('ffmpeg', [
      ...common, '-pass', '1', '-passlogfile', passLog,
      '-an', '-f', 'null', '-',
    ], 600000);
    await run('ffmpeg', [
      ...common, '-pass', '2', '-passlogfile', passLog,
      '-c:a', 'aac', '-b:a', `${audioKbps}k`, '-ar', '48000', '-ac', '2',
      '-movflags', '+faststart', '-f', 'mp4', tempFile,
    ], 600000);
  } finally {
    cleanupPrefix(dir, path.basename(passLog));
  }
}

function reusableBuild(ep: Episode, plan: EpisodePreviewPlan, paths: ReturnType<typeof sourcePaths>): EpisodePreviewBuild | undefined {
  try {
    const manifest = JSON.parse(fs.readFileSync(paths.manifestAbs, 'utf8'));
    const output = manifest?.output;
    if (manifest?.schema !== MANIFEST_SCHEMA || manifest?.renderer !== RENDERER ||
        manifest?.sourceVersion !== plan.sourceVersion || typeof output?.version !== 'string' ||
        !Number.isFinite(output.durationMs) || !Number.isFinite(output.bytes)) return undefined;
    if (!fs.statSync(paths.outAbs).isFile() || fs.statSync(paths.outAbs).size <= 0 ||
        !fs.statSync(paths.coverAbs).isFile()) return undefined;
    if (videoVersion(ep.root, paths.relPath) !== output.version) return undefined;
    return {
      sourceVersion: plan.sourceVersion,
      version: output.version,
      relPath: paths.relPath,
      manifestRelPath: paths.manifestRelPath,
      durationMs: Number(output.durationMs),
      bytes: Number(output.bytes),
      clipCount: plan.clips.length,
    };
  } catch {
    return undefined;
  }
}

/**
 * 按有序正片生成飞书可直传的整集联排预览（≤30 MB）。
 * 先写临时文件并复核顺序清单、时长与大小，成功后才替换上次预览；不触碰任何源片段。
 */
export async function buildEpisodePreview(ep: Episode, knownPlan?: EpisodePreviewPlan): Promise<EpisodePreviewBuild> {
  const plan = knownPlan ?? planEpisodePreview(ep);
  const paths = sourcePaths(ep);
  fs.mkdirSync(paths.dirAbs, {recursive: true});
  const reused = reusableBuild(ep, plan, paths);
  if (reused) return reused;

  const tempPrefix = `.preview-${process.pid}-${Date.now()}`;
  let tempFile: string | undefined;
  let coverFile: string | undefined;
  let replaced = false;
  try {
    const probed: Array<{abs: string; info: ProbeInfo}> = [];
    for (const clip of plan.clips) {
      const abs = resolveSafeProjectPath(ep.root, clip.relPath);
      probed.push({abs, info: await probeVideo(abs)});
    }
    const expectedMs = probed.reduce((sum, p) => sum + p.info.durationMs, 0);
    let outputInfo: ProbeInfo | undefined;
    let lastSizeError = '';
    for (const target of [TARGET_BYTES, RETRY_TARGET_BYTES]) {
      const candidate = path.join(paths.dirAbs, `${tempPrefix}-${outputInfo ? 'retry' : 'out'}.mp4`);
      try {
        await encodePreview({dir: paths.dirAbs, tempFile: candidate, probed, expectedMs, targetBytes: target});
        const info = await probeVideo(candidate);
        if (Math.abs(info.durationMs - expectedMs) > Math.max(2000, expectedMs * 0.03)) {
          throw new Error('整集联排预览时长与正片之和不一致，已停止发送');
        }
        const bytes = fs.statSync(candidate).size;
        if (bytes > MAX_BYTES) {
          lastSizeError = '整集联排预览超过 30 MB（' + mbText(bytes) + '），已停止发送';
          fs.rmSync(candidate, {force: true});
          continue;
        }
        tempFile = candidate;
        outputInfo = info;
        break;
      } catch (error) {
        fs.rmSync(candidate, {force: true});
        throw error;
      }
    }
    if (!tempFile || !outputInfo) throw new Error(lastSizeError || '整集联排预览生成失败');

    const coverCandidate = path.join(paths.dirAbs, `${tempPrefix}-cover.jpg`);
    const coverAt = Math.min(0.5, outputInfo.durationMs / 4000);
    try {
      await run('ffmpeg', [
        '-hide_banner', '-y', '-nostdin', '-v', 'error', '-ss', String(coverAt), '-i', tempFile,
        '-frames:v', '1',
        '-vf', "scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        '-q:v', '4', '-f', 'image2', coverCandidate,
      ], 30000);
    } catch {
      await run('ffmpeg', [
        '-hide_banner', '-y', '-nostdin', '-v', 'error', '-i', tempFile,
        '-frames:v', '1', '-q:v', '4', '-f', 'image2', coverCandidate,
      ], 30000);
    }
    if (!fs.existsSync(coverCandidate) || fs.statSync(coverCandidate).size <= 0) throw new Error('联排预览封面生成失败');
    coverFile = coverCandidate;

    const latest = planEpisodePreview(ep);
    if (latest.sourceVersion !== plan.sourceVersion) {
      throw new Error('联排期间正片已变化，已丢弃旧预览并等待重试');
    }

    fs.renameSync(tempFile, paths.outAbs);
    tempFile = undefined;
    fs.renameSync(coverFile, paths.coverAbs);
    coverFile = undefined;
    replaced = true;
    const version = videoVersion(ep.root, paths.relPath);
    const bytes = fs.statSync(paths.outAbs).size;
    const manifest = {
      schema: MANIFEST_SCHEMA,
      renderer: RENDERER,
      projectId: ep.detail.projectId,
      seasonId: ep.detail.seasonId,
      episodeId: ep.detail.episodeId,
      episodeKey: ep.detail.episodeKey,
      createdAt: new Date().toISOString(),
      sourceVersion: plan.sourceVersion,
      source: {
        note: '只按镜号顺序联排当前主正片；不含定音、补镜覆盖、剪映 UI/字幕/配乐，源片段未改写。',
        orderedClips: plan.clips.map((clip, index) => ({
          order: index + 1,
          taskNo: clip.taskNo,
          shotNos: clip.shotNos,
          relPath: clip.relPath,
          videoVersion: clip.version,
          durationMs: probed[index].info.durationMs,
        })),
      },
      output: {
        version,
        relPath: paths.relPath,
        coverRelPath: paths.coverRelPath,
        durationMs: outputInfo.durationMs,
        bytes,
        width: outputInfo.width,
        height: outputInfo.height,
        videoCodec: outputInfo.videoCodec,
        audioCodec: outputInfo.hasAudio ? 'aac' : undefined,
        sha256: sha(fs.readFileSync(paths.outAbs)),
      },
    };
    const manifestTmp = paths.manifestAbs + '.tmp-' + process.pid + '-' + Date.now();
    try {
      fs.writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2), {encoding: 'utf8'});
      fs.renameSync(manifestTmp, paths.manifestAbs);
    } finally {
      if (fs.existsSync(manifestTmp)) fs.rmSync(manifestTmp, {force: true});
    }
    return {
      sourceVersion: plan.sourceVersion,
      version,
      relPath: paths.relPath,
      manifestRelPath: paths.manifestRelPath,
      durationMs: outputInfo.durationMs,
      bytes,
      clipCount: plan.clips.length,
    };
  } finally {
    if (tempFile) fs.rmSync(tempFile, {force: true});
    if (coverFile) fs.rmSync(coverFile, {force: true});
    if (!replaced) cleanupPrefix(paths.dirAbs, tempPrefix);
  }
}
