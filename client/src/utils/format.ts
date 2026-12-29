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

export function formatClockTime(iso?: string): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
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
