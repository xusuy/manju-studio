import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Search,
  SkipForward,
  Square,
  Unlock,
  XCircle,
} from 'lucide-react';
import type {
  AutopilotEpisodeState,
  AutopilotHistoryPage,
  AutopilotSlotKey,
  AutopilotStatus,
  MissionControlSnapshot,
  MissionControlTaskItem,
  MissionControlTaskStatus,
} from '@manju/shared';
import { api } from '../api/client';
import { useToast } from './Toast';
import { cn, formatDurationMs, pad2 } from '../utils/format';
import { usePrefersReducedMotion } from '../utils/motion';
import { episodeRoute } from '../utils/routes';

interface MissionControlPanelProps {
  projectId: string;
  seasonId: string;
  snapshot: MissionControlSnapshot | null;
  onOpenConfig: () => void;
  onSnapshotChange?: (next: MissionControlSnapshot) => void;
  className?: string;
}

const SLOT_META: Array<{ key: AutopilotSlotKey; label: string; activeClass: string; dotClass: string }> = [
  {
    key: 'text',
    label: '编剧',
    activeClass: 'border-[#38BDF8]/50 bg-[#38BDF8]/12 text-[#BAE6FD]',
    dotClass: 'bg-[#38BDF8] shadow-[0_0_8px_rgba(56,189,248,0.85)]',
  },
  {
    key: 'image',
    label: '补图',
    activeClass: 'border-[#A78BFA]/50 bg-[#A78BFA]/12 text-[#DDD6FE]',
    dotClass: 'bg-[#A78BFA] shadow-[0_0_8px_rgba(167,139,250,0.85)]',
  },
  {
    key: 'video',
    label: '生片',
    activeClass: 'border-[#E2B354]/55 bg-[#E2B354]/14 text-[#FFF0C2]',
    dotClass: 'bg-[#E2B354] shadow-[0_0_8px_rgba(226,179,84,0.85)]',
  },
  {
    key: 'postEdit',
    label: '剪映',
    activeClass: 'border-[#34D399]/50 bg-[#34D399]/12 text-[#A7F3D0]',
    dotClass: 'bg-[#34D399] shadow-[0_0_8px_rgba(52,211,153,0.85)]',
  },
  {
    key: 'ledger',
    label: '账本',
    activeClass: 'border-[#F472B6]/50 bg-[#F472B6]/12 text-[#FBCFE8]',
    dotClass: 'bg-[#F472B6] shadow-[0_0_8px_rgba(244,114,182,0.85)]',
  },
];

