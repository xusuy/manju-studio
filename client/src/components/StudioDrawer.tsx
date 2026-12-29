import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  FileCode2,
  History,
  Image as ImageIcon,
  Lock,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AgentProgressPayload,
  AgentProgressPhase,
  AgentRunRecord,
  AgentRunStatus,
  AgentStreamEvent,
  AgentTaskKind,
  MediaAssetItem,
  MountPlan,
  ProjectAssetsPayload,
  RhythmMode,
  ScriptSpec,
  StepNumber,
} from '@manju/shared';
import { api, subscribeAgentRunStream } from '../api/client';
import {
  cn,
  formatBytes,
  formatClockTime,
  formatDurationMs,
  formatElapsedClock,
  formatLedgerValue,
  formatProgressDetail,
  formatTimeAgo,
} from '../utils/format';
import type { LightboxMedia } from './MediaLightbox';
import { MarkdownViewer } from './MarkdownViewer';
import { useToast } from './Toast';

export type DrawerTab = 'mount' | 'assets' | 'agent';

export interface RunProgressInfo {
  running: boolean;
  headline: string;
  percent: number;
  startedAt: string;
  engineLabel: string;
}

interface StudioDrawerProps {
  open: boolean;
  tab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
  projectId: string;
  seasonId: string;
  episodeId: string;
  episodeKey?: string;
  focusedStep: StepNumber;
  rhythmMode?: RhythmMode;
  scriptSpec?: ScriptSpec;
  onOpenLightbox: (media: LightboxMedia) => void;
  onAgentRunningChange?: (running: boolean) => void;
  onRunProgressChange?: (info: RunProgressInfo | null) => void;
  onRunFinished?: () => void;
  /** Increment to externally request aborting the active run */
  cancelSignal?: number;
}

const TIMELINE_STEPS = [
  { key: 'mounting', label: '装载上下文' },
  { key: 'prompting', label: '编排指令' },
  { key: 'generating', label: 'AI 深度生成' },
  { key: 'validating', label: '校验落盘' },
] as const;

function phaseToTimelineIndex(phase: AgentProgressPhase | null, completed: boolean): number {
  if (completed) return TIMELINE_STEPS.length;
  switch (phase) {
    case 'mounting':
      return 0;
    case 'prompting':
      return 1;
    case 'generating':
      return 2;
    case 'validating':
    case 'finalizing':
      return 3;
    default:
      return 0;
  }
}

function defaultEngineLabel(taskKind?: AgentTaskKind): string {
  return taskKind === 'image_gen' ? 'AI 视觉生图' : taskKind === 'video_gen' ? 'AI 视频生成' : 'AI';
}

function statusDisplay(status: AgentRunStatus): { label: string; className: string } {
  switch (status) {
    case 'completed':
      return {
        label: '已完成',
        className: 'border-[#34D399]/35 bg-[#34D399]/15 text-[#6EE7B7]',
      };
    case 'running':
      return {
        label: '生成中',
        className: 'border-[#E2B354]/40 bg-[#E2B354]/15 text-[#EDD08A]',
      };
    case 'cancelled':
      return {
        label: '已停止',
        className: 'border-white/15 bg-white/[0.06] text-zinc-300',
      };
    case 'interrupted':
      return {
        label: '已中断',
        className: 'border-[#E2B354]/35 bg-[#E2B354]/10 text-[#F5D08A]',
      };
    case 'failed':
    default:
      return {
        label: '未成功',
        className: 'border-[#EF4444]/35 bg-[#EF4444]/15 text-[#FCA5A5]',
      };
  }
}

