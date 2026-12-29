import type { StepBadge, StepStatus } from '@manju/shared';

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDurationMs(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '--';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m${s < 10 ? '0' : ''}${s}s`;
}

export function formatElapsedClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${mm}:${ss}`;
  return `${mm}:${ss}`;
}

export function formatTimeAgo(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function formatClockTime(iso?: string): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}:${ss}`;
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${mo}-${day} ${hh}:${mm}:${ss}`;
}

export function getStepStatusMeta(status: StepStatus): {
  label: string;
  dotClass: string;
  pillClass: string;
  textClass: string;
} {
  switch (status) {
    case 'completed':
      return {
        label: '已完成',
        dotClass: 'bg-[#34D399]',
        pillClass: 'border-[#34D399]/25 bg-[#34D399]/10 text-[#6EE7B7]',
        textClass: 'text-[#34D399]',
      };
    case 'waiting_gate':
      return {
        label: '待拍板',
        dotClass: 'bg-[#E2B354] animate-pulse',
        pillClass: 'border-[#E2B354]/30 bg-[#E2B354]/10 text-[#EDD08A]',
        textClass: 'text-[#E2B354]',
      };
    case 'blocked_circuit':
      return {
        label: '熔断拦截',
        dotClass: 'bg-[#EF4444]',
        pillClass: 'border-[#EF4444]/30 bg-[#EF4444]/15 text-[#FCA5A5]',
        textClass: 'text-[#FCA5A5]',
      };
    case 'in_progress':
      return {
        label: '进行中',
        dotClass: 'bg-[#38BDF8] animate-pulse',
        pillClass: 'border-[#38BDF8]/25 bg-[#38BDF8]/10 text-[#7DD3FC]',
        textClass: 'text-[#38BDF8]',
      };
    case 'ready':
      return {
        label: '可开始',
        dotClass: 'bg-[#E2B354]',
        pillClass: 'border-white/10 bg-white/[0.04] text-zinc-200',
        textClass: 'text-zinc-200',
      };
    case 'locked':
    default:
      return {
        label: '未解锁',
        dotClass: 'bg-zinc-500',
        pillClass: 'border-white/[0.08] bg-white/[0.03] text-zinc-400',
        textClass: 'text-zinc-400',
      };
  }
}

export function getBadgeToneClass(tone: StepBadge['tone']): string {
  switch (tone) {
    case 'ok':
      return 'border-[#34D399]/25 bg-[#34D399]/10 text-[#6EE7B7]';
    case 'warn':
      return 'border-[#E2B354]/30 bg-[#E2B354]/10 text-[#EDD08A]';
    case 'danger':
      return 'border-[#EF4444]/30 bg-[#EF4444]/10 text-[#FCA5A5]';
    case 'info':
      return 'border-[#38BDF8]/25 bg-[#38BDF8]/10 text-[#7DD3FC]';
    case 'neutral':
    default:
      return 'border-white/[0.07] bg-white/[0.03] text-zinc-400';
  }
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    target.isContentEditable
  );
}

export function formatLedgerValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'boolean') return val ? '是' : '否';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function formatProgressDetail(
  detail?: string,
  kind?: 'text' | 'image' | 'video' | 'postEdit' | 'ledger' | 'general' | 'image_gen' | 'video_gen' | 'post_edit'
): string {
  const raw = (detail ?? '').trim();
  const isImage = kind === 'image' || kind === 'image_gen';
  const isVideo = kind === 'video' || kind === 'video_gen';
  const isPost = kind === 'postEdit' || kind === 'post_edit';
  if (!raw) {
    if (isVideo) return '云端渲染视频中…';
    if (isImage) return '正在绘制视觉资产…';
    if (isPost) return '正在预装剪映工程…';
    return '执行中';
  }
  if (/^status\s*=\s*queued$/i.test(raw)) return '云端排队等待算力中…';
  if (/^status\s*=\s*(?:running|processing|in_progress|submitted)$/i.test(raw)) {
    return isImage ? '云端正在绘制图像…' : '云端正在渲染视频画面…';
  }
  if (/^status\s*=\s*(?:succeeded|completed)$/i.test(raw)) {
    return isImage ? '图像绘制完成，正在保存…' : '云端渲染完成，正在下载成片…';
  }
  if (/^status\s*=\s*(?:failed|cancelled)$/i.test(raw)) return '云端任务异常，正在获取原因…';
  if (/^\[SUBMIT\]/i.test(raw)) return isImage ? '正在提交图像生成请求…' : '正在提交视频生成请求…';
  if (/^task_id\s*=/i.test(raw)) return '已接入云端渲染队列…';
  if (raw === '已下载') return '成片已下载，正在归档版本…';
  return raw
    .replace(/（status\s*=\s*queued）/gi, '（排队中）')
    .replace(/（status\s*=\s*(?:running|processing|in_progress|submitted)）/gi, isImage ? '（绘制中）' : '（渲染中）')
    .replace(/状态：(?:running|processing|in_progress|submitted)/gi, isImage ? '状态：绘制中' : '状态：渲染中')
    .replace(/状态：queued/gi, '状态：排队中');
}
