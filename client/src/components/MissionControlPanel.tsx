import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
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
import { cn, formatDurationMs, formatProgressDetail, pad2 } from '../utils/format';
import { usePrefersReducedMotion } from '../utils/motion';
import { episodeRoute } from '../utils/routes';

function humanEpisodeLabel(value: string) {
  const match = /S(\d+)E(\d+)/i.exec(value || '');
  return match ? `第${match[1]}季 · 第${match[2]}集` : value;
}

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
  { step: '01', name: '节拍策划', desc: '人工拍板' },
  { step: '02', name: '剧本 × 质检', desc: '双审闭环' },
  { step: '03', name: '分镜 ∥ 补图 ∥ 提示词', desc: '双轨并发' },
  { step: '04', name: '云端生片', desc: '单任务流式' },
  { step: '05', name: '剪映预装 ∥ 账本', desc: '自动解锁下集' },
];

type FeishuProbe = NonNullable<NonNullable<MissionControlSnapshot['feishu']>['test']>;
function TextDrill({test}:{test:FeishuProbe}){
  const text=test.text;
  if(!text)return null;
  const done=text.phase==='completed';
  const busy=['connecting','writing','review'].includes(text.phase);
  const description=test.state==='failed'?'发送失败':test.state==='sending'?'正在发送飞书卡片':{
    blocked:'台词超长，等待飞书确认 WorkBuddy 返修',
    connecting:'正在连接 DSH · 核对免费型号',
    writing:'WorkBuddy 正在精简台词',
    review:'台词复验通过，正在编排字幕',
    completed:'返修通过 · 已自动编排两行字幕',
    deferred:'已暂缓，未调用模型',
    failed:text.reason??'返修已停止'
  }[text.phase];
  return <section role="status" aria-live="polite" className={cn('flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 text-xs sm:px-5',
    done?'border-emerald-400/20 bg-emerald-400/[0.07] text-emerald-300':busy?'border-sky-400/20 bg-sky-400/[0.07] text-sky-300':
    'border-amber-400/20 bg-amber-400/[0.07] text-amber-200')}>
    <div className="flex flex-wrap items-center gap-2">
      <strong className="rounded border border-current px-1.5 py-0.5 text-[11px]">文本返修 {test.code}</strong>
      <span className="font-semibold text-white">雾港来信 · 第 04 集</span>
      <span>{description}</span>
      {test.state==='updateFailed'&&<span className="text-amber-300">原卡更新失败</span>}
    </div>
    {done&&<div className="whitespace-pre-line border-l border-white/20 pl-3 leading-5 text-white">{text.subtitles?.join('\n')}</div>}
    <span className="text-[11px] text-zinc-300">隔离样稿 · 0 视频 · 0 平台积分</span>
  </section>;
}
function BlockDrill({test}:{test:FeishuProbe}){
  const phase=test.drill;
  if(!phase)return null;
  const done=phase==='completed';
  const busy=phase==='checking'||phase==='continuing';
  const description=test.state==='failed'?'测试卡发送失败':test.state==='sending'?'正在发送飞书卡片':{
    blocked:'第 02 镜缺失，请在飞书选择「推荐 · 复核并续跑本集」',
    checking:'已收到飞书指令，正在补回第 02 镜并复核编号',
    continuing:'分镜已通过复核，正在自动编排时间轴',
    completed:'已自动续跑完成 · '+test.shots+' 镜 / '+test.seconds+' 秒',
    deferred:'已按飞书指令暂缓本集',failed:'复核失败，演练已停止'
  }[phase];
  return <section role="status" aria-live="polite" className={cn('flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b px-4 py-2.5 text-xs sm:px-5',
    done?'border-emerald-400/20 bg-emerald-400/[0.07] text-emerald-300':busy?'border-sky-400/20 bg-sky-400/[0.07] text-sky-300':
    'border-amber-400/20 bg-amber-400/[0.07] text-amber-200')}>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <strong className="rounded border border-current px-1.5 py-0.5 text-[11px]">阻塞演练 {test.code}</strong>
      <span className="font-semibold text-white">雾港来信 · 第 03 集</span>
      <span>{description}</span>
      {test.state==='updateFailed'&&<span className="text-amber-300">原卡更新失败</span>}
    </div>
    <div className="flex flex-wrap items-center gap-2 text-[11px]">
      <span>{done||phase==='continuing'?'✓ 分镜复核':busy?'分镜复核中':'分镜质检'}</span>
      <span aria-hidden="true">→</span>
      <span className={done||phase==='continuing'?'':'text-zinc-400'}>{done?'✓ ':''}时间轴编排</span>
      <span className="ml-1 border-l border-white/15 pl-3 text-zinc-300">0 视频 · 0 积分</span>
    </div>
  </section>;
}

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