export const StudioDrawer: React.FC<StudioDrawerProps> = ({
  open,
  tab,
  onTabChange,
  onClose,
  projectId,
  seasonId,
  episodeId,
  episodeKey,
  focusedStep,
  rhythmMode,
  scriptSpec,
  onOpenLightbox,
  onAgentRunningChange,
  onRunProgressChange,
  onRunFinished,
  cancelSignal,
}) => {
  const { pushToast } = useToast();

  // Mount tab state
  const [mountPlan, setMountPlan] = useState<MountPlan | null>(null);
  const [mountLoading, setMountLoading] = useState(false);
  const [previewFile, setPreviewFile] = useState<{ relPath: string; content: string } | null>(
    null
  );

  // Assets & Ledger tab state
  const [assets, setAssets] = useState<ProjectAssetsPayload | null>(null);
  const [ledger, setLedger] = useState<Record<string, unknown> | null>(null);
  const [assetQuery, setAssetQuery] = useState('');

  // AI tab state
  const [taskKind, setTaskKind] = useState<AgentTaskKind>('general');
  const [dryRunPreview, setDryRunPreview] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [runs, setRuns] = useState<AgentRunRecord[]>([]);
  const [activeRun, setActiveRun] = useState<AgentRunRecord | null>(null);
  const [events, setEvents] = useState<AgentStreamEvent[]>([]);
  const [latestProgress, setLatestProgress] = useState<AgentProgressPayload | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [rawLogsOpen, setRawLogsOpen] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());

  const unsubRef = useRef<(() => void) | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const lastCancelSignalRef = useRef<number>(cancelSignal ?? 0);
  const latestProgressRef = useRef<AgentProgressPayload | null>(null);
  latestProgressRef.current = latestProgress;
  const activeRunRef = useRef<AgentRunRecord | null>(null);
  activeRunRef.current = activeRun;

  // Live 1s clock while streaming
  useEffect(() => {
    if (!streaming) return;
    setNowTs(Date.now());
    const id = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [streaming]);

  const loadMount = useCallback(async () => {
    setMountLoading(true);
    try {
      const plan = await api.getStepMount(projectId, seasonId, episodeId, focusedStep);
      setMountPlan(plan);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '获取最小挂载失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setMountLoading(false);
    }
  }, [projectId, seasonId, episodeId, focusedStep, pushToast]);

  const loadAssetsAndLedger = useCallback(async () => {
    try {
      const [a, l] = await Promise.all([
        api.getProjectAssets(projectId, seasonId),
        api.getProjectLedger(projectId),
      ]);
      setAssets(a);
      const parsed =
        l && typeof l === 'object' && 'parsed' in l && l.parsed && typeof l.parsed === 'object'
          ? (l.parsed as Record<string, unknown>)
          : (l as unknown as Record<string, unknown>);
      setLedger(parsed);
    } catch {
      // keep silent in drawer background fetch
    }
  }, [projectId, seasonId]);

  const loadRuns = useCallback(async () => {
    try {
      const rList = await api.listAgentRuns({ projectId, episodeKey });
      setRuns(rList);
    } catch {
      // ignore initial error
    }
  }, [projectId, episodeKey]);

  // Reset active SSE subscription and logs when switching project/season/episode
  useEffect(() => {
    unsubRef.current?.();
    unsubRef.current = null;
    setEvents([]);
    setLatestProgress(null);
    setActiveRun(null);
    setStreaming(false);
    setRuns([]);
    setRawLogsOpen(false);
    onRunProgressChange?.(null);
  }, [projectId, seasonId, episodeId, onRunProgressChange]);

  useEffect(() => {
    if (!open) return;
    if (tab === 'mount') void loadMount();
    if (tab === 'assets') void loadAssetsAndLedger();
    if (tab === 'agent') void loadRuns();
  }, [open, tab, focusedStep, rhythmMode, scriptSpec, loadMount, loadAssetsAndLedger, loadRuns]);

  useEffect(() => {
    onAgentRunningChange?.(streaming);
  }, [streaming, onAgentRunningChange]);

  // Emit progress updates to parent (for header timer & floating dock capsule)
  useEffect(() => {
    if (!activeRun || !streaming) {
      onRunProgressChange?.(null);
      return;
    }
    const engineLabel =
      latestProgress?.engineLabel ||
      activeRun.engineLabel ||
      defaultEngineLabel(activeRun.taskKind);
    onRunProgressChange?.({
      running: true,
      headline: latestProgress?.headline || 'AI 正在准备执行…',
      percent: Math.max(0, Math.min(100, Math.round(latestProgress?.percent ?? 4))),
      startedAt: activeRun.startedAt,
      engineLabel,
    });
  }, [streaming, activeRun, latestProgress, onRunProgressChange]);

  useEffect(() => {
    if (rawLogsOpen) {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [events.length, rawLogsOpen]);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
      unsubRef.current = null;
    };
  }, []);

  const attachStream = useCallback(
    (runId: string, initialRun?: AgentRunRecord) => {
      unsubRef.current?.();
      setStreaming(true);
      setEvents([]);
      setLatestProgress(null);
      if (initialRun) {
        setActiveRun(initialRun);
      }

      let lastErrorMessage = '';

      unsubRef.current = subscribeAgentRunStream(runId, {
        onEvent: (ev) => {
          setEvents((prev) => [...prev.slice(-1500), ev]);

          if (ev.type === 'error') {
            lastErrorMessage = ev.data.message.replace(/^Error:\s*/i, '');
          }

          if (ev.type === 'meta') {
            setActiveRun((prev) => {
              if (prev && prev.runId === runId) {
                return {
                  ...prev,
                  engineLabel: ev.data.engineLabel || prev.engineLabel,
                  taskKind: ev.data.taskKind || prev.taskKind,
                  startedAt: ev.data.startedAt || prev.startedAt,
                };
              }
              return prev;
            });
          }

          if (ev.type === 'progress') {
            setLatestProgress(ev.data);
          }

          if (ev.type === 'done') {
            setStreaming(false);
            const finalStatus = ev.data.status;
            const doneAt = new Date().toISOString();
            setActiveRun((prev) =>
              prev && prev.runId === runId
                ? {
                    ...prev,
                    status: finalStatus,
                    endedAt: prev.endedAt || doneAt,
                    durationMs: ev.data.durationMs ?? prev.durationMs,
                  }
                : prev
            );
            const curEngine =
              latestProgressRef.current?.engineLabel ||
              activeRunRef.current?.engineLabel ||
              defaultEngineLabel(activeRunRef.current?.taskKind);

            setLatestProgress((prev) => {
              if (finalStatus === 'completed') {
                return {
                  phase: 'finalizing',
                  percent: 100,
                  headline: `${curEngine} 已生成完成`,
                  detail: `总耗时 ${formatDurationMs(ev.data.durationMs)}，结果已校验并落盘`,
                  engineLabel: curEngine,
                  ts: new Date().toISOString(),
                };
              }
              if (finalStatus === 'cancelled') {
                return {
                  phase: prev?.phase ?? 'generating',
                  percent: prev?.percent ?? 0,
                  headline: 'AI 生成已手动停止',
                  detail: `已运行 ${formatDurationMs(ev.data.durationMs)}`,
                  engineLabel: curEngine,
                  ts: new Date().toISOString(),
                };
              }
              return {
                phase: prev?.phase ?? 'generating',
                percent: prev?.percent ?? 0,
                headline: 'AI 生成未完成',
                detail: lastErrorMessage
                  ? `${lastErrorMessage}（耗时 ${formatDurationMs(ev.data.durationMs)}）`
                  : `耗时 ${formatDurationMs(ev.data.durationMs)}，请展开下方详细输出查看原因`,
                engineLabel: curEngine,
                ts: new Date().toISOString(),
              };
            });

            if (finalStatus === 'failed') {
              setRawLogsOpen(true);
            }

            setActiveRun((prev) =>
              prev && prev.runId === runId
                ? {
                    ...prev,
                    status: finalStatus,
                    durationMs: ev.data.durationMs,
                    exitCode: ev.data.exitCode,
                    errorMessage: lastErrorMessage || prev.errorMessage,
                  }
                : prev
            );

            if (finalStatus === 'completed') {
              pushToast({
                tone: 'success',
                title: 'AI 已生成完成',
                description: `耗时 ${formatDurationMs(ev.data.durationMs)}`,
              });
            } else if (finalStatus === 'failed') {
              pushToast({
                tone: 'error',
                title: 'AI 生成未成功',
                description: lastErrorMessage || '请展开详细输出查看原因',
              });
            }

            void loadRuns();
            onRunFinished?.();
          }
        },
        onError: () => {
          setStreaming(false);
        },
      });
    },
    [loadRuns, onRunFinished, pushToast]
  );

  const handleStartRun = async () => {
    try {
      const mode = dryRunPreview ? 'dry-run' : 'cli';
      const record = await api.startAgentRun({
        projectId,
        seasonId,
        episodeId,
        step: focusedStep,
        mode,
        taskKind,
        userInstruction: instruction.trim() || undefined,
      });
      setActiveRun(record);
      setRuns((prev) => [record, ...prev.filter((r) => r.runId !== record.runId)]);
      attachStream(record.runId, record);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '启动 AI 失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

  const handleCancelRun = useCallback(async () => {
    const run = activeRunRef.current;
    if (!run) return;
    try {
      await api.cancelAgentRun(run.runId);
      pushToast({ tone: 'info', title: '已发送停止指令' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '停止 AI 失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  }, [pushToast]);

  // Allow EpisodeStudioPage floating capsule "停止" button to cancel active run
  useEffect(() => {
    if (cancelSignal !== undefined && cancelSignal !== lastCancelSignalRef.current) {
      lastCancelSignalRef.current = cancelSignal;
      void handleCancelRun();
    }
  }, [cancelSignal, handleCancelRun]);

  const handlePreviewMountFile = async (relPath: string) => {
    try {
      const res = await api.readFile(projectId, relPath);
      setPreviewFile({ relPath: res.relPath, content: res.content });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '预览文件失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

  const filteredVisualAssets = useMemo<MediaAssetItem[]>(() => {
    if (!assets) return [];
    const merged = [
      ...assets.characters,
      ...assets.propsAndUi,
      ...assets.scenes,
      ...assets.seasonAssets,
    ];
    const q = assetQuery.trim().toLowerCase();
    if (!q) return merged.slice(0, 24);
    return merged
      .filter(
        (item) =>
          item.name.toLowerCase().includes(q) || item.relPath.toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [assets, assetQuery]);

  const currentEngineLabel =
    latestProgress?.engineLabel ||
    activeRun?.engineLabel ||
    defaultEngineLabel(activeRun?.taskKind ?? taskKind);

  const isCompleted = !streaming && activeRun?.status === 'completed';
  const isFailed = !streaming && activeRun?.status === 'failed';
  const isCancelled = !streaming && activeRun?.status === 'cancelled';

  const elapsedMs = useMemo(() => {
    if (!activeRun) return 0;
    if (!streaming && activeRun.durationMs !== undefined) return activeRun.durationMs;
    const started = Date.parse(activeRun.startedAt);
    if (Number.isNaN(started)) return 0;
    if (!streaming && activeRun.endedAt) {
      const ended = Date.parse(activeRun.endedAt);
      if (!Number.isNaN(ended)) return Math.max(0, ended - started);
    }
    return Math.max(0, nowTs - started);
  }, [activeRun, streaming, nowTs]);

  if (!open) return null;

  const displayPercent = isCompleted
    ? 100
    : Math.max(0, Math.min(100, Math.round(latestProgress?.percent ?? (streaming ? 4 : 0))));

  const displayHeadline =
    latestProgress?.headline ||
    (streaming
      ? `AI 正在处理 Step ${focusedStep}…`
      : isCompleted
      ? 'AI 已生成完成'
      : isFailed
      ? 'AI 生成未完成'
      : isCancelled
      ? 'AI 生成已停止'
      : '');

  const displayDetail =
    (latestProgress?.detail ? formatProgressDetail(latestProgress.detail, taskKind) : '') ||
    (streaming ? '实时进度与阶段信息将随执行自动更新' : '');

  const activeTimelineIndex = phaseToTimelineIndex(latestProgress?.phase ?? null, isCompleted);

  const renderEventLine = (ev: AgentStreamEvent, idx: number) => {
    switch (ev.type) {
      case 'meta':
        return (
          <div key={idx} className="text-[#7DD3FC]">
            [系统] 启动任务 · {ev.data.engineLabel || defaultEngineLabel(ev.data.taskKind)} · Step{' '}
            {ev.data.step} ({ev.data.mode === 'dry-run' ? '演练预览' : '正式生成'})
          </div>
        );
      case 'progress':
        return (
          <div key={idx} className="text-[#EDD08A]">
            [进度 {Math.round(ev.data.percent)}%] {ev.data.headline}
            {ev.data.detail ? ` — ${formatProgressDetail(ev.data.detail, taskKind)}` : ''}
          </div>
        );
      case 'mount':
        return (
          <div key={idx} className="text-[#F3C363]">
            [上下文] 已装配 {ev.data.files.length} 个文件 · 约{' '}
            {ev.data.totalEstimatedTokens.toLocaleString()} tokens
          </div>
        );
      case 'prompt':
        return (
          <div key={idx} className="rounded bg-white/[0.04] px-2.5 py-1.5 text-zinc-300">
            <span className="text-zinc-400">[指令]</span>{' '}
            <span className="whitespace-pre-wrap">{ev.data.content.slice(0, 320)}</span>
            {ev.data.truncated && <span className="text-zinc-400"> …（已截断）</span>}
          </div>
        );
      case 'stdout':
        return (
          <div key={idx} className="whitespace-pre-wrap break-words text-zinc-200">
            {ev.data.chunk}
          </div>
        );
      case 'stderr':
        return (
          <div key={idx} className="whitespace-pre-wrap break-words text-[#F5D08A]">
            [提示] {ev.data.chunk}
          </div>
        );
      case 'validation':
        return (
          <div key={idx} className="text-[#6EE7B7]">
            [校验] {ev.data.kind} 校验已完成
          </div>
        );
      case 'status':
        return (
          <div key={idx} className="text-[#7DD3FC]">
            [状态] {statusDisplay(ev.data.status).label}
            {ev.data.message ? ` · ${ev.data.message}` : ''}
          </div>
        );
      case 'error':
        return (
          <div key={idx} className="text-[#FCA5A5]">
            [异常] ({ev.data.code}) {ev.data.message}
          </div>
        );
      case 'done':
        return (
          <div
            key={idx}
            className={cn(
              'mt-1 border-t border-white/[0.08] pt-1 font-semibold',
              ev.data.status === 'completed' ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'
            )}
          >
            [完成] {statusDisplay(ev.data.status).label} · 耗时{' '}
            {formatDurationMs(ev.data.durationMs)}
            {ev.data.exitCode !== undefined ? ` · exit=${ev.data.exitCode}` : ''}
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <>
      <aside className="flex h-full w-full shrink-0 flex-col border-l border-white/[0.08] bg-[#0D0E13] sm:w-[420px] lg:w-[440px]">
        {/* Tabs header */}
        <div className="flex h-[56px] shrink-0 items-center justify-between border-b border-white/[0.08] px-3.5">
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'mount', label: '最小挂载', Icon: FileCode2 },
                { id: 'assets', label: '资产与账本', Icon: Database },
                { id: 'agent', label: 'AI', Icon: Sparkles },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => onTabChange(id)}
                className={cn(
                  'relative inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium transition',
                  tab === id
                    ? id === 'agent'
                      ? 'bg-[#E2B354]/15 text-[#EDD08A]'
                      : 'bg-white/[0.1] text-zinc-100'
                    : 'text-zinc-300 hover:text-white'
                )}
              >
                <Icon
                  className={cn(
                    'h-3.5 w-3.5',
                    id === 'agent' && (streaming ? 'text-[#E2B354]' : tab === 'agent' ? 'text-[#EDD08A]' : 'text-zinc-300')
                  )}
                />
                {label}
                {id === 'agent' && streaming && (
                  <span className="h-2 w-2 animate-pulse rounded-full bg-[#E2B354]" />
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1.5 text-zinc-300 transition hover:bg-white/10 hover:text-white"
            aria-label="收起抽屉"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-thin">
          {/* TAB 1: Minimal Mount */}
          {tab === 'mount' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-semibold text-zinc-100">
                    Step {focusedStep} 最小上下文挂载
                  </div>
                  <div className="text-xs text-zinc-300">
                    自动装配必需输入，严控 Token 预算
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void loadMount()}
                  className="rounded-md border border-white/15 bg-white/[0.05] p-1.5 text-zinc-300 transition hover:bg-white/[0.1] hover:text-white"
                  title="刷新挂载"
                >
                  <RefreshCw className={cn('h-4 w-4', mountLoading && 'animate-spin')} />
                </button>
              </div>

              {mountPlan && (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-lg border border-white/[0.1] bg-[#111216] px-3 py-2.5">
                      <div className="text-xs text-zinc-300">挂载总量</div>
                      <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                        {formatBytes(mountPlan.totalBytes)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/[0.1] bg-[#111216] px-3 py-2.5">
                      <div className="text-xs text-zinc-300">估算 Tokens</div>
                      <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#F3C363]">
                        ~{mountPlan.totalEstimatedTokens.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {mountPlan.requiresIsolatedSession && (
                    <div className="rounded-lg border border-[#38BDF8]/30 bg-[#38BDF8]/[0.08] px-3 py-2.5 text-[13px] text-[#7DD3FC]">
                      该步骤要求独立全新会话执行（强制编审分离）。
                    </div>
                  )}

                  {mountPlan.extraNotes && mountPlan.extraNotes.length > 0 && (
                    <div className="space-y-1.5 rounded-lg border border-[#E2B354]/30 bg-[#E2B354]/[0.08] px-3 py-2.5 text-[13px] leading-relaxed text-[#F2D898]">
                      {mountPlan.extraNotes.map((note, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#E2B354]" />
                          <span>{note}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-2">
                    {mountPlan.files.map((f) => (
                      <button
                        key={f.relPath}
                        type="button"
                        onClick={() => f.exists && void handlePreviewMountFile(f.relPath)}
                        className="w-full rounded-lg border border-white/[0.1] bg-[#111216] p-3 text-left transition hover:border-[#E2B354]/50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-zinc-100">
                            {f.readOnly && <Lock className="h-3.5 w-3.5 shrink-0 text-[#EF4444]/85" />}
                            <span className="truncate">{f.label}</span>
                          </span>
                          {f.exists ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34D399]" />
                          ) : (
                            <XCircle className="h-4 w-4 shrink-0 text-[#EF4444]" />
                          )}
                        </div>
                        <div className="mt-1 truncate font-mono text-xs text-zinc-300">
                          {f.relPath}
                        </div>
                        <div className="mt-1 flex items-center justify-between font-mono text-xs tabular-nums text-zinc-300">
                          <span>{formatBytes(f.sizeBytes)}</span>
                          <span>~{f.estimatedTokens.toLocaleString()} tok</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 2: Assets & Ledger */}
          {tab === 'assets' && (
            <div className="space-y-4">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-zinc-400" />
                <input
                  type="text"
                  value={assetQuery}
                  onChange={(e) => setAssetQuery(e.target.value)}
                  placeholder="检索角色 / 道具 / UI / 场景…"
                  className="w-full rounded-lg border border-white/15 bg-[#111216] py-2.5 pl-9 pr-3 text-[13px] text-zinc-100 outline-none focus:border-[#E2B354]/60"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                {filteredVisualAssets.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      onOpenLightbox({
                        kind: item.ext.toLowerCase() === '.mp4' ? 'video' : 'image',
                        url: item.url,
                        title: item.name,
                        relPath: item.relPath,
                      })
                    }
                    className="group overflow-hidden rounded-lg border border-white/[0.1] bg-[#111216] text-left transition hover:border-[#E2B354]/55"
                  >
                    <div className="aspect-square bg-black/40">
                      {item.ext.toLowerCase() === '.mp4' ? (
                        <div className="flex h-full items-center justify-center text-zinc-300">
                          <ImageIcon className="h-4 w-4" />
                        </div>
                      ) : (
                        <img
                          src={item.url}
                          alt={item.name}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                    <div className="truncate px-1.5 py-1.5 text-xs text-zinc-200">
                      {item.name}
                    </div>
                  </button>
                ))}
              </div>

              {/* Structured Ledger Summary */}
              {ledger && (
                <div className="space-y-2 border-t border-white/[0.1] pt-3">
                  <div className="text-sm font-semibold text-zinc-100">实时状态账本摘要</div>
                  <div className="max-h-72 space-y-2 overflow-auto rounded-lg border border-white/[0.1] bg-[#111216] p-3 font-mono text-[13px]">
                    {Object.entries(ledger).map(([k, v]) => (
                      <div key={k} className="border-b border-white/[0.06] pb-2 last:border-b-0">
                        <div className="text-xs text-[#E2B354]">{k}</div>
                        <div className="mt-0.5 break-all text-zinc-200">
                          {formatLedgerValue(v)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: AI Live Progress & Timer Monitor */}
          {tab === 'agent' && (
            <div className="flex flex-col gap-4">
              {/* Two-mode capsule switcher */}
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-1.5 rounded-full border border-white/[0.1] bg-[#13151C] p-1">
                  <button
                    type="button"
                    disabled={streaming}
                    onClick={() => setTaskKind('general')}
                    className={cn(
                      'inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-70',
                      taskKind === 'general'
                        ? 'bg-[#E2B354]/20 text-[#EDD08A] shadow-sm'
                        : 'text-zinc-300 hover:text-white'
                    )}
                  >
                    <span>✦ 本步 AI 创作</span>
                  </button>
                  <button
                    type="button"
                    disabled={streaming}
                    onClick={() => setTaskKind('image_gen')}
                    className={cn(
                      'inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-70',
                      taskKind === 'image_gen'
                        ? 'bg-[#38BDF8]/20 text-[#BAE6FD] shadow-sm'
                        : 'text-zinc-300 hover:text-white'
                    )}
                  >
                    <span>🎨 视觉生图</span>
                  </button>
                </div>
                <div className="flex items-center justify-between px-1 text-xs text-zinc-300">
                  <span>
                    自动路由：
                    <span
                      className={
                        taskKind === 'image_gen'
                          ? 'ml-1 font-medium text-[#7DD3FC]'
                          : 'ml-1 font-medium text-[#EDD08A]'
                      }
                    >
                      {taskKind === 'image_gen' ? 'AI 视觉生图' : 'AI 创作引擎'}
                    </span>
                  </span>
                  <span className="text-zinc-300">Step {focusedStep}</span>
                </div>
              </div>

              {/* Optional instruction & launch button */}
              <div className="space-y-2.5">
                <textarea
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  rows={2}
                  disabled={streaming}
                  placeholder={`补充指令（可选）：例如强化冲突张力、调整镜头节奏…`}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#13151C] px-3.5 py-2.5 text-[13px] leading-relaxed text-zinc-100 placeholder:text-zinc-400 outline-none transition focus:border-[#E2B354]/60 disabled:opacity-60"
                />

                <div className="flex flex-col gap-2">
                  {streaming ? (
                    <button
                      type="button"
                      onClick={() => void handleCancelRun()}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#EF4444] px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110"
                    >
                      <Square className="h-4 w-4 fill-current" />
                      <span>停止生成</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleStartRun()}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#E2B354] via-[#EDD08A] to-[#D9A33A] px-4 py-2.5 text-sm font-semibold text-[#060608] shadow-[0_6px_24px_-8px_rgba(226,179,84,0.55)] transition hover:brightness-105"
                    >
                      <span>✦ 启动 AI 生成</span>
                    </button>
                  )}

                  <div className="flex items-center justify-end px-1">
                    <label className="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-zinc-300 transition hover:text-zinc-100">
                      <input
                        type="checkbox"
                        checked={dryRunPreview}
                        disabled={streaming}
                        onChange={(e) => setDryRunPreview(e.target.checked)}
                        className="h-3.5 w-3.5 rounded accent-[#E2B354]"
                      />
                      <span>仅演练预览（不改文件）</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Live Progress Monitor Card */}
              {activeRun ? (
                <div
                  className={cn(
                    'rounded-2xl border p-4 shadow-cinema-card transition-colors',
                    streaming
                      ? 'card-tactile-gold bg-gradient-to-b from-[#1A1813] via-[#13151C] to-[#0E0F14]'
                      : isCompleted
                      ? 'border-[#34D399]/35 bg-gradient-to-b from-[#111C18] via-[#111319] to-[#0E0F14]'
                      : isFailed
                      ? 'border-[#EF4444]/35 bg-gradient-to-b from-[#1D1315] via-[#121319] to-[#0E0F14]'
                      : 'border-white/[0.12] bg-[#13151C]'
                  )}
                >
                  {/* Card Top Bar: Breathing Dot + Engine Badge | Large Timer */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          'h-2.5 w-2.5 shrink-0 rounded-full',
                          streaming
                            ? 'animate-pulse bg-[#E2B354] shadow-[0_0_12px_rgba(226,179,84,0.8)]'
                            : isCompleted
                            ? 'bg-[#34D399]'
                            : isFailed
                            ? 'bg-[#EF4444]'
                            : 'bg-zinc-400'
                        )}
                      />
                      <span className="truncate rounded-full border border-white/[0.12] bg-white/[0.06] px-2.5 py-0.5 text-xs font-medium text-zinc-100">
                        {currentEngineLabel}
                      </span>
                    </div>

                    <div className="shrink-0 text-right font-mono tabular-nums">
                      <div className="text-lg font-semibold text-[#EDD08A]">
                        {streaming
                          ? `用时 ${formatElapsedClock(elapsedMs)}`
                          : `用时 ${formatElapsedClock(elapsedMs)}`}
                      </div>
                      {!streaming && activeRun.endedAt && (
                        <div className="text-[11px] text-zinc-400">
                          {activeRun.status === 'completed' ? '完成' : '结束'}{' '}
                          {formatClockTime(activeRun.endedAt)}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Progress Bar + Percentage */}
                  <div className="mt-4 flex items-center gap-3">
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-white/[0.1]">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all duration-500 ease-out',
                          isCompleted
                            ? 'bg-gradient-to-r from-[#34D399] to-[#6EE7B7]'
                            : isFailed
                            ? 'bg-gradient-to-r from-[#EF4444] to-[#F87171]'
                            : activeRun.taskKind === 'image_gen'
                            ? 'bg-gradient-to-r from-[#38BDF8] via-[#7DD3FC] to-[#E2B354]'
                            : 'bg-gradient-to-r from-[#E2B354] via-[#F2D898] to-[#38BDF8]'
                        )}
                        style={{ width: `${displayPercent}%` }}
                      />
                    </div>
                    <span className="w-12 shrink-0 text-right font-mono text-base font-semibold tabular-nums text-white">
                      {displayPercent}%
                    </span>
                  </div>

                  {/* Main Visual Area: What is AI doing */}
                  <div className="mt-4 space-y-1.5">
                    <div className="text-[15px] font-semibold leading-6 text-white">
                      {displayHeadline}
                    </div>
                    {displayDetail && (
                      <div className="text-[13px] leading-relaxed text-zinc-300">
                        {displayDetail}
                      </div>
                    )}
                  </div>

                  {/* 4-Step Phase Timeline */}
                  <div className="mt-4 grid grid-cols-4 gap-1.5 border-t border-white/[0.08] pt-3.5">
                    {TIMELINE_STEPS.map((phase, idx) => {
                      const done = isCompleted || idx < activeTimelineIndex;
                      const current = streaming && idx === activeTimelineIndex;
                      return (
                        <div key={phase.key} className="flex flex-col items-center gap-1.5 text-center">
                          <div
                            className={cn(
                              'flex h-6 w-6 items-center justify-center rounded-full border font-mono text-xs font-semibold transition',
                              done
                                ? 'border-[#34D399]/50 bg-[#34D399]/20 text-[#6EE7B7]'
                                : current
                                ? 'animate-pulse border-[#E2B354] bg-[#E2B354]/20 text-[#EDD08A]'
                                : 'border-white/[0.14] bg-white/[0.03] text-zinc-300'
                            )}
                          >
                            {done ? <Check className="h-3.5 w-3.5" /> : idx + 1}
                          </div>
                          <span
                            className={cn(
                              'text-xs leading-tight',
                              done
                                ? 'text-[#6EE7B7]'
                                : current
                                ? 'font-medium text-[#EDD08A]'
                                : 'text-zinc-300'
                            )}
                          >
                            {phase.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Collapsible Raw Output */}
                  <div className="mt-4 border-t border-white/[0.08] pt-2.5">
                    <button
                      type="button"
                      onClick={() => setRawLogsOpen((v) => !v)}
                      className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.05] hover:text-white"
                    >
                      <span>查看详细实时输出（{events.length} 条）</span>
                      {rawLogsOpen ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </button>

                    {rawLogsOpen && (
                      <div className="mt-2 max-h-60 overflow-y-auto rounded-xl border border-white/[0.1] bg-[#090A0D] p-3 font-mono text-[12.5px] leading-6 scrollbar-thin">
                        {events.length === 0 ? (
                          <div className="text-zinc-300">暂无详细输出日志…</div>
                        ) : (
                          <>
                            {events.map((ev, i) => renderEventLine(ev, i))}
                            <div ref={logEndRef} />
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-white/[0.14] bg-[#111218]/60 px-5 py-6 text-center">
                  <Sparkles className="mx-auto h-5 w-5 text-[#EDD08A]" />
                  <p className="mt-2.5 text-sm font-medium text-zinc-100">
                    已就绪，点击「✦ 启动 AI 生成」开始本步创作
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-300">
                    生成期间将在此实时展示当前阶段、进度百分比与精确计时
                  </p>
                </div>
              )}

              {/* Run History */}
              {runs.length > 0 && (
                <div className="space-y-2 border-t border-white/[0.08] pt-3">
                  <div className="flex items-center gap-1.5 text-[13px] font-medium text-zinc-200">
                    <History className="h-4 w-4 text-zinc-300" />
                    历史运行记录
                  </div>
                  <div className="max-h-48 space-y-2 overflow-y-auto pr-0.5 scrollbar-thin">
                    {runs.slice(0, 8).map((r) => {
                      const badge = statusDisplay(r.status);
                      const label = r.engineLabel || defaultEngineLabel(r.taskKind);
                      const computedDurationMs =
                        r.durationMs !== undefined
                          ? r.durationMs
                          : r.startedAt && r.endedAt
                          ? Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt))
                          : undefined;
                      return (
                        <button
                          key={r.runId}
                          type="button"
                          onClick={() => attachStream(r.runId, r)}
                          className={cn(
                            'flex w-full flex-col gap-1.5 rounded-xl border px-3.5 py-2.5 text-left transition',
                            activeRun?.runId === r.runId
                              ? 'border-[#E2B354]/45 bg-[#E2B354]/[0.08]'
                              : 'border-white/[0.08] bg-[#111216] hover:border-white/[0.18] hover:bg-white/[0.04]'
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[13px] font-medium text-zinc-100">
                              {label}
                            </span>
                            <span
                              className={cn(
                                'shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium',
                                badge.className
                              )}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <div className="flex items-center justify-between font-mono text-xs text-zinc-300">
                            <span>
                              Step {r.step}
                              {r.mode === 'dry-run' ? ' · 演练' : ''}
                            </span>
                            <span className="tabular-nums text-[#EDD08A]">
                              用时 {computedDurationMs !== undefined ? formatDurationMs(computedDurationMs) : '—'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between font-mono text-[11px] text-zinc-400 tabular-nums">
                            <span>开始 {formatClockTime(r.startedAt)}</span>
                            <span>
                              {r.endedAt
                                ? `${r.status === 'completed' ? '完成' : '结束'} ${formatClockTime(r.endedAt)}`
                                : r.status === 'running'
                                ? '运行中…'
                                : formatTimeAgo(r.startedAt)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Preview Mount File Modal */}
      {previewFile && (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setPreviewFile(null)}
        >
          <div
            className="animate-cinema-in flex max-h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#181920] shadow-cinema-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
              <span className="truncate font-mono text-xs text-zinc-200">
                {previewFile.relPath}
              </span>
              <button
                type="button"
                onClick={() => setPreviewFile(null)}
                className="rounded p-1 text-zinc-300 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto bg-[#0D0E12] p-5">
              <MarkdownViewer content={previewFile.content} />
            </div>
          </div>
        </div>
      )}
    </>
  );
};