function formatClockTime(iso?: string): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function formatDateTimeShort(iso?: string): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${formatClockTime(iso)}`;
}

function formatCreditsCents(cents: number): string {
  const val = cents / 100;
  if (val === 0) return '0';
  if (Math.abs(val - Math.round(val)) < 0.01) return String(Math.round(val));
  return val.toFixed(1);
}

function getPipelineStatusMeta(status?: AutopilotStatus): {
  label: string;
  pillClass: string;
  dotClass: string;
} {
  switch (status) {
    case 'running':
      return {
        label: '运行中',
        pillClass: 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200',
        dotClass: 'bg-emerald-400 animate-pulse shadow-[0_0_10px_rgba(52,211,153,0.9)]',
      };
    case 'paused':
      return {
        label: '已暂停',
        pillClass: 'border-amber-400/45 bg-amber-500/15 text-amber-200',
        dotClass: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]',
      };
    case 'completed':
      return {
        label: '已完成',
        pillClass: 'border-[#38BDF8]/45 bg-[#38BDF8]/15 text-[#BAE6FD]',
        dotClass: 'bg-[#38BDF8]',
      };
    case 'failed':
      return {
        label: '异常停止',
        pillClass: 'border-rose-400/45 bg-rose-500/15 text-rose-200',
        dotClass: 'bg-rose-400',
      };
    default:
      return {
        label: '待机中',
        pillClass: 'border-white/15 bg-white/[0.06] text-zinc-300',
        dotClass: 'bg-zinc-400',
      };
  }
}

function getTaskStatusMeta(status: MissionControlTaskStatus): {
  label: string;
  badgeClass: string;
} {
  switch (status) {
    case 'running':
      return {
        label: '执行中',
        badgeClass: 'border-[#38BDF8]/45 bg-[#38BDF8]/15 text-[#BAE6FD]',
      };
    case 'queued':
      return {
        label: '排队中',
        badgeClass: 'border-white/15 bg-white/[0.06] text-zinc-300',
      };
    case 'completed':
      return {
        label: '已完成',
        badgeClass: 'border-emerald-400/40 bg-emerald-500/12 text-emerald-200',
      };
    case 'failed':
      return {
        label: '失败',
        badgeClass: 'border-rose-400/45 bg-rose-500/15 text-rose-200',
      };
    case 'interrupted':
      return {
        label: '已中断',
        badgeClass: 'border-amber-400/45 bg-amber-500/15 text-amber-200',
      };
    case 'cancelled':
      return {
        label: '已取消',
        badgeClass: 'border-zinc-500/40 bg-zinc-500/15 text-zinc-300',
      };
    case 'paused_error':
      return {
        label: '异常暂停',
        badgeClass: 'border-rose-400/50 bg-rose-500/15 text-rose-200',
      };
    case 'paused_budget':
      return {
        label: '预算暂停',
        badgeClass: 'border-amber-400/50 bg-amber-500/15 text-amber-200',
      };
    default:
      return {
        label: status,
        badgeClass: 'border-white/15 bg-white/[0.06] text-zinc-300',
      };
  }
}

export const MissionControlPanel: React.FC<MissionControlPanelProps> = ({
  projectId,
  seasonId,
  snapshot,
  onOpenConfig,
  onSnapshotChange,
  className,
}) => {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const reducedMotion = usePrefersReducedMotion();

  const [tab, setTab] = useState<'live' | 'history'>('live');
  const [scrollLocked, setScrollLocked] = useState<boolean>(Boolean(reducedMotion));
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [actionBusy, setActionBusy] = useState<boolean>(false);

  // Auto-scroll refs
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const hoverPauseRef = useRef<boolean>(false);
  const userInteractPauseUntilRef = useRef<number>(0);
  const scrollDirRef = useRef<1 | -1>(1);

  // History state
  const [historyData, setHistoryData] = useState<AutopilotHistoryPage | null>(null);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState<boolean>(false);
  const [filterEpisodeKey, setFilterEpisodeKey] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [filterQuery, setFilterQuery] = useState<string>('');
  const [filterDays, setFilterDays] = useState<'7' | 'all'>('7');

  // Update 1-second clock for live elapsed times
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Respect prefers-reduced-motion changes
  useEffect(() => {
    if (reducedMotion) setScrollLocked(true);
  }, [reducedMotion]);

  // Smooth auto vertical scroll inside the live viewport (never fights user input)
  useEffect(() => {
    if (tab !== 'live' || scrollLocked || reducedMotion) return;
    let rafId = 0;
    let lastTs = performance.now();

    const step = (ts: number) => {
      const el = scrollBoxRef.current;
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;

      if (
        el &&
        !hoverPauseRef.current &&
        Date.now() > userInteractPauseUntilRef.current
      ) {
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll > 16) {
          const speed = 22; // px per second
          el.scrollTop += scrollDirRef.current * speed * dt;
          if (el.scrollTop >= maxScroll - 1) {
            scrollDirRef.current = -1;
          } else if (el.scrollTop <= 1) {
            scrollDirRef.current = 1;
          }
        }
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [tab, scrollLocked, reducedMotion]);

  const loadHistory = useCallback(
    async (append = false, cursor?: string | null) => {
      if (!projectId) return;
      if (append) setHistoryLoadingMore(true);
      else setHistoryLoading(true);
      try {
        const page = await api.listAutopilotHistory(projectId, {
          seasonId: seasonId || undefined,
          episodeKey: filterEpisodeKey || undefined,
          status: filterStatus === 'all' ? undefined : filterStatus,
          q: filterQuery.trim() || undefined,
          days: filterDays === '7' ? 7 : undefined,
          limit: 30,
          cursor: cursor || undefined,
        });
        setHistoryData((prev) => {
          if (append && prev) {
            return {
              ...page,
              items: [...prev.items, ...page.items],
            };
          }
          return page;
        });
      } catch (err) {
        pushToast({
          tone: 'error',
          title: '加载历史任务失败',
          description: err instanceof Error ? err.message : '请稍后重试',
        });
      } finally {
        setHistoryLoading(false);
        setHistoryLoadingMore(false);
      }
    },
    [projectId, seasonId, filterEpisodeKey, filterStatus, filterQuery, filterDays, pushToast]
  );

  useEffect(() => {
    if (tab !== 'history') return;
    const timer = window.setTimeout(() => {
      void loadHistory(false, null);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [tab, loadHistory]);

  const navigateToTask = (item: MissionControlTaskItem) => {
    const base = episodeRoute(projectId, item.seasonId, item.episodeId);
    const params = new URLSearchParams();
    if (item.targetNodeId) params.set('node', item.targetNodeId);
    if (item.runId) params.set('runId', item.runId);
    const qs = params.toString();
    navigate(`${base}${qs ? `?${qs}` : ''}`);
  };

  const refreshSnapshot = async () => {
    try {
      const next = await api.getAutopilotSnapshot(projectId);
      onSnapshotChange?.(next);
    } catch {
      // SSE or polling will recover
    }
  };

  const handlePause = async () => {
    setActionBusy(true);
    try {
      await api.pauseAutopilot(projectId);
      pushToast({ tone: 'info', title: '已暂停自动流水线' });
      await refreshSnapshot();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '暂停失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleResume = async () => {
    setActionBusy(true);
    try {
      await api.resumeAutopilot(projectId);
      pushToast({ tone: 'success', title: '已恢复自动流水线续跑' });
      await refreshSnapshot();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '续跑失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleStop = async () => {
    setActionBusy(true);
    try {
      await api.stopAutopilot(projectId, false);
      pushToast({ tone: 'info', title: '已停止自动流水线派发' });
      await refreshSnapshot();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '停止失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleRetryEpisode = async (ep: AutopilotEpisodeState) => {
    setActionBusy(true);
    try {
      await api.retryAutopilotEpisode(projectId, ep.episodeKey);
      pushToast({
        tone: 'success',
        title: `已重试第 ${pad2(ep.episodeNumber)} 集`,
      });
      await refreshSnapshot();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '重试失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleSkipEpisode = async (ep: AutopilotEpisodeState) => {
    setActionBusy(true);
    try {
      await api.skipAutopilotEpisode(projectId, ep.episodeKey);
      pushToast({
        tone: 'info',
        title: `已跳过第 ${pad2(ep.episodeNumber)} 集`,
        description: '可在工作台中人工接管处理。',
      });
      await refreshSnapshot();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '跳过失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const autopilot = snapshot?.autopilot;
  const statusMeta = getPipelineStatusMeta(autopilot?.status);
  const activeTasks = snapshot?.activeTasks ?? [];
  const queuedTasks = snapshot?.queuedTasks ?? [];
  const recentEvents = snapshot?.recentEvents ?? [];
  const interruptedRuns = snapshot?.interruptedRuns ?? [];

  const pausedEpisodes = useMemo(
    () =>
      (autopilot?.episodes ?? []).filter(
        (ep) => ep.status === 'paused_error' || ep.status === 'paused_budget'
      ),
    [autopilot?.episodes]
  );

  const hasAlertBanner =
    interruptedRuns.length > 0 ||
    pausedEpisodes.length > 0 ||
    (autopilot?.status === 'paused' && Boolean(autopilot.pauseReason));

  // Filter options for history episode selector
  const episodeFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const ep of autopilot?.episodes ?? []) {
      map.set(ep.episodeKey, `第 ${pad2(ep.episodeNumber)} 集`);
    }
    for (const item of historyData?.items ?? []) {
      if (!map.has(item.episodeKey)) {
        map.set(item.episodeKey, `第 ${pad2(item.episodeNumber)} 集`);
      }
    }
    return [...map.entries()];
  }, [autopilot?.episodes, historyData?.items]);

  // Combined live stream ordered by priority: running -> queued -> recent events
  const liveCount = activeTasks.length + queuedTasks.length;

  const budgetCapCents =
    autopilot?.config?.maxBatchCredits != null
      ? autopilot.config.maxBatchCredits * 100
      : null;
  const batchSpentCents = autopilot?.batchSpentCreditsCents ?? 0;

  return (
    <div
      className={cn(
        'relative flex h-full flex-col overflow-hidden rounded-2xl border border-[#38BDF8]/25 bg-[#0B0C12]/88 shadow-[0_24px_70px_-24px_rgba(0,0,0,0.92),inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-2xl',
        className
      )}
    >
      {/* Subtle Blueprint Grid Texture */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.045]"
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(56,189,248,0.6) 1px, transparent 1px), linear-gradient(to bottom, rgba(226,179,84,0.45) 1px, transparent 1px)',
          backgroundSize: '36px 36px',
        }}
      />

      {/* Top Flowing Gold-Cyan Light Bar */}
      <div
        aria-hidden="true"
        className="relative z-10 h-[2px] w-full overflow-hidden bg-white/[0.06]"
      >
        <div
          className={cn(
            'h-full w-full bg-gradient-to-r from-[#38BDF8] via-[#E2B354] to-[#38BDF8]',
            autopilot?.status === 'running' && !reducedMotion && 'animate-pulse'
          )}
        />
      </div>

      {/* Header */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.08] bg-[#0E1017]/80 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#38BDF8]/35 bg-[#38BDF8]/12 text-[#7DD3FC]">
            <Activity className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate font-display text-[15px] font-semibold tracking-[0.05em] text-white">
                任务生产大厅
              </h2>
              <span
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                  statusMeta.pillClass
                )}
              >
                <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dotClass)} />
                {statusMeta.label}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Mode Tabs */}
          <div className="inline-flex rounded-full border border-white/[0.1] bg-[#08090E] p-0.5">
            <button
              type="button"
              onClick={() => setTab('live')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition',
                tab === 'live'
                  ? 'bg-[#38BDF8]/20 text-[#BAE6FD]'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <span>实时大厅</span>
              {liveCount > 0 && (
                <span className="rounded-full bg-[#38BDF8]/30 px-1.5 font-mono text-[10px] tabular-nums text-white">
                  {liveCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition',
                tab === 'history'
                  ? 'bg-[#E2B354]/20 text-[#FFF0C2]'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <History className="h-3 w-3" />
              <span>历史任务</span>
            </button>
          </div>

          {tab === 'live' && (
            <button
              type="button"
              onClick={() => setScrollLocked((v) => !v)}
              title={scrollLocked ? '点击解锁自动滚动' : '点击锁定当前视图'}
              className={cn(
                'inline-flex h-7 w-7 items-center justify-center rounded-full border transition',
                scrollLocked
                  ? 'border-[#E2B354]/50 bg-[#E2B354]/15 text-[#F6DFA2]'
                  : 'border-white/[0.12] bg-white/[0.04] text-zinc-300 hover:border-white/[0.25] hover:text-white'
              )}
            >
              {scrollLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* 5-Lane Concurrency Slot Pulse Strip */}
      <div className="relative z-10 grid grid-cols-5 gap-1.5 border-b border-white/[0.06] bg-[#090B10]/75 px-4 py-2.5 sm:px-5">
        {SLOT_META.map((slot) => {
          const snap = snapshot?.slots?.[slot.key] ?? { used: 0, max: slot.key === 'video' ? 4 : slot.key === 'postEdit' || slot.key === 'ledger' ? 1 : 2 };
          const active = snap.used > 0;
          return (
            <div
              key={slot.key}
              className={cn(
                'flex items-center justify-between gap-1 rounded-lg border px-2 py-1.5 transition',
                active
                  ? slot.activeClass
                  : 'border-white/[0.07] bg-white/[0.02] text-zinc-400'
              )}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    active ? cn(slot.dotClass, !reducedMotion && 'animate-pulse') : 'bg-zinc-600'
                  )}
                />
                <span className="truncate text-[11px] font-medium">{slot.label}</span>
              </div>
              <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums">
                {snap.used}/{snap.max}
              </span>
            </div>
          );
        })}
      </div>

      {/* Exception / Interrupted Pinned Alert Banner */}
      {hasAlertBanner && (
        <div className="relative z-10 space-y-2 border-b border-amber-400/25 bg-amber-500/[0.08] px-4 py-2.5 text-xs sm:px-5">
          {autopilot?.status === 'paused' && autopilot.pauseReason && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-amber-100">
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span className="truncate">{autopilot.pauseReason}</span>
              </div>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleResume()}
                className="shrink-0 rounded-full border border-amber-300/50 bg-amber-400/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-400/30"
              >
                一键续跑
              </button>
            </div>
          )}

          {interruptedRuns.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-amber-100">
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span className="truncate">
                  检测到 {interruptedRuns.length} 个服务重启前中断的任务，建议核对后续跑
                </span>
              </div>
              <button
                type="button"
                onClick={() => navigateToTask(interruptedRuns[0])}
                className="shrink-0 rounded-full border border-white/20 bg-white/[0.08] px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-white/[0.15]"
              >
                直达处理
              </button>
            </div>
          )}

          {pausedEpisodes.map((ep) => (
            <div
              key={ep.episodeKey}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-400/30 bg-rose-500/[0.09] px-2.5 py-1.5 text-rose-100"
            >
              <div className="min-w-0 flex-1 truncate">
                <span className="font-semibold">第 {pad2(ep.episodeNumber)} 集</span>
                <span className="mx-1.5 text-rose-300/70">·</span>
                <span>
                  {ep.status === 'paused_budget' ? '已触及预算上限' : ep.lastError || '执行异常暂停'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleRetryEpisode(ep)}
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-100 hover:bg-emerald-500/25"
                >
                  <RotateCcw className="h-3 w-3" />
                  重试
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleSkipEpisode(ep)}
                  className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/[0.06] px-2 py-0.5 text-[11px] text-zinc-200 hover:bg-white/[0.14]"
                >
                  <SkipForward className="h-3 w-3" />
                  跳过
                </button>
                <button
                  type="button"
                  onClick={() =>
                    navigate(episodeRoute(projectId, ep.seasonId, ep.episodeId))
                  }
                  className="inline-flex items-center gap-1 rounded-full border border-[#38BDF8]/40 bg-[#38BDF8]/15 px-2 py-0.5 text-[11px] text-[#BAE6FD] hover:bg-[#38BDF8]/25"
                >
                  人工接管
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Body Viewport */}
      {tab === 'live' ? (
        <div className="relative z-10 flex-1">
          {/* Top/Bottom soft fade masks */}
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-5 bg-gradient-to-b from-[#0B0C12] to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-[#0B0C12] to-transparent" />

          <div
            ref={scrollBoxRef}
            onMouseEnter={() => {
              hoverPauseRef.current = true;
            }}
            onMouseLeave={() => {
              hoverPauseRef.current = false;
            }}
            onWheel={() => {
              userInteractPauseUntilRef.current = Date.now() + 5000;
            }}
            onTouchStart={() => {
              userInteractPauseUntilRef.current = Date.now() + 5000;
            }}
            className="h-[330px] space-y-2 overflow-y-auto px-4 py-4 scrollbar-thin sm:px-5"
          >
            {activeTasks.length === 0 &&
            queuedTasks.length === 0 &&
            recentEvents.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.1] bg-white/[0.03] text-zinc-400">
                  <Activity className="h-5 w-5" />
                </div>
                <p className="mt-3 text-sm font-medium text-zinc-200">
                  指挥舱待命中，暂无正在执行的任务
                </p>
                <p className="mt-1 max-w-sm text-xs text-zinc-500">
                  点击下方“启动自动流水线”，即可实时监测编剧、补图、生片、剪映预装与账本回写全链路进度。
                </p>
              </div>
            ) : (
              <>
                {/* Active Tasks */}
                {activeTasks.map((item) => {
                  const pct = Math.max(2, Math.min(100, Math.round(item.percent ?? 8)));
                  const startMs = item.startedAt ? new Date(item.startedAt).getTime() : NaN;
                  const elapsed =
                    Number.isFinite(startMs) && startMs > 0
                      ? Math.max(0, nowTick - startMs)
                      : item.durationMs ?? 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateToTask(item)}
                      className="group relative w-full overflow-hidden rounded-xl border border-[#38BDF8]/35 bg-[#101521]/90 p-3 text-left transition hover:border-[#E2B354]/60 hover:bg-[#151B2A]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#38BDF8]" />
                          <span className="shrink-0 rounded-md border border-[#E2B354]/35 bg-[#E2B354]/12 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#FFF0C2]">
                            第 {pad2(item.episodeNumber)} 集
                          </span>
                          <span className="truncate text-xs font-semibold text-white">
                            {item.taskLabel}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-[#BAE6FD]">
                          <span>{pct}%</span>
                          <ArrowUpRight className="h-3.5 w-3.5 text-zinc-500 transition group-hover:text-[#F6DFA2]" />
                        </div>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#38BDF8] via-[#E2B354] to-[#38BDF8] transition-all duration-500"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                        <span className="truncate">{item.detail || '正在执行中…'}</span>
                        <span className="shrink-0 font-mono tabular-nums">
                          {formatClockTime(item.startedAt)} 开始 · 已耗时 {formatDurationMs(elapsed)}
                        </span>
                      </div>
                    </button>
                  );
                })}

                {/* Queued Tasks */}
                {queuedTasks.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigateToTask(item)}
                    className="group flex w-full items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0E1017]/80 px-3 py-2.5 text-left transition hover:border-[#38BDF8]/40 hover:bg-[#131722]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      <span className="shrink-0 rounded-md border border-white/[0.12] bg-white/[0.05] px-1.5 py-0.5 font-mono text-[11px] text-zinc-200">
                        第 {pad2(item.episodeNumber)} 集
                      </span>
                      <span className="truncate text-xs font-medium text-zinc-100">
                        {item.taskLabel}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-[11px]">
                      <span className="rounded-full border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-amber-200">
                        {item.waitingReason || '排队等待槽位'}
                      </span>
                      <span className="font-mono tabular-nums text-zinc-500">
                        {formatClockTime(item.queuedAt)}
                      </span>
                    </div>
                  </button>
                ))}

                {/* Recent Completed / Failed Events */}
                {recentEvents.map((item) => {
                  const isOk = item.status === 'completed';
                  const isFail = item.status === 'failed' || item.status === 'interrupted';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateToTask(item)}
                      className="group flex w-full items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-left transition hover:border-white/[0.18] hover:bg-white/[0.05]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {isOk ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : isFail ? (
                          <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                        ) : (
                          <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        )}
                        <span className="shrink-0 font-mono text-[11px] text-zinc-400">
                          第 {pad2(item.episodeNumber)} 集
                        </span>
                        <span className="truncate text-xs text-zinc-200">
                          {item.taskLabel}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-400">
                        {item.durationMs != null && (
                          <span>{formatDurationMs(item.durationMs)}</span>
                        )}
                        <span>{formatClockTime(item.endedAt || item.startedAt)}</span>
                      </div>
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </div>
      ) : (
        /* History Tab */
        <div className="relative z-10 flex flex-1 flex-col">
          {/* Lightweight Filter Bar */}
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] bg-[#0D0F16]/80 px-4 py-2.5 sm:px-5">
            <select
              value={filterEpisodeKey}
              onChange={(e) => setFilterEpisodeKey(e.target.value)}
              className="rounded-lg border border-white/[0.1] bg-[#08090E] px-2 py-1 text-xs text-zinc-200 outline-none focus:border-[#38BDF8]/60"
            >
              <option value="">全部剧集</option>
              {episodeFilterOptions.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>

            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="rounded-lg border border-white/[0.1] bg-[#08090E] px-2 py-1 text-xs text-zinc-200 outline-none focus:border-[#38BDF8]/60"
            >
              <option value="all">全部状态</option>
              <option value="completed">已完成</option>
              <option value="failed">失败</option>
              <option value="interrupted">已中断</option>
              <option value="cancelled">已取消</option>
            </select>

            <select
              value={filterDays}
              onChange={(e) => setFilterDays(e.target.value as '7' | 'all')}
              className="rounded-lg border border-white/[0.1] bg-[#08090E] px-2 py-1 text-xs text-zinc-200 outline-none focus:border-[#38BDF8]/60"
            >
              <option value="7">近 7 天</option>
              <option value="all">全部时间</option>
            </select>

            <div className="relative min-w-[140px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="搜索任务名或报错…"
                className="w-full rounded-lg border border-white/[0.1] bg-[#08090E] py-1 pl-8 pr-2.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-[#38BDF8]/60"
              />
            </div>
          </div>

          {/* History List */}
          <div className="h-[282px] space-y-1.5 overflow-y-auto px-4 py-3 scrollbar-thin sm:px-5">
            {historyLoading ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-[#38BDF8]" />
                <span>正在加载历史记录…</span>
              </div>
            ) : !historyData || historyData.items.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                当前筛选条件下暂无历史任务记录
              </div>
            ) : (
              <>
                {historyData.items.map((item) => {
                  const meta = getTaskStatusMeta(item.status);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateToTask(item)}
                      title={item.errorMessage || undefined}
                      className="group w-full rounded-xl border border-white/[0.07] bg-[#0E1017]/80 px-3 py-2 text-left transition hover:border-[#E2B354]/45 hover:bg-[#141722]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                            第 {pad2(item.episodeNumber)} 集
                          </span>
                          <span className="truncate text-xs font-medium text-zinc-100">
                            {item.taskLabel}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-[10px] font-medium',
                              meta.badgeClass
                            )}
                          >
                            {meta.label}
                          </span>
                          <span className="hidden font-mono text-[11px] tabular-nums text-zinc-400 sm:inline">
                            {formatDateTimeShort(item.startedAt || item.queuedAt)}
                          </span>
                          {item.durationMs != null && (
                            <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                              {formatDurationMs(item.durationMs)}
                            </span>
                          )}
                        </div>
                      </div>
                      {item.errorMessage && (
                        <div className="mt-1 truncate text-[11px] text-rose-300/85">
                          {item.errorMessage}
                        </div>
                      )}
                    </button>
                  );
                })}

                {historyData.hasMore && (
                  <div className="pt-2 text-center">
                    <button
                      type="button"
                      disabled={historyLoadingMore}
                      onClick={() => void loadHistory(true, historyData.nextCursor)}
                      className="rounded-full border border-white/[0.15] bg-white/[0.05] px-4 py-1.5 text-xs text-zinc-200 transition hover:border-[#38BDF8]/50 hover:text-white disabled:opacity-50"
                    >
                      {historyLoadingMore ? '加载中…' : '加载更多'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Bottom Telemetry & Control Strip */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#0E1017]/90 px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums">
          <span className="text-zinc-400">
            今日完成{' '}
            <strong className="text-emerald-300">
              {snapshot?.todayStats.completed ?? 0}
            </strong>
          </span>
          <span className="text-zinc-600">|</span>
          <span className="text-zinc-400">
            失败{' '}
            <strong className="text-rose-300">
              {snapshot?.todayStats.failed ?? 0}
            </strong>
          </span>
          <span className="text-zinc-600">|</span>
          <span className="text-zinc-400">
            本批积分{' '}
            <strong className="text-[#F6DFA2]">
              {formatCreditsCents(batchSpentCents)}
            </strong>
            {budgetCapCents != null ? ` / ${formatCreditsCents(budgetCapCents)}` : ' / 不限'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {autopilot?.status === 'running' ? (
            <>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handlePause()}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/45 bg-amber-500/15 px-3.5 py-1.5 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-50"
              >
                <Pause className="h-3.5 w-3.5" />
                暂停
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/45 bg-rose-500/15 px-3.5 py-1.5 text-xs font-semibold text-rose-100 transition hover:bg-rose-500/25 disabled:opacity-50"
              >
                <Square className="h-3.5 w-3.5" />
                停止
              </button>
            </>
          ) : autopilot?.status === 'paused' ? (
            <>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleResume()}
                className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#E2B354] to-[#38BDF8] px-4 py-1.5 text-xs font-semibold text-[#060608] transition hover:brightness-110 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                一键续跑
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/45 bg-rose-500/15 px-3.5 py-1.5 text-xs font-semibold text-rose-100 transition hover:bg-rose-500/25 disabled:opacity-50"
              >
                <Square className="h-3.5 w-3.5" />
                停止
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onOpenConfig}
              className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#E2B354] via-[#F2D388] to-[#38BDF8] px-4 py-1.5 text-xs font-semibold text-[#060608] shadow-[0_8px_24px_-8px_rgba(56,189,248,0.65)] transition hover:brightness-110"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              启动自动流水线
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