function formatCompletedSummary(item: MissionControlTaskItem): string {
  if (item.status === 'cancelled') return '已手动取消';
  const label = item.taskLabel || '';
  if (label.startsWith('补镜')) return '局部补镜出片完成 · 已归档覆轨';
  if (/任务\s*9\d/.test(label) || label.includes('定音')) return '480P 干声定音完成 · 已抽音入库';
  if (item.taskCategory === 'video') return '云端视频出片完成 · 已归档底片';
  if (item.taskCategory === 'image') return '视觉资产绘制完成 · 已入库同步';
  if (item.taskCategory === 'postEdit') return '剪映专业版多轨草稿已预装';
  if (item.taskCategory === 'ledger') return '定稿账本与进度已回写 · 已解锁下集';
  if (label.includes('节拍')) return '本集笑点与节拍规划已完成';
  if (label.includes('剧本')) return '单集卡秒剧本已完成并归档';
  if (label.includes('质检')) return '独立新会话终审质检已通过';
  if (label.includes('分镜')) return '3D 视听分镜表已拆解归档';
  if (label.includes('提示词')) return 'HappyWan 视频提示词已编译就绪';
  return '执行完成并已归档 · 点击直达节点';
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
  const [epDropdownOpen, setEpDropdownOpen] = useState<boolean>(false);
  const epDropdownRef = useRef<HTMLDivElement | null>(null);
  const [alertsExpanded, setAlertsExpanded] = useState<boolean>(false);
  const alertsDockRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!epDropdownOpen) return;
    const onDown = (e: MouseEvent) => {
      if (epDropdownRef.current && !epDropdownRef.current.contains(e.target as Node)) {
        setEpDropdownOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [epDropdownOpen]);

  useEffect(() => {
    if (!alertsExpanded) return;
    const onDown = (e: MouseEvent) => {
      if (alertsDockRef.current && !alertsDockRef.current.contains(e.target as Node)) {
        setAlertsExpanded(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAlertsExpanded(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [alertsExpanded]);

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

  const handleRetryAllPaused = async () => {
    if (pausedEpisodes.length === 0) return;
    setActionBusy(true);
    let okCount = 0;
    let firstErr: string | null = null;
    try {
      for (const ep of pausedEpisodes) {
        try {
          await api.retryAutopilotEpisode(projectId, ep.episodeKey);
          okCount += 1;
        } catch (err) {
          if (!firstErr) firstErr = err instanceof Error ? err.message : '请稍后重试';
        }
      }
      if (okCount > 0) {
        setAlertsExpanded(false);
        pushToast({
          tone: firstErr ? 'warn' : 'success',
          title: `已重试 ${okCount} 个暂停剧集`,
          description: firstErr ?? undefined,
        });
      } else if (firstErr) {
        pushToast({ tone: 'error', title: '批量重试失败', description: firstErr });
      }
      await refreshSnapshot();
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
      const primaryActiveDetail = epActive[0]?.detail
        ? formatProgressDetail(epActive[0].detail, epActive[0].taskCategory)
        : undefined;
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
    const categoryMeta =
      item.taskCategory === 'video'
        ? { label: '生片', cls: 'border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#93C5FD]' }
        : item.taskCategory === 'image'
        ? { label: '补图', cls: 'border-[#E2B354]/30 bg-[#E2B354]/10 text-[#F6DFA2]' }
        : item.taskCategory === 'postEdit'
        ? { label: '剪映', cls: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300' }
        : item.taskCategory === 'ledger'
        ? { label: '账本', cls: 'border-amber-400/30 bg-amber-500/10 text-amber-200' }
        : { label: '编导', cls: 'border-white/[0.12] bg-white/[0.05] text-zinc-300' };
    const cleanTaskLabel = item.taskLabel
      .replace(new RegExp(`^${categoryMeta.label}\\s*[·・:：\\-]\\s*`), '')
      .trim() || item.taskLabel;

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
        title={
          item.errorMessage ||
          (item.detail ? formatProgressDetail(item.detail, item.taskCategory) : '') ||
          `${item.episodeId} · ${item.taskLabel}`
        }
        className={cn(
          'group relative flex w-full cursor-pointer items-center gap-3 overflow-hidden rounded-xl border px-3.5 py-2 text-left transition duration-150',
          isTaskRunning
            ? 'border-[#38BDF8]/40 bg-gradient-to-r from-[#0B1B2E]/95 via-[#0B101C]/95 to-[#090C14]/90 shadow-[0_6px_22px_-12px_rgba(56,189,248,0.65),inset_0_1px_0_rgba(125,211,252,0.12)] hover:border-[#38BDF8]/70'
            : isFail
            ? 'border-rose-400/30 bg-gradient-to-r from-rose-500/[0.11] via-[#140B11]/95 to-[#0B0C12]/90 hover:border-rose-400/55'
            : isInterrupted || isBudget
            ? 'border-amber-400/30 bg-gradient-to-r from-amber-500/[0.1] via-[#14100B]/95 to-[#0B0C12]/90 hover:border-amber-400/55'
            : muted
            ? 'border-white/[0.04] bg-[#0B0D14]/65 hover:border-white/[0.14] hover:bg-[#111521]/90'
            : 'border-white/[0.07] bg-[#0C0F17]/85 hover:border-[#E2B354]/40 hover:bg-[#121623]/95'
        )}
      >
        {/* Left Status Accent Rail */}
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-y-1.5 left-0 w-[2.5px] rounded-r-full transition-opacity',
            isTaskRunning
              ? 'bg-gradient-to-b from-[#38BDF8] to-[#E2B354] opacity-100 shadow-[0_0_8px_rgba(56,189,248,0.8)]'
              : isFail
              ? 'bg-rose-400 opacity-100'
              : isInterrupted || isBudget
              ? 'bg-amber-400 opacity-100'
              : isDone
              ? 'bg-emerald-400/65 opacity-70 group-hover:opacity-100'
              : 'bg-[#E2B354] opacity-0 group-hover:opacity-100'
          )}
        />

        {/* Col 1: Refined Status Pill */}
        <div className="w-[82px] shrink-0">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
              isTaskRunning
                ? 'border-[#38BDF8]/40 bg-[#38BDF8]/15 text-[#BAE6FD]'
                : isDone
                ? 'border-emerald-400/25 bg-emerald-500/[0.12] text-emerald-300'
                : isFail
                ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                : isInterrupted || isBudget
                ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                : 'border-white/[0.1] bg-white/[0.04] text-zinc-300'
            )}
          >
            {isTaskRunning ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#7DD3FC]" />
            ) : isDone ? (
              <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
            ) : isFail ? (
              <XCircle className="h-3 w-3 shrink-0 text-rose-400" />
            ) : isInterrupted || isBudget ? (
              <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
            ) : (
              <Clock className="h-3 w-3 shrink-0 text-zinc-400" />
            )}
            <span className="truncate">{meta.label}</span>
          </span>
        </div>

        {/* Col 2: Episode Pill */}
        <div className="w-[68px] shrink-0">
          <span
            title={item.episodeTitle && item.episodeTitle !== item.episodeId ? `${item.episodeId} · ${item.episodeTitle}` : item.episodeId}
            className={cn(
              'inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
              isTaskRunning
                ? 'border-[#38BDF8]/40 bg-[#38BDF8]/20 text-[#E0F2FE]'
                : 'border-white/[0.09] bg-white/[0.05] text-zinc-100 group-hover:border-[#E2B354]/35 group-hover:text-white'
            )}
          >
            第 {pad2(item.episodeNumber)} 集
          </span>
        </div>

        {/* Col 3: Task Name + Category */}
        <div className="flex w-[168px] shrink-0 items-center gap-2 min-w-0">
          <span
            className={cn(
              'hidden shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium xl:inline-block',
              categoryMeta.cls
            )}
          >
            {categoryMeta.label}
          </span>
          <span
            className={cn(
              'truncate text-xs font-medium',
              muted ? 'text-zinc-200 group-hover:text-white' : 'text-zinc-50 group-hover:text-white'
            )}
          >
            {cleanTaskLabel}
          </span>
        </div>

        {/* Col 4: Expanding Progress / Error / Episode Context */}
        <div className="hidden min-w-0 flex-1 md:block">
          {isTaskRunning ? (
            <div className="flex items-center gap-3">
              <div className="h-1.5 max-w-[200px] flex-1 overflow-hidden rounded-full bg-white/[0.09]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#38BDF8] via-[#7DD3FC] to-[#E2B354] transition-all duration-500"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="w-9 shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[#BAE6FD]">
                {pct}%
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-zinc-300">
                {formatProgressDetail(item.detail, item.taskCategory)}
              </span>
            </div>
          ) : isQueued ? (
            <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-md border border-white/[0.08] bg-black/35 px-2 py-0.5 text-[11px] text-zinc-300">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400" />
              <span className="truncate">{item.waitingReason || '排队等待空闲槽位'}</span>
            </span>
          ) : item.errorMessage ? (
            <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-md border border-rose-400/20 bg-rose-500/[0.08] px-2 py-0.5 text-[11px] text-rose-200">
              <span className="truncate">{item.errorMessage}</span>
            </span>
          ) : isInterrupted ? (
            <span className="inline-flex max-w-full items-center truncate rounded-md border border-amber-400/20 bg-amber-500/[0.08] px-2 py-0.5 text-[11px] text-amber-200">
              {item.remoteTaskId
                ? '云端任务号已记录 · 可自动续查拉片'
                : item.taskCategory === 'video'
                ? '中断时未回传任务号 · 防重复扣费请核对或忽略'
                : '服务重启前中断 · 支持立即自动恢复'}
            </span>
          ) : (
            <span className="block truncate text-xs text-zinc-300/90">
              {formatCompletedSummary(item)}
            </span>
          )}
        </div>

        {/* Col 5: Start Time */}
        <div className="hidden w-[92px] shrink-0 text-right font-mono text-[11px] tabular-nums text-zinc-300/85 sm:block">
          {formatDateTimeShort(item.startedAt || item.queuedAt)}
        </div>

        {/* Col 6: Elapsed / Chronometer / Actions */}
        <div className="flex w-[112px] shrink-0 items-center justify-end gap-1.5 font-mono text-[11px] tabular-nums">
          {showInterruptActions ? (
            <div className="inline-flex overflow-hidden rounded-lg border border-white/[0.14] bg-black/55 divide-x divide-white/[0.1]">
              {item.canAutoRecover && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRecoverInterrupted(item);
                  }}
                  className="inline-flex items-center gap-1 bg-[#E2B354]/15 px-2 py-1 font-sans text-[11px] font-medium text-[#FFF0C2] transition hover:bg-[#E2B354]/30 disabled:opacity-50"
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
                className="inline-flex items-center px-2 py-1 font-sans text-[11px] text-zinc-300 transition hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
              >
                忽略
              </button>
            </div>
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
                <span className="inline-flex items-center rounded-md border border-white/[0.07] bg-black/40 px-2 py-0.5 text-[11px] text-zinc-300">
                  {isInterrupted
                    ? '—'
                    : elapsed != null && elapsed > 0
                    ? formatDurationMs(elapsed)
                    : '—'}
                </span>
              )}
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#F6DFA2]" />
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className={cn(
        'relative flex flex-col overflow-hidden rounded-2xl border border-white/[0.11] bg-[#070910]/95 shadow-[0_28px_72px_-24px_rgba(0,0,0,0.96),inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-2xl',
        className
      )}
    >
      {/* Subtle 4-Corner Aerospace HUD Reticles */}
      <span aria-hidden="true" className="pointer-events-none absolute left-0 top-0 h-3 w-3 rounded-tl-2xl border-l border-t border-[#E2B354]/55" />
      <span aria-hidden="true" className="pointer-events-none absolute right-0 top-0 h-3 w-3 rounded-tr-2xl border-r border-t border-[#E2B354]/55" />
      <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 h-3 w-3 rounded-bl-2xl border-b border-l border-white/25" />
      <span aria-hidden="true" className="pointer-events-none absolute bottom-0 right-0 h-3 w-3 rounded-br-2xl border-b border-r border-white/25" />

      {/* Center Top Hairline Beam */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px"
        style={{
          background: isRunning
            ? 'linear-gradient(90deg, transparent 8%, rgba(56,189,248,0.85) 35%, rgba(226,179,84,0.92) 50%, rgba(56,189,248,0.85) 65%, transparent 92%)'
            : 'linear-gradient(90deg, transparent 10%, rgba(226,179,84,0.65) 50%, transparent 90%)',
        }}
      />

      {/* Unified Single-Row Command Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-gradient-to-b from-white/[0.045] to-white/[0.015] px-4 py-2 sm:px-5">
        {/* Left: Title + Status + Precision Compute Lane Meters */}
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <span
              className={cn(
                'flex h-6 w-6 items-center justify-center rounded-lg border',
                isRunning
                  ? 'border-[#38BDF8]/40 bg-[#38BDF8]/15 text-[#7DD3FC]'
                  : 'border-[#E2B354]/35 bg-[#E2B354]/15 text-[#F6DFA2]'
              )}
            >
              <Radio className="h-3.5 w-3.5 shrink-0" />
            </span>
            <h2 className="font-display text-sm font-semibold tracking-[0.06em] text-white">
              任务生产大厅
            </h2>
            {snapshot?.feishu && <span className={cn('text-[11px]',snapshot.feishu.state==='online'?'text-emerald-300':'text-amber-300')}
              title={snapshot.feishu.lastError ?? '飞书指挥中心 · 独立异步队列'}>
              飞书{{online:'在线',connecting:'连接中',offline:'离线',degraded:'待恢复'}[snapshot.feishu.state]}
              {snapshot.feishu.pending>0?' · 待同步 '+snapshot.feishu.pending:''}
            </span>}
            {snapshot?.feishu?.test && !snapshot.feishu.test.drill && !snapshot.feishu.test.text && <span role="status" className={cn('rounded-md border px-2 py-1 text-xs font-semibold',
              snapshot.feishu.test.state==='received'?'border-emerald-400/30 bg-emerald-400/10 text-emerald-300':
              snapshot.feishu.test.state==='waiting'||snapshot.feishu.test.state==='sending'?'border-sky-400/30 bg-sky-400/10 text-sky-300':
              'border-amber-400/30 bg-amber-400/10 text-amber-300')}>
              测试 {snapshot.feishu.test.code} · {{sending:'发送中',waiting:'等待飞书点击',received:'回调成功',failed:'发送失败',updateFailed:'回调成功，原卡更新失败'}[snapshot.feishu.test.state]}
              {' · '}{new Date(snapshot.feishu.test.at).toLocaleTimeString('zh-CN',{hour12:false})}
            </span>}
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-black/50 px-2.5 py-0.5 text-[11px] font-medium">
              <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dotClass)} />
              <span className={statusMeta.textClass}>{statusMeta.label}</span>
            </span>
          </div>

          <div className="hidden h-4 w-px bg-white/[0.12] xl:block" />

          {/* Precision Compute Lanes with Capacity Pips */}
          <div className="hidden items-center gap-1 xl:flex">
            {SLOT_META.map((slot) => {
              const snap = snapshot?.slots?.[slot.key] ?? {
                used: 0,
                max: slot.key === 'video' ? 4 : slot.key === 'postEdit' || slot.key === 'ledger' ? 1 : 2,
              };
              const busy = snap.used > 0;
              const pipCount = Math.min(4, Math.max(1, snap.max));
              return (
                <span
                  key={slot.key}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition',
                    busy
                      ? 'border-[#38BDF8]/50 bg-[#38BDF8]/[0.14] text-[#E0F2FE] shadow-[0_0_12px_-6px_rgba(56,189,248,0.8)]'
                      : 'border-white/[0.08] bg-black/40 text-zinc-300'
                  )}
                >
                  <span className="font-sans text-[11px] font-medium text-zinc-200">{slot.label}</span>
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    {Array.from({ length: pipCount }).map((_, idx) => (
                      <span
                        key={idx}
                        className={cn(
                          'h-2 w-1 rounded-[1px] transition-colors',
                          idx < snap.used
                            ? 'bg-[#38BDF8] shadow-[0_0_5px_#38BDF8]'
                            : 'bg-white/[0.16]'
                        )}
                      />
                    ))}
                  </span>
                  <span className={cn('text-[10px]', busy ? 'font-semibold text-white' : 'text-zinc-400')}>
                    {snap.used}/{snap.max}
                  </span>
                </span>
              );
            })}
          </div>
        </div>

        {/* Right: Segmented Tabs + Primary Pipeline Action (fixed width across tabs to prevent row jump) */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <div className="inline-flex shrink-0 rounded-xl border border-white/[0.1] bg-black/55 p-0.5">
            <button
              type="button"
              onClick={() => setTab('live')}
              className={cn(
                'inline-flex items-center gap-1.5 whitespace-nowrap rounded-[10px] px-2.5 py-1 text-xs font-medium transition',
                tab === 'live'
                  ? 'bg-gradient-to-b from-white/[0.16] to-white/[0.09] text-white ring-1 ring-white/[0.14] shadow-[0_2px_10px_rgba(0,0,0,0.45)]'
                  : 'text-zinc-400 hover:text-zinc-100'
              )}
            >
              <span>实时滚动</span>
              {liveCount > 0 && (
                <span className="rounded-full bg-[#38BDF8]/25 px-1.5 font-mono text-[10px] font-semibold tabular-nums text-[#BAE6FD]">
                  {liveCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('episodes')}
              className={cn(
                'inline-flex items-center gap-1.5 whitespace-nowrap rounded-[10px] px-2.5 py-1 text-xs font-medium transition',
                tab === 'episodes'
                  ? 'bg-gradient-to-b from-white/[0.16] to-white/[0.09] text-white ring-1 ring-white/[0.14] shadow-[0_2px_10px_rgba(0,0,0,0.45)]'
                  : 'text-zinc-400 hover:text-zinc-100'
              )}
            >
              <Layers className="h-3 w-3" />
              <span>分集进度</span>
              {episodes.length > 0 && (
                <span className="rounded-full bg-white/[0.1] px-1.5 font-mono text-[10px] tabular-nums text-zinc-200">
                  {episodes.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={cn(
                'inline-flex items-center gap-1.5 whitespace-nowrap rounded-[10px] px-2.5 py-1 text-xs font-medium transition',
                tab === 'history'
                  ? 'bg-gradient-to-b from-white/[0.16] to-white/[0.09] text-white ring-1 ring-white/[0.14] shadow-[0_2px_10px_rgba(0,0,0,0.45)]'
                  : 'text-zinc-400 hover:text-zinc-100'
              )}
            >
              <History className="h-3 w-3" />
              <span>历史记录</span>
            </button>
          </div>

          {/* Primary Pipeline Action right in header */}
          {isRunning ? (
            <>
              <button
                type="button"
                onClick={onOpenConfig}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#38BDF8]/45 bg-[#38BDF8]/15 px-2.5 text-xs font-semibold text-[#E0F2FE] transition hover:border-[#38BDF8]/80 hover:bg-[#38BDF8]/25"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#38BDF8] animate-pulse" />
                自动流水线
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handlePause()}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-amber-400/45 bg-amber-500/15 px-2.5 text-xs font-medium text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-50"
              >
                <Pause className="h-3 w-3" />
                暂停
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleStop()}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-rose-400/40 bg-rose-500/15 px-2.5 text-xs font-medium text-rose-100 transition hover:bg-rose-500/25 disabled:opacity-50"
              >
                <Square className="h-3 w-3" />
                停止
              </button>
            </>
          ) : autopilot?.status === 'paused' ? (
            <>
              <button
                type="button"
                onClick={onOpenConfig}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.14] bg-white/[0.05] px-2.5 text-xs font-medium text-zinc-100 transition hover:border-[#E2B354]/50 hover:text-white"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                自动流水线
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleResume()}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E2B354]/65 bg-gradient-to-b from-[#E2B354]/30 to-[#E2B354]/15 px-3 text-xs font-semibold text-[#FFF4D4] shadow-[0_0_20px_-8px_rgba(226,179,84,0.85)] transition hover:border-[#E2B354] hover:from-[#E2B354]/40 disabled:opacity-50"
              >
                <Play className="h-3 w-3 fill-current" />
                一键续跑
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleStop()}
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-white/[0.12] bg-white/[0.04] px-2.5 text-xs font-medium text-zinc-200 transition hover:border-rose-400/45 hover:bg-rose-500/15 hover:text-rose-100 disabled:opacity-50"
              >
                停止
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onOpenConfig}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E2B354]/60 bg-gradient-to-b from-[#E2B354]/25 to-[#E2B354]/15 px-3 text-xs font-semibold text-[#FFF4D4] shadow-[0_0_22px_-8px_rgba(226,179,84,0.8)] transition hover:border-[#E2B354]/90 hover:from-[#E2B354]/35 active:scale-[0.98]"
            >
              <Play className="h-3 w-3 fill-current text-[#E2B354]" />
              自动流水线
            </button>
          )}
        </div>
      </div>

      {snapshot?.feishu?.videoTrial&&snapshot.feishu.videoTrial.project===snapshot.projectId&&(()=>{
        const v=snapshot.feishu.videoTrial;
        return <section aria-live="polite" className="rounded-xl border border-sky-400/30 bg-sky-400/5 p-3 text-xs leading-6">
          <div className="flex flex-wrap items-center gap-x-3">
            <strong className="text-sky-300">飞书视频试审 · {v.code}</strong>
            <strong>{humanEpisodeLabel(v.episode)} · 正片 {v.task}</strong>
            <span>{{preparing:'预览准备中',sending:'发送中',waiting:'等待选镜',editing:'正在选镜',saved:'意见已保存',failed:'投递失败',updateFailed:'原卡待同步'}[v.state]}</span>
            <span className="text-emerald-300">仅测试 · 0 积分 · 不生成视频</span>
          </div>
          <div>已选分镜　<strong>{v.selected.join('、')||'暂无'}</strong>　·　{new Date(v.at).toLocaleTimeString('zh-CN',{hour12:false})}</div>
          {v.note&&<div className="whitespace-pre-wrap break-words">补镜意见　{v.note}</div>}
        </section>;
      })()}
      {snapshot?.feishu?.test?.drill&&<BlockDrill test={snapshot.feishu.test}/>}
      {snapshot?.feishu?.test?.text&&<TextDrill test={snapshot.feishu.test}/>}
      {/* Compact Single-Line Intervention Dock (1 episode inline; ≥2 episodes collapse into 1 slim summary bar + floating glass overlay so laptop screens never lose list height) */}
      {autopilot?.commandEnabled && <div className="flex flex-col gap-1.5" aria-live="polite">
        {snapshot?.feishu?.lastError && autopilot.episodes.some(ep=>ep.incident?.review) &&
          <span className="text-xs text-amber-300">{snapshot.feishu.lastError}</span>}
        {autopilot.episodes.filter(ep=>ep.incident || ep.decision || ep.imageRepairs).map(ep=>
          <div key={ep.episodeKey} className="flex flex-wrap items-center gap-x-3 rounded-lg border border-white/10 bg-white/[0.025] px-3 py-2 text-xs">
            <span className="text-zinc-300">第 {ep.episodeNumber} 集</span>
            {ep.trialImages && <span className="text-sky-300">仅试审 {ep.trialImages.length} 张 · 不放行整集</span>}
            {ep.apiImageConsent && <span className="text-sky-300">本集 API 补图已授权</span>}
            {ep.imageApproval && <span className="text-emerald-300">{ep.imageApproval.trial?'试审通过 · 本集图片不再整集复审':`${ep.imageApproval.count} 张图片已通过`}</span>}
            {ep.imageRepairs && <span className="text-sky-300">选图返修 {ep.imageRepairs.total-ep.imageRepairs.items.length} / {ep.imageRepairs.total}</span>}
            {ep.videoReview && <span className="text-sky-300">
              {ep.videoReview.phase==='collecting'?'待判断是否补镜 · 已标记 '+ep.videoReview.groups.reduce((n,g)=>n+g.shotNos.length,0)+' 镜':''}
              {ep.videoReview.phase==='quoted'?'补镜清单待确认 · '+(ep.videoReview.quote?.items.length??0)+' 段 · '+(ep.videoReview.quote?.ready?((ep.videoReview.quote.costCents/100).toFixed(2)+' 积分'):'待重新估价'):''}
              {ep.videoReview.phase==='generating'?(ep.videoReview.groups.some(g=>g.state==='failed')?'补镜待处理':'补镜生成中')+' · 已就绪 '+ep.videoReview.groups.filter(g=>g.state==='ready').length+' / '+ep.videoReview.groups.length+' 段':''}
              {ep.videoReview.phase==='resolved'?(ep.videoReview.result==='no_pickup'?'本轮无需补镜':ep.videoReview.groups.filter(g=>g.state==='ready').length+' 段补镜已就绪 · '+(ep.videoReview.tracksVerified?'剪映双轨已核实':'剪映双轨待核实')):''}
              {ep.videoReview.phase==='stale'?'原片或分镜已换版 · 待核对':''}
            </span>}
            {ep.incident && <span className="text-amber-300">{ep.incident.held?'已暂缓':ep.incident.videoReview?'飞书补镜处理':ep.incident.review?'待飞书审批 · '+ep.incident.review.items.length+' 张':ep.incident.imagePlan?'本集 API 待授权 · '+ep.incident.imagePlan.count+' 张':ep.incident.budget?'待确认预算':'待决策'} · {ep.currentStageLabel}</span>}
            {ep.decision && <span className="min-w-0 truncate text-zinc-400" title={ep.decision.label}>飞书 · {ep.decision.label} · {{working:'执行与复验中',resolved:'本次步骤已通过',blocked:'仍需处理'}[ep.decision.outcome]}</span>}
          </div>)}
      </div>}
      {(pausedEpisodes.length > 0 || (autopilot?.status === 'paused' && autopilot.pauseReason)) && (
        <div
          ref={alertsDockRef}
          className="relative z-30 border-b border-amber-400/20 bg-gradient-to-r from-[#1A120A]/95 via-[#130E0A]/95 to-[#0C0C12]/95"
        >
          {pausedEpisodes.length === 1 ? (
            (() => {
              const ep = pausedEpisodes[0];
              const isBudgetPause = ep.status === 'paused_budget';
              const cleanErr = (ep.lastError || '执行异常暂停').replace(/^Error:\s*/i, '').trim();
              return (
                <div className="flex items-center justify-between gap-2.5 px-4 py-1.5 text-xs sm:px-5">
                  <button
                    type="button"
                    onClick={() => navigate(episodeRoute(projectId, ep.seasonId, ep.episodeId))}
                    className="group flex min-w-0 flex-1 items-center gap-2 text-left"
                    title={`点击进入第 ${pad2(ep.episodeNumber)} 集工作台排查：${cleanErr}`}
                  >
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                        isBudgetPause
                          ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                          : 'border-rose-400/45 bg-rose-500/15 text-rose-200'
                      )}
                    >
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      <span>第 {pad2(ep.episodeNumber)} 集</span>
                    </span>
                    <span className="min-w-0 flex-1 truncate text-zinc-200 transition group-hover:text-white">
                      {isBudgetPause ? '已触及预算上限，等待确认后续跑' : cleanErr}
                    </span>
                  </button>

                  <div className="inline-flex shrink-0 overflow-hidden rounded-lg border border-white/[0.14] bg-black/55 divide-x divide-white/[0.1]">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleRetryEpisode(ep)}
                      className="inline-flex items-center gap-1 bg-emerald-500/[0.14] px-2.5 py-0.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/[0.26] hover:text-white disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      重试
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleSkipEpisode(ep)}
                      title={`跳过第 ${pad2(ep.episodeNumber)} 集自动调度，改为人工进工作台接管`}
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-medium text-zinc-300 transition hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
                    >
                      <SkipForward className="h-3 w-3" />
                      人工接管
                    </button>
                  </div>
                </div>
              );
            })()
          ) : pausedEpisodes.length > 1 ? (
            <>
              {/* Always 1 slim row on all viewports */}
              <div className="flex items-center justify-between gap-2.5 px-4 py-1.5 text-xs sm:px-5">
                <button
                  type="button"
                  onClick={() => setAlertsExpanded((v) => !v)}
                  className="group flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-rose-400/45 bg-rose-500/20 px-2 py-0.5 text-[11px] font-semibold text-rose-100">
                    <AlertTriangle className="h-3 w-3 shrink-0 text-rose-300" />
                    <span>{pausedEpisodes.length} 集异常待处理</span>
                  </span>
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                    {pausedEpisodes.map((ep) => {
                      const shortErr = (ep.lastError || '异常暂停').replace(/^Error:\s*/i, '').trim();
                      return (
                        <span
                          key={ep.episodeKey}
                          className="inline-flex min-w-0 max-w-[260px] items-center gap-1.5 truncate rounded-md border border-white/[0.08] bg-black/45 px-2 py-0.5 text-[11px] text-zinc-200 transition group-hover:border-amber-400/35"
                        >
                          <span className="shrink-0 font-mono font-semibold tabular-nums text-amber-200">
                            第{pad2(ep.episodeNumber)}集
                          </span>
                          <span className="truncate text-zinc-300">{shortErr}</span>
                        </span>
                      );
                    })}
                  </div>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleRetryAllPaused()}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/[0.15] px-2.5 py-0.5 text-[11px] font-medium text-emerald-100 transition hover:bg-emerald-500/[0.28] disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" />
                    全部重试
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlertsExpanded((v) => !v)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-lg border px-2.5 py-0.5 text-[11px] font-medium transition',
                      alertsExpanded
                        ? 'border-[#E2B354]/55 bg-[#E2B354]/20 text-[#FFF2CC]'
                        : 'border-white/[0.14] bg-black/55 text-zinc-200 hover:border-white/30 hover:text-white'
                    )}
                  >
                    <span>{alertsExpanded ? '收起详情' : '逐集处理'}</span>
                    <ChevronDown
                      className={cn(
                        'h-3 w-3 transition-transform',
                        alertsExpanded && 'rotate-180'
                      )}
                    />
                  </button>
                </div>
              </div>

              {/* Floating Obsidian Overlay Drawer (100% solid obsidian surface, zero bleed-through or layout shift) */}
              {alertsExpanded && (
                <div className="animate-cinema-in absolute inset-x-3 top-full z-40 mt-1 max-h-[220px] overflow-y-auto rounded-xl border border-amber-400/40 bg-[#0B0D14] shadow-[0_24px_64px_rgba(0,0,0,0.96),0_0_0_1px_rgba(255,255,255,0.06)] scrollbar-thin sm:inset-x-4">
                  <div className="divide-y divide-white/[0.08]">
                    {pausedEpisodes.map((ep) => {
                      const isBudgetPause = ep.status === 'paused_budget';
                      const cleanErr = (ep.lastError || '执行异常暂停').replace(/^Error:\s*/i, '').trim();
                      return (
                        <div
                          key={ep.episodeKey}
                          className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition hover:bg-white/[0.03] sm:flex-nowrap"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setAlertsExpanded(false);
                              navigate(episodeRoute(projectId, ep.seasonId, ep.episodeId));
                            }}
                            className="group flex min-w-0 flex-1 items-start gap-2.5 text-left"
                          >
                            <span
                              className={cn(
                                'mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                                isBudgetPause
                                  ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                                  : 'border-rose-400/45 bg-rose-500/15 text-rose-200'
                              )}
                            >
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>第 {pad2(ep.episodeNumber)} 集</span>
                            </span>
                            <span className="min-w-0 flex-1 leading-relaxed text-zinc-200 transition group-hover:text-white">
                              {isBudgetPause ? '已触及预算上限，等待确认后续跑' : cleanErr}
                            </span>
                          </button>

                          <div className="inline-flex shrink-0 overflow-hidden rounded-lg border border-white/[0.14] bg-black/60 divide-x divide-white/[0.1]">
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => void handleRetryEpisode(ep)}
                              className="inline-flex items-center gap-1 bg-emerald-500/[0.14] px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/[0.26] hover:text-white disabled:opacity-50"
                            >
                              <RotateCcw className="h-3 w-3" />
                              重试
                            </button>
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => void handleSkipEpisode(ep)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
                            >
                              <SkipForward className="h-3 w-3" />
                              人工接管
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center gap-2 px-4 py-1.5 text-xs text-amber-100 sm:px-5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="truncate">{autopilot?.pauseReason}</span>
            </div>
          )}
        </div>
      )}

      {/* Body: Live Flight-Board vs Episode Progress Matrix vs History Search */}
      {tab === 'live' ? (
        <div className="flex flex-col">
          {/* Crisp Telemetry Column Header matching flex row widths */}
          <div className="flex items-center gap-3 border-b border-white/[0.07] bg-black/45 px-7 py-1.5 text-[11px] font-medium tracking-[0.04em] text-zinc-400">
            <span className="w-[82px] shrink-0">状态</span>
            <span className="w-[68px] shrink-0">剧集</span>
            <span className="w-[168px] shrink-0">生产任务</span>
            <span className="hidden flex-1 md:block">进度 / 状态说明</span>
            <span className="hidden w-[92px] shrink-0 text-right sm:block">开始时间</span>
            <span className="w-[112px] shrink-0 text-right">耗时</span>
          </div>

          <div className="relative">
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-3 bg-gradient-to-b from-[#070910]/90 to-transparent" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-4 bg-gradient-to-t from-[#070910]/90 to-transparent" />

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
              className="h-[248px] space-y-1.5 overflow-y-auto px-3 py-2.5 scrollbar-thin sm:px-4"
            >
              {liveRows.primary.length === 0 && liveRows.fallback.length === 0 ? (
                /* Sleek 5-Stage Pipeline Schematic for Brand-New Empty Projects */
                <div className="flex h-full flex-col justify-center px-3">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                    {PIPELINE_SCHEMATIC.map((node, idx) => (
                      <div
                        key={node.step}
                        className="relative rounded-xl border border-white/[0.08] bg-[#0C0F17]/90 px-3 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                      >
                        <div className="flex items-center justify-between font-mono text-[10px] text-[#E2B354]">
                          <span>阶段 {node.step}</span>
                          {idx < PIPELINE_SCHEMATIC.length - 1 && (
                            <span className="text-zinc-500">→</span>
                          )}
                        </div>
                        <div className="mt-1 text-xs font-semibold text-zinc-100">
                          {node.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-400">{node.desc}</div>
                      </div>
                    ))}
                  </div>
                  <p className="mt-3 text-center text-xs text-zinc-400">
                    全自动流水线已就绪 · 点击右上角「自动流水线」开启无人值守生产或查看历史批次
                  </p>
                </div>
              ) : (
                <>
                  {liveRows.primary.map((item) => renderTaskRow(item, false))}

                  {liveRows.fallback.length > 0 && (
                    <>
                      <div className="flex items-center gap-2.5 px-1 pt-1.5 text-[10px] font-medium tracking-[0.08em] text-zinc-400">
                        <span className="h-px flex-1 bg-white/[0.08]" />
                        <span>近期生产轨迹 · 点击直达工作台节点</span>
                        <span className="h-px flex-1 bg-white/[0.08]" />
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] bg-black/40 px-4 py-2 sm:px-5">
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-white/[0.09] bg-black/50 p-0.5">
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
                      'rounded-md px-2.5 py-0.5 text-[11px] font-medium transition',
                      epFilter === val
                        ? 'bg-[#E2B354]/20 text-[#FFF2CC] ring-1 ring-[#E2B354]/45'
                        : 'text-zinc-400 hover:text-zinc-100'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setEpNewestFirst((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-black/45 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-white/25 hover:text-white"
              >
                <ArrowUpDown className="h-3 w-3 text-zinc-400" />
                {epNewestFirst ? '最新在前' : '集号正序'}
              </button>
            </div>

            <div className="relative w-full max-w-[260px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={epQuery}
                onChange={(e) => setEpQuery(e.target.value)}
                placeholder="检索集号、标题或进度…"
                className="w-full rounded-lg border border-white/[0.11] bg-black/55 py-1 pl-8 pr-2.5 text-xs text-zinc-100 outline-none transition placeholder:text-zinc-500 focus:border-[#E2B354]/60 focus:bg-black/75"
              />
            </div>
          </div>

          <div className="h-[252px] space-y-2 overflow-y-auto px-3 py-2.5 scrollbar-thin sm:px-4">
            {episodeProgressRows.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-zinc-400">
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
                const cleanStatusText = statusText.replace(/^Error:\s*/i, '').trim();
                const goEpNode = (nodeId: string) => {
                  const base = episodeRoute(projectId, seasonId, ep.episodeId);
                  navigate(`${base}?node=${encodeURIComponent(nodeId)}`);
                };
                const videoTotal = ep.videoTotalCount ?? 0;
                const videoReady = ep.videoReadyCount ?? 0;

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
                        ? 'border-[#38BDF8]/45 bg-gradient-to-r from-[#0B1A2D]/95 via-[#0B111E]/95 to-[#090B11]/95 shadow-[0_10px_28px_-14px_rgba(56,189,248,0.6),inset_0_1px_0_rgba(125,211,252,0.14)] hover:border-[#38BDF8]/70'
                        : statusTone === 'paused'
                        ? 'border-rose-400/35 bg-gradient-to-r from-rose-500/[0.1] via-[#130C12]/95 to-[#0A0C12]/95 shadow-[inset_0_1px_0_rgba(251,113,133,0.1)] hover:border-rose-400/60'
                        : row.allDone
                        ? 'border-emerald-400/20 bg-gradient-to-r from-emerald-500/[0.06] via-[#0B1016]/90 to-[#090B11]/90 shadow-[inset_0_1px_0_rgba(52,211,153,0.08)] hover:border-emerald-400/40'
                        : 'border-white/[0.08] bg-[#0B0E16]/90 hover:border-[#E2B354]/45 hover:bg-[#101420]/95'
                    )}
                  >
                    {/* Left Vertical Telemetry Rail for ALL states */}
                    <span
                      aria-hidden="true"
                      className={cn(
                        'pointer-events-none absolute inset-y-1.5 left-0 w-[3px] rounded-r-full',
                        epIsRunning
                          ? 'bg-gradient-to-b from-[#38BDF8] via-[#7DD3FC] to-[#E2B354] shadow-[0_0_12px_rgba(56,189,248,0.9)]'
                          : statusTone === 'paused'
                          ? 'bg-gradient-to-b from-rose-400 to-amber-400/80'
                          : row.allDone
                          ? 'bg-emerald-400/75'
                          : 'bg-white/[0.14] group-hover:bg-[#E2B354]/70'
                      )}
                    />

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

                    <div className="flex flex-wrap items-center gap-3 lg:flex-nowrap">
                      {/* Episode Badge + Title */}
                      <div className="flex min-w-0 items-center gap-2 lg:w-[232px] lg:shrink-0">
                        <span
                          className={cn(
                            'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                            epIsRunning
                              ? 'border-[#38BDF8]/45 bg-[#38BDF8]/20 text-[#E0F2FE] shadow-[0_0_14px_-6px_rgba(56,189,248,0.85)]'
                              : statusTone === 'paused'
                              ? 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                              : row.allDone
                              ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200'
                              : 'border-white/[0.1] bg-white/[0.06] text-zinc-100'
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
                              : 'text-zinc-100 group-hover:text-white'
                          )}
                          title={cleanTitle}
                        >
                          {cleanTitle}
                        </span>
                      </div>

                      {/* Upgraded 7-Node Connected Telemetry Pipeline Track (fills width cleanly, zero dead void) */}
                      <div className="flex flex-wrap items-center gap-y-1.5 lg:flex-1 lg:flex-nowrap">
                        {stages.map((st, idx) => {
                          const stagePct = st.state === 'running' ? stagePercentMap.get(st.key) : undefined;
                          const nextStage = stages[idx + 1];
                          const connectorDone = st.state === 'done' && nextStage?.state === 'done';
                          const connectorIntoLive =
                            (st.state === 'done' && nextStage?.state === 'running') ||
                            st.state === 'running';
                          const partialVideoPct =
                            st.key === 'video' && st.state === 'warn' && videoTotal > 0
                              ? Math.max(12, Math.min(95, Math.round((videoReady / videoTotal) * 100)))
                              : null;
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
                                  'relative inline-flex shrink-0 items-center gap-1.5 overflow-hidden rounded-lg border px-2 py-1 text-[11px] font-medium transition duration-150 hover:brightness-125',
                                  st.state === 'running'
                                    ? 'border-[#38BDF8]/75 bg-gradient-to-r from-[#38BDF8]/30 via-[#0EA5E9]/20 to-[#38BDF8]/15 text-white shadow-[0_0_16px_-4px_rgba(56,189,248,0.85)] ring-1 ring-[#38BDF8]/30'
                                    : st.state === 'done'
                                    ? 'border-emerald-400/25 bg-gradient-to-b from-emerald-400/[0.11] to-emerald-950/[0.24] text-emerald-100/95 shadow-[inset_0_1px_0_rgba(167,243,208,0.12)] hover:border-emerald-400/45'
                                    : st.state === 'warn'
                                    ? 'border-amber-400/45 bg-gradient-to-b from-amber-500/[0.16] to-amber-950/[0.25] text-amber-100 shadow-[inset_0_1px_0_rgba(253,230,138,0.12)] hover:border-amber-400/70'
                                    : 'border-white/[0.1] bg-[#0B0E17]/90 text-zinc-400 hover:border-white/[0.2] hover:text-zinc-200'
                                )}
                              >
                                {st.state === 'running' ? (
                                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#7DD3FC]" />
                                ) : st.state === 'done' ? (
                                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-emerald-400/20 ring-1 ring-emerald-400/45">
                                    <Check className="h-2 w-2 stroke-[3] text-emerald-300" />
                                  </span>
                                ) : st.state === 'warn' ? (
                                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]" />
                                ) : (
                                  <span className="h-1.5 w-1.5 shrink-0 rounded-full border border-zinc-500" />
                                )}
                                <span className="font-mono text-[11px] leading-none tabular-nums">
                                  {st.label}
                                </span>
                                {stagePct != null && (
                                  <span className="rounded bg-[#38BDF8]/25 px-1 font-mono text-[10px] font-semibold tabular-nums text-[#E0F2FE]">
                                    {stagePct}%
                                  </span>
                                )}
                                {/* Embedded micro progress fill for partial video ratio */}
                                {partialVideoPct !== null && (
                                  <span
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-black/40"
                                  >
                                    <span
                                      className="block h-full bg-gradient-to-r from-amber-400 to-[#E2B354]"
                                      style={{ width: `${partialVideoPct}%` }}
                                    />
                                  </span>
                                )}
                              </button>
                              {idx < stages.length - 1 && (
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    'mx-0.5 hidden h-[1.5px] min-w-[6px] flex-1 max-w-[26px] rounded-full xl:inline-block',
                                    connectorIntoLive
                                      ? 'bg-gradient-to-r from-emerald-400/70 to-[#38BDF8]/90 shadow-[0_0_6px_rgba(56,189,248,0.65)]'
                                      : connectorDone
                                      ? 'bg-gradient-to-r from-emerald-400/45 to-emerald-400/30'
                                      : 'bg-white/[0.1]'
                                  )}
                                />
                              )}
                            </React.Fragment>
                          );
                        })}
                      </div>

                      {/* Episode Chronometer / Duration + Readable Status + Quick Action */}
                      <div className="flex shrink-0 items-center justify-end gap-2 lg:w-[340px]">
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
                              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.09] bg-black/45 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-200"
                            >
                              <Clock className="h-3 w-3 shrink-0 text-zinc-400" />
                              <span>{dur ? formatEpisodeDuration(dur.activeMs) : '—'}</span>
                            </span>
                          );
                        })()}

                        {statusTone === 'running' ? (
                          <span
                            title={primaryActiveDetail || cleanStatusText}
                            className="inline-flex max-w-[165px] items-center gap-1.5 rounded-full border border-[#38BDF8]/35 bg-[#38BDF8]/[0.12] px-2.5 py-0.5 text-[11px] font-medium text-[#BAE6FD] shadow-[0_0_14px_-6px_rgba(56,189,248,0.7)]"
                          >
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#7DD3FC]" />
                            <span className="truncate">{cleanStatusText}</span>
                          </span>
                        ) : statusTone === 'paused' && autoEp ? (
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className="max-w-[155px] truncate rounded-md border border-rose-400/25 bg-rose-500/[0.1] px-2 py-0.5 text-[11px] text-rose-200"
                              title={cleanStatusText}
                            >
                              {cleanStatusText}
                            </span>
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleRetryEpisode(autoEp);
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-400/45 bg-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-100 transition hover:bg-emerald-500/30 disabled:opacity-50"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              重试
                            </button>
                          </div>
                        ) : statusTone === 'done' ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/[0.12] px-2.5 py-0.5 text-[11px] font-medium text-emerald-200">
                            <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                            <span>{cleanStatusText}</span>
                          </span>
                        ) : (
                          <span
                            className="max-w-[165px] truncate rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[11px] text-zinc-300"
                            title={cleanStatusText}
                          >
                            {cleanStatusText}
                          </span>
                        )}
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#F6DFA2]" />
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* Upgraded History Tab */
        <div className="flex flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] bg-black/40 px-4 py-2 sm:px-5">
            {/* Segmented Status Filter Pills */}
            <div className="inline-flex rounded-lg border border-white/[0.09] bg-black/50 p-0.5">
              {(
                [
                  ['all', '全部'],
                  ['completed', '已完成'],
                  ['failed', '失败'],
                  ['interrupted', '已中断'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setFilterStatus(val)}
                  className={cn(
                    'rounded-md px-2.5 py-0.5 text-[11px] font-medium transition',
                    filterStatus === val
                      ? val === 'failed'
                        ? 'bg-rose-500/25 text-rose-100 ring-1 ring-rose-400/45'
                        : val === 'completed'
                        ? 'bg-emerald-500/20 text-emerald-100 ring-1 ring-emerald-400/40'
                        : 'bg-[#E2B354]/20 text-[#FFF2CC] ring-1 ring-[#E2B354]/45'
                      : 'text-zinc-400 hover:text-zinc-100'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Custom Glass Episode Dropdown (zero native OS select chrome) */}
            <div ref={epDropdownRef} className="relative">
              <button
                type="button"
                onClick={() => setEpDropdownOpen((v) => !v)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition',
                  filterEpisodeKey
                    ? 'border-[#E2B354]/50 bg-[#E2B354]/15 text-[#FFF2CC]'
                    : 'border-white/[0.11] bg-black/55 text-zinc-200 hover:border-white/25 hover:text-white'
                )}
              >
                <span>
                  {filterEpisodeKey
                    ? episodeFilterOptions.find(([k]) => k === filterEpisodeKey)?.[1] ?? filterEpisodeKey
                    : '全部剧集'}
                </span>
                <ChevronDown
                  className={cn(
                    'h-3.5 w-3.5 text-zinc-400 transition-transform',
                    epDropdownOpen && 'rotate-180 text-[#F6DFA2]'
                  )}
                />
              </button>
              {epDropdownOpen && (
                <div className="absolute left-0 top-full z-40 mt-1.5 max-h-56 w-36 overflow-y-auto rounded-xl border border-white/[0.15] bg-[#0B0D14] p-1 shadow-[0_18px_42px_rgba(0,0,0,0.92)] scrollbar-thin">
                  <button
                    type="button"
                    onClick={() => {
                      setFilterEpisodeKey('');
                      setEpDropdownOpen(false);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition',
                      !filterEpisodeKey
                        ? 'bg-[#E2B354]/20 font-medium text-[#FFF2CC]'
                        : 'text-zinc-300 hover:bg-white/[0.07] hover:text-white'
                    )}
                  >
                    <span>全部剧集</span>
                    {!filterEpisodeKey && <Check className="h-3 w-3 text-[#E2B354]" />}
                  </button>
                  {episodeFilterOptions.map(([key, label]) => {
                    const active = filterEpisodeKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setFilterEpisodeKey(key);
                          setEpDropdownOpen(false);
                        }}
                        className={cn(
                          'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left font-mono text-xs tabular-nums transition',
                          active
                            ? 'bg-[#E2B354]/20 font-semibold text-[#FFF2CC]'
                            : 'text-zinc-300 hover:bg-white/[0.07] hover:text-white'
                        )}
                      >
                        <span>{label}</span>
                        {active && <Check className="h-3 w-3 text-[#E2B354]" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Segmented Time Range Toggle (replaces clunky native select) */}
            <div className="inline-flex rounded-lg border border-white/[0.09] bg-black/50 p-0.5">
              {(
                [
                  ['7', '近 7 天'],
                  ['all', '全部时间'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setFilterDays(val)}
                  className={cn(
                    'rounded-md px-2 py-0.5 text-[11px] font-medium transition',
                    filterDays === val
                      ? 'bg-white/[0.14] text-white ring-1 ring-white/[0.14]'
                      : 'text-zinc-400 hover:text-zinc-100'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="检索集号、任务名称或报错信息…"
                className="w-full rounded-lg border border-white/[0.11] bg-black/55 py-1 pl-8 pr-2.5 text-xs text-zinc-100 outline-none transition placeholder:text-zinc-500 focus:border-[#E2B354]/60 focus:bg-black/75"
              />
            </div>

            {historyData && (
              <span className="rounded-md border border-white/[0.08] bg-black/45 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300">
                共 {historyData.total} 条
              </span>
            )}
          </div>

          {/* Matching Column Header for History Table */}
          <div className="flex items-center gap-3 border-b border-white/[0.06] bg-black/35 px-7 py-1.5 text-[11px] font-medium tracking-[0.04em] text-zinc-400">
            <span className="w-[82px] shrink-0">状态</span>
            <span className="w-[68px] shrink-0">剧集</span>
            <span className="w-[168px] shrink-0">生产任务</span>
            <span className="hidden flex-1 md:block">结果 / 报错说明</span>
            <span className="hidden w-[92px] shrink-0 text-right sm:block">开始时间</span>
            <span className="w-[112px] shrink-0 text-right">耗时</span>
          </div>

          <div className="h-[224px] space-y-1.5 overflow-y-auto px-3 py-2.5 scrollbar-thin sm:px-4">
            {historyLoading ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-300">
                <Loader2 className="h-4 w-4 animate-spin text-[#E2B354]" />
                <span>正在检索历史任务…</span>
              </div>
            ) : !historyData || historyData.items.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-zinc-400">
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
                      className="rounded-lg border border-white/[0.14] bg-white/[0.05] px-4 py-1 text-xs font-medium text-zinc-200 transition hover:border-[#E2B354]/50 hover:bg-white/[0.1] hover:text-white disabled:opacity-50"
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

      {/* Slim Context-Aware Telemetry Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-black/50 px-4 py-2 text-[11px] sm:px-5">
        <div className="flex flex-wrap items-center gap-2.5 font-mono tabular-nums text-zinc-300">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-0.5">
            <span className="font-sans text-zinc-400">今日完成</span>
            <strong className="text-emerald-300">{snapshot?.todayStats.completed ?? 0}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-0.5">
            <span className="font-sans text-zinc-400">失败</span>
            <strong className="text-rose-300">{snapshot?.todayStats.failed ?? 0}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-0.5">
            <span className="font-sans text-zinc-400">本批积分</span>
            <strong className="text-[#F6DFA2]">{formatCreditsCents(batchSpentCents)}</strong>
            <span className="text-zinc-500">
              / {budgetCapCents != null ? formatCreditsCents(budgetCapCents) : '不限'}
            </span>
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          {tab === 'live' && (
            <button
              type="button"
              onClick={() => setScrollLocked((v) => !v)}
              title={scrollLocked ? '已锁定视图（点击开启自动滚动）' : '自动滚动中（点击锁定视图）'}
              className={cn(
                'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition',
                scrollLocked
                  ? 'border-[#E2B354]/50 bg-[#E2B354]/15 text-[#F6DFA2]'
                  : 'border-white/[0.1] bg-white/[0.03] text-zinc-300 hover:border-white/[0.24] hover:text-white'
              )}
            >
              {scrollLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
              <span>{scrollLocked ? '已锁定滚动' : '自动滚动中'}</span>
            </button>
          )}
          <span className="hidden text-zinc-400 sm:inline">
            {tab === 'live'
              ? '悬停暂停自动滚动 · 点击任务直达工作台对应节点'
              : tab === 'episodes'
              ? '点击任意阶段节点直达对应工序 · 耗时已自动合并并发重叠'
              : '支持按剧集、状态与报错关键词检索 · 点击直达节点复盘'}
          </span>
        </div>
      </div>
    </div>
  );
};
