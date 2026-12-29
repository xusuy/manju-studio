import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveSafeProjectPath } from '../security/pathGuard.js';
import type { Episode } from '../domain/pipelineState.js';

const API_BASE = 'https://api.apimart.ai';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

export function resolveApimartApiKey(projectRoot?: string): string | undefined {
  const fromEnv = process.env.APIMART_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const candidates = [
    projectRoot ? path.join(projectRoot, '.env') : '',
    path.join(os.homedir(), '.claude', '.env'),
  ].filter(Boolean);
  for (const file of candidates) {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!/^(?:export\s+)?APIMART_API_KEY\s*=/.test(line)) continue;
      const val = line
        .slice(line.indexOf('=') + 1)
        .split('#')[0]
        .trim()
        .replace(/^["']|["']$/g, '');
      if (val) return val;
    }
  }
  return undefined;
}

export function hasApimartImageFallback(projectRoot?: string): boolean {
  return Boolean(resolveApimartApiKey(projectRoot));
}

async function submitApimartImage(
  apiKey: string,
  prompt: string,
  size: string,
  resolution: '1k' | '2k' | '4k',
  signal?: AbortSignal
): Promise<string> {
  const resp = await fetch(`${API_BASE}/v1/images/generations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'User-Agent': BROWSER_UA,
      Accept: 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-image-2',
      prompt,
      size,
      resolution,
    }),
    signal,
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`APIMart 提交失败（HTTP ${resp.status}）：${text.slice(0, 180)}`);
  const data = JSON.parse(text) as {
    data?: Array<{ task_id?: string }> | { task_id?: string };
    task_id?: string;
  };
  const taskId = Array.isArray(data.data)
    ? data.data[0]?.task_id
    : data.data?.task_id ?? data.task_id;
  if (!taskId) throw new Error('APIMart 未返回 task_id');
  return taskId;
}

async function pollApimartImage(
  apiKey: string,
  taskId: string,
  onLog: (msg: string) => void,
  signal?: AbortSignal
): Promise<string> {
  const started = Date.now();
  await delay(8000, undefined, { signal });
  while (Date.now() - started < 240_000) {
    const resp = await fetch(`${API_BASE}/v1/tasks/${encodeURIComponent(taskId)}?language=zh`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': BROWSER_UA,
        Accept: 'application/json',
      },
      signal,
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`APIMart 查询失败（HTTP ${resp.status}）：${text.slice(0, 180)}`);
    const parsed = JSON.parse(text) as {
      data?: { status?: string; result?: { images?: Array<{ url?: string | string[] }> }; error?: unknown };
    };
    const status = parsed.data?.status ?? '';
    if (status === 'completed') {
      const rawUrl = parsed.data?.result?.images?.[0]?.url;
      const url = Array.isArray(rawUrl) ? rawUrl[0] : rawUrl;
      if (!url) throw new Error('APIMart 返回已完成但缺少图片链接');
      return url;
    }
    if (status === 'failed') {
      throw new Error(`APIMart 生成失败：${JSON.stringify(parsed.data?.error ?? '未知原因').slice(0, 160)}`);
    }
    const statusZh =
      status === 'queued' || status === 'pending'
        ? '排队中'
        : status === 'running' || status === 'processing' || status === 'submitted' || status === 'in_progress'
        ? '绘制中'
        : status || '排队中';
    onLog(`[APIMart] 图像生成中 · 状态：${statusZh}（已等待 ${Math.round((Date.now() - started) / 1000)} 秒）\n`);
    await delay(5000, undefined, { signal });
  }
  throw new Error('APIMart 生图超时（超过 240 秒）');
}

async function downloadApimartBytes(url: string, signal?: AbortSignal): Promise<Buffer> {
  const resp = await fetch(url, { headers: { 'User-Agent': BROWSER_UA }, signal });
  if (!resp.ok) throw new Error(`APIMart 下载图片失败（HTTP ${resp.status}）`);
  return Buffer.from(await resp.arrayBuffer());
}

function readOptionalText(root: string, rel: string): string {
  const abs = resolveSafeProjectPath(root, rel);
  return fs.lstatSync(abs, { throwIfNoEntry: false })?.isFile()
    ? fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')
    : '';
}

function sanitizeFileSegment(raw: string): string {
  return raw
    .replace(/[\\/:*?"<>|\s`*_#（）()【】\[\]]+/g, '')
    .slice(0, 20);
}

function extractRefContext(ep: Episode, ref: string): { displayName: string; detail: string } {
  const sources = [
    ep.files[3]?.content ?? '',
    readOptionalText(ep.root, '状态库/05_主角团人设与视觉锚点.md'),
    readOptionalText(ep.root, '状态库/11_场景母图提示词库.md'),
  ].filter(Boolean);
  const matchedLines: string[] = [];
  let displayName = '';
  const nameRegex = new RegExp(`${ref}[_·：:\\s-]*([\\u4e00-\\u9fa5A-Za-z0-9]{2,18})`);
  for (const src of sources) {
    for (const line of src.split(/\r?\n/)) {
      if (!line.includes(ref)) continue;
      if (!displayName) {
        const hit = line.match(nameRegex);
        if (hit?.[1]) displayName = sanitizeFileSegment(hit[1]);
      }
      matchedLines.push(line.replace(/[*`|]+/g, ' ').trim());
      if (matchedLines.length >= 6) break;
    }
    if (matchedLines.length >= 6) break;
  }
  return {
    displayName: displayName || '资产',
    detail: matchedLines.join('；').slice(0, 700),
  };
}

function targetRelDirForRef(ep: Episode, ref: string): string {
  if (/^角色\d+[A-Z]?$/.test(ref)) return '共享资产库/01_角色定妆与三视图';
  if (/^客串\d+[A-Z]?$/.test(ref)) return `${ep.seasonDir}/本季专属资产/客串角色`;
  if (/^场景\d+[A-Z]?$/.test(ref)) return `${ep.seasonDir}/本季专属资产/场景母图`;
  if (/^道具UI_\d+[A-Z]?$/.test(ref)) return '共享资产库/02_核心道具与全息UI母图';
  return `${ep.seasonDir}/本季专属资产/限定道具`;
}

function buildAssetPrompt(
  ep: Episode,
  ref: string,
  displayName: string,
  detail: string,
  variant: 'front' | 'sheet' | 'scene' | 'prop',
  extraInstruction?: string
): { prompt: string; size: string } {
  const style = String(ep.ledger.视觉路线 ?? '高精度3D国漫次世代CG渲染质感，虚幻引擎5电影级光影，精致东方仙侠美学');
  if (variant === 'sheet') {
    return {
      size: '16:9',
      prompt: [
        `高精度3D国漫角色全身定妆三视图，${style}。`,
        `同一角色「${ref}_${displayName}」在一张16:9纯白色无缝背景画面中展示四个视图：左侧全身正面、侧面、背面等高站立，右侧头部与上半身特写，人物比例与服装结构严格一致，全身空手站立。`,
        detail ? `角色视觉设定与特征：${detail}` : '',
        extraInstruction ?? '',
        '严格禁止：文字水印、多余道具、多人物同框、真实摄影照片风、2D赛璐璐手绘、模仿或撞脸任何热门动漫或游戏IP角色造型（严禁高饱和红卷双马尾配大号分叉龙角配胸口大金龙旗袍等高危IP组合）。',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  if (variant === 'front') {
    return {
      size: '3:4',
      prompt: [
        `高精度3D国漫角色全身正面定妆照，${style}。`,
        `角色「${ref}_${displayName}」居中全身正面自然站立于纯白色无缝背景，面部精致清晰，全身服装与配饰完整入画。`,
        detail ? `角色视觉设定与特征：${detail}` : '',
        extraInstruction ?? '',
        '严格禁止：文字水印、多余人物、真实摄影照片风、2D赛璐璐手绘、模仿或撞脸任何热门动漫或游戏IP角色造型（坚持原创东方仙侠剪裁与克制配色，严禁高饱和红卷双马尾配大号分叉龙角配胸口大金龙旗袍等高危IP组合）。',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  if (variant === 'scene') {
    return {
      size: '16:9',
      prompt: [
        `高精度3D国漫场景概念全景母图，${style}。`,
        `空镜无人物主体，构建东方仙侠场景「${ref}_${displayName}」的广角正面全景，空间层次分明、材质与光影真实细腻。`,
        detail ? `场景结构与光影要求：${detail}` : '',
        extraInstruction ?? '',
        '严格禁止：文字水印、画面乱码字、真实摄影照片风、2D手绘。',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  return {
    size: '1:1',
    prompt: [
      `高精度3D国漫道具母图，${style}。`,
      `单一主体道具「${ref}_${displayName}」居中展示于纯净浅白/中性影棚背景，结构清晰、材质精致真实。`,
      detail ? `道具外观设定：${detail}` : '',
      extraInstruction ?? '',
      '严格禁止：文字水印、多余人物、真实摄影照片风、2D手绘。',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

export async function runApimartImageFallback(params: {
  ep: Episode;
  missingRefs: string[];
  singleStagingRel?: string;
  singleOriginalRel?: string;
  userInstruction?: string;
  signal?: AbortSignal;
  onLog: (msg: string) => void;
  onProgress: (percent: number, detail: string) => void;
}): Promise<{ createdPaths: string[] }> {
  const { ep, missingRefs, singleStagingRel, singleOriginalRel, userInstruction, signal, onLog, onProgress } = params;
  const apiKey = resolveApimartApiKey(ep.root);
  if (!apiKey) {
    throw new Error('未检测到 APIMART_API_KEY（请检查环境变量或 ~/.claude/.env），无法启用 APIMart 生图兜底');
  }

  const createdPaths: string[] = [];

  if (singleStagingRel && singleOriginalRel) {
    const baseName = path.basename(singleOriginalRel, path.extname(singleOriginalRel));
    const isSheet = baseName.includes('三视图');
    const isScene = baseName.startsWith('场景');
    const isChar = /^(?:角色|客串)/.test(baseName);
    const variant = isSheet ? 'sheet' : isScene ? 'scene' : isChar ? 'front' : 'prop';
    const refMatch = baseName.match(/^(?:场景|角色|客串|道具UI_|道具)\d+[A-Z]?/)?.[0] ?? baseName;
    const { displayName, detail } = extractRefContext(ep, refMatch);
    const { prompt, size } = buildAssetPrompt(ep, refMatch, displayName, detail, variant, userInstruction);
    onLog(`[APIMart 兜底] 正在调用 APIMart (gpt-image-2) 重绘：${singleOriginalRel}（${size} · 2k）\n`);
    onProgress(55, `APIMart 正在重绘 ${path.basename(singleOriginalRel)}…`);
    const taskId = await submitApimartImage(apiKey, prompt, size, '2k', signal);
    const url = await pollApimartImage(apiKey, taskId, onLog, signal);
    const bytes = await downloadApimartBytes(url, signal);
    const absOut = resolveSafeProjectPath(ep.root, singleStagingRel, { forWrite: true });
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, bytes);
    createdPaths.push(singleStagingRel);
    onLog(`[APIMart 兜底] 已生成暂存重绘图：${singleStagingRel}\n`);
    return { createdPaths };
  }

  const jobs: Array<{ relPath: string; prompt: string; size: string; label: string }> = [];
  for (const ref of missingRefs) {
    const { displayName, detail } = extractRefContext(ep, ref);
    const dir = targetRelDirForRef(ep, ref);
    const isMajor = /^角色\d+[A-Z]?$/.test(ref);
    if (isMajor) {
      const matches = ep.assets.filter(
        (a) => a.name.startsWith(ref + '_') || new RegExp(`^S\\d+_${ref}_`, 'i').test(a.name)
      );
      const hasFront = matches.some((a) => a.category === 'character_front' || a.name.includes('正面定妆'));
      const hasSheet = matches.some((a) => a.category === 'character_sheet' || a.name.includes('三视图'));
      if (!hasFront) {
        const spec = buildAssetPrompt(ep, ref, displayName, detail, 'front', userInstruction);
        jobs.push({
          relPath: `${dir}/${ref}_${displayName}_正面定妆.png`,
          ...spec,
          label: `${ref} 正面定妆`,
        });
      }
      if (!hasSheet) {
        const spec = buildAssetPrompt(ep, ref, displayName, detail, 'sheet', userInstruction);
        jobs.push({
          relPath: `${dir}/${ref}_${displayName}_三视图与特写.png`,
          ...spec,
          label: `${ref} 三视图与特写`,
        });
      }
    } else if (/^客串\d+[A-Z]?$/.test(ref)) {
      const spec = buildAssetPrompt(ep, ref, displayName, detail, 'front', userInstruction);
      jobs.push({
        relPath: `${dir}/${ref}_${displayName}_正面定妆.png`,
        ...spec,
        label: `${ref} 正面定妆`,
      });
    } else if (/^场景\d+[A-Z]?$/.test(ref)) {
      const spec = buildAssetPrompt(ep, ref, displayName, detail, 'scene', userInstruction);
      jobs.push({
        relPath: `${dir}/${ref}_${displayName}_全景.png`,
        ...spec,
        label: `${ref} 场景全景`,
      });
    } else {
      const spec = buildAssetPrompt(ep, ref, displayName, detail, 'prop', userInstruction);
      jobs.push({
        relPath: `${dir}/${ref}_${displayName}.png`,
        ...spec,
        label: `${ref} 道具母图`,
      });
    }
  }

  if (!jobs.length) return { createdPaths };
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const pct = Math.min(90, 42 + Math.round(((i + 0.5) / jobs.length) * 44));
    onLog(`[APIMart 兜底] (${i + 1}/${jobs.length}) 正在生成 ${job.label} → ${job.relPath}\n`);
    onProgress(pct, `APIMart 正在生成 ${job.label}（${i + 1}/${jobs.length}）…`);
    const taskId = await submitApimartImage(apiKey, job.prompt, job.size, '2k', signal);
    const url = await pollApimartImage(apiKey, taskId, onLog, signal);
    const bytes = await downloadApimartBytes(url, signal);
    const absOut = resolveSafeProjectPath(ep.root, job.relPath, { forWrite: true });
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, bytes);
    createdPaths.push(job.relPath);
    onLog(`[APIMart 兜底] 已落盘：${job.relPath}\n`);
  }
  return { createdPaths };
}
