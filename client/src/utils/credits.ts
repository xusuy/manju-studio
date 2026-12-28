import type {
  HappyWanTaskItem,
  MediaAssetItem,
  MediaVersionItem,
  VideoPickupItem,
} from '@manju/shared';

/**
 * HappyWan v2 公开计费单价（积分 / 秒，经 /api/minimax/v2/credits/estimate 实测对齐）
 * 参考图输入 inputCreditCost = 0，总积分 = 输出秒数 × 分辨率单价
 */
export const HAPPYWAN_CREDITS_PER_SEC: Record<'480p' | '720p' | '1080p', number> = {
  '480p': 20.46,
  '720p': 39.78,
  '1080p': 79.56,
};

type HappyWanRes = keyof typeof HAPPYWAN_CREDITS_PER_SEC;

function positiveNum(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function normalizeHappyWanRes(input?: unknown): HappyWanRes | undefined {
  if (typeof input !== 'string') return undefined;
  const m = input.match(/(480|720|1080)p/i);
  if (!m) return undefined;
  return `${m[1]}p` as HappyWanRes;
}

export function computeHappyWanCreditsFromUsage(params: {
  meta?: Record<string, unknown>;
  resolution?: string;
  durationSec?: number;
  fileName?: string;
  source?: string;
  explicitCredits?: number;
}): number | undefined {
  const { meta, resolution, durationSec, fileName, source, explicitCredits } = params;

  // 本地手动导入或非 HappyWan 外部文件不计入 HappyWan 积分消耗
  if (source === 'upload' || meta?.source === 'upload') return undefined;

  const direct =
    positiveNum(explicitCredits) ??
    positiveNum(meta?.credit_cost) ??
    positiveNum(meta?.creditCost) ??
    positiveNum(meta?.credits) ??
    positiveNum(meta?.totalCreditCost);
  if (direct !== undefined) return Math.round(direct * 100) / 100;

  const usage =
    meta?.usage && typeof meta.usage === 'object'
      ? (meta.usage as Record<string, unknown>)
      : undefined;

  const billedSec =
    positiveNum(usage?.output_seconds) ??
    positiveNum(usage?.total_seconds) ??
    positiveNum(meta?.duration) ??
    positiveNum(meta?.duration_sec) ??
    positiveNum(meta?.durationSec) ??
    positiveNum(durationSec);

  const res =
    normalizeHappyWanRes(meta?.resolution) ??
    normalizeHappyWanRes(resolution) ??
    normalizeHappyWanRes(fileName);

  if (billedSec === undefined || !res) return undefined;
  return Math.round(billedSec * HAPPYWAN_CREDITS_PER_SEC[res] * 100) / 100;
}

/** 获取 04B 任务当前生效视频的积分消耗（未出片返回 undefined） */
export function getTaskVideoCredits(task: HappyWanTaskItem): number | undefined {
  if (!task.videoUrl) return undefined;
  return computeHappyWanCreditsFromUsage({
    meta: task.videoMeta,
    resolution: task.resolution,
    durationSec: task.durationSec || task.videoDurationSec,
    fileName: task.videoRelPath,
  });
}

/** 估算尚未生成的 04B 任务理论积分（仅展示预估用） */
export function estimateTaskVideoCredits(task: HappyWanTaskItem): number | undefined {
  if (task.isSkip) return undefined;
  return computeHappyWanCreditsFromUsage({
    resolution: task.resolution,
    durationSec: task.durationSec,
  });
}

/** 获取单条历史版本的积分消耗 */
export function getVersionVideoCredits(ver: MediaVersionItem): number | undefined {
  return computeHappyWanCreditsFromUsage({
    meta: ver.meta,
    resolution: ver.resolution,
    durationSec: ver.durationSec,
    fileName: ver.mainFileName || ver.fileName,
    source: ver.source,
  });
}

/** 获取单条底片（MediaAssetItem）的积分消耗 */
export function getClipVideoCredits(clip: MediaAssetItem): number | undefined {
  // 剪映导出成片不属于单条 HappyWan 视频生成计费
  if (clip.relPath.includes('/剪映成片/')) return undefined;
  return computeHappyWanCreditsFromUsage({
    meta: clip.meta,
    fileName: clip.name,
  });
}

/** 获取单条局部补镜的积分消耗（已出片为实耗，草案/生成中可通过 includeEstimate 获取预估） */
export function getPickupVideoCredits(
  pk: VideoPickupItem,
  opts?: { includeEstimate?: boolean }
): number | undefined {
  if (pk.status !== 'ready' && !opts?.includeEstimate) return undefined;
  const maybeExplicit = (pk as VideoPickupItem & { creditCost?: number }).creditCost;
  return computeHappyWanCreditsFromUsage({
    explicitCredits: maybeExplicit,
    resolution: pk.resolution,
    durationSec: pk.durationSec,
    fileName: pk.videoRelPath,
  });
}

/** 统一积分数字格式化，如 159.12、1,074.06、397.8 */
export function formatCredits(credits: number): string {
  if (!Number.isFinite(credits)) return '—';
  const rounded = Math.round(credits * 100) / 100;
  return rounded.toLocaleString('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}
