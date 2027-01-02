import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  Copy,
  Cpu,
  Film,
  History,
  Layers,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AutopilotBatchConfig,
  AutopilotBatchRecord,
  AutopilotCapabilityCheck,
  AutopilotConcurrencyConfig,
  AutopilotMode,
  AutopilotResolutionPolicy,
  AutopilotState,
  EpisodeBrief,
  MissionControlSnapshot,
  MissionControlTaskItem,
  ProjectDetail,
  SeasonSummary,
} from '@manju/shared';
import { creditsLimitForSpec, defaultScriptSpec } from '@manju/shared';
import { api } from '../api/client';
import { useToast } from './Toast';
import { cn, pad2 } from '../utils/format';
import { episodeRoute } from '../utils/routes';

interface AutopilotConfigModalProps {
  open: boolean;
  project: ProjectDetail | null;
  season: SeasonSummary | null;
  capabilities?: AutopilotCapabilityCheck | null;
  snapshot?: MissionControlSnapshot | null;
  onSnapshotChange?: (snapshot: MissionControlSnapshot) => void;
  onClose: () => void;
  onStarted?: (state: AutopilotState) => void;
}

type ModalTab = 'launch' | 'current' | 'history';
type BatchFilter = 'all' | 'completed' | 'running' | 'paused' | 'stopped';

const DEFAULT_CONCURRENCY: AutopilotConcurrencyConfig = {
  text: 2,
  image: 2,
  video: 4,
  postEdit: 1,
  ledger: 1,
};

const NEXT_EPISODE_VALUE = '__next__';

function isEpisodeFullyDone(ep: EpisodeBrief): boolean {
  const ledgerDone = ep.stepStatuses[5] === 'completed';
  const videosReady =
    ep.videoTotalCount === undefined ||
    ep.videoTotalCount === 0 ||
    (ep.videoReadyCount ?? 0) >= ep.videoTotalCount;
  return ledgerDone && Boolean(ep.postEditReady) && videosReady;
}

function formatCredits(cents?: number | null): string {
  if (!cents || !Number.isFinite(cents) || cents <= 0) return '0';
  return (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2);
}

