import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  History,
  Layers,
  Loader2,
  Lock,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Search,
  SkipForward,
  Square,
  Unlock,
  XCircle,
} from 'lucide-react';
import type {
  AgentRunRecord,
  AutopilotEpisodeState,
  AutopilotHistoryPage,
  AutopilotSlotKey,
  AutopilotStatus,
  EpisodeBrief,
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
  episodes?: EpisodeBrief[];
  snapshot: MissionControlSnapshot | null;
  onOpenConfig: () => void;
  onSnapshotChange?: (next: MissionControlSnapshot) => void;
  className?: string;
}

const SLOT_META: Array<{ key: AutopilotSlotKey; label: string }> = [
  { key: 'text', label: '编剧' },
  { key: 'image', label: '补图' },
  { key: 'video', label: '生片' },
  { key: 'postEdit', label: '剪映' },
  { key: 'ledger', label: '账本' },
];

const PIPELINE_SCHEMATIC = [
  { step: '01', name: '节拍策划', desc: '自动拍板' },
  { step: '02', name: '剧本 × 质检', desc: '双审闭环' },
  { step: '03', name: '分镜 ∥ 补图 ∥ 提示词', desc: '双轨并发' },
  { step: '04', name: '云端生片', desc: '单任务流式' },
  { step: '05', name: '剪映预装 ∥ 账本', desc: '自动解锁下集' },
];