function formatDurationZh(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}秒`;
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return sec > 0 ? `${totalMin}分${String(sec).padStart(2, '0')}秒` : `${totalMin}分`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatBatchStatus(status?: string): {
  label: string;
  pillCls: string;
  dotCls: string;
} {
  switch (status) {
    case 'running':
      return {
        label: '全自动运行中',
        pillCls: 'border-[#38BDF8]/45 bg-[#38BDF8]/15 text-[#BAE6FD]',
        dotCls: 'bg-[#38BDF8] animate-pulse',
      };
    case 'paused':
      return {
        label: '已暂停',
        pillCls: 'border-amber-400/45 bg-amber-500/15 text-amber-200',
        dotCls: 'bg-amber-400',
      };
    case 'completed':
      return {
        label: '已完成',
        pillCls: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200',
        dotCls: 'bg-emerald-400',
      };
    case 'failed':
      return {
        label: '异常结束',
        pillCls: 'border-rose-400/45 bg-rose-500/15 text-rose-200',
        dotCls: 'bg-rose-400',
      };
    case 'stopped':
      return {
        label: '已手动停止',
        pillCls: 'border-white/15 bg-white/[0.06] text-zinc-300',
        dotCls: 'bg-zinc-400',
      };
    default:
      return {
        label: '待机就绪',
        pillCls: 'border-[#E2B354]/40 bg-[#E2B354]/10 text-[#F6DFA2]',
        dotCls: 'bg-[#E2B354]',
      };
  }
}

function formatEpisodeStatus(status: string): { label: string; cls: string } {
  switch (status) {
    case 'completed':
      return { label: '已交付', cls: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200' };
    case 'running':
      return { label: '生产中', cls: 'border-[#38BDF8]/45 bg-[#38BDF8]/15 text-[#BAE6FD]' };
    case 'queued':
      return { label: '排队中', cls: 'border-white/15 bg-white/[0.05] text-zinc-300' };
    case 'paused_error':
      return { label: '异常暂停', cls: 'border-rose-400/45 bg-rose-500/15 text-rose-200' };
    case 'paused_budget':
      return { label: '预算暂停', cls: 'border-amber-400/45 bg-amber-500/15 text-amber-200' };
    case 'skipped':
      return { label: '已跳过', cls: 'border-white/10 bg-white/[0.04] text-zinc-400' };
    case 'cancelled':
      return { label: '已取消', cls: 'border-white/10 bg-white/[0.04] text-zinc-400' };
    default:
      return { label: status, cls: 'border-white/10 bg-white/[0.04] text-zinc-300' };
  }
}

function formatResolutionLabel(policy?: AutopilotResolutionPolicy): string {
  if (policy === '720p') return '统一 720P';
  if (policy === '480p') return '统一 480P';
  return '按提示词预设';
}

function formatPostEditLabel(mode?: 'full' | 'rough_only'): string {
  return mode === 'rough_only' ? '纯净粗剪主轨' : '完整多轨草稿';
}

export const AutopilotConfigModal: React.FC<AutopilotConfigModalProps> = ({
  open,
  project,
  season,
  capabilities,
  snapshot,
  onSnapshotChange,
  onClose,
  onStarted,
}) => {
  const navigate = useNavigate();
  const { pushToast } = useToast();

  const episodes = useMemo(() => season?.episodes ?? [], [season]);
  const latestEpisode = episodes.length > 0 ? episodes[episodes.length - 1] : null;
  const unfinishedEpisodes = useMemo(
    () => episodes.filter((ep) => !isEpisodeFullyDone(ep)),
    [episodes]
  );
  const completedEpisodes = useMemo(
    () => episodes.filter((ep) => isEpisodeFullyDone(ep)),
    [episodes]
  );

  const knownSeasonTarget = useMemo(() => {
    if (!project || !season) return null;
    if (season.seasonNumber === project.currentSeason && project.targetEpisodes > 0) {
      return project.targetEpisodes;
    }
    return null;
  }, [project, season]);

  const canAutoCreateNext = useMemo(() => {
    if (!latestEpisode) return false;
    const latestLedgerDone = latestEpisode.stepStatuses[5] === 'completed';
    if (!latestLedgerDone) return false;
    // 账本回写只是解锁条件之一；本季计划集数是硬上限，达到后本季完结，不能再加集。
    if (knownSeasonTarget && latestEpisode.episodeNumber >= knownSeasonTarget) return false;
    return true;
  }, [latestEpisode, knownSeasonTarget]);

  const nextEpisodeNumber = latestEpisode ? latestEpisode.episodeNumber + 1 : 1;

  // Modal navigation & data state
  const [activeTab, setActiveTab] = useState<ModalTab>('launch');
  const [liveSnapshot, setLiveSnapshot] = useState<MissionControlSnapshot | null>(snapshot ?? null);
  const [batches, setBatches] = useState<AutopilotBatchRecord[]>([]);
  const [batchesLoading, setBatchesLoading] = useState<boolean>(false);
  const [batchFilter, setBatchFilter] = useState<BatchFilter>('all');
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);
  const [batchRunsMap, setBatchRunsMap] = useState<Record<string, MissionControlTaskItem[]>>({});
  const [batchRunsLoadingId, setBatchRunsLoadingId] = useState<string | null>(null);
  const [controlBusy, setControlBusy] = useState<boolean>(false);
  const [recheckingCaps, setRecheckingCaps] = useState<boolean>(false);

  // Launch form state
  const [mode, setMode] = useState<AutopilotMode>('single_episode');
  const [startEpisodeId, setStartEpisodeId] = useState<string>('');
  const [startPickerOpen, setStartPickerOpen] = useState<boolean>(false);
  const startPickerRef = useRef<HTMLDivElement | null>(null);
  const [targetEpisodeInput, setTargetEpisodeInput] = useState<string>('');
  const [resolutionPolicy, setResolutionPolicy] =
    useState<AutopilotResolutionPolicy>('from_prompt');
  const [maxEpisodeCredits, setMaxEpisodeCredits] = useState<string>('4000');
  const [unlimitedEpisodeCredits, setUnlimitedEpisodeCredits] = useState<boolean>(false);
  const [episodeLimitTouched, setEpisodeLimitTouched] = useState<boolean>(false);
  const [maxBatchCredits, setMaxBatchCredits] = useState<string>('12000');
  const [unlimitedBatchCredits, setUnlimitedBatchCredits] = useState<boolean>(false);
  const [batchLimitTouched, setBatchLimitTouched] = useState<boolean>(false);
  const [postEditMode, setPostEditMode] = useState<'full' | 'rough_only'>('full');
  const [videoReviewEnabled, setVideoReviewEnabled] = useState(false);
  const [concurrency, setConcurrency] = useState<AutopilotConcurrencyConfig>(DEFAULT_CONCURRENCY);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (snapshot) setLiveSnapshot(snapshot);
  }, [snapshot]);

  const refreshData = useCallback(
    async (silent = false) => {
      if (!project?.projectId) return;
      if (!silent) setBatchesLoading(true);
      try {
        const [snap, batchList] = await Promise.all([
          api.getAutopilotSnapshot(project.projectId),
          api.listAutopilotBatches(project.projectId),
        ]);
        setLiveSnapshot(snap);
        onSnapshotChange?.(snap);
        setBatches(batchList);
      } catch {
        // keep last known snapshot
      } finally {
        if (!silent) setBatchesLoading(false);
      }
    },
    [project?.projectId, onSnapshotChange]
  );

  // Initialize form & pick smart default tab when opening
  useEffect(() => {
    if (!open || !season) return;
    const curStatus = (snapshot ?? liveSnapshot)?.autopilot?.status;
    setActiveTab(curStatus === 'running' || curStatus === 'paused' ? 'current' : 'launch');

    const defaultStartId =
      unfinishedEpisodes.length > 0
        ? unfinishedEpisodes[0].episodeId
        : canAutoCreateNext
        ? NEXT_EPISODE_VALUE
        : latestEpisode?.episodeId ?? '';
    setStartEpisodeId(defaultStartId);
    const startNum =
      defaultStartId === NEXT_EPISODE_VALUE
        ? nextEpisodeNumber
        : episodes.find((ep) => ep.episodeId === defaultStartId)?.episodeNumber ?? 1;
    if (knownSeasonTarget && knownSeasonTarget >= startNum) {
      setTargetEpisodeInput(String(Math.min(knownSeasonTarget, startNum + 2)));
    } else {
      setTargetEpisodeInput(String(startNum + 2));
    }
    setFormError(null);
    setSubmitting(false);
    setStartPickerOpen(false);
    setExpandedBatchId(null);
    setEpisodeLimitTouched(false);
    setBatchLimitTouched(false);
    void refreshData(false);
  }, [
    open,
    season?.seasonId,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close custom dropdown on outside click & Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (startPickerOpen) setStartPickerOpen(false);
        else onClose();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (startPickerRef.current && !startPickerRef.current.contains(e.target as Node)) {
        setStartPickerOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open, startPickerOpen, onClose]);

  const isAutoNextSelected = startEpisodeId === NEXT_EPISODE_VALUE && canAutoCreateNext;
  const selectedStartEp = useMemo(
    () =>
      isAutoNextSelected
        ? null
        : episodes.find((e) => e.episodeId === startEpisodeId) ?? latestEpisode,
    [isAutoNextSelected, episodes, startEpisodeId, latestEpisode]
  );

  const activeAutopilot = liveSnapshot?.autopilot ?? snapshot?.autopilot ?? null;
  const startEpNum = isAutoNextSelected
    ? nextEpisodeNumber
    : selectedStartEp?.episodeNumber ?? 1;
  const parsedPreviewTarget =
    mode === 'until_episode'
      ? Math.max(startEpNum, Number(targetEpisodeInput.trim()) || startEpNum)
      : startEpNum;
  const plannedEpisodeCount = Math.max(1, parsedPreviewTarget - startEpNum + 1);
  const startSpec = isAutoNextSelected
    ? defaultScriptSpec(nextEpisodeNumber)
    : selectedStartEp?.scriptSpec ?? defaultScriptSpec(startEpNum);
  const defaultEpisodeLimit = creditsLimitForSpec(startSpec);
  const defaultBatchLimit = defaultEpisodeLimit * plannedEpisodeCount;

  // 安全阀默认按剧本规格联动：单集按 90 秒 4000 / 65-70 秒 3000 / 120 秒 5000，
  // 整批总上限 = 单集上限 × 计划集数；本人手动改过或复用历史配置后不再覆盖。
  useEffect(() => {
    if (!open || !season) return;
    if (!episodeLimitTouched && !unlimitedEpisodeCredits)
      setMaxEpisodeCredits(String(defaultEpisodeLimit));
    if (!batchLimitTouched && !unlimitedBatchCredits)
      setMaxBatchCredits(String(defaultBatchLimit));
  }, [open, season, defaultEpisodeLimit, defaultBatchLimit,
    episodeLimitTouched, batchLimitTouched, unlimitedEpisodeCredits, unlimitedBatchCredits]);
  const isPipelineBusy =
    activeAutopilot?.status === 'running' || activeAutopilot?.status === 'paused';
  const hasCurrentBatch = Boolean(activeAutopilot?.batchId);

  const filteredBatches = useMemo(() => {
    if (batchFilter === 'all') return batches;
    return batches.filter((b) => {
      if (batchFilter === 'stopped') return b.status === 'stopped' || b.status === 'failed' || b.status === 'idle';
      return b.status === batchFilter;
    });
  }, [batches, batchFilter]);

  const historySummary = useMemo(() => {
    const totalBatches = batches.length;
    const deliveredEpKeys = new Set<string>();
    let totalTasks = 0;
    let totalCreditsCents = 0;
    for (const b of batches) {
      totalTasks += b.totalTasks;
      totalCreditsCents += b.batchSpentCreditsCents;
      for (const ep of b.episodes) {
        if (ep.status === 'completed') deliveredEpKeys.add(ep.episodeKey);
      }
    }
    return {
      totalBatches,
      deliveredEpisodes: deliveredEpKeys.size,
      totalTasks,
      totalCreditsCents,
    };
  }, [batches]);

  const currentBatchRecord = useMemo(
    () =>
      activeAutopilot?.batchId
        ? batches.find((b) => b.batchId === activeAutopilot.batchId) ?? null
        : null,
    [activeAutopilot?.batchId, batches]
  );

  if (!open || !project || !season) return null;

  const activeCapabilities = liveSnapshot?.capabilities ?? capabilities;
  const capsReady = activeCapabilities ? activeCapabilities.ready : true;
  const estPerEpisodeCredits =
    resolutionPolicy === '480p' ? 1450 : 2800;
  const estTotalCredits = plannedEpisodeCount * estPerEpisodeCredits;

  const headerStatusMeta = formatBatchStatus(activeAutopilot?.status);

  const applyBatchConfig = (cfg: AutopilotBatchConfig | null, sourceLabel: string) => {
    if (!cfg) {
      pushToast({ tone: 'info', title: '该早期批次无参数快照，已切换至默认推荐配置' });
      setActiveTab('launch');
      return;
    }
    setMode(cfg.mode);
    setResolutionPolicy(cfg.videoResolutionPolicy);
    setPostEditMode(cfg.postEditMode);
    setVideoReviewEnabled(Boolean(cfg.videoReviewEnabled));
    setEpisodeLimitTouched(true);
    setBatchLimitTouched(true);
    if (cfg.maxEpisodeCredits === null) {
      setUnlimitedEpisodeCredits(true);
    } else {
      setUnlimitedEpisodeCredits(false);
      setMaxEpisodeCredits(String(cfg.maxEpisodeCredits));
    }
    if (cfg.maxBatchCredits === null) {
      setUnlimitedBatchCredits(true);
    } else {
      setUnlimitedBatchCredits(false);
      setMaxBatchCredits(String(cfg.maxBatchCredits));
    }
    if (cfg.concurrency) {
      setConcurrency({ ...DEFAULT_CONCURRENCY, ...cfg.concurrency });
    }
    setActiveTab('launch');
    pushToast({
      tone: 'success',
      title: '已复用历史批次配置',
      description: `已载入 ${sourceLabel} 的分辨率、剪映、预算与并发参数`,
    });
  };

  const handleToggleBatchRuns = async (batchId: string) => {
    if (expandedBatchId === batchId) {
      setExpandedBatchId(null);
      return;
    }
    setExpandedBatchId(batchId);
    if (batchRunsMap[batchId]) return;
    setBatchRunsLoadingId(batchId);
    try {
      const page = await api.listAutopilotHistory(project.projectId, {
        batchId,
        limit: 60,
      });
      setBatchRunsMap((prev) => ({ ...prev, [batchId]: page.items }));
    } catch {
      pushToast({ tone: 'error', title: '读取批次任务明细失败' });
    } finally {
      setBatchRunsLoadingId(null);
    }
  };

  const handleBatchAction = async (
    action: 'pause' | 'resume' | 'stop' | 'stop_force',
    successTitle: string
  ) => {
    setControlBusy(true);
    try {
      if (action === 'pause') await api.pauseAutopilot(project.projectId);
      else if (action === 'resume') await api.resumeAutopilot(project.projectId);
      else if (action === 'stop') await api.stopAutopilot(project.projectId, false);
      else await api.stopAutopilot(project.projectId, true);
      pushToast({ tone: 'success', title: successTitle });
      await refreshData(true);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '操作失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setControlBusy(false);
    }
  };

  const handleEpisodeAction = async (
    episodeKey: string,
    action: 'retry' | 'skip'
  ) => {
    setControlBusy(true);
    try {
      if (action === 'retry') {
        await api.retryAutopilotEpisode(project.projectId, episodeKey);
        pushToast({ tone: 'success', title: `已重新排入 ${episodeKey}` });
      } else {
        await api.skipAutopilotEpisode(project.projectId, episodeKey);
        pushToast({ tone: 'info', title: `已跳过 ${episodeKey}` });
      }
      await refreshData(true);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '操作失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setControlBusy(false);
    }
  };

  const handleRecheckCaps = async () => {
    setRecheckingCaps(true);
    try {
      const snap = await api.getAutopilotSnapshot(project.projectId);
      setLiveSnapshot(snap);
      onSnapshotChange?.(snap);
      pushToast({
        tone: snap.capabilities.ready ? 'success' : 'info',
        title: snap.capabilities.ready ? '本机环境预检通过' : '仍存在待处理预检项',
      });
    } catch {
      pushToast({ tone: 'error', title: '环境预检刷新失败' });
    } finally {
      setRecheckingCaps(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (isPipelineBusy) {
      setFormError('当前已有运行中或暂停中的批次，请先前往「当前批次」续跑或停止。');
      return;
    }

    if (!capsReady) {
      setFormError('当前本机环境预检未通过，请先解决右侧预检提示项。');
      return;
    }

    if (!isAutoNextSelected && !selectedStartEp) {
      setFormError('当前季暂无可用剧集，请先创建首集。');
      return;
    }

    let parsedTarget: number;
    if (mode === 'until_episode') {
      const n = Number(targetEpisodeInput.trim());
      if (!Number.isInteger(n) || n < startEpNum) {
        setFormError(`目标结束集号需为大于等于第 ${pad2(startEpNum)} 集的正整数。`);
        return;
      }
      if (knownSeasonTarget && n > knownSeasonTarget) {
        setFormError(`目标结束集号不能超过本季目标集数 ${knownSeasonTarget} 集。`);
        return;
      }
      parsedTarget = n;
    } else {
      parsedTarget = startEpNum;
    }

    let epLimit: number | null = null;
    if (!unlimitedEpisodeCredits) {
      const v = Number(maxEpisodeCredits.trim());
      if (!Number.isFinite(v) || v <= 0) {
        setFormError('单集积分上限需为正数，或切换为「不限」。');
        return;
      }
      epLimit = Math.round(v * 100) / 100;
    }

    let batchLimit: number | null = null;
    if (!unlimitedBatchCredits) {
      const v = Number(maxBatchCredits.trim());
      if (!Number.isFinite(v) || v <= 0) {
        setFormError('整批总积分上限需为正数，或切换为「不限」。');
        return;
      }
      batchLimit = Math.round(v * 100) / 100;
    }

    setSubmitting(true);
    try {
      const state = await api.startAutopilot(project.projectId, {
        seasonId: season.seasonId,
        mode,
        startEpisodeId: isAutoNextSelected ? NEXT_EPISODE_VALUE : selectedStartEp!.episodeId,
        targetEpisodeNumber: parsedTarget,
        videoResolutionPolicy: resolutionPolicy,
        maxEpisodeCredits: epLimit,
        maxBatchCredits: batchLimit,
        postEditMode,
        videoReviewEnabled,
        concurrency,
      });
      pushToast({
        tone: 'success',
        title: '自动流水线已点火启动',
        description:
          mode === 'single_episode'
            ? `${isAutoNextSelected ? '已自动新建并' : '正在'}推进第 ${pad2(startEpNum)} 集到底`
            : `${isAutoNextSelected ? '已自动新建第 ' + pad2(startEpNum) + ' 集，' : ''}正在连续生产第 ${pad2(startEpNum)}–${pad2(parsedTarget)} 集`,
      });
      onStarted?.(state);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '启动自动流水线失败';
      setFormError(msg);
      pushToast({ tone: 'error', title: '启动失败', description: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const selectedStartDisplay = isAutoNextSelected
    ? {
        badge: `第 ${pad2(nextEpisodeNumber)} 集`,
        title: '自动新建并开启下一集',
        tag: '推荐',
        tagCls: 'border-[#38BDF8]/40 bg-[#38BDF8]/15 text-[#BAE6FD]',
      }
    : selectedStartEp
    ? {
        badge: `第 ${pad2(selectedStartEp.episodeNumber)} 集`,
        title: selectedStartEp.title || selectedStartEp.episodeId,
        tag: isEpisodeFullyDone(selectedStartEp) ? '已完成' : '待继续',
        tagCls: isEpisodeFullyDone(selectedStartEp)
          ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
          : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200',
      }
    : {
        badge: '暂无剧集',
        title: '请先创建首集',
        tag: '',
        tagCls: '',
      };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-5 backdrop-blur-md"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="自动流水线"
        className="relative flex max-h-[90vh] w-full max-w-[960px] flex-col overflow-hidden rounded-2xl border border-[#E2B354]/30 bg-[#090B11] shadow-[0_36px_110px_-20px_rgba(0,0,0,0.96),0_0_0_1px_rgba(255,255,255,0.04)_inset]"
      >
        {/* Top Ambient Telemetry Accent */}
        <div className="h-[2px] w-full shrink-0 bg-gradient-to-r from-[#38BDF8] via-[#E2B354] to-[#38BDF8]" />

        {/* Header + Segmented Navigation */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-gradient-to-r from-[#0F121C] via-[#0C0E16] to-[#0B0D14] px-5 py-3.5 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E2B354]/45 bg-gradient-to-br from-[#E2B354]/20 to-[#38BDF8]/15 text-[#F6DFA2] shadow-[0_0_24px_-10px_rgba(226,179,84,0.85)]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-base font-semibold tracking-[0.04em] text-white sm:text-lg">
                  自动流水线
                </h2>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                    headerStatusMeta.pillCls
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', headerStatusMeta.dotCls)} />
                  {headerStatusMeta.label}
                </span>
              </div>
              <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                {project.name} · 第 {pad2(season.seasonNumber)} 季 {season.title}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {/* 3-Tab Segmented Switch */}
            <div className="inline-flex items-center rounded-xl border border-white/[0.1] bg-[#06070B] p-1">
              <button
                type="button"
                onClick={() => setActiveTab('launch')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition',
                  activeTab === 'launch'
                    ? 'bg-gradient-to-b from-[#E2B354]/25 to-[#E2B354]/10 text-[#FFF2CC] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                    : 'text-zinc-400 hover:text-zinc-200'
                )}
              >
                <Play className="h-3 w-3" />
                <span>新建批次</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('current')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition',
                  activeTab === 'current'
                    ? 'bg-gradient-to-b from-[#38BDF8]/25 to-[#38BDF8]/10 text-[#E0F2FE] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                    : 'text-zinc-400 hover:text-zinc-200'
                )}
              >
                <Activity className="h-3 w-3" />
                <span>当前批次</span>
                {activeAutopilot?.status === 'running' && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[#38BDF8] animate-pulse" />
                )}
                {activeAutopilot?.status === 'paused' && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition',
                  activeTab === 'history'
                    ? 'bg-white/[0.12] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                    : 'text-zinc-400 hover:text-zinc-200'
                )}
              >
                <History className="h-3 w-3" />
                <span>历史流水线</span>
                <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-zinc-300">
                  {batches.length}
                </span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭自动流水线弹窗"
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-400 transition hover:border-white/25 hover:bg-white/[0.08] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* ================= TAB 1: LAUNCH CONFIGURATOR ================= */}
        {activeTab === 'launch' && (
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5 scrollbar-thin">
              {/* Active Batch Guard Banner */}
              {isPipelineBusy && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-100">
                  <div className="flex items-center gap-2.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>
                      当前已有{activeAutopilot?.status === 'running' ? '运行中' : '暂停中'}的流水线批次，需先续跑完成或停止后才可开启新批次。
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('current')}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300/45 bg-amber-400/15 px-3 py-1 font-medium text-amber-100 transition hover:bg-amber-400/25"
                  >
                    <span>前往当前批次</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* 2-Column Cockpit Grid */}
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                {/* LEFT COLUMN (7 cols): Production Scope & Quality Strategy */}
                <div className="space-y-4 lg:col-span-7">
                  {/* 1. Production Mode */}
                  <section className="rounded-xl border border-white/[0.08] bg-[#0D1018] p-4">
                    <div className="mb-3 flex items-center justify-between">
                      <span className="text-xs font-semibold tracking-[0.05em] text-zinc-200">
                        1 · 生产模式与剧集范围
                      </span>
                      <span className="font-mono text-[11px] text-zinc-400">
                        本季已建 {episodes.length} 集
                        {knownSeasonTarget ? ` / 目标 ${knownSeasonTarget} 集` : ''}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {[
                        {
                          id: 'single_episode' as AutopilotMode,
                          title: '单集全自动推进',
                          desc: '从节拍、剧本、独立质检、分镜补图到生片与剪映草稿一站交付',
                          tag: '稳妥单集',
                        },
                        {
                          id: 'until_episode' as AutopilotMode,
                          title: '多集连续生产',
                          desc: '账本回写即自动创建下一集并流水线并发推进，适合批量连产',
                          tag: '批量连产',
                        },
                      ].map((opt) => {
                        const active = mode === opt.id;
                        return (
                          <button
                          key={opt.id}
                          type="button"
                          onClick={() => setMode(opt.id)}
                            className={cn(
                              'group relative rounded-xl border p-3.5 text-left transition',
                              active
                                ? 'border-[#E2B354]/70 bg-gradient-to-br from-[#E2B354]/15 via-[#E2B354]/[0.06] to-transparent shadow-[0_0_24px_-14px_rgba(226,179,84,0.85)]'
                                : 'border-white/[0.08] bg-[#090B11] hover:border-white/[0.2]'
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={cn(
                                  'text-sm font-semibold',
                                  active ? 'text-[#FFF2CC]' : 'text-zinc-100'
                                )}
                              >
                                {opt.title}
                              </span>
                              <span
                                className={cn(
                                  'rounded-md border px-1.5 py-0.5 text-[10px] font-medium',
                                  active
                                    ? 'border-[#E2B354]/50 bg-[#E2B354]/20 text-[#F6DFA2]'
                                    : 'border-white/10 bg-white/[0.04] text-zinc-400'
                                )}
                              >
                                {opt.tag}
                              </span>
                            </div>
                            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
                              {opt.desc}
                            </p>
                          </button>
                        );
                      })}
                    </div>

                    {/* Episode Picker + Target Range */}
                    <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-12">
                      {/* Custom Dark Start Episode Dropdown */}
                      <div
                        ref={startPickerRef}
                        className={cn('relative', mode === 'until_episode' ? 'sm:col-span-7' : 'sm:col-span-12')}
                      >
                        <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                          起始剧集
                        </label>
                        <button
                          type="button"
                          onClick={() => setStartPickerOpen((v) => !v)}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-xl border bg-[#07090F] px-3 py-2.5 text-left transition',
                            startPickerOpen
                              ? 'border-[#38BDF8]/70 shadow-[0_0_0_2px_rgba(56,189,248,0.12)]'
                              : 'border-white/[0.12] hover:border-white/[0.25]'
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 rounded-md border border-white/[0.1] bg-white/[0.06] px-2 py-0.5 font-mono text-[11px] font-semibold text-zinc-100">
                              {selectedStartDisplay.badge}
                            </span>
                            <span className="truncate text-xs font-medium text-zinc-100">
                              {selectedStartDisplay.title}
                            </span>
                            {selectedStartDisplay.tag && (
                              <span
                                className={cn(
                                  'shrink-0 rounded-full border px-1.5 py-0.5 text-[10px]',
                                  selectedStartDisplay.tagCls
                                )}
                              >
                                {selectedStartDisplay.tag}
                              </span>
                            )}
                          </div>
                          <ChevronDown
                            className={cn(
                              'h-4 w-4 shrink-0 text-zinc-400 transition-transform',
                              startPickerOpen && 'rotate-180 text-[#7DD3FC]'
                            )}
                          />
                        </button>

                        {startPickerOpen && (
                          <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 max-h-64 overflow-y-auto rounded-xl border border-white/[0.14] bg-[#0B0D14] p-1.5 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.95)] scrollbar-thin">
                            {canAutoCreateNext && (
                              <div className="mb-1">
                                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#7DD3FC]">
                                  开启新集（推荐）
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setStartEpisodeId(NEXT_EPISODE_VALUE);
                                    setStartPickerOpen(false);
                                    if (mode === 'until_episode') {
                                      const curT = Number(targetEpisodeInput.trim());
                                      if (!Number.isInteger(curT) || curT < nextEpisodeNumber) {
                                        setTargetEpisodeInput(
                                          String(
                                            knownSeasonTarget
                                              ? Math.min(knownSeasonTarget, nextEpisodeNumber + 2)
                                              : nextEpisodeNumber + 2
                                          )
                                        );
                                      }
                                    }
                                  }}
                                  className={cn(
                                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition',
                                    startEpisodeId === NEXT_EPISODE_VALUE
                                      ? 'bg-[#38BDF8]/15 text-[#E0F2FE]'
                                      : 'text-zinc-200 hover:bg-white/[0.06]'
                                  )}
                                >
                                  <span className="flex items-center gap-2 min-w-0">
                                    <Plus className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                                    <span className="truncate font-medium">
                                      自动新建并启动 第 {pad2(nextEpisodeNumber)} 集
                                    </span>
                                  </span>
                                  {startEpisodeId === NEXT_EPISODE_VALUE && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                                  )}
                                </button>
                              </div>
                            )}

                            {unfinishedEpisodes.length > 0 && (
                              <div className="mb-1">
                                <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-emerald-300/90">
                                  待完成剧集
                                </div>
                                {unfinishedEpisodes.map((ep) => {
                                  const active = startEpisodeId === ep.episodeId;
                                  return (
                                    <button
                                      key={ep.episodeId}
                                      type="button"
                                      onClick={() => {
                                        setStartEpisodeId(ep.episodeId);
                                        setStartPickerOpen(false);
                                        if (mode === 'until_episode') {
                                          const curT = Number(targetEpisodeInput.trim());
                                          if (!Number.isInteger(curT) || curT < ep.episodeNumber) {
                                            setTargetEpisodeInput(
                                            String(
                                              knownSeasonTarget
                                                ? Math.min(knownSeasonTarget, ep.episodeNumber + 2)
                                                : ep.episodeNumber + 2
                                            )
                                            );
                                          }
                                        }
                                      }}
                                      className={cn(
                                        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition',
                                        active
                                          ? 'bg-[#E2B354]/15 text-[#FFF2CC]'
                                          : 'text-zinc-200 hover:bg-white/[0.06]'
                                      )}
                                    >
                                      <span className="truncate">
                                        第 {pad2(ep.episodeNumber)} 集 · {ep.title}
                                      </span>
                                      {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#E2B354]" />}
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {completedEpisodes.length > 0 && (
                              <div>
                                <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-zinc-500">
                                  已完成剧集（复跑 / 补剪）
                                </div>
                                {[...completedEpisodes].reverse().map((ep) => {
                                  const active = startEpisodeId === ep.episodeId;
                                  return (
                                    <button
                                      key={ep.episodeId}
                                      type="button"
                                      onClick={() => {
                                        setStartEpisodeId(ep.episodeId);
                                        setStartPickerOpen(false);
                                      }}
                                      className={cn(
                                        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition',
                                        active
                                          ? 'bg-white/[0.1] text-white'
                                          : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                                      )}
                                    >
                                      <span className="truncate">
                                        第 {pad2(ep.episodeNumber)} 集 · {ep.title}
                                      </span>
                                      <span className="shrink-0 text-[10px] text-zinc-500">已完成</span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Target Episode Input (only in until_episode mode) */}
                      {mode === 'until_episode' && (
                        <div className="sm:col-span-5">
                          <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                            目标结束集号
                          </label>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={startEpNum}
                              max={knownSeasonTarget ?? undefined}
                              step={1}
                              value={targetEpisodeInput}
                              onChange={(e) => setTargetEpisodeInput(e.target.value)}
                              className="w-full rounded-xl border border-white/[0.12] bg-[#07090F] px-3 py-2 font-mono text-sm text-zinc-100 outline-none transition focus:border-[#38BDF8]/70"
                            />
                            <div className="flex shrink-0 gap-1">
                              {[2, 3, 5].map((cnt) => {
                                const v = knownSeasonTarget
                                  ? Math.min(knownSeasonTarget, startEpNum + cnt - 1)
                                  : startEpNum + cnt - 1;
                                const isSel = Number(targetEpisodeInput) === v;
                                return (
                                  <button
                                    key={cnt}
                                    type="button"
                                    onClick={() => setTargetEpisodeInput(String(v))}
                                    className={cn(
                                      'rounded-lg border px-2 py-2 text-[11px] font-medium transition',
                                      isSel
                                        ? 'border-[#38BDF8]/60 bg-[#38BDF8]/20 text-[#E0F2FE]'
                                        : 'border-white/[0.1] bg-[#07090F] text-zinc-400 hover:border-white/25 hover:text-zinc-200'
                                    )}
                                  >
                                    {cnt}集
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {isAutoNextSelected && (
                      <p className="mt-2.5 flex items-center gap-1.5 text-[11px] text-[#7DD3FC]">
                        <Sparkles className="h-3 w-3 shrink-0" />
                        <span>
                          启动后自动继承第 {pad2(latestEpisode?.episodeNumber ?? 1)} 集定稿账本，新建第{' '}
                          {pad2(nextEpisodeNumber)} 集并直接入列生产。
                        </span>
                      </p>
                    )}
                    {!isAutoNextSelected && selectedStartEp && isEpisodeFullyDone(selectedStartEp) && (
                      <p className="mt-2.5 flex items-center gap-1.5 text-[11px] text-amber-300/90">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span>
                           {knownSeasonTarget && latestEpisode && latestEpisode.episodeNumber >= knownSeasonTarget
                             ? `本季目标集数 ${knownSeasonTarget} 集已完结，不能继续新建下一集。`
                             : `第 ${pad2(selectedStartEp.episodeNumber)} 集已完结；如需产出新剧集，请切换起始剧集为「自动新建并启动 第 ${pad2(nextEpisodeNumber)} 集」。`}
                        </span>
                      </p>
                    )}
                  </section>

                  {/* 2. Output & Editing Strategy */}
                  <section className="rounded-xl border border-white/[0.08] bg-[#0D1018] p-4">
                    <div className="mb-3 text-xs font-semibold tracking-[0.05em] text-zinc-200">
                      2 · 成片画质与剪映装配策略
                    </div>
                    <div className="space-y-3.5">
                      <div>
                        <div className="mb-1.5 text-[11px] text-zinc-400">视频分辨率策略</div>
                        <div className="grid grid-cols-3 gap-2">
                          {[
                            { id: 'from_prompt' as const, label: '按提示词预设', sub: '推荐 · 自动区分定音' },
                            { id: '720p' as const, label: '统一 720P', sub: '正片高清统一规格' },
                            { id: '480p' as const, label: '统一 480P', sub: '低积分极速样片' },
                          ].map((opt) => {
                            const active = resolutionPolicy === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setResolutionPolicy(opt.id)}
                                className={cn(
                                  'rounded-xl border px-3 py-2 text-left transition',
                                  active
                                    ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#E0F2FE]'
                                    : 'border-white/[0.08] bg-[#090B11] text-zinc-300 hover:border-white/[0.2]'
                                )}
                              >
                                <div className="text-xs font-semibold">{opt.label}</div>
                                <div className="mt-0.5 text-[10px] text-zinc-400">{opt.sub}</div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1.5 text-[11px] text-zinc-400">剪映专业版草稿装配</div>
                        <div className="grid grid-cols-2 gap-2">
                          {[
                            {
                              id: 'full' as const,
                              label: '完整多轨草稿（推荐）',
                              sub: '自动铺设正片、补镜覆轨、音效与双语字幕占位',
                            },
                            {
                              id: 'rough_only' as const,
                              label: '仅纯净粗剪主轨',
                              sub: '只拼接主视频底片，适合后续人工全量精剪',
                            },
                          ].map((opt) => {
                            const active = postEditMode === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setPostEditMode(opt.id)}
                                className={cn(
                                  'rounded-xl border px-3 py-2 text-left transition',
                                  active
                                    ? 'border-[#E2B354]/60 bg-[#E2B354]/15 text-[#FFF2CC]'
                                    : 'border-white/[0.08] bg-[#090B11] text-zinc-300 hover:border-white/[0.2]'
                                )}
                              >
                                <div className="text-xs font-semibold">{opt.label}</div>
                                <div className="mt-0.5 text-[10px] text-zinc-400">{opt.sub}</div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/[0.08] bg-[#080A10] px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={videoReviewEnabled}
                          onChange={(e) => setVideoReviewEnabled(e.target.checked)}
                          className="mt-0.5 h-3.5 w-3.5 accent-[#38BDF8]"
                        />
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold text-zinc-200">
                            正片齐备后先在飞书判断是否需要补镜
                          </span>
                          <span className="mt-0.5 block text-[10px] leading-relaxed text-zinc-400">
                            默认关闭。开启后每集只做一次“要不要补镜”的判断，意见保存与生成清单确认分开；整段原片和补镜都保留给剪映人工筛选，不会自动放行剪辑或替代原生成前确认。
                          </span>
                        </span>
                      </label>
                    </div>
                  </section>

                  {/* 3. Concurrency Slots (Always Visible Compact Strip) */}
                  <section className="rounded-xl border border-white/[0.08] bg-[#0D1018] p-4">
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-[0.05em] text-zinc-200">
                        <SlidersHorizontal className="h-3.5 w-3.5 text-[#38BDF8]" />
                        3 · 本机并发槽位配额
                      </span>
                      <span className="inline-flex items-center gap-1 text-[10px] text-zinc-500">
                        <Cpu className="h-3 w-3" />
                        剪映与账本锁定单路防冲突
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      {[
                        { key: 'text' as const, label: '编剧', min: 1, max: 2 },
                        { key: 'image' as const, label: '补图', min: 1, max: 2 },
                        { key: 'video' as const, label: '生片', min: 1, max: 4 },
                        { key: 'postEdit' as const, label: '剪映', min: 1, max: 1 },
                        { key: 'ledger' as const, label: '账本', min: 1, max: 1 },
                      ].map((slot) => {
                        const val = concurrency[slot.key];
                        const locked = slot.min === slot.max;
                        return (
                          <div
                            key={slot.key}
                            className="rounded-xl border border-white/[0.08] bg-[#080A10] px-2 py-2 text-center"
                          >
                            <div className="text-[11px] text-zinc-400">{slot.label}</div>
                            <div className="mt-1.5 flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                disabled={locked || val <= slot.min}
                                onClick={() =>
                                  setConcurrency((prev) => ({
                                    ...prev,
                                    [slot.key]: Math.max(slot.min, prev[slot.key] - 1),
                                  }))
                                }
                                className="flex h-5 w-5 items-center justify-center rounded border border-white/10 bg-white/[0.04] text-zinc-300 transition hover:bg-white/[0.1] disabled:opacity-30"
                              >
                                <Minus className="h-2.5 w-2.5" />
                              </button>
                              <span className="w-5 font-mono text-xs font-semibold tabular-nums text-white">
                                {val}
                              </span>
                              <button
                                type="button"
                                disabled={locked || val >= slot.max}
                                onClick={() =>
                                  setConcurrency((prev) => ({
                                    ...prev,
                                    [slot.key]: Math.min(slot.max, prev[slot.key] + 1),
                                  }))
                                }
                                className="flex h-5 w-5 items-center justify-center rounded border border-white/10 bg-white/[0.04] text-zinc-300 transition hover:bg-white/[0.1] disabled:opacity-30"
                              >
                                <Plus className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </div>

                {/* RIGHT COLUMN (5 cols): Live Launch Brief + Budget Valve + Environment Check */}
                <div className="space-y-4 lg:col-span-5">
                  {/* Live Plan Preview Card */}
                  <section className="rounded-xl border border-[#E2B354]/30 bg-gradient-to-b from-[#14141D] via-[#0E1019] to-[#0A0C13] p-4 shadow-[0_16px_40px_-24px_rgba(226,179,84,0.65)]">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#F6DFA2]">本批执行总览</span>
                      <span className="rounded-full border border-[#E2B354]/35 bg-[#E2B354]/10 px-2 py-0.5 font-mono text-[10px] text-[#F6DFA2]">
                        预计 {plannedEpisodeCount} 集
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2.5">
                      <div className="rounded-lg border border-white/[0.07] bg-black/35 px-3 py-2">
                        <div className="text-[10px] text-zinc-400">目标集段</div>
                        <div className="mt-0.5 font-mono text-sm font-semibold text-white">
                          {plannedEpisodeCount === 1
                            ? `第 ${pad2(startEpNum)} 集`
                            : `第 ${pad2(startEpNum)}–${pad2(parsedPreviewTarget)} 集`}
                        </div>
                      </div>
                      <div className="rounded-lg border border-white/[0.07] bg-black/35 px-3 py-2">
                        <div className="text-[10px] text-zinc-400">参考积分估算</div>
                        <div className="mt-0.5 font-mono text-sm font-semibold text-[#F6DFA2]">
                          ≈ {estTotalCredits.toLocaleString()}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px] text-zinc-300">
                      <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5">
                        {formatResolutionLabel(resolutionPolicy)}
                      </span>
                      <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5">
                        {formatPostEditLabel(postEditMode)}
                      </span>
                      <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono">
                        并发 {concurrency.text}/{concurrency.image}/{concurrency.video}/1/1
                      </span>
                    </div>
                  </section>

                  {/* Credits Safety Valve */}
                  <section className="rounded-xl border border-white/[0.08] bg-[#0D1018] p-4">
                    <div className="mb-3 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                        <Coins className="h-3.5 w-3.5 text-[#E2B354]" />
                        积分安全阀
                      </span>
                      <span className="text-[10px] text-zinc-500">超额自动暂停，不扣超支费</span>
                    </div>
                    <div className="mb-3 rounded-lg border border-[#E2B354]/20 bg-[#E2B354]/[0.06] px-2.5 py-1.5 text-[10px] leading-relaxed text-[#F6DFA2]">
                      默认按本集剧本规格：90 秒 4000 / 65-70 秒 3000 / 120 秒 5000 积分·单集；当前起始集
                      {startSpec === 70 ? ' 65-70 秒' : ` ${startSpec} 秒`}默认 {defaultEpisodeLimit} 积分/集，
                      整批 {plannedEpisodeCount} 集默认 {defaultBatchLimit} 积分。手动修改或复用历史配置后不再自动覆盖。
                    </div>
                    <div className="space-y-3">
                      <div>
                        <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
                          <span>单集积分上限</span>
                          <button
                            type="button"
                            onClick={() => setUnlimitedEpisodeCredits((v) => !v)}
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-[10px] font-medium transition',
                              unlimitedEpisodeCredits
                                ? 'border-[#E2B354]/50 bg-[#E2B354]/15 text-[#F6DFA2]'
                                : 'border-white/10 bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                            )}
                          >
                            {unlimitedEpisodeCredits ? '✓ 不限' : '设为不限'}
                          </button>
                        </div>
                        <input
                          type="number"
                          min={1}
                          step="any"
                          disabled={unlimitedEpisodeCredits}
                          value={maxEpisodeCredits}
                          onChange={(e) => {
                            setEpisodeLimitTouched(true);
                            setMaxEpisodeCredits(e.target.value);
                            if (!batchLimitTouched && !unlimitedBatchCredits) {
                              const v = Number(e.target.value.trim());
                              if (Number.isFinite(v) && v > 0)
                                setMaxBatchCredits(String(Math.round(v * plannedEpisodeCount * 100) / 100));
                            }
                          }}
                          className="w-full rounded-xl border border-white/[0.12] bg-[#07090F] px-3 py-2 font-mono text-sm text-zinc-100 outline-none transition focus:border-[#E2B354]/70 disabled:opacity-40"
                        />
                      </div>

                      <div>
                        <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
                          <span>整批总积分上限</span>
                          <button
                            type="button"
                            onClick={() => setUnlimitedBatchCredits((v) => !v)}
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-[10px] font-medium transition',
                              unlimitedBatchCredits
                                ? 'border-[#E2B354]/50 bg-[#E2B354]/15 text-[#F6DFA2]'
                                : 'border-white/10 bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                            )}
                          >
                            {unlimitedBatchCredits ? '✓ 不限' : '设为不限'}
                          </button>
                        </div>
                        <input
                          type="number"
                          min={1}
                          step="any"
                          disabled={unlimitedBatchCredits}
                          value={maxBatchCredits}
                          onChange={(e) => {
                            setBatchLimitTouched(true);
                            setMaxBatchCredits(e.target.value);
                          }}
                          className="w-full rounded-xl border border-white/[0.12] bg-[#07090F] px-3 py-2 font-mono text-sm text-zinc-100 outline-none transition focus:border-[#E2B354]/70 disabled:opacity-40"
                        />
                      </div>
                    </div>
                  </section>

                  {/* Environment Capability Pre-check */}
                  {activeCapabilities && (
                    <section
                      className={cn(
                        'rounded-xl border p-3.5 text-xs',
                        activeCapabilities.ready
                          ? 'border-emerald-400/25 bg-emerald-500/[0.06]'
                          : 'border-rose-400/40 bg-rose-500/[0.08]'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-semibold">
                          {activeCapabilities.ready ? (
                            <>
                              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                              <span className="text-emerald-200">本机执行环境就绪</span>
                            </>
                          ) : (
                            <>
                              <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
                              <span className="text-rose-200">环境预检未通过</span>
                            </>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={recheckingCaps}
                          onClick={() => void handleRecheckCaps()}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-black/30 px-2 py-1 text-[10px] text-zinc-300 transition hover:border-white/25 hover:text-white disabled:opacity-50"
                        >
                          <RefreshCw className={cn('h-3 w-3', recheckingCaps && 'animate-spin')} />
                          重检
                        </button>
                      </div>
                      <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-[11px]">
                        {[
                          { label: '文字编导', ok: activeCapabilities.hasTextRunner },
                          { label: '资产补图', ok: activeCapabilities.hasImageRunner },
                          { label: '剪映预装', ok: activeCapabilities.hasPostEditRunner },
                          { label: '生片脚本', ok: activeCapabilities.hasHappywanScript },
                          { label: '生片密钥', ok: activeCapabilities.hasHappywanKey },
                          { label: '草稿工具', ok: activeCapabilities.hasJianyingBuilder },
                        ].map((item) => (
                          <span
                            key={item.label}
                            className={cn(
                              'inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[10px]',
                              item.ok
                                ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200'
                                : 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                            )}
                          >
                            <span>{item.ok ? '✓' : '×'}</span>
                            <span>{item.label}</span>
                          </span>
                        ))}
                      </div>
                      {activeCapabilities.warnings.length > 0 && (
                        <ul className="mt-2.5 list-disc space-y-1 pl-4 text-[11px] text-rose-200/90">
                          {activeCapabilities.warnings.map((w, idx) => (
                            <li key={idx}>{w}</li>
                          ))}
                        </ul>
                      )}
                    </section>
                  )}
                </div>
              </div>

              {formError && (
                <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-400/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <span>{formError}</span>
                </div>
              )}
            </div>

            {/* Sticky Footer */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.08] bg-[#0B0D14] px-5 py-3.5 sm:px-6">
              <div className="hidden items-center gap-2 text-[11px] text-zinc-400 sm:flex">
                <Film className="h-3.5 w-3.5 text-[#E2B354]" />
                <span>
                  启动后可在主屏「任务生产大厅」实时跟踪每集进度与读秒
                </span>
              </div>
              <div className="ml-auto flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.04] px-4 py-2 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={
                    submitting ||
                    isPipelineBusy ||
                    !capsReady ||
                    (!isAutoNextSelected && !selectedStartEp)
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E2B354] via-[#F2D388] to-[#38BDF8] px-5 py-2 text-xs font-semibold text-[#060608] shadow-[0_10px_28px_-10px_rgba(56,189,248,0.65)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>{submitting ? '正在点火启动…' : '立即启动自动流水线'}</span>
                </button>
              </div>
            </div>
          </form>
        )}

        {/* ================= TAB 2: CURRENT BATCH ================= */}
        {activeTab === 'current' && (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5 scrollbar-thin">
            {!hasCurrentBatch || !activeAutopilot ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.12] bg-[#0D1018]/60 py-14 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#E2B354]/30 bg-[#E2B354]/10 text-[#F6DFA2]">
                  <Activity className="h-5 w-5" />
                </div>
                <p className="mt-3 text-sm font-medium text-zinc-200">暂无运行中或近期批次</p>
                <p className="mt-1 text-xs text-zinc-400">
                  前往「新建批次」启动全自动流水线，或在「历史流水线」查看过往交付记录
                </p>
                <div className="mt-4 flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => setActiveTab('launch')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E2B354] to-[#F2D388] px-4 py-2 text-xs font-semibold text-[#060608]"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    去新建批次
                  </button>
                  {batches.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('history')}
                      className="rounded-xl border border-white/15 bg-white/[0.05] px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-white/[0.1]"
                    >
                      查看历史流水线 ({batches.length})
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Top Batch Hero Strip */}
                <div className="rounded-2xl border border-white/[0.1] bg-gradient-to-br from-[#121625] via-[#0D1019] to-[#090B11] p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium',
                            headerStatusMeta.pillCls
                          )}
                        >
                          <span className={cn('h-1.5 w-1.5 rounded-full', headerStatusMeta.dotCls)} />
                          {headerStatusMeta.label}
                        </span>
                        <span className="font-mono text-xs text-zinc-400">
                          批次 #{activeAutopilot.batchId?.slice(0, 8)}
                        </span>
                        <span className="text-xs text-zinc-500">
                          发起于 {formatDateTime(activeAutopilot.startedAt)}
                        </span>
                      </div>
                      {activeAutopilot.pauseReason && activeAutopilot.status === 'paused' && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-200">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                          <span>暂停原因：{activeAutopilot.pauseReason}</span>
                        </p>
                      )}
                    </div>

                    {/* Batch Control Buttons */}
                    <div className="flex flex-wrap items-center gap-2">
                      {activeAutopilot.status === 'running' && (
                        <>
                          <button
                            type="button"
                            disabled={controlBusy}
                            onClick={() => void handleBatchAction('pause', '已暂停自动流水线')}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/45 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-50"
                          >
                            <Pause className="h-3.5 w-3.5" />
                            暂停派发
                          </button>
                          <button
                            type="button"
                            disabled={controlBusy}
                            onClick={() => void handleBatchAction('stop', '已停止后续派发')}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-100 transition hover:bg-rose-500/25 disabled:opacity-50"
                          >
                            <Square className="h-3.5 w-3.5" />
                            优雅停止
                          </button>
                        </>
                      )}
                      {activeAutopilot.status === 'paused' && (
                        <>
                          <button
                            type="button"
                            disabled={controlBusy}
                            onClick={() => void handleBatchAction('resume', '已恢复自动流水线续跑')}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E2B354] to-[#F2D388] px-3.5 py-1.5 text-xs font-semibold text-[#060608] transition hover:brightness-110 disabled:opacity-50"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            一键续跑
                          </button>
                          <button
                            type="button"
                            disabled={controlBusy}
                            onClick={() => void handleBatchAction('stop', '已终止当前批次')}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-100 transition hover:bg-rose-500/25 disabled:opacity-50"
                          >
                            <Square className="h-3.5 w-3.5" />
                            停止批次
                          </button>
                        </>
                      )}
                      {!isPipelineBusy && (
                        <button
                          type="button"
                          onClick={() =>
                            applyBatchConfig(
                              activeAutopilot.config,
                              `批次 #${activeAutopilot.batchId?.slice(0, 6)}`
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E2B354]/45 bg-[#E2B354]/15 px-3 py-1.5 text-xs font-medium text-[#FFF0C2] transition hover:bg-[#E2B354]/25"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          复用本批参数开新批
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 4 KPI Cards */}
                  <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-xl border border-white/[0.07] bg-black/35 px-3.5 py-2.5">
                      <div className="text-[11px] text-zinc-400">剧集交付</div>
                      <div className="mt-1 font-mono text-base font-semibold text-white">
                        {activeAutopilot.episodes.filter((e) => e.status === 'completed').length} /{' '}
                        {activeAutopilot.episodes.length} 集
                      </div>
                    </div>
                    <div className="rounded-xl border border-white/[0.07] bg-black/35 px-3.5 py-2.5">
                      <div className="text-[11px] text-zinc-400">已耗积分</div>
                      <div className="mt-1 font-mono text-base font-semibold text-[#F6DFA2]">
                        {formatCredits(activeAutopilot.batchSpentCreditsCents)}
                        {activeAutopilot.config?.maxBatchCredits ? (
                          <span className="ml-1 text-[11px] font-normal text-zinc-400">
                            / {activeAutopilot.config.maxBatchCredits}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="rounded-xl border border-white/[0.07] bg-black/35 px-3.5 py-2.5">
                      <div className="text-[11px] text-zinc-400">累计生产耗时</div>
                      <div className="mt-1 font-mono text-base font-semibold text-[#BAE6FD]">
                        {currentBatchRecord?.durationMs
                          ? formatDurationZh(currentBatchRecord.durationMs)
                          : '—'}
                      </div>
                    </div>
                    <div className="rounded-xl border border-white/[0.07] bg-black/35 px-3.5 py-2.5">
                      <div className="text-[11px] text-zinc-400">执行策略</div>
                      <div className="mt-1 truncate text-xs font-medium text-zinc-200">
                        {formatResolutionLabel(activeAutopilot.config?.videoResolutionPolicy)} ·{' '}
                        {formatPostEditLabel(activeAutopilot.config?.postEditMode)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Per-Episode Progress List */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-semibold text-zinc-300">本批剧集执行明细</span>
                    <span className="text-[11px] text-zinc-500">
                      共 {activeAutopilot.episodes.length} 集
                    </span>
                  </div>
                  {activeAutopilot.episodes.map((ep) => {
                    const st = formatEpisodeStatus(ep.status);
                    const epStats = currentBatchRecord?.episodes.find(
                      (x) => x.episodeKey === ep.episodeKey
                    );
                    const canRetry = ep.status === 'paused_error' || ep.status === 'paused_budget';
                    const canSkip =
                      isPipelineBusy && ep.status !== 'completed' && ep.status !== 'skipped';
                    return (
                      <div
                        key={ep.episodeKey}
                        className="rounded-xl border border-white/[0.08] bg-[#0D1018] p-3.5 transition hover:border-white/[0.16]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="rounded-lg border border-white/[0.1] bg-white/[0.06] px-2.5 py-1 font-mono text-xs font-semibold text-white">
                              第 {pad2(ep.episodeNumber)} 集
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-xs font-semibold text-zinc-100">
                                  {ep.title || ep.episodeId}
                                </span>
                                <span
                                  className={cn(
                                    'shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium',
                                    st.cls
                                  )}
                                >
                                  {st.label}
                                </span>
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-zinc-400">
                                <span>当前阶段：{ep.currentStageLabel}</span>
                                <span className="font-mono">
                                  积分：{formatCredits(ep.spentCreditsCents)}
                                </span>
                                {epStats?.durationMs ? (
                                  <span className="font-mono">
                                    耗时：{formatDurationZh(epStats.durationMs)}
                                  </span>
                                ) : null}
                                <span className={ep.ledgerDone ? 'text-emerald-300' : 'text-zinc-500'}>
                                  {ep.ledgerDone ? '✓ 账本已结' : '○ 账本待结'}
                                </span>
                                <span className={ep.postEditDone ? 'text-emerald-300' : 'text-zinc-500'}>
                                  {ep.postEditDone ? '✓ 剪映就绪' : '○ 剪映待装'}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {canRetry && (
                              <button
                                type="button"
                                disabled={controlBusy}
                                onClick={() => void handleEpisodeAction(ep.episodeKey, 'retry')}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#E2B354]/50 bg-[#E2B354]/15 px-2.5 py-1 text-[11px] font-medium text-[#FFF0C2] transition hover:bg-[#E2B354]/25 disabled:opacity-50"
                              >
                                <RotateCcw className="h-3 w-3" />
                                重试
                              </button>
                            )}
                            {canSkip && (
                              <button
                                type="button"
                                disabled={controlBusy}
                                onClick={() => void handleEpisodeAction(ep.episodeKey, 'skip')}
                                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:bg-white/[0.1] disabled:opacity-50"
                              >
                                <SkipForward className="h-3 w-3" />
                                跳过
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                navigate(episodeRoute(project.projectId, ep.seasonId, ep.episodeId));
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1 text-[11px] text-zinc-200 transition hover:border-[#38BDF8]/50 hover:text-[#BAE6FD]"
                            >
                              工作台
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {ep.lastError && (
                          <div className="mt-2.5 rounded-lg border border-rose-400/25 bg-rose-500/[0.08] px-3 py-1.5 text-[11px] text-rose-200">
                            {ep.lastError}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================= TAB 3: HISTORICAL PIPELINES ================= */}
        {activeTab === 'history' && (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Summary Metrics + Filter Bar */}
            <div className="shrink-0 space-y-3 border-b border-white/[0.07] bg-[#0B0E16] px-5 py-3.5 sm:px-6">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-xl border border-white/[0.07] bg-[#090B11] px-3.5 py-2">
                  <div className="text-[10px] text-zinc-400">历史总批次</div>
                  <div className="mt-0.5 font-mono text-base font-semibold text-white">
                    {historySummary.totalBatches} 批
                  </div>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#090B11] px-3.5 py-2">
                  <div className="text-[10px] text-zinc-400">累计交付剧集</div>
                  <div className="mt-0.5 font-mono text-base font-semibold text-emerald-300">
                    {historySummary.deliveredEpisodes} 集
                  </div>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#090B11] px-3.5 py-2">
                  <div className="text-[10px] text-zinc-400">累计执行任务</div>
                  <div className="mt-0.5 font-mono text-base font-semibold text-[#BAE6FD]">
                    {historySummary.totalTasks} 项
                  </div>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#090B11] px-3.5 py-2">
                  <div className="text-[10px] text-zinc-400">累计消耗积分</div>
                  <div className="mt-0.5 font-mono text-base font-semibold text-[#F6DFA2]">
                    {formatCredits(historySummary.totalCreditsCents)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { id: 'all' as BatchFilter, label: '全部批次' },
                    { id: 'completed' as BatchFilter, label: '已完成' },
                    { id: 'running' as BatchFilter, label: '运行中' },
                    { id: 'paused' as BatchFilter, label: '已暂停' },
                    { id: 'stopped' as BatchFilter, label: '已停止' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setBatchFilter(f.id)}
                      className={cn(
                        'rounded-lg border px-2.5 py-1 text-[11px] font-medium transition',
                        batchFilter === f.id
                          ? 'border-[#E2B354]/55 bg-[#E2B354]/15 text-[#FFF0C2]'
                          : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                      )}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={batchesLoading}
                  onClick={() => void refreshData(false)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
                >
                  <RefreshCw className={cn('h-3 w-3', batchesLoading && 'animate-spin')} />
                  刷新
                </button>
              </div>
            </div>

            {/* Batch List */}
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6 scrollbar-thin">
              {batchesLoading && batches.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin text-[#38BDF8]" />
                  <span>正在载入历史流水线记录…</span>
                </div>
              ) : filteredBatches.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.1] bg-[#0D1018]/50 py-14 text-center">
                  <Layers className="h-7 w-7 text-zinc-600" />
                  <p className="mt-2.5 text-xs font-medium text-zinc-300">
                    {batches.length === 0 ? '暂无历史流水线批次' : '当前筛选条件下暂无批次'}
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    每次启动自动流水线后，批次策略、剧集交付与任务明细都会自动归档在此
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredBatches.map((batch) => {
                    const st = formatBatchStatus(batch.status);
                    const isExpanded = expandedBatchId === batch.batchId;
                    const runs = batchRunsMap[batch.batchId] ?? [];
                    const isLoadingRuns = batchRunsLoadingId === batch.batchId;
                    const epNums = batch.episodes.map((e) => e.episodeNumber);
                    const epRangeLabel =
                      epNums.length === 0
                        ? '空批次'
                        : epNums.length === 1
                        ? `第 ${pad2(epNums[0])} 集`
                        : `第 ${pad2(Math.min(...epNums))}–${pad2(Math.max(...epNums))} 集`;

                    return (
                      <div
                        key={batch.batchId}
                        className="overflow-hidden rounded-xl border border-white/[0.09] bg-[#0D1018] transition hover:border-white/[0.18]"
                      >
                        <div className="p-4">
                          {/* Row 1: Header + Actions */}
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={cn(
                                    'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                                    st.pillCls
                                  )}
                                >
                                  <span className={cn('h-1.5 w-1.5 rounded-full', st.dotCls)} />
                                  {st.label}
                                </span>
                                <span className="text-sm font-semibold text-white">
                                  {epRangeLabel}
                                </span>
                                <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                                  #{batch.batchId.slice(0, 8)}
                                </span>
                                {batch.inferredFromRuns && (
                                  <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-zinc-500">
                                    历史任务回溯
                                  </span>
                                )}
                              </div>

                              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                                <span className="inline-flex items-center gap-1 font-mono">
                                  <Clock className="h-3 w-3 text-zinc-500" />
                                  {formatDateTime(batch.startedAt)}
                                  {batch.endedAt ? ` → ${formatDateTime(batch.endedAt)}` : ''}
                                </span>
                                <span className="font-mono text-[#BAE6FD]">
                                  耗时 {batch.durationMs > 0 ? formatDurationZh(batch.durationMs) : '—'}
                                </span>
                                <span className="font-mono text-[#F6DFA2]">
                                  积分 {formatCredits(batch.batchSpentCreditsCents)}
                                </span>
                                <span className="font-mono">
                                  任务 {batch.completedTasks}/{batch.totalTasks} 成功
                                  {batch.failedTasks > 0 ? (
                                    <span className="ml-1 text-rose-300">
                                      （{batch.failedTasks} 失败）
                                    </span>
                                  ) : null}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              {batch.config && !isPipelineBusy && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    applyBatchConfig(batch.config, `批次 #${batch.batchId.slice(0, 6)}`)
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#E2B354]/40 bg-[#E2B354]/10 px-2.5 py-1 text-[11px] font-medium text-[#F6DFA2] transition hover:bg-[#E2B354]/20"
                                >
                                  <Copy className="h-3 w-3" />
                                  复用配置
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleToggleBatchRuns(batch.batchId)}
                                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-200 transition hover:border-white/25 hover:bg-white/[0.08]"
                              >
                                <span>{isExpanded ? '收起明细' : '任务明细'}</span>
                                {isExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          </div>

                          {/* Row 2: Episode Chips + Strategy Tags */}
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {batch.episodes.map((ep) => {
                                const epOk = ep.status === 'completed';
                                return (
                                  <button
                                    key={ep.episodeKey}
                                    type="button"
                                    onClick={() => {
                                      onClose();
                                      navigate(episodeRoute(project.projectId, ep.seasonId, ep.episodeId));
                                    }}
                                    title={`${ep.title || ep.episodeId} · ${ep.completedTaskCount}/${ep.taskCount} 项完成`}
                                    className={cn(
                                      'inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition',
                                      epOk
                                        ? 'border-emerald-400/25 bg-emerald-500/[0.08] text-emerald-200 hover:border-emerald-400/50'
                                        : 'border-white/[0.1] bg-white/[0.04] text-zinc-300 hover:border-[#38BDF8]/50'
                                    )}
                                  >
                                    {epOk ? (
                                      <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                                    ) : (
                                      <Clock className="h-3 w-3 text-amber-300" />
                                    )}
                                    <span className="font-mono font-semibold">
                                      第 {pad2(ep.episodeNumber)} 集
                                    </span>
                                    {ep.spentCreditsCents > 0 && (
                                      <span className="font-mono text-[10px] text-zinc-400">
                                        {formatCredits(ep.spentCreditsCents)}分
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>

                            {batch.config && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400">
                                <span className="rounded border border-white/[0.08] bg-black/30 px-1.5 py-0.5">
                                  {batch.config.mode === 'until_episode' ? '连续多集' : '单集推进'}
                                </span>
                                <span className="rounded border border-white/[0.08] bg-black/30 px-1.5 py-0.5">
                                  {formatResolutionLabel(batch.config.videoResolutionPolicy)}
                                </span>
                                <span className="rounded border border-white/[0.08] bg-black/30 px-1.5 py-0.5">
                                  {formatPostEditLabel(batch.config.postEditMode)}
                                </span>
                                {batch.config.maxBatchCredits !== null && (
                                  <span className="rounded border border-white/[0.08] bg-black/30 px-1.5 py-0.5 font-mono">
                                    限额 {batch.config.maxBatchCredits}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Expandable Batch Task Timeline */}
                        {isExpanded && (
                          <div className="border-t border-white/[0.07] bg-[#080A10] px-4 py-3">
                            {isLoadingRuns ? (
                              <div className="flex items-center justify-center gap-2 py-5 text-xs text-zinc-400">
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#38BDF8]" />
                                <span>加载该批次任务执行记录…</span>
                              </div>
                            ) : runs.length === 0 ? (
                              <p className="py-4 text-center text-xs text-zinc-500">
                                该批次暂无底层任务明细记录
                              </p>
                            ) : (
                              <div className="max-h-64 space-y-1 overflow-y-auto pr-1 scrollbar-thin">
                                {runs.map((item) => {
                                  const ok = item.status === 'completed';
                                  const fail = item.status === 'failed';
                                  return (
                                    <button
                                      key={item.id}
                                      type="button"
                                      onClick={() => {
                                        onClose();
                                        navigate(
                                          `${episodeRoute(project.projectId, item.seasonId, item.episodeId)}?node=${encodeURIComponent(item.targetNodeId)}`
                                        );
                                      }}
                                      className="flex w-full items-center justify-between gap-3 rounded-lg border border-transparent bg-white/[0.02] px-2.5 py-1.5 text-left text-xs transition hover:border-white/[0.1] hover:bg-white/[0.05]"
                                    >
                                      <div className="flex min-w-0 items-center gap-2">
                                        {ok ? (
                                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                                        ) : fail ? (
                                          <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                                        ) : (
                                          <Clock className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                                        )}
                                        <span className="shrink-0 font-mono text-[11px] text-zinc-400">
                                          第{pad2(item.episodeNumber)}集
                                        </span>
                                        <span className="shrink-0 font-medium text-zinc-100">
                                          {item.taskLabel}
                                        </span>
                                        {item.errorMessage && (
                                          <span className="truncate text-[11px] text-rose-300">
                                            · {item.errorMessage}
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex shrink-0 items-center gap-2.5 font-mono text-[11px] text-zinc-400">
                                        <span>{formatDateTime(item.startedAt)}</span>
                                        <span className="w-16 text-right text-zinc-300">
                                          {item.durationMs ? formatDurationZh(item.durationMs) : '—'}
                                        </span>
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