function formatClock(iso?: string): string {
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
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return formatClock(iso);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${formatClock(iso)}`;
}

function formatCreditsCents(cents: number): string {
  const val = cents / 100;
  if (val === 0) return '0';
  if (Math.abs(val - Math.round(val)) < 0.01) return String(Math.round(val));
  return val.toFixed(1);
}

function formatEpisodeDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}秒`;
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return sec > 0 ? `${totalMin}分${String(sec).padStart(2, '0')}秒` : `${totalMin}分`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`;
}

function splitChronometerParts(ms: number): { hh: string | null; mm: string; ss: string } {
  const safeSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(safeSec / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;
  return {
    hh: hours > 0 ? String(hours).padStart(2, '0') : null,
    mm: String(mins).padStart(2, '0'),
    ss: String(secs).padStart(2, '0'),
  };
}

function getPipelineStatusMeta(status?: AutopilotStatus): {
  label: string;
  dotClass: string;
  textClass: string;
} {
  switch (status) {
    case 'running':
      return {
        label: '全自动运行中',
        dotClass: 'bg-[#38BDF8] shadow-[0_0_10px_rgba(56,189,248,0.95)] animate-pulse',
        textClass: 'text-[#BAE6FD]',
      };
    case 'paused':
      return {
        label: '已暂停',
        dotClass: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.85)]',
        textClass: 'text-amber-200',
      };
    case 'completed':
      return {
        label: '批次已完成',
        dotClass: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]',
        textClass: 'text-emerald-200',
      };
    case 'failed':
      return {
        label: '异常停止',
        dotClass: 'bg-rose-400 shadow-[0_0_8px_rgba(244,63,94,0.85)]',
        textClass: 'text-rose-200',
      };
    default:
      return {
        label: '待机就绪',
        dotClass: 'bg-[#E2B354]/85 shadow-[0_0_8px_rgba(226,179,84,0.7)]',
        textClass: 'text-zinc-300',
      };
  }
}

function getTaskStatusMeta(status: MissionControlTaskStatus): {
  label: string;
  dotClass: string;
  textClass: string;
} {
  switch (status) {
    case 'running':
      return { label: '执行中', dotClass: 'bg-[#38BDF8]', textClass: 'text-[#7DD3FC]' };
    case 'queued':
      return { label: '排队中', dotClass: 'bg-zinc-400', textClass: 'text-zinc-300' };
    case 'completed':
      return { label: '已完成', dotClass: 'bg-emerald-400', textClass: 'text-emerald-300' };
    case 'failed':
      return { label: '失败', dotClass: 'bg-rose-400', textClass: 'text-rose-300' };
    case 'interrupted':
      return { label: '已中断', dotClass: 'bg-amber-400', textClass: 'text-amber-200' };
    case 'cancelled':
      return { label: '已取消', dotClass: 'bg-zinc-500', textClass: 'text-zinc-400' };
    case 'paused_error':
      return { label: '异常暂停', dotClass: 'bg-rose-400', textClass: 'text-rose-200' };
    case 'paused_budget':
      return { label: '预算暂停', dotClass: 'bg-amber-400', textClass: 'text-amber-200' };
    default:
      return { label: status, dotClass: 'bg-zinc-400', textClass: 'text-zinc-300' };
  }
}

export const MissionControlPanel: React.FC<MissionControlPanelProps> = ({
  projectId,
  seasonId,
  episodes = [],
  snapshot,
  onOpenConfig,
  onSnapshotChange,
  className,
}) => {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const reducedMotion = usePrefersReducedMotion();

  const [tab, setTab] = useState<'live' | 'episodes' | 'history'>('live');
  const [epFilter, setEpFilter] = useState<'all' | 'active' | 'done'>('all');
  const [epQuery, setEpQuery] = useState<string>('');
  const [epNewestFirst, setEpNewestFirst] = useState<boolean>(true);
  const [scrollLocked, setScrollLocked] = useState<boolean>(Boolean(reducedMotion));
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [actionBusy, setActionBusy] = useState<boolean>(false);

  // Auto-scroll refs
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const hoverPauseRef = useRef<boolean>(false);
  const userInteractPauseUntilRef = useRef<number>(0);
  const scrollDirRef = useRef<1 | -1>(1);

  // Recent fallback feed for idle live board (so the flight board never looks like an empty black hole)
  const [recentFallback, setRecentFallback] = useState<MissionControlTaskItem[]>([]);
  // All project runs for accurate per-episode production duration (parallel-merged active time)
  const [projectRuns, setProjectRuns] = useState<AgentRunRecord[]>([]);

  // History tab state
  const [historyData, setHistoryData] = useState<AutopilotHistoryPage | null>(null);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState<boolean>(false);
  const [filterEpisodeKey, setFilterEpisodeKey] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [filterQuery, setFilterQuery] = useState<string>('');
  const [filterDays, setFilterDays] = useState<'7' | 'all'>('7');

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (reducedMotion) setScrollLocked(true);
  }, [reducedMotion]);

  // Stable signature that changes whenever tasks start/finish/fail or autopilot state updates
  const snapshotSyncKey = useMemo(() => {
    if (!snapshot) return '';
    const activeSig = snapshot.activeTasks.map((t) => `${t.id}:${t.status}`).join(',');
    const recentSig = snapshot.recentEvents.map((t) => `${t.id}:${t.status}`).join(',');
    return `${snapshot.autopilot.status}|${snapshot.autopilot.updatedAt}|${activeSig}|${recentSig}`;
  }, [snapshot]);

  // Fetch latest 12 historical records + project runs for per-episode duration calculation
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void api
      .listAutopilotHistory(projectId, { limit: 12 })
      .then((page) => {
        if (!cancelled) setRecentFallback(page.items);
      })
      .catch(() => {
        // silent fallback
      });
    void api
      .listAgentRuns({ projectId })
      .then((runs) => {
        if (!cancelled) setProjectRuns(runs);
      })
      .catch(() => {
        // silent fallback
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, snapshotSyncKey]);

  // Smooth auto vertical scroll inside the live flight board (pauses immediately on hover/wheel/touch)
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
        if (maxScroll > 12) {
          const speed = 20;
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
    async (append = false, cursor?: string | null, silent = false) => {
      if (!projectId) return;
      if (append) setHistoryLoadingMore(true);
      else if (!silent) setHistoryLoading(true);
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
            return { ...page, items: [...prev.items, ...page.items] };
          }
          return page;
        });
      } catch (err) {
        if (!silent) {
          pushToast({
            tone: 'error',
            title: '加载历史任务失败',
            description: err instanceof Error ? err.message : '请稍后重试',
          });
        }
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
      void loadHistory(false, null, false);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [tab, loadHistory]);

  // Silent live refresh for History tab whenever tasks start/finish while viewing History
  useEffect(() => {
    if (tab !== 'history' || !snapshotSyncKey) return;
    void loadHistory(false, null, true);
  }, [tab, snapshotSyncKey, loadHistory]);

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
      pushToast({ tone: 'success', title: `已重试第 ${pad2(ep.episodeNumber)} 集` });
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

  const handleRecoverInterrupted = async (item: MissionControlTaskItem) => {
    if (!item.runId) return;
    setActionBusy(true);
    try {
      const res = await api.recoverInterruptedRun(projectId, item.runId);
      pushToast({
        tone: res.action === 'manual_required' ? 'warn' : 'success',
        title:
          res.action === 'restarted'
            ? `已恢复第 ${pad2(item.episodeNumber)} 集任务`
            : res.action === 'cloud_recovered'
            ? '云端成片已拉回'
            : res.action === 'cloud_pending'
            ? '云端仍在生成中'
            : res.action === 'already_resolved'
            ? '已自动消警'
            : '请核对后操作',
        description: res.message,
      });
      await refreshSnapshot();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '恢复中断任务失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleDismissInterrupted = async (item: MissionControlTaskItem) => {
    if (!item.runId) return;
    setActionBusy(true);
    try {
      const next = await api.dismissInterruptedRun(projectId, item.runId);
      onSnapshotChange?.(next);
      pushToast({
        tone: 'info',
        title: `已忽略第 ${pad2(item.episodeNumber)} 集中断记录`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '忽略失败',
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

  const episodeFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const ep of autopilot?.episodes ?? []) {
      map.set(ep.episodeKey, `第 ${pad2(ep.episodeNumber)} 集`);
    }
    for (const item of [...recentFallback, ...(historyData?.items ?? [])]) {
      if (!map.has(item.episodeKey)) {
        map.set(item.episodeKey, `第 ${pad2(item.episodeNumber)} 集`);
      }
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [autopilot?.episodes, recentFallback, historyData?.items]);

  // Deduplicated live rows: running -> queued -> interrupted -> recent events -> fallback latest history
  const liveRows = useMemo(() => {
    const seen = new Set<string>();
    const pushUnique = (list: MissionControlTaskItem[], out: MissionControlTaskItem[]) => {
      for (const item of list) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
      }
    };
    const primary: MissionControlTaskItem[] = [];
    pushUnique(activeTasks, primary);
    pushUnique(queuedTasks, primary);
    pushUnique(interruptedRuns, primary);
    pushUnique(recentEvents, primary);

    const fallback: MissionControlTaskItem[] = [];
    if (primary.length < 6) {
      pushUnique(
        recentFallback.filter((item) => item.status !== 'interrupted'),
        fallback
      );
    }
    return { primary, fallback };
  }, [activeTasks, queuedTasks, interruptedRuns, recentEvents, recentFallback]);

  const liveCount = activeTasks.length + queuedTasks.length;

  // Per-episode merged active duration (deduplicates parallel tasks, excludes restart-inflated interrupted runs)
  const episodeDurationMap = useMemo(() => {
    const grouped = new Map<string, Array<{ start: number; end: number; rawMs: number }>>();
    const seenIds = new Set<string>();

    const ingest = (
      episodeKey: string,
      id: string,
      startIso: string | undefined,
      endIso: string | undefined,
      durationMs: number | undefined,
      isLiveRunning: boolean
    ) => {
      if (!episodeKey || seenIds.has(id) || !startIso) return;
      const start = Date.parse(startIso);
      if (Number.isNaN(start)) return;
      let end = isLiveRunning ? Math.max(start, nowTick) : NaN;
      if (!isLiveRunning) {
        if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
          end = start + durationMs;
        } else if (endIso) {
          const parsedEnd = Date.parse(endIso);
          if (!Number.isNaN(parsedEnd) && parsedEnd >= start) end = parsedEnd;
        }
      }
      if (!Number.isFinite(end) || end <= start) return;
      seenIds.add(id);
      const list = grouped.get(episodeKey) ?? [];
      list.push({ start, end, rawMs: end - start });
      grouped.set(episodeKey, list);
    };

    for (const t of activeTasks) {
      ingest(t.episodeKey, t.id, t.startedAt, undefined, undefined, true);
    }
    for (const r of projectRuns) {
      if (r.mode !== 'cli' || r.status === 'interrupted') continue;
      ingest(r.episodeKey, r.runId, r.startedAt, r.endedAt, r.durationMs, r.status === 'running');
    }

    const result = new Map<string, { activeMs: number; totalTaskMs: number; runCount: number }>();
    for (const [epKey, intervals] of grouped.entries()) {
      const sorted = [...intervals].sort((a, b) => a.start - b.start);
      let activeMs = 0;
      let totalTaskMs = 0;
      let curStart = sorted[0].start;
      let curEnd = sorted[0].end;
      for (const iv of sorted) {
        totalTaskMs += iv.rawMs;
        if (iv.start <= curEnd) {
          if (iv.end > curEnd) curEnd = iv.end;
        } else {
          activeMs += curEnd - curStart;
          curStart = iv.start;
          curEnd = iv.end;
        }
      }
      activeMs += curEnd - curStart;
      result.set(epKey, { activeMs, totalTaskMs, runCount: sorted.length });
    }
    return result;
  }, [projectRuns, activeTasks, nowTick]);

  // Per-episode pipeline progress view rows
  const episodeProgressRows = useMemo(() => {
    const activeByEp = new Map<string, MissionControlTaskItem[]>();
    for (const t of activeTasks) {
      const arr = activeByEp.get(t.episodeKey) ?? [];
      arr.push(t);
      activeByEp.set(t.episodeKey, arr);
    }
    const queuedByEp = new Map<string, MissionControlTaskItem[]>();
    for (const t of queuedTasks) {
      const arr = queuedByEp.get(t.episodeKey) ?? [];
      arr.push(t);
      queuedByEp.set(t.episodeKey, arr);
    }
    const autoEpByKey = new Map<string, AutopilotEpisodeState>();
    for (const e of autopilot?.episodes ?? []) {
      autoEpByKey.set(e.episodeKey, e);
    }

    type StagePillState = 'done' | 'running' | 'warn' | 'pending';
    const q = epQuery.trim().toLowerCase();

    const rows = episodes.map((ep) => {
      const s = ep.stepStatuses;
      const epActive = activeByEp.get(ep.episodeKey) ?? [];
      const epQueued = queuedByEp.get(ep.episodeKey) ?? [];
      const autoEp = autoEpByKey.get(ep.episodeKey);

      const hasRunning = (pred: (t: MissionControlTaskItem) => boolean) => epActive.some(pred);
      const beatRunning = hasRunning((t) => t.targetNodeId === 'beat');
      const scriptRunning = hasRunning((t) => t.targetNodeId === 'script-qa');
      const sbRunning = hasRunning((t) => t.targetNodeId.startsWith('shot:'));
      const promptRunning = hasRunning((t) => t.targetNodeId.startsWith('prompt:'));
      const videoRunning = hasRunning((t) => t.taskCategory === 'video');
      const postRunning = hasRunning((t) => t.taskCategory === 'postEdit');
      const ledgerRunning = hasRunning((t) => t.taskCategory === 'ledger');

      const beatDone = s[0] === 'completed';
      const scriptDone = s[1] === 'completed' && s[2] === 'completed';
      const sbDone = s[3] === 'completed' && ep.storyboardAssetReady !== false;
      const promptDone = s[4] === 'completed';
      const videoTotal = ep.videoTotalCount ?? 0;
      const videoReady = ep.videoReadyCount ?? 0;
      const videoDone = videoTotal > 0 ? videoReady >= videoTotal : ep.hasVideoClip;
      const postDone = Boolean(ep.postEditReady);
      const ledgerDone = s[5] === 'completed';

      const allDone = beatDone && scriptDone && sbDone && promptDone && videoDone && postDone && ledgerDone;

      const stageState = (
        running: boolean,
        done: boolean,
        warn: boolean
      ): StagePillState => (running ? 'running' : done ? 'done' : warn ? 'warn' : 'pending');

      const stages: Array<{
        key: string;
        label: string;
        state: StagePillState;
        targetNodeId: string;
      }> = [
        {
          key: 'beat',
          label: '节拍',
          state: stageState(beatRunning, beatDone, s[0] === 'waiting_gate'),
          targetNodeId: 'beat',
        },
        {
          key: 'script',
          label: '剧本',
          state: stageState(scriptRunning, scriptDone, s[2] === 'blocked_circuit' || s[1] === 'in_progress' || s[2] === 'in_progress'),
          targetNodeId: 'script-qa',
        },
        {
          key: 'sb',
          label: s[3] === 'completed' && ep.storyboardAssetReady === false ? '补图' : '分镜',
          state: stageState(sbRunning, sbDone, s[3] === 'completed' && ep.storyboardAssetReady === false),
          targetNodeId: 'shot:__empty__',
        },
        {
          key: 'prompt',
          label: '提示词',
          state: stageState(promptRunning, promptDone, s[4] === 'in_progress'),
          targetNodeId: 'prompt:__empty__',
        },
        {
          key: 'video',
          label: videoTotal > 0 ? `生片 ${videoReady}/${videoTotal}` : '生片',
          state: stageState(videoRunning, videoDone, videoReady > 0 && videoReady < videoTotal),
          targetNodeId: videoTotal > 0 ? 'video:01' : 'prompt:__empty__',
        },
        {
          key: 'post',
          label: '剪映',
          state: stageState(postRunning, postDone, videoDone && !postDone),
          targetNodeId: 'archive',
        },
        {
          key: 'ledger',
          label: '账本',
          state: stageState(ledgerRunning, ledgerDone, scriptDone && !ledgerDone),
          targetNodeId: 'archive',
        },
      ];

      // Determine headline status & default jump node
      let statusTone: 'running' | 'paused' | 'done' | 'idle' = 'idle';
      let statusText = '';
      let defaultNodeId = 'beat';
      if (epActive.length > 0) {
        statusTone = 'running';
        const first = epActive[0];
        const pct = first.percent != null ? ` ${Math.round(first.percent)}%` : '';
        statusText =
          epActive.length > 1
            ? `${first.taskLabel} 等 ${epActive.length} 项并发中`
            : `${first.taskLabel}${pct}`;
        defaultNodeId = first.targetNodeId;
      } else if (autoEp && (autoEp.status === 'paused_error' || autoEp.status === 'paused_budget')) {
        statusTone = 'paused';
        statusText =
          autoEp.status === 'paused_budget'
            ? '预算上限暂停'
            : autoEp.lastError || '执行异常暂停';
        defaultNodeId = epQueued[0]?.targetNodeId ?? 'archive';
      } else if (allDone) {
        statusTone = 'done';
        statusText = '全链路已成片';
        defaultNodeId = 'archive';
      } else if (!beatDone) {
        statusText = s[0] === 'waiting_gate' ? '待拍板节拍' : '待策划节拍';
        defaultNodeId = 'beat';
      } else if (!scriptDone) {
        statusText = s[2] === 'blocked_circuit' ? '质检熔断待处理' : s[1] === 'completed' ? '待独立质检' : '待撰写剧本';
        defaultNodeId = 'script-qa';
      } else if (!sbDone) {
        statusText = s[3] === 'completed' ? '待补齐缺失资产图' : '待拆解 3D 分镜';
        defaultNodeId = 'shot:__empty__';
      } else if (!promptDone) {
        statusText = '待编译视频提示词';
        defaultNodeId = 'prompt:__empty__';
      } else if (!videoDone) {
        statusText =
          videoTotal > 0 ? `待生片（已出 ${videoReady}/${videoTotal}）` : '待生成视频底片';
        defaultNodeId = 'video:01';
      } else if (!postDone) {
        statusText = '底片已齐 · 待预装剪映';
        defaultNodeId = 'archive';
      } else {
        statusText = '待回写定稿账本';
        defaultNodeId = 'archive';
      }

      const doneCount = stages.filter((st) => st.state === 'done').length;
      const activePctAvg =
        epActive.length > 0
          ? epActive.reduce((sum, t) => sum + (t.percent ?? 28), 0) / epActive.length / 100
          : 0;
      const overallPercent = allDone
        ? 100
        : Math.min(98, Math.max(6, Math.round(((doneCount + activePctAvg) / stages.length) * 100)));
      const primaryActiveDetail = epActive[0]?.detail;
      const stagePercentMap = new Map<string, number>();
      for (const t of epActive) {
        if (t.percent == null) continue;
        const pVal = Math.round(t.percent);
        const key =
          t.targetNodeId === 'beat'
            ? 'beat'
            : t.targetNodeId === 'script-qa'
            ? 'script'
            : t.targetNodeId.startsWith('shot:')
            ? 'sb'
            : t.targetNodeId.startsWith('prompt:')
            ? 'prompt'
            : t.taskCategory === 'video'
            ? 'video'
            : t.taskCategory === 'postEdit'
            ? 'post'
            : t.taskCategory === 'ledger'
            ? 'ledger'
            : '';
        if (key && (!stagePercentMap.has(key) || pVal > stagePercentMap.get(key)!)) {
          stagePercentMap.set(key, pVal);
        }
      }

      return {
        ep,
        autoEp,
        stages,
        allDone,
        isRunning: epActive.length > 0,
        activeCount: epActive.length,
        overallPercent,
        primaryActiveDetail,
        stagePercentMap,
        statusTone,
        statusText,
        defaultNodeId,
      };
    });

    const filtered = rows.filter((r) => {
      if (epFilter === 'active' && r.allDone) return false;
      if (epFilter === 'done' && !r.allDone) return false;
      if (!q) return true;
      const num = String(r.ep.episodeNumber);
      const padNum = pad2(r.ep.episodeNumber);
      return (
        num.includes(q) ||
        padNum.includes(q) ||
        `第${num}集`.includes(q) ||
        `第${padNum}集`.includes(q) ||
        r.ep.title.toLowerCase().includes(q) ||
        r.statusText.toLowerCase().includes(q)
      );
    });

    filtered.sort((a, b) =>
      epNewestFirst
        ? b.ep.episodeNumber - a.ep.episodeNumber
        : a.ep.episodeNumber - b.ep.episodeNumber
    );
    return filtered;
  }, [episodes, activeTasks, queuedTasks, autopilot?.episodes, epFilter, epQuery, epNewestFirst]);
  const budgetCapCents =
    autopilot?.config?.maxBatchCredits != null
      ? autopilot.config.maxBatchCredits * 100
      : null;
  const batchSpentCents = autopilot?.batchSpentCreditsCents ?? 0;
  const isRunning = autopilot?.status === 'running';

  const renderTaskRow = (item: MissionControlTaskItem, muted = false) => {
    const isTaskRunning = item.status === 'running';
    const isQueued = item.status === 'queued';
    const isInterrupted = item.status === 'interrupted';
    const isFail = item.status === 'failed' || item.status === 'paused_error';
    const isBudget = item.status === 'paused_budget';
    const isDone = item.status === 'completed';

    const pct = Math.max(4, Math.min(100, Math.round(item.percent ?? 12)));
    const startMs = item.startedAt ? new Date(item.startedAt).getTime() : NaN;
    const elapsed =
      isTaskRunning && Number.isFinite(startMs) && startMs > 0
        ? Math.max(0, nowTick - startMs)
        : item.durationMs;
    const meta = getTaskStatusMeta(item.status);

    const showInterruptActions = !muted && isInterrupted && Boolean(item.runId);

    return (
      <div
        key={item.id}
        role="button"
        tabIndex={0}
        onClick={() => navigateToTask(item)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            navigateToTask(item);
          }
        }}
        title={item.errorMessage || item.detail || `${item.episodeId} · ${item.taskLabel}`}
        className={cn(
          'group relative grid w-full cursor-pointer grid-cols-12 items-center gap-3 rounded-lg border px-3 py-2 text-left transition duration-150',
          isTaskRunning
            ? 'border-[#38BDF8]/30 bg-gradient-to-r from-[#38BDF8]/[0.09] via-[#0E131F]/80 to-transparent hover:border-[#E2B354]/50'
            : isFail
            ? 'border-rose-400/25 bg-rose-500/[0.06] hover:border-rose-400/45'
            : isInterrupted || isBudget
            ? 'border-amber-400/25 bg-amber-500/[0.06] hover:border-amber-400/45'
            : muted
            ? 'border-transparent bg-white/[0.015] hover:border-white/[0.1] hover:bg-white/[0.04]'
            : 'border-white/[0.05] bg-white/[0.025] hover:border-[#E2B354]/35 hover:bg-white/[0.05]'
        )}
      >
        {/* Left hover laser edge */}
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-y-1.5 left-0 w-[2px] rounded-full transition-opacity',
            isTaskRunning
              ? 'bg-[#38BDF8] opacity-100'
              : isFail
              ? 'bg-rose-400 opacity-100'
              : isInterrupted || isBudget
              ? 'bg-amber-400 opacity-100'
              : 'bg-[#E2B354] opacity-0 group-hover:opacity-100'
          )}
        />

        {/* Col 1: Status */}
        <div className="col-span-3 flex items-center gap-1.5 sm:col-span-2 lg:col-span-1">
          {isTaskRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#38BDF8]" />
          ) : isDone ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400/90" />
          ) : isFail ? (
            <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          ) : isInterrupted || isBudget ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          ) : (
            <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          )}
          <span className={cn('truncate text-[11px] font-medium', meta.textClass)}>
            {meta.label}
          </span>
        </div>

        {/* Col 2: Episode */}
        <div className="col-span-3 sm:col-span-2 lg:col-span-1">
          <span
            className={cn(
              'inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
              isTaskRunning
                ? 'bg-[#E2B354]/20 text-[#FFF0C2]'
                : 'bg-white/[0.06] text-zinc-200 group-hover:text-white'
            )}
          >
            第 {pad2(item.episodeNumber)} 集
          </span>
        </div>

        {/* Col 3: Task Name */}
        <div className="col-span-6 min-w-0 sm:col-span-4 lg:col-span-3">
          <div
            className={cn(
              'truncate text-xs font-medium',
              muted ? 'text-zinc-300 group-hover:text-white' : 'text-zinc-100 group-hover:text-white'
            )}
          >
            {item.taskLabel}
          </div>
        </div>

        {/* Col 4: Progress / Status Detail */}
        <div className="hidden min-w-0 lg:col-span-3 lg:block">
          {isTaskRunning ? (
            <div className="flex items-center gap-2.5">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#38BDF8] to-[#E2B354] transition-all duration-500"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="w-8 shrink-0 font-mono text-[11px] tabular-nums text-[#BAE6FD]">
                {pct}%
              </span>
              <span className="max-w-[140px] truncate text-[11px] text-zinc-400">
                {item.detail || '执行中'}
              </span>
            </div>
          ) : isQueued ? (
            <span className="inline-flex max-w-full items-center truncate rounded-full border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[11px] text-zinc-300">
              {item.waitingReason || '排队等待空闲槽位'}
            </span>
          ) : item.errorMessage ? (
            <span className="block truncate text-[11px] text-rose-300/85">
              {item.errorMessage}
            </span>
          ) : isInterrupted ? (
            <span className="block truncate text-[11px] text-amber-200/85">
              {item.remoteTaskId
                ? '云端任务号已记录 · 可自动续查拉片'
                : item.taskCategory === 'video'
                ? '中断时未回传任务号 · 防重复扣费请核对或忽略'
                : '服务重启前中断 · 支持立即自动恢复'}
            </span>
          ) : (
            <span className="block truncate text-[11px] text-zinc-500">
              {item.episodeTitle && item.episodeTitle !== item.episodeId
                ? item.episodeTitle
                : '已完成归档 · 点击直达节点'}
            </span>
          )}
        </div>

        {/* Col 5: Start Time */}
        <div className="hidden font-mono text-[11px] tabular-nums text-zinc-400 sm:col-span-2 sm:block lg:col-span-2">
          {formatDateTimeShort(item.startedAt || item.queuedAt)}
        </div>

        {/* Col 6: Elapsed & Actions / Jump */}
        <div className="hidden items-center justify-end gap-1.5 font-mono text-[11px] tabular-nums sm:col-span-2 sm:flex lg:col-span-2">
          {showInterruptActions ? (
            <>
              {item.canAutoRecover && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRecoverInterrupted(item);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[#E2B354]/50 bg-[#E2B354]/15 px-2 py-0.5 font-sans text-[11px] font-medium text-[#FFF0C2] transition hover:bg-[#E2B354]/28 disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  {item.remoteTaskId ? '续查' : '恢复'}
                </button>
              )}
              <button
                type="button"
                disabled={actionBusy}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleDismissInterrupted(item);
                }}
                className="inline-flex items-center rounded-full border border-white/[0.14] bg-white/[0.05] px-2 py-0.5 font-sans text-[11px] text-zinc-300 transition hover:border-white/30 hover:text-white disabled:opacity-50"
              >
                忽略
              </button>
            </>
          ) : (
            <>
              {isTaskRunning && elapsed != null && elapsed > 0 ? (() => {
                const clock = splitChronometerParts(elapsed);
                return (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-[#38BDF8]/45 bg-[#040A14]/95 px-2 py-0.5 shadow-[inset_0_1px_3px_rgba(0,0,0,0.85),0_0_14px_-6px_rgba(56,189,248,0.75)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#38BDF8] shadow-[0_0_6px_#38BDF8]" />
                    <span className="font-mono text-[11px] font-semibold tracking-[0.06em] tabular-nums text-[#F0F9FF]">
                      {clock.hh !== null && (
                        <>
                          <span>{clock.hh}</span>
                          <span className="telemetry-colon-blink mx-[0.5px] text-[#38BDF8]">:</span>
                        </>
                      )}
                      <span>{clock.mm}</span>
                      <span className="telemetry-colon-blink mx-[0.5px] text-[#38BDF8]">:</span>
                      <span className="text-[#7DD3FC]">{clock.ss}</span>
                    </span>
                  </span>
                );
              })() : (
                <span className="text-zinc-500">
                  {isInterrupted
                    ? '—'
                    : elapsed != null && elapsed > 0
                    ? formatDurationMs(elapsed)
                    : '—'}
                </span>
              )}
              <ArrowUpRight className="h-3.5 w-3.5 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#F6DFA2]" />
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className={cn(
        'relative flex flex-col overflow-hidden rounded-2xl border border-white/[0.09] bg-[#080A10]/82 shadow-[0_24px_64px_-24px_rgba(0,0,0,0.92),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl',
        className
      )}
    >
      {/* Subtle 4-Corner Aerospace HUD Reticles */}
      <span aria-hidden="true" className="pointer-events-none absolute left-0 top-0 h-3 w-3 rounded-tl-2xl border-l border-t border-[#E2B354]/45" />
      <span aria-hidden="true" className="pointer-events-none absolute right-0 top-0 h-3 w-3 rounded-tr-2xl border-r border-t border-[#E2B354]/45" />
      <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 h-3 w-3 rounded-bl-2xl border-b border-l border-white/20" />
      <span aria-hidden="true" className="pointer-events-none absolute bottom-0 right-0 h-3 w-3 rounded-br-2xl border-b border-r border-white/20" />

      {/* Center Top Hairline Beam */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px"
        style={{
          background: isRunning
            ? 'linear-gradient(90deg, transparent 8%, rgba(56,189,248,0.75) 35%, rgba(226,179,84,0.85) 50%, rgba(56,189,248,0.75) 65%, transparent 92%)'
            : 'linear-gradient(90deg, transparent 12%, rgba(226,179,84,0.55) 50%, transparent 88%)',
        }}
      />

      {/* Unified Single-Row Command Header (Title + Inline 5-Lane Slots + Tabs + Primary Action) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] bg-white/[0.02] px-4 py-2.5 sm:px-5">
        {/* Left: Title + Status + Inline Compute Lanes */}
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Radio
              className={cn(
                'h-4 w-4 shrink-0',
                isRunning ? 'text-[#38BDF8]' : 'text-[#E2B354]'
              )}
            />
            <h2 className="font-display text-sm font-semibold tracking-[0.06em] text-white">
              任务生产大厅
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.09] bg-black/35 px-2 py-0.5 text-[11px]">
              <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dotClass)} />
              <span className={statusMeta.textClass}>{statusMeta.label}</span>
            </span>
          </div>

          <div className="hidden h-3.5 w-px bg-white/[0.1] xl:block" />

          {/* Inline Minimal Compute Lanes */}
          <div className="hidden items-center gap-1.5 lg:flex">
            {SLOT_META.map((slot) => {
              const snap = snapshot?.slots?.[slot.key] ?? {
                used: 0,
                max: slot.key === 'video' ? 4 : slot.key === 'postEdit' || slot.key === 'ledger' ? 1 : 2,
              };
              const busy = snap.used > 0;
              return (
                <span
                  key={slot.key}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] tabular-nums transition',
                    busy
                      ? 'border-[#38BDF8]/40 bg-[#38BDF8]/12 text-[#BAE6FD]'
                      : 'border-white/[0.06] bg-white/[0.02] text-zinc-400'
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      busy ? 'animate-pulse bg-[#38BDF8]' : 'bg-zinc-600'
                    )}
                  />
                  <span className="font-sans text-[11px]">{slot.label}</span>
                  <span className={busy ? 'font-semibold text-white' : 'text-zinc-500'}>
                    {snap.used}/{snap.max}
                  </span>
                </span>
              );
            })}
          </div>
        </div>

        {/* Right: Tabs + Lock + Primary Pipeline Control */}
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-full border border-white/[0.09] bg-black/45 p-0.5">
            <button
              type="button"
              onClick={() => setTab('live')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition',
                tab === 'live'
                  ? 'bg-white/[0.12] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <span>实时滚动</span>
              {liveCount > 0 && (
                <span className="rounded-full bg-[#38BDF8]/25 px-1.5 font-mono text-[10px] tabular-nums text-[#BAE6FD]">
                  {liveCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('episodes')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition',
                tab === 'episodes'
                  ? 'bg-white/[0.12] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <Layers className="h-3 w-3" />
              <span>分集进度</span>
              {episodes.length > 0 && (
                <span className="rounded-full bg-white/[0.08] px-1.5 font-mono text-[10px] tabular-nums text-zinc-300">
                  {episodes.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition',
                tab === 'history'
                  ? 'bg-white/[0.12] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <History className="h-3 w-3" />
              <span>历史记录</span>
            </button>
          </div>

          {tab === 'live' && (
            <button
              type="button"
              onClick={() => setScrollLocked((v) => !v)}
              title={scrollLocked ? '已锁定视图（点击开启自动滚动）' : '自动滚动中（点击锁定视图）'}
              className={cn(
                'inline-flex h-7 w-7 items-center justify-center rounded-full border transition',
                scrollLocked
                  ? 'border-[#E2B354]/45 bg-[#E2B354]/12 text-[#F6DFA2]'
                  : 'border-white/[0.1] bg-white/[0.03] text-zinc-400 hover:border-white/[0.22] hover:text-zinc-100'
              )}
            >
              {scrollLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
            </button>
          )}

          {/* Primary Pipeline Action right in header — always visible above the fold */}
          {isRunning ? (
            <>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handlePause()}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/12 px-3 py-1 text-xs font-medium text-amber-200 transition hover:bg-amber-500/22 disabled:opacity-50"
              >
                <Pause className="h-3 w-3" />
                暂停
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/35 bg-rose-500/10 px-3 py-1 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Square className="h-3 w-3" />
                停止
              </button>
            </>
          ) : autopilot?.status === 'paused' ? (
            <>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleResume()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#E2B354]/60 bg-[#E2B354]/20 px-3.5 py-1 text-xs font-semibold text-[#FFF0C2] transition hover:bg-[#E2B354]/30 disabled:opacity-50"
              >
                <Play className="h-3 w-3 fill-current" />
                一键续跑
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.04] px-2.5 py-1 text-xs text-zinc-300 transition hover:border-rose-400/40 hover:text-rose-200 disabled:opacity-50"
              >
                停止
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onOpenConfig}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E2B354]/55 bg-[#E2B354]/14 px-3.5 py-1 text-xs font-semibold text-[#FFF0C2] shadow-[0_0_20px_-8px_rgba(226,179,84,0.75)] transition hover:border-[#E2B354]/85 hover:bg-[#E2B354]/24 active:scale-[0.98]"
            >
              <Play className="h-3 w-3 fill-current text-[#E2B354]" />
              启动自动流水线
            </button>
          )}
        </div>
      </div>

      {/* Inline Paused Episode Action Strip (only shown when batch/episode needs explicit intervention) */}
      {(pausedEpisodes.length > 0 || (autopilot?.status === 'paused' && autopilot.pauseReason)) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/20 bg-amber-500/[0.06] px-4 py-2 text-xs sm:px-5">
          <div className="flex min-w-0 items-center gap-2 text-amber-100">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate">
              {pausedEpisodes.length > 0
                ? pausedEpisodes
                    .map(
                      (ep) =>
                        `第 ${pad2(ep.episodeNumber)} 集${
                          ep.status === 'paused_budget' ? '触及预算上限' : `：${ep.lastError || '执行异常暂停'}`
                        }`
                    )
                    .join('；')
                : autopilot?.pauseReason}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {pausedEpisodes.slice(0, 2).map((ep) => (
              <React.Fragment key={ep.episodeKey}>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleRetryEpisode(ep)}
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] text-emerald-200 hover:bg-emerald-500/22"
                >
                  <RotateCcw className="h-3 w-3" />
                  重试第{pad2(ep.episodeNumber)}集
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleSkipEpisode(ep)}
                  className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.05] px-2 py-0.5 text-[11px] text-zinc-200 hover:bg-white/[0.12]"
                >
                  <SkipForward className="h-3 w-3" />
                  接管
                </button>
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      {/* Body: Wide Flight-Board Live Feed vs History Search */}
      {tab === 'live' ? (
        <div className="flex flex-col">
          {/* Crisp 6-Column Flight-Board Header */}
          <div className="grid grid-cols-12 items-center gap-3 border-b border-white/[0.06] bg-black/25 px-5 py-1.5 text-[11px] tracking-[0.06em] text-zinc-500">
            <span className="col-span-3 sm:col-span-2 lg:col-span-1">状态</span>
            <span className="col-span-3 sm:col-span-2 lg:col-span-1">剧集</span>
            <span className="col-span-6 sm:col-span-4 lg:col-span-3">生产任务</span>
            <span className="hidden lg:col-span-3 lg:block">进度 / 状态说明</span>
            <span className="hidden sm:col-span-2 sm:block lg:col-span-2">开始时间</span>
            <span className="hidden text-right sm:col-span-2 sm:block lg:col-span-2">耗时</span>
          </div>

          <div className="relative">
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-3 bg-gradient-to-b from-[#080A10]/90 to-transparent" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-4 bg-gradient-to-t from-[#080A10]/90 to-transparent" />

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
              className="h-[214px] space-y-1.5 overflow-y-auto px-3 py-2.5 scrollbar-thin sm:px-4"
            >
              {liveRows.primary.length === 0 && liveRows.fallback.length === 0 ? (
                /* Sleek 5-Stage Pipeline Schematic for Brand-New Empty Projects */
                <div className="flex h-full flex-col justify-center px-3">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                    {PIPELINE_SCHEMATIC.map((node, idx) => (
                      <div
                        key={node.step}
                        className="relative rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-3"
                      >
                        <div className="flex items-center justify-between font-mono text-[10px] text-[#E2B354]/80">
                          <span>阶段 {node.step}</span>
                          {idx < PIPELINE_SCHEMATIC.length - 1 && (
                            <span className="text-zinc-600">→</span>
                          )}
                        </div>
                        <div className="mt-1 text-xs font-semibold text-zinc-100">
                          {node.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500">{node.desc}</div>
                      </div>
                    ))}
                  </div>
                  <p className="mt-3 text-center text-xs text-zinc-500">
                    全自动流水线已就绪 · 点击右上角「启动自动流水线」开启无人值守生产
                  </p>
                </div>
              ) : (
                <>
                  {liveRows.primary.map((item) => renderTaskRow(item, false))}

                  {liveRows.fallback.length > 0 && (
                    <>
                      <div className="flex items-center gap-2 px-1 pt-1 text-[10px] tracking-[0.08em] text-zinc-500">
                        <span className="h-px flex-1 bg-white/[0.06]" />
                        <span>近期生产轨迹 · 点击可直达对应节点</span>
                        <span className="h-px flex-1 bg-white/[0.06]" />
                      </div>
                      {liveRows.fallback.map((item) => renderTaskRow(item, true))}
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      ) : tab === 'episodes' ? (
        /* Per-Episode Pipeline Progress Matrix */
        <div className="flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-black/25 px-4 py-2 sm:px-5">
            <div className="flex items-center gap-1.5">
              {(
                [
                  ['all', `全部 ${episodes.length}`],
                  ['active', '进行中'],
                  ['done', '已成片'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setEpFilter(val)}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition',
                    epFilter === val
                      ? 'border-[#E2B354]/50 bg-[#E2B354]/15 text-[#FFF0C2]'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  {label}
                </button>
              ))}

              <button
                type="button"
                onClick={() => setEpNewestFirst((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-0.5 text-[11px] text-zinc-300 transition hover:border-white/20 hover:text-white"
              >
                <ArrowUpDown className="h-3 w-3" />
                {epNewestFirst ? '最新在前' : '集号正序'}
              </button>
            </div>

            <div className="relative w-full max-w-[240px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={epQuery}
                onChange={(e) => setEpQuery(e.target.value)}
                placeholder="检索集号、标题或进度…"
                className="w-full rounded-lg border border-white/[0.1] bg-[#06070B] py-1 pl-8 pr-2.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-[#E2B354]/55"
              />
            </div>
          </div>

          <div className="h-[200px] space-y-1.5 overflow-y-auto px-3 py-2.5 scrollbar-thin sm:px-4">
            {episodeProgressRows.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                当前筛选条件下暂无剧集
              </div>
            ) : (
              episodeProgressRows.map((row) => {
                const {
                  ep,
                  autoEp,
                  stages,
                  isRunning: epIsRunning,
                  overallPercent,
                  primaryActiveDetail,
                  stagePercentMap,
                  statusTone,
                  statusText,
                  defaultNodeId,
                } = row;
                const cleanTitle =
                  ep.title && ep.title !== ep.episodeId && ep.title !== `第 ${pad2(ep.episodeNumber)} 集`
                    ? ep.title
                    : '未命名剧集';
                const goEpNode = (nodeId: string) => {
                  const base = episodeRoute(projectId, seasonId, ep.episodeId);
                  navigate(`${base}?node=${encodeURIComponent(nodeId)}`);
                };

                return (
                  <div
                    key={ep.episodeKey}
                    role="button"
                    tabIndex={0}
                    onClick={() => goEpNode(defaultNodeId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        goEpNode(defaultNodeId);
                      }
                    }}
                    className={cn(
                      'group relative overflow-hidden rounded-xl border px-3.5 py-2.5 text-left transition duration-200',
                      epIsRunning
                        ? 'border-[#38BDF8]/45 bg-gradient-to-r from-[#0B1A2D]/95 via-[#0B111E]/92 to-[#090B11]/90 shadow-[0_10px_28px_-14px_rgba(56,189,248,0.6),inset_0_1px_0_rgba(125,211,252,0.14)] hover:border-[#38BDF8]/70'
                        : statusTone === 'paused'
                        ? 'border-rose-400/30 bg-gradient-to-r from-rose-500/[0.08] via-[#120B10]/85 to-transparent hover:border-rose-400/50'
                        : 'border-white/[0.06] bg-white/[0.02] hover:border-[#E2B354]/40 hover:bg-white/[0.045]'
                    )}
                  >
                    {/* Left Vertical Live Telemetry Rail */}
                    {epIsRunning && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-gradient-to-b from-[#38BDF8] via-[#7DD3FC] to-[#E2B354] shadow-[0_0_12px_rgba(56,189,248,0.9)]"
                      />
                    )}

                    {/* Bottom Live Progress Beam */}
                    {epIsRunning && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-white/[0.05]"
                      >
                        <div
                          className="relative h-full overflow-hidden bg-gradient-to-r from-[#38BDF8] via-[#7DD3FC] to-[#E2B354] transition-all duration-700"
                          style={{ width: `${overallPercent}%` }}
                        >
                          {!reducedMotion && (
                            <span className="telemetry-beam-shimmer absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/75 to-transparent" />
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2.5 lg:flex-nowrap">
                      {/* Episode Badge + Title */}
                      <div className="flex min-w-0 items-center gap-2 lg:w-[218px] lg:shrink-0">
                        <span
                          className={cn(
                            'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                            epIsRunning
                              ? 'border-[#38BDF8]/45 bg-[#38BDF8]/18 text-[#E0F2FE] shadow-[0_0_14px_-6px_rgba(56,189,248,0.85)]'
                              : row.allDone
                              ? 'border-emerald-400/20 bg-emerald-500/12 text-emerald-300'
                              : 'border-white/[0.08] bg-white/[0.06] text-zinc-200'
                          )}
                        >
                          {epIsRunning && (
                            <span className="relative flex h-2 w-2 shrink-0">
                              {!reducedMotion && (
                                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#38BDF8] opacity-75" />
                              )}
                              <span className="relative inline-flex h-2 w-2 rounded-full bg-[#7DD3FC] shadow-[0_0_6px_#38BDF8]" />
                            </span>
                          )}
                          <span>第 {pad2(ep.episodeNumber)} 集</span>
                        </span>
                        <span
                          className={cn(
                            'truncate text-xs font-medium',
                            epIsRunning
                              ? 'text-white'
                              : 'text-zinc-200 group-hover:text-white'
                          )}
                          title={cleanTitle}
                        >
                          {cleanTitle}
                        </span>
                      </div>

                      {/* 7-Node Interactive Pipeline Track */}
                      <div className="flex flex-wrap items-center gap-1 lg:flex-1">
                        {stages.map((st, idx) => {
                          const stagePct = st.state === 'running' ? stagePercentMap.get(st.key) : undefined;
                          const nextStage = stages[idx + 1];
                          const connectorDone = st.state === 'done' && nextStage?.state === 'done';
                          const connectorIntoLive =
                            (st.state === 'done' && nextStage?.state === 'running') ||
                            st.state === 'running';
                          return (
                            <React.Fragment key={st.key}>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  goEpNode(st.targetNodeId);
                                }}
                                title={`直达第 ${pad2(ep.episodeNumber)} 集 · ${st.label}${stagePct != null ? `（${stagePct}%）` : ''}`}
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition hover:brightness-125',
                                  st.state === 'running'
                                    ? 'border-[#38BDF8]/75 bg-gradient-to-r from-[#38BDF8]/28 via-[#0EA5E9]/22 to-[#38BDF8]/15 text-white shadow-[0_0_16px_-4px_rgba(56,189,248,0.85)] ring-1 ring-[#38BDF8]/30'
                                    : st.state === 'done'
                                    ? 'border-emerald-400/25 bg-emerald-500/[0.1] text-emerald-300/95'
                                    : st.state === 'warn'
                                    ? 'border-amber-400/40 bg-amber-500/12 text-amber-200'
                                    : 'border-white/[0.07] bg-white/[0.02] text-zinc-500'
                                )}
                              >
                                {st.state === 'running' ? (
                                  <Loader2 className="h-2.5 w-2.5 animate-spin text-[#7DD3FC]" />
                                ) : st.state === 'done' ? (
                                  <Check className="h-2.5 w-2.5 text-emerald-400" />
                                ) : (
                                  <span
                                    className={cn(
                                      'h-1.5 w-1.5 rounded-full',
                                      st.state === 'warn' ? 'bg-amber-400' : 'bg-zinc-600'
                                    )}
                                  />
                                )}
                                <span className="font-mono text-[11px] tabular-nums">{st.label}</span>
                                {stagePct != null && (
                                  <span className="rounded bg-[#38BDF8]/25 px-1 font-mono text-[10px] font-semibold tabular-nums text-[#E0F2FE]">
                                    {stagePct}%
                                  </span>
                                )}
                              </button>
                              {idx < stages.length - 1 && (
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    'hidden h-[1.5px] w-2 rounded-full xl:inline-block',
                                    connectorIntoLive
                                      ? 'bg-gradient-to-r from-emerald-400/60 to-[#38BDF8]/90 shadow-[0_0_6px_rgba(56,189,248,0.65)]'
                                      : connectorDone
                                      ? 'bg-emerald-400/40'
                                      : 'bg-white/[0.09]'
                                  )}
                                />
                              )}
                            </React.Fragment>
                          );
                        })}
                      </div>

                      {/* Episode Live Chronometer + Current Status + Quick Action */}
                      <div className="flex shrink-0 items-center justify-end gap-2.5 lg:w-[320px]">
                        {(() => {
                          const dur = episodeDurationMap.get(ep.episodeKey);
                          const activeMs = dur?.activeMs ?? 0;
                          const durTip = dur
                            ? `本集实际生产耗时 ${formatEpisodeDuration(dur.activeMs)}（并发已去重）· 累计任务工时 ${formatEpisodeDuration(dur.totalTaskMs)} · 共 ${dur.runCount} 次任务`
                            : '暂无有效执行耗时记录';
                          if (epIsRunning) {
                            const clock = splitChronometerParts(activeMs);
                            return (
                              <span
                                title={durTip}
                                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#38BDF8]/50 bg-[#040A14]/95 px-2.5 py-1 shadow-[inset_0_1px_4px_rgba(0,0,0,0.85),0_0_18px_-6px_rgba(56,189,248,0.75)]"
                              >
                                <span className="relative flex h-2 w-2 shrink-0">
                                  {!reducedMotion && (
                                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#38BDF8] opacity-75" />
                                  )}
                                  <span className="relative inline-flex h-2 w-2 rounded-full bg-[#38BDF8] shadow-[0_0_8px_#38BDF8]" />
                                </span>
                                <span className="font-mono text-[12px] font-semibold tracking-[0.06em] tabular-nums text-[#F0F9FF] drop-shadow-[0_0_6px_rgba(56,189,248,0.45)]">
                                  {clock.hh !== null && (
                                    <>
                                      <span>{clock.hh}</span>
                                      <span className="telemetry-colon-blink mx-[1px] text-[#38BDF8]">:</span>
                                    </>
                                  )}
                                  <span>{clock.mm}</span>
                                  <span className="telemetry-colon-blink mx-[1px] text-[#38BDF8]">:</span>
                                  <span className="text-[#7DD3FC]">{clock.ss}</span>
                                </span>
                              </span>
                            );
                          }
                          return (
                            <span
                              title={durTip}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/[0.07] bg-black/35 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300"
                            >
                              <Clock className="h-3 w-3 shrink-0 text-zinc-500" />
                              <span>{dur ? formatEpisodeDuration(dur.activeMs) : '—'}</span>
                            </span>
                          );
                        })()}

                        {statusTone === 'running' ? (
                          <span
                            title={primaryActiveDetail || statusText}
                            className="inline-flex max-w-[150px] items-center gap-1.5 rounded-full border border-[#38BDF8]/35 bg-[#38BDF8]/[0.12] px-2.5 py-0.5 text-[11px] font-medium text-[#BAE6FD] shadow-[0_0_14px_-6px_rgba(56,189,248,0.7)]"
                          >
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#7DD3FC]" />
                            <span className="truncate">{statusText}</span>
                          </span>
                        ) : statusTone === 'paused' && autoEp ? (
                          <>
                            <span className="max-w-[95px] truncate text-[11px] text-rose-300" title={statusText}>
                              {statusText}
                            </span>
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleRetryEpisode(autoEp);
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-200 hover:bg-emerald-500/25"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              重试
                            </button>
                          </>
                        ) : statusTone === 'done' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {statusText}
                          </span>
                        ) : (
                          <span className="max-w-[140px] truncate text-[11px] text-zinc-400" title={statusText}>
                            {statusText}
                          </span>
                        )}
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#F6DFA2]" />
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* History Tab */
        <div className="flex flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] bg-black/25 px-4 py-2 sm:px-5">
            <select
              value={filterEpisodeKey}
              onChange={(e) => setFilterEpisodeKey(e.target.value)}
              className="rounded-lg border border-white/[0.1] bg-[#06070B] px-2.5 py-1 text-xs text-zinc-200 outline-none focus:border-[#E2B354]/55"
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
              className="rounded-lg border border-white/[0.1] bg-[#06070B] px-2.5 py-1 text-xs text-zinc-200 outline-none focus:border-[#E2B354]/55"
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
              className="rounded-lg border border-white/[0.1] bg-[#06070B] px-2.5 py-1 text-xs text-zinc-200 outline-none focus:border-[#E2B354]/55"
            >
              <option value="7">近 7 天</option>
              <option value="all">全部时间</option>
            </select>

            <div className="relative min-w-[160px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="检索集号、任务名称或报错信息…"
                className="w-full rounded-lg border border-white/[0.1] bg-[#06070B] py-1 pl-8 pr-2.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-[#E2B354]/55"
              />
            </div>

            {historyData && (
              <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                共 {historyData.total} 条
              </span>
            )}
          </div>

          <div className="h-[200px] space-y-1.5 overflow-y-auto px-3 py-2.5 scrollbar-thin sm:px-4">
            {historyLoading ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-[#E2B354]" />
                <span>正在检索历史任务…</span>
              </div>
            ) : !historyData || historyData.items.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                当前筛选条件下暂无历史任务记录
              </div>
            ) : (
              <>
                {historyData.items.map((item) => renderTaskRow(item, false))}
                {historyData.hasMore && (
                  <div className="pt-1.5 text-center">
                    <button
                      type="button"
                      disabled={historyLoadingMore}
                      onClick={() => void loadHistory(true, historyData.nextCursor)}
                      className="rounded-full border border-white/[0.12] bg-white/[0.04] px-4 py-1 text-xs text-zinc-300 transition hover:border-[#E2B354]/45 hover:text-white disabled:opacity-50"
                    >
                      {historyLoadingMore ? '加载中…' : '加载更多历史记录'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Slim Single-Line Telemetry Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] bg-black/30 px-4 py-2 text-[11px] sm:px-5">
        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-zinc-400">
          <span>
            今日完成 <strong className="text-emerald-300">{snapshot?.todayStats.completed ?? 0}</strong>
          </span>
          <span className="text-zinc-700">·</span>
          <span>
            失败 <strong className="text-rose-300">{snapshot?.todayStats.failed ?? 0}</strong>
          </span>
          <span className="text-zinc-700">·</span>
          <span>
            本批积分{' '}
            <strong className="text-[#F6DFA2]">{formatCreditsCents(batchSpentCents)}</strong>
            {budgetCapCents != null ? ` / ${formatCreditsCents(budgetCapCents)}` : ' / 不限'}
          </span>
        </div>
        <span className="hidden text-zinc-500 sm:inline">
          悬停暂停滚动 · 点击任务直达工作台对应节点
        </span>
      </div>
    </div>
  );
};
