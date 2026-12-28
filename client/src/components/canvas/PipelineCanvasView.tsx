import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronRight,
  Clapperboard,
  Coins,
  FileCheck2,
  Film,
  Layers,
  Loader2,
  Mic,
  Minus,
  Play,
  Plus,
  Radar,
  Scissors,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { SCRIPT_SPEC_LABELS } from '@manju/shared';
import type {
  AgentProgressPayload,
  AgentRunRecord,
  EpisodeDetail,
  GeneratedAssetItem,
  HappyWanTaskItem,
  HappyWanValidationReport,
  StepNumber,
  StoryboardShotItem,
  StoryboardValidationReport,
} from '@manju/shared';
import { cn, formatElapsedClock } from '../../utils/format';
import {
  formatCredits,
  getPickupVideoCredits,
  getTaskVideoCredits,
} from '../../utils/credits';
import {
  ARCHIVE_NODE_ID,
  BEAT_NODE_ID,
  EMPTY_PROMPT_NODE_ID,
  EMPTY_SHOT_NODE_ID,
  SCRIPT_QA_NODE_ID,
  buildGraphEdges,
  computeLineage,
  getNodeColIndex,
  getNodeDisplayLabel,
  getShotPosterInfo,
  normalizeShotNo,
  promptNodeId,
  resolveExecutingCanvasTarget,
  resolveTaskShots,
  shotNodeId,
  videoNodeId,
  type LiveRunEntry,
  type ScriptQaChainStage,
  type StoryboardChainStage,
} from './canvasTypes';

interface WirePath {
  id: string;
  d: string;
  color: string;
  active: boolean;
  executing: boolean;
  dimmed: boolean;
}

interface PipelineCanvasViewProps {
  episode: EpisodeDetail;
  beatSummaryText: string;
  scriptChars?: number;
  scriptHardMax?: number;
  scriptDurationSec?: number;
  qaVerdict: 'pass' | 'fail' | 'pending';
  storyboardReport: StoryboardValidationReport | null;
  happywanReport: HappyWanValidationReport | null;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onOpenScriptQaView: () => void;
  mappingPreview?: { taskNo: string; shotNos: string[] } | null;
  agentRunning?: boolean;
  agentProgressText?: string;
  liveRuns?: LiveRunEntry[];
  clockTick?: number;
  aiActiveRun?: AgentRunRecord | null;
  aiProgress?: AgentProgressPayload | null;
  executingElapsedLabel?: string;
  executingPromptTaskNo?: string | null;
  scriptQaChainStage?: ScriptQaChainStage | null;
  storyboardChainStage?: StoryboardChainStage | null;
  newlyGeneratedAssets?: GeneratedAssetItem[] | null;
  focusRequest?: { nodeId: string; seq: number } | null;
  onOpenAiTab?: () => void;
  onAckStale?: (steps: StepNumber[]) => void | Promise<void>;
  onStartLedgerSync?: () => void;
}

const WORLD_WIDTH = 2000;
const EMPTY_SHOTS: StoryboardShotItem[] = [];
const EMPTY_TASKS: HappyWanTaskItem[] = [];

function parseVoiceSeedChar(shotsLabel?: string): string | null {
  if (!shotsLabel) return null;
  const m = shotsLabel.match(/(?:音色定音|首次开声定音)[·・_\-\s：:]+([^\s_./\\()（）[\]【】]+)/);
  return m?.[1]?.trim() ?? null;
}

function formatShotRangeCompact(shotNos: string[]): string {
  if (shotNos.length === 0) return '—';
  if (shotNos.length <= 2) return shotNos.join('+');
  const nums = shotNos.map((s) => Number(s.replace(/\D+/g, '')));
  const isContiguous =
    nums.every((n) => Number.isInteger(n) && n > 0) &&
    nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  if (isContiguous) {
    return `${shotNos[0]}–${shotNos[shotNos.length - 1]}（${shotNos.length}镜）`;
  }
  return `${shotNos.slice(0, 2).join('+')}…（${shotNos.length}镜）`;
}

export const PipelineCanvasView: React.FC<PipelineCanvasViewProps> = ({
  episode,
  beatSummaryText,
  scriptChars,
  scriptHardMax,
  scriptDurationSec,
  qaVerdict,
  storyboardReport,
  happywanReport,
  selectedNodeId,
  onSelectNode,
  onOpenScriptQaView,
  mappingPreview,
  agentRunning,
  agentProgressText,
  liveRuns = [],
  clockTick = 0,
  aiActiveRun = null,
  aiProgress = null,
  executingElapsedLabel = '',
  executingPromptTaskNo = null,
  scriptQaChainStage = null,
  storyboardChainStage = null,
  newlyGeneratedAssets = null,
  focusRequest = null,
  onOpenAiTab,
  onAckStale,
  onStartLedgerSync,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const colRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const lastAutoScrolledRunRef = useRef<string | null>(null);
  const prevRunningRunRef = useRef<string | null>(null);

  const [zoom, setZoom] = useState(0.85);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [wires, setWires] = useState<WirePath[]>([]);
  const [svgSize, setSvgSize] = useState({ width: WORLD_WIDTH, height: 960 });
  const [brokenPosters, setBrokenPosters] = useState<Set<string>>(new Set());
  const [recentOutcome, setRecentOutcome] = useState<{
    runId: string;
    status: 'completed' | 'failed';
    nodeIds: Set<string>;
    columnIndex: number;
  } | null>(null);

  // Panning state
  const panRef = useRef<{ active: boolean; startX: number; startY: number; scrollLeft: number; scrollTop: number }>({
    active: false,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });

  const shots = storyboardReport?.shots ?? EMPTY_SHOTS;
  const tasks = happywanReport?.tasks ?? EMPTY_TASKS;
  const videoTasks = useMemo(() => tasks.filter((t) => !t.isSkip), [tasks]);

  const effectiveTaskShots = useMemo(
    () => resolveTaskShots(tasks, mappingPreview?.taskNo, mappingPreview?.shotNos),
    [tasks, mappingPreview?.taskNo, mappingPreview?.shotNos]
  );

  // Build shot -> assigned taskNo lookup for badge display
  const shotToTaskMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of tasks) {
      const assigned = effectiveTaskShots.get(task.taskNo) ?? [];
      for (const s of assigned) {
        map.set(normalizeShotNo(s), task.taskNo);
      }
    }
    return map;
  }, [tasks, effectiveTaskShots]);

  const edges = useMemo(
    () => buildGraphEdges(shots, tasks, mappingPreview?.taskNo, mappingPreview?.shotNos),
    [shots, tasks, mappingPreview?.taskNo, mappingPreview?.shotNos]
  );

  const lineage = useMemo(
    () => computeLineage(selectedNodeId, edges),
    [selectedNodeId, edges]
  );

  const hoverLineage = useMemo(
    () => (!selectedNodeId && hoveredNodeId ? computeLineage(hoveredNodeId, edges) : null),
    [selectedNodeId, hoveredNodeId, edges]
  );

  const setNodeRef = useCallback(
    (id: string) => (el: HTMLDivElement | null) => {
      if (el) nodeRefs.current.set(id, el);
      else nodeRefs.current.delete(id);
    },
    []
  );

  const setColRef = useCallback(
    (col: number) => (el: HTMLDivElement | null) => {
      if (el) colRefs.current.set(col, el);
      else colRefs.current.delete(col);
    },
    []
  );

  const effectiveLiveRuns = useMemo<LiveRunEntry[]>(() => {
    const running = liveRuns.filter((x) => x.run.status === 'running');
    if (running.length > 0) return running;
    if (agentRunning && aiActiveRun && aiActiveRun.status === 'running') {
      return [{ run: aiActiveRun, progress: aiProgress }];
    }
    return [];
  }, [liveRuns, agentRunning, aiActiveRun, aiProgress]);

  const executingEntries = useMemo(() => {
    return effectiveLiveRuns
      .map((entry) => {
        const target = resolveExecutingCanvasTarget(
          entry.run,
          shots,
          tasks,
          executingPromptTaskNo,
          scriptQaChainStage,
          storyboardChainStage
        );
        if (!target) return null;
        const pct = Math.max(4, Math.min(99, Math.round(entry.progress?.percent ?? 8)));
        const started = Date.parse(entry.run.startedAt);
        const elapsed = Number.isNaN(started)
          ? executingElapsedLabel
          : formatElapsedClock(Math.max(0, (clockTick || Date.now()) - started));
        return { entry, target, percent: pct, elapsed };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [
    effectiveLiveRuns,
    shots,
    tasks,
    executingPromptTaskNo,
    scriptQaChainStage,
    storyboardChainStage,
    clockTick,
    executingElapsedLabel,
  ]);

  const executingNodeMap = useMemo(() => {
    const map = new Map<
      string,
      {
        runId: string;
        actionLabel: string;
        percent: number;
        elapsed: string;
        columnIndex: number;
        columnBadgeText: string;
      }
    >();
    for (const item of executingEntries) {
      for (const nid of item.target.nodeIds) {
        map.set(nid, {
          runId: item.entry.run.runId,
          actionLabel: item.target.actionLabel,
          percent: item.percent,
          elapsed: item.elapsed,
          columnIndex: item.target.columnIndex,
          columnBadgeText: item.target.columnBadgeText,
        });
      }
    }
    return map;
  }, [executingEntries]);

  const executingTarget = executingEntries[0]?.target ?? null;

  const missingAssetCount = useMemo(() => {
    const missing = new Set<string>();
    for (const s of shots) {
      for (const a of s.resolvedAssets) {
        if (!a.existsOnDisk) missing.add(a.ref);
      }
    }
    return missing.size;
  }, [shots]);

  const newlyGenShotSet = useMemo(() => {
    const set = new Set<string>();
    for (const g of newlyGeneratedAssets ?? []) {
      for (const sn of g.referencedShots ?? []) {
        set.add(normalizeShotNo(sn));
      }
    }
    return set;
  }, [newlyGeneratedAssets]);

  const executingPercent = Math.max(4, Math.min(99, Math.round(aiProgress?.percent ?? 8)));

  // Track completion/failure flash when an active run transitions to done
  useEffect(() => {
    if (agentRunning && aiActiveRun) {
      prevRunningRunRef.current = aiActiveRun.runId;
      setRecentOutcome(null);
      return;
    }
    if (
      !agentRunning &&
      aiActiveRun &&
      prevRunningRunRef.current === aiActiveRun.runId &&
      (aiActiveRun.status === 'completed' || aiActiveRun.status === 'failed')
    ) {
      prevRunningRunRef.current = null;
      const target = resolveExecutingCanvasTarget(aiActiveRun, shots, tasks, executingPromptTaskNo);
      if (!target) return;
      const runId = aiActiveRun.runId;
      const status = aiActiveRun.status;
      setRecentOutcome({
        runId,
        status,
        nodeIds: target.nodeIds,
        columnIndex: target.columnIndex,
      });
      if (status === 'completed') {
        const timer = window.setTimeout(() => {
          setRecentOutcome((cur) => (cur?.runId === runId ? null : cur));
        }, 2500);
        return () => window.clearTimeout(timer);
      }
    }
  }, [agentRunning, aiActiveRun, shots, tasks, executingPromptTaskNo]);

  // Smoothly scroll viewport to center a specific canvas node (or fall back to its column)
  const scrollToCanvasTarget = useCallback((nodeId: string | null, colIndex?: number) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const nodeEl = nodeId ? nodeRefs.current.get(nodeId) : undefined;
    if (nodeEl) {
      const vpRect = vp.getBoundingClientRect();
      const nRect = nodeEl.getBoundingClientRect();
      const targetLeft =
        vp.scrollLeft + (nRect.left - vpRect.left) - Math.max(48, (vp.clientWidth - nRect.width) / 2);
      const targetTop =
        vp.scrollTop + (nRect.top - vpRect.top) - Math.max(48, (vp.clientHeight - nRect.height) / 2);
      vp.scrollTo({
        left: Math.max(0, targetLeft),
        top: Math.max(0, targetTop),
        behavior: 'smooth',
      });
      return;
    }
    if (colIndex !== undefined) {
      const colEl = colRefs.current.get(colIndex);
      if (!colEl) return;
      const vpRect = vp.getBoundingClientRect();
      const colRect = colEl.getBoundingClientRect();
      const targetLeft = vp.scrollLeft + (colRect.left - vpRect.left) - 48;
      vp.scrollTo({ left: Math.max(0, targetLeft), top: 0, behavior: 'smooth' });
    }
  }, []);

  // Auto-scroll smoothly into view when a new AI run starts
  useEffect(() => {
    if (!agentRunning || !aiActiveRun || !executingTarget) return;
    if (lastAutoScrolledRunRef.current === aiActiveRun.runId) return;
    lastAutoScrolledRunRef.current = aiActiveRun.runId;
    const raf = requestAnimationFrame(() => {
      scrollToCanvasTarget(executingTarget.primaryScrollNodeId, executingTarget.columnIndex);
    });
    return () => cancelAnimationFrame(raf);
  }, [agentRunning, aiActiveRun, executingTarget, scrollToCanvasTarget]);

  // Auto-scroll smoothly to the active in-progress node when entering an episode
  useEffect(() => {
    if (!focusRequest?.nodeId) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        scrollToCanvasTarget(focusRequest.nodeId, getNodeColIndex(focusRequest.nodeId));
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [focusRequest, scrollToCanvasTarget]);

  // Measure node positions inside unscaled world coordinates to draw smooth cubic Bezier wires
  const recomputeWires = useCallback(() => {
    const worldEl = worldRef.current;
    if (!worldEl) return;

    const worldRect = worldEl.getBoundingClientRect();
    const scale = zoom || 1;
    const width = Math.max(WORLD_WIDTH, Math.round(worldEl.scrollWidth));
    const height = Math.max(920, Math.round(worldEl.scrollHeight));
    setSvgSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));

    const nextWires: WirePath[] = [];
    for (const edge of edges) {
      const fromEl = nodeRefs.current.get(edge.from);
      const toEl = nodeRefs.current.get(edge.to);
      if (!fromEl || !toEl) continue;

      const fRect = fromEl.getBoundingClientRect();
      const tRect = toEl.getBoundingClientRect();

      const x1 = (fRect.right - worldRect.left) / scale;
      const y1 = (fRect.top + fRect.height / 2 - worldRect.top) / scale;
      const x2 = (tRect.left - worldRect.left) / scale;
      const y2 = (tRect.top + tRect.height / 2 - worldRect.top) / scale;

      const dx = Math.max(46, Math.abs(x2 - x1) * 0.48);
      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

      const executing = Boolean(
        executingNodeMap.has(edge.to) ||
          executingEntries.some(
            (item) =>
              item.target.columnBannerOnly &&
              getNodeColIndex(edge.to) === item.target.columnIndex
          )
      );
      const hasSelection = Boolean(selectedNodeId);
      const hasHover = !hasSelection && Boolean(hoverLineage);
      const active =
        (hasSelection && lineage.relatedEdges.has(edge.id)) ||
        (hasHover && Boolean(hoverLineage?.relatedEdges.has(edge.id)));
      const dimmed = (hasSelection || hasHover) && !active && !executing;

      nextWires.push({
        id: edge.id,
        d,
        color: edge.color,
        active,
        executing,
        dimmed,
      });
    }
    setWires((prev) => {
      if (prev.length !== nextWires.length) return nextWires;
      for (let i = 0; i < prev.length; i += 1) {
        const a = prev[i];
        const b = nextWires[i];
        if (
          a.id !== b.id ||
          a.d !== b.d ||
          a.color !== b.color ||
          a.active !== b.active ||
          a.executing !== b.executing ||
          a.dimmed !== b.dimmed
        ) {
          return nextWires;
        }
      }
      return prev;
    });
  }, [edges, zoom, selectedNodeId, lineage.relatedEdges, hoverLineage, executingNodeMap, executingEntries]);

  useLayoutEffect(() => {
    const raf = requestAnimationFrame(() => recomputeWires());
    return () => cancelAnimationFrame(raf);
  }, [recomputeWires, shots.length, tasks.length, mappingPreview, effectiveLiveRuns.length, recentOutcome]);

  useEffect(() => {
    const worldEl = worldRef.current;
    if (!worldEl) return;
    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => recomputeWires());
    });
    ro.observe(worldEl);
    window.addEventListener('resize', recomputeWires);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('resize', recomputeWires);
    };
  }, [recomputeWires]);

  // Smooth scroll to column
  const focusColumn = (colIndex: number) => {
    const vp = viewportRef.current;
    const colEl = colRefs.current.get(colIndex);
    if (!vp || !colEl) return;
    const vpRect = vp.getBoundingClientRect();
    const colRect = colEl.getBoundingClientRect();
    const targetLeft = vp.scrollLeft + (colRect.left - vpRect.left) - 48;
    vp.scrollTo({ left: Math.max(0, targetLeft), top: 0, behavior: 'smooth' });
  };

  // Pan handlers (only when grabbing blank background)
  const onViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('.flow-node') || target.closest('button') || target.closest('a')) {
      return;
    }
    const vp = viewportRef.current;
    if (!vp) return;
    panRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
  };

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!panRef.current.active || !viewportRef.current) return;
      const dx = e.clientX - panRef.current.startX;
      const dy = e.clientY - panRef.current.startY;
      viewportRef.current.scrollLeft = panRef.current.scrollLeft - dx;
      viewportRef.current.scrollTop = panRef.current.scrollTop - dy;
    };
    const onMouseUp = () => {
      panRef.current.active = false;
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const step1 = episode.steps.find((s) => s.step === 1);
  const step2 = episode.steps.find((s) => s.step === 2);
  const step3 = episode.steps.find((s) => s.step === 3);
  const step4 = episode.steps.find((s) => s.step === 4);
  const step5 = episode.steps.find((s) => s.step === 5);
  const step6 = episode.steps.find((s) => s.step === 6);
  const step7 = episode.steps.find((s) => s.step === 7);

  const beatApproved =
    step1?.gateStatus === 'approved' || step1?.gateStatus === 'legacy_inferred';

  const nodeStateClass = (id: string) => {
    const classes: string[] = [];
    const isExec = executingNodeMap.has(id);
    const isCompletedFlash = Boolean(
      recentOutcome?.status === 'completed' && recentOutcome.nodeIds.has(id)
    );
    const isFailedFlash = Boolean(
      recentOutcome?.status === 'failed' && recentOutcome.nodeIds.has(id)
    );

    if (isExec) {
      classes.push('is-executing');
    } else if (isCompletedFlash) {
      classes.push('is-just-completed');
    } else if (isFailedFlash) {
      classes.push('is-just-failed');
    }

    if (selectedNodeId) {
      if (selectedNodeId === id) classes.push('is-selected');
      else if (lineage.relatedNodes.has(id)) classes.push('is-lineage');
      else if (!isExec && !isCompletedFlash && !isFailedFlash) classes.push('is-dimmed');
    }
    return classes.join(' ');
  };

  const renderNodeLiveBanner = (id: string) => {
    const execInfo = executingNodeMap.get(id);
    if (execInfo) {
      return (
        <div className="mb-3 overflow-hidden rounded-lg border border-[#e2b354]/40 bg-[#e2b354]/10">
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs">
            <span className="flex min-w-0 items-center gap-1.5 font-semibold text-[#f6dfa2]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#e2b354]" />
              <span className="truncate">{execInfo.actionLabel}</span>
            </span>
            <span className="shrink-0 font-mono tabular-nums text-[#edd08a]">
              {execInfo.percent}%{execInfo.elapsed ? ` · ${execInfo.elapsed}` : ''}
            </span>
          </div>
          <div className="h-[2px] w-full bg-white/[0.08]">
            <div
              className="executing-bar-shimmer h-full transition-all duration-300"
              style={{ width: `${execInfo.percent}%` }}
            />
          </div>
        </div>
      );
    }

    if (recentOutcome?.status === 'completed' && recentOutcome.nodeIds.has(id)) {
      return (
        <div className="mb-2.5 flex items-center gap-1.5 rounded-lg border border-[#34D399]/35 bg-[#34D399]/10 px-2.5 py-1 text-xs font-medium text-[#6EE7B7]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>AI 已生成完成</span>
        </div>
      );
    }

    if (recentOutcome?.status === 'failed' && recentOutcome.nodeIds.has(id)) {
      return (
        <div className="mb-2.5 flex items-center justify-between gap-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/15 px-2.5 py-1 text-xs font-medium text-[#FCA5A5]">
          <span className="flex items-center gap-1.5">
            <XCircle className="h-3.5 w-3.5 shrink-0" />
            <span>上次执行失败</span>
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenAiTab?.();
            }}
            className="underline hover:text-white"
          >
            看日志
          </button>
        </div>
      );
    }

    return null;
  };

  const renderColumnExecutingPill = (colIndex: number) => {
    const colItems = executingEntries.filter((x) => x.target.columnIndex === colIndex);
    if (colItems.length === 0) return null;
    const first = colItems[0];
    const label =
      colItems.length > 1 ? `并行 ${colItems.length} 路` : first.target.columnBadgeText;
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          scrollToCanvasTarget(first.target.primaryScrollNodeId, colIndex);
          if (first.target.primaryScrollNodeId) {
            onSelectNode(first.target.primaryScrollNodeId);
          }
        }}
        title="点击居中定位正在执行的节点"
        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#e2b354]/55 bg-[#e2b354]/15 px-2 py-0.5 text-xs font-semibold text-[#f6dfa2] transition hover:bg-[#e2b354]/25"
      >
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#e2b354]" />
        <span>{label}</span>
      </button>
    );
  };

  const renderColumnWideProgress = (colIndex: number) => {
    const colWide = executingEntries.find(
      (x) => x.target.columnBannerOnly && x.target.columnIndex === colIndex
    );
    if (!colWide) return null;
    return (
      <div className="overflow-hidden rounded-xl border border-[#e2b354]/50 bg-[#e2b354]/10 shadow-[0_0_24px_-6px_rgba(226,179,84,0.35)]">
        <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
          <span className="flex min-w-0 items-center gap-1.5 font-semibold text-[#f6dfa2]">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#e2b354]" />
            <span className="truncate">{colWide.target.actionLabel}</span>
          </span>
          <span className="shrink-0 font-mono tabular-nums text-[#edd08a]">
            {colWide.percent}%{colWide.elapsed ? ` · ${colWide.elapsed}` : ''}
          </span>
        </div>
        <div className="h-[2px] w-full bg-white/[0.08]">
          <div
            className="executing-bar-shimmer h-full transition-all duration-300"
            style={{ width: `${colWide.percent}%` }}
          />
        </div>
      </div>
    );
  };

  const markBrokenPoster = (url: string) => {
    setBrokenPosters((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };

  const zoomOut = () => setZoom((z) => Math.max(0.45, Math.round((z - 0.1) * 100) / 100));
  const zoomIn = () => setZoom((z) => Math.min(1.25, Math.round((z + 0.1) * 100) / 100));
  const zoomFit = () => {
    const vp = viewportRef.current;
    if (!vp) {
      setZoom(0.85);
      return;
    }
    const fit = Math.min(1, Math.max(0.45, (vp.clientWidth - 24) / WORLD_WIDTH));
    setZoom(Math.round(fit * 100) / 100);
    vp.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
  };

  const onViewportWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.08 : -0.08;
    setZoom((z) => Math.min(1.25, Math.max(0.45, Math.round((z + delta) * 100) / 100)));
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Sub-toolbar: 5-Stage Quick Jump + Zoom + AI Status */}
      <div className="z-20 flex h-12 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-white/[0.07] bg-[#0a0b10]/90 px-3 backdrop-blur-xl sm:px-5 no-scrollbar">
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="mr-1 hidden text-xs font-medium tracking-[0.06em] text-zinc-400 sm:inline">
            阶段：
          </span>
          <button
            type="button"
            onClick={() => focusColumn(0)}
            className="rounded-full border border-[#e2b354]/35 bg-[#e2b354]/15 px-3 py-1 text-xs font-medium text-[#f6dfa2] transition hover:border-[#e2b354]/65 hover:bg-[#e2b354]/25 active:scale-95"
          >
            01 节拍
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          <button
            type="button"
            onClick={() => focusColumn(1)}
            className="rounded-full border border-purple-500/35 bg-purple-500/15 px-3 py-1 text-xs font-medium text-purple-200 transition hover:border-purple-400/65 hover:bg-purple-500/25 active:scale-95"
          >
            02 剧本×质检
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          <button
            type="button"
            onClick={() => focusColumn(2)}
            className="rounded-full border border-sky-500/35 bg-sky-500/15 px-3 py-1 text-xs font-medium text-sky-200 transition hover:border-sky-400/65 hover:bg-sky-500/25 active:scale-95"
          >
            03 分镜拆解
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          <button
            type="button"
            onClick={() => focusColumn(3)}
            className="rounded-full border border-amber-500/35 bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-200 transition hover:border-amber-400/65 hover:bg-amber-500/25 active:scale-95"
          >
            04 提示词→AI视频
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          <button
            type="button"
            onClick={() => focusColumn(5)}
            className="rounded-full border border-teal-500/35 bg-teal-500/15 px-3 py-1 text-xs font-medium text-teal-200 transition hover:border-teal-400/65 hover:bg-teal-500/25 active:scale-95"
          >
            05 后期剪辑与成片
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {selectedNodeId && (
            <button
              type="button"
              onClick={() => onSelectNode(null)}
              className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-300 transition hover:bg-sky-500/25"
            >
              <X className="h-3.5 w-3.5" />
              退出血缘高亮
            </button>
          )}

          {executingEntries.length > 1 ? (
            <div className="flex items-center gap-1.5">
              {executingEntries.slice(0, 5).map((item) => (
                <button
                  key={item.entry.run.runId}
                  type="button"
                  onClick={() => {
                    scrollToCanvasTarget(
                      item.target.primaryScrollNodeId,
                      item.target.columnIndex
                    );
                    if (item.target.primaryScrollNodeId) {
                      onSelectNode(item.target.primaryScrollNodeId);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-[#e2b354]/45 bg-[#e2b354]/15 px-2 py-1 text-xs font-medium text-[#edd08a] transition hover:bg-[#e2b354]/25"
                  title={`定位到 ${item.target.actionLabel}`}
                >
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#e2b354]" />
                  <span>{item.target.columnBadgeText}</span>
                  <span className="font-mono tabular-nums opacity-85">{item.percent}%</span>
                </button>
              ))}
            </div>
          ) : agentRunning ? (
            <button
              type="button"
              onClick={() => {
                if (executingTarget) {
                  scrollToCanvasTarget(
                    executingTarget.primaryScrollNodeId,
                    executingTarget.columnIndex
                  );
                }
                onOpenAiTab?.();
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#e2b354]/45 bg-[#e2b354]/15 px-2.5 py-1 text-xs font-medium text-[#edd08a] transition hover:bg-[#e2b354]/25"
              title="定位正在执行的画布框并查看 AI 进度"
            >
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#e2b354]" />
              <span className="max-w-[190px] truncate">
                {executingTarget
                  ? `${executingTarget.actionLabel}${executingEntries[0]?.elapsed ? ` · ${executingEntries[0].elapsed}` : ''}`
                  : agentProgressText || 'AI 运行中…'}
              </span>
            </button>
          ) : null}

          <div className="flex items-center rounded-lg border border-white/[0.08] bg-[#13151c] p-0.5">
            <button
              type="button"
              onClick={zoomOut}
              className="p-1 text-zinc-400 transition hover:text-white"
              title="缩小"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-mono text-xs font-medium tabular-nums text-zinc-200">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={zoomIn}
              className="p-1 text-zinc-400 transition hover:text-white"
              title="放大"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={zoomFit}
              className="border-l border-white/[0.08] px-2 py-1 text-xs text-zinc-300 transition hover:text-[#e2b354]"
              title="适配当前视口"
            >
              适配
            </button>
          </div>
        </div>
      </div>

      {/* Dot-grid Canvas Viewport */}
      <div
        ref={viewportRef}
        onMouseDown={onViewportMouseDown}
        onWheel={onViewportWheel}
        className="dot-grid relative flex-1 cursor-grab overflow-auto active:cursor-grabbing"
      >
        <div
          className="relative shrink-0"
          style={{
            width: `${Math.round(svgSize.width * zoom)}px`,
            height: `${Math.round(Math.max(svgSize.height, 920) * zoom)}px`,
          }}
        >
          <div
            ref={worldRef}
            className="absolute left-0 top-0 origin-top-left p-8 pb-28"
            style={{
              width: `${WORLD_WIDTH}px`,
              minHeight: '920px',
              transform: `scale(${zoom})`,
            }}
          >
            {/* SVG Bezier Wire Layer */}
            <svg
              className="pointer-events-none absolute inset-0"
              width={svgSize.width}
              height={svgSize.height}
              style={{ overflow: 'visible', zIndex: 5 }}
            >
              {wires.map((w) => (
                <path
                  key={w.id}
                  d={w.d}
                  fill="none"
                  stroke={w.executing ? '#e2b354' : w.color}
                  strokeOpacity={w.executing ? 0.98 : w.active ? 0.94 : w.dimmed ? 0.08 : 0.25}
                  strokeWidth={w.executing ? 3 : w.active ? 2.6 : 1.6}
                  strokeLinecap="round"
                  className={w.executing ? 'wire-executing' : w.active ? 'wire-active' : undefined}
                />
              ))}
            </svg>

          {/* 6 Swimlane Columns */}
          <div
            className="relative z-10 grid gap-12"
            style={{ gridTemplateColumns: '260px 290px 280px 305px 305px 255px' }}
          >
            {/* Col 0: Beat */}
            <div ref={setColRef(0)} className="space-y-4">
              <div className="studio-column-header flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-[#e2b354]/40 bg-[#e2b354]/20 font-mono text-xs font-bold text-[#f6dfa2]">
                    01
                  </span>
                  <span className="text-xs font-semibold tracking-[0.02em] text-white">节拍策划</span>
                </div>
                {renderColumnExecutingPill(0) ?? (
                  <span className="rounded-full bg-[#e2b354]/15 px-2 py-0.5 text-xs text-[#f6dfa2]">
                    AI生成+拍板
                  </span>
                )}
              </div>

              <div
                ref={setNodeRef(BEAT_NODE_ID)}
                onClick={() => onSelectNode(BEAT_NODE_ID)}
                className={cn('flow-node p-4', nodeStateClass(BEAT_NODE_ID))}
              >
                <div className="port-out" style={{ background: '#e2b354' }} />
                {renderNodeLiveBanner(BEAT_NODE_ID)}
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded border border-[#e2b354]/30 bg-[#e2b354]/15 px-2 py-0.5 text-xs font-medium text-[#e2b354]">
                    AI 自动节拍
                  </span>
                  <span className="font-mono text-xs tabular-nums text-zinc-300">
                    {SCRIPT_SPEC_LABELS[episode.scriptSpec]}
                  </span>
                </div>

                <h3 className="mt-3 text-sm font-semibold text-white">
                  {episode.title || `第 ${String(episode.episodeNumber).padStart(2, '0')} 集`}
                </h3>
                <p className="mt-1.5 line-clamp-4 text-xs leading-relaxed text-zinc-300">
                  {beatSummaryText || '尚未生成节拍草案，点击右侧「AI 生成节拍表」即可按大纲自动策划。'}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-white/[0.08] pt-3">
                  {beatApproved ? (
                    <span className="inline-flex items-center gap-1 rounded border border-[#34D399]/35 bg-[#34D399]/15 px-2 py-0.5 text-xs font-medium text-[#6EE7B7]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已拍板
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded border border-[#e2b354]/35 bg-[#e2b354]/15 px-2 py-0.5 text-xs font-medium text-[#edd08a]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      待人工拍板
                    </span>
                  )}
                  <span className="rounded border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-xs text-zinc-300">
                    {step1?.fileExists ? '文件已就绪' : '待创建'}
                  </span>
                </div>
              </div>
            </div>

            {/* Col 1: Script x QA Fusion */}
            <div ref={setColRef(1)} className="space-y-4">
              <div className="studio-column-header flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-purple-400/40 bg-purple-500/20 font-mono text-xs font-bold text-purple-200">
                    02
                  </span>
                  <span className="text-xs font-semibold tracking-[0.02em] text-white">剧本×独立质检</span>
                </div>
                {renderColumnExecutingPill(1) ?? (
                  <span className="rounded-full bg-purple-500/15 px-2 py-0.5 text-xs text-purple-200">
                    编审分离
                  </span>
                )}
              </div>

              <div
                ref={setNodeRef(SCRIPT_QA_NODE_ID)}
                onClick={() => onSelectNode(SCRIPT_QA_NODE_ID)}
                className={cn('flow-node space-y-3 p-4', nodeStateClass(SCRIPT_QA_NODE_ID))}
              >
                <div className="port-in" style={{ background: '#e2b354' }} />
                <div className="port-out" style={{ background: '#a855f7' }} />
                {renderNodeLiveBanner(SCRIPT_QA_NODE_ID)}

                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 rounded border border-purple-500/30 bg-purple-500/15 px-2 py-0.5 text-xs font-medium text-purple-300">
                    <FileCheck2 className="h-3.5 w-3.5" />
                    独立会话质检
                  </span>
                  <span
                    className={cn(
                      'rounded border px-2 py-0.5 font-mono text-xs font-bold',
                      qaVerdict === 'pass'
                        ? 'border-[#34D399]/40 bg-[#34D399]/15 text-[#6EE7B7]'
                        : qaVerdict === 'fail'
                        ? 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]'
                        : 'border-white/15 bg-white/[0.06] text-zinc-300'
                    )}
                  >
                    {qaVerdict === 'pass' ? 'PASS' : qaVerdict === 'fail' ? 'FAIL' : '待审'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-2.5">
                    <div className="text-xs text-zinc-400">总字数 / 上限</div>
                    <div className="mt-0.5 font-mono text-xs font-bold tabular-nums text-zinc-100">
                      {typeof scriptChars === 'number'
                        ? `${scriptChars} / ${scriptHardMax ?? '—'}`
                        : '待校验'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-2.5">
                    <div className="text-xs text-zinc-400">卡秒时长</div>
                    <div className="mt-0.5 font-mono text-xs font-bold tabular-nums text-zinc-100">
                      {typeof scriptDurationSec === 'number'
                        ? `${scriptDurationSec.toFixed(1)}s`
                        : '—'}
                    </div>
                  </div>
                </div>

                {/* Circuit breaker progress */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-400">打回熔断计数</span>
                    <span
                      className={cn(
                        'font-mono font-semibold tabular-nums',
                        episode.circuitBreakerTripped
                          ? 'text-[#FCA5A5]'
                          : episode.qaRejectCount > 0
                          ? 'text-[#e2b354]'
                          : 'text-[#6EE7B7]'
                      )}
                    >
                      {episode.qaRejectCount} / {episode.maxQaRetries || 3} 次
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[1, 2, 3].map((i) => (
                      <div
                        key={i}
                        className={cn(
                          'h-1.5 rounded-full',
                          episode.circuitBreakerTripped
                            ? 'bg-[#EF4444]'
                            : i <= episode.qaRejectCount
                            ? 'bg-[#e2b354]'
                            : 'bg-white/[0.08]'
                        )}
                      />
                    ))}
                  </div>
                </div>

                {(step2?.stale?.isStale || step3?.stale?.isStale) && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#e2b354]/35 bg-[#e2b354]/10 px-2.5 py-1.5 text-xs text-[#f2d898]">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">上游已更新，建议复核</span>
                    </span>
                    {onAckStale && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const targets: StepNumber[] = [];
                          if (step2?.stale?.isStale) targets.push(2);
                          if (step3?.stale?.isStale) targets.push(3);
                          void onAckStale(targets);
                        }}
                        className="shrink-0 rounded-md border border-[#e2b354]/45 bg-[#e2b354]/20 px-2 py-0.5 text-xs font-medium text-[#fae2a8] transition hover:bg-[#e2b354]/30"
                      >
                        确认已复核
                      </button>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenScriptQaView();
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-purple-500/40 bg-purple-500/15 py-2 text-xs font-semibold text-purple-200 transition hover:bg-purple-500/25"
                >
                  <Layers className="h-3.5 w-3.5" />
                  打开剧本×质检双栏精编
                </button>

                {qaVerdict === 'pass' && step6 && step6.status !== 'completed' && step6.status !== 'locked' && onStartLedgerSync && (() => {
                  const ledgerRunning = liveRuns.some(
                    (r) => r.run.step === 6 && r.run.taskKind === 'general'
                  );
                  const ledgerBlocked = liveRuns.some(
                    (r) =>
                      r.run.taskKind === 'post_edit' ||
                      (r.run.taskKind === 'general' && (r.run.step <= 3 || r.run.step === 6))
                  );
                  return (
                    <button
                      type="button"
                      disabled={ledgerRunning || ledgerBlocked}
                      onClick={(e) => {
                        e.stopPropagation();
                        onStartLedgerSync();
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2 text-xs font-semibold text-[#090a0d] shadow-[0_6px_18px_-6px_rgba(226,179,84,0.6)] transition hover:brightness-110 disabled:opacity-50"
                    >
                      {ledgerRunning ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {ledgerRunning ? 'AI 正在后台回写账本…' : '提前回写账本 · 解锁下一集'}
                    </button>
                  );
                })()}
              </div>
            </div>

            {/* Col 2: Storyboard Shots */}
            <div ref={setColRef(2)} className="space-y-3.5">
              <div className="studio-column-header flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-sky-400/40 bg-sky-500/20 font-mono text-xs font-bold text-sky-200">
                    03
                  </span>
                  <span className="text-xs font-semibold tracking-[0.02em] text-white">AI 分镜拆解</span>
                </div>
                {renderColumnExecutingPill(2) ?? (
                  <div className="flex items-center gap-1.5">
                    {missingAssetCount > 0 && (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-mono text-xs text-amber-200">
                        缺 {missingAssetCount} 图
                      </span>
                    )}
                    <span className="rounded-full bg-sky-500/15 px-2 py-0.5 font-mono text-xs text-sky-200">
                      {shots.length} 镜
                    </span>
                  </div>
                )}
              </div>

              {renderColumnWideProgress(2)}

              {step4?.stale?.isStale && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#e2b354]/35 bg-[#e2b354]/10 px-3 py-2 text-xs text-[#f2d898]">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">上游剧本已变更，待复核</span>
                  </span>
                  {onAckStale && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onAckStale([4]);
                      }}
                      className="shrink-0 rounded-md border border-[#e2b354]/45 bg-[#e2b354]/20 px-2 py-0.5 text-xs font-medium text-[#fae2a8] transition hover:bg-[#e2b354]/30"
                    >
                      确认已复核
                    </button>
                  )}
                </div>
              )}

              {shots.length === 0 ? (
                <div
                  ref={setNodeRef(EMPTY_SHOT_NODE_ID)}
                  onClick={() => onSelectNode(EMPTY_SHOT_NODE_ID)}
                  className={cn(
                    'flow-node border-dashed border-sky-500/40 p-5 text-center',
                    nodeStateClass(EMPTY_SHOT_NODE_ID)
                  )}
                >
                  <div className="port-in" style={{ background: '#a855f7' }} />
                  <div className="port-out" style={{ background: '#38bdf8' }} />
                  {renderNodeLiveBanner(EMPTY_SHOT_NODE_ID)}
                  <Clapperboard className="mx-auto h-7 w-7 text-sky-300/70" />
                  <div className="mt-2.5 text-sm font-semibold text-zinc-100">尚未生成分镜</div>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                    点击本节点，在右侧检视器触发 AI 自动拆镜，或打开源码编辑。
                  </p>
                </div>
              ) : (
                shots.map((shot) => {
                  const id = shotNodeId(shot.shotNo);
                  const norm = normalizeShotNo(shot.shotNo);
                  const assignedTask = shotToTaskMap.get(norm);
                  const { posterUrl } = getShotPosterInfo(shot.shotNo, shots, tasks);
                  const showPoster = Boolean(posterUrl && !brokenPosters.has(posterUrl));
                  const tierUpper = (shot.tier || 'B').toUpperCase();

                  return (
                    <div
                      key={id}
                      ref={setNodeRef(id)}
                      onClick={() => onSelectNode(id)}
                      className={cn('flow-node overflow-hidden p-3', nodeStateClass(id))}
                    >
                      <div className="port-in" style={{ background: '#a855f7' }} />
                      <div className="port-out" style={{ background: '#38bdf8' }} />
                      {renderNodeLiveBanner(id)}

                      {/* Video frame poster OR refined dark-gold placeholder (NEVER static character image) */}
                      <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg border border-white/[0.08] bg-[#0a0b0f]">
                        {showPoster ? (
                          <img
                            src={posterUrl!}
                            alt={`${norm} 首帧`}
                            loading="lazy"
                            onError={() => markBrokenPoster(posterUrl!)}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#191610] via-[#101218] to-[#0a0b0e] px-2 text-center">
                            <Film className="h-5 w-5 text-[#e2b354]/65" />
                            <div className="mt-1 font-mono text-xs font-semibold text-[#edd08a]">
                              {norm} · {shot.durationSec}s
                            </div>
                            <div className="truncate text-xs text-zinc-400">
                              {shot.framing || '待生成视频帧'}
                            </div>
                          </div>
                        )}

                        <span
                          className={cn(
                            'absolute left-2 top-2 rounded border px-1.5 py-0.5 font-mono text-xs font-bold backdrop-blur-md',
                            tierUpper.includes('S')
                              ? 'border-[#e2b354]/50 bg-black/70 text-[#edd08a]'
                              : tierUpper.includes('A')
                              ? 'border-sky-400/50 bg-black/70 text-sky-300'
                              : 'border-white/20 bg-black/70 text-zinc-200'
                          )}
                        >
                          {tierUpper}级
                        </span>
                        <span className="absolute right-2 top-2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-xs text-zinc-200 backdrop-blur-md">
                          {shot.durationSec}s
                        </span>
                      </div>

                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-white">{norm}</span>
                          {newlyGenShotSet.has(norm) && (
                            <span className="rounded border border-[#34D399]/45 bg-[#34D399]/15 px-1.5 py-0.5 text-xs font-medium text-[#6EE7B7]">
                              新补图
                            </span>
                          )}
                        </div>
                        {assignedTask && (
                          <span className="rounded border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 font-mono text-xs text-amber-300">
                            → 任务{assignedTask}
                          </span>
                        )}
                      </div>

                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-300">
                        {shot.actionPrompt || shot.framing || '暂无动作描述'}
                      </p>
                    </div>
                  );
                })
              )}
            </div>

            {/* Col 3: HappyWan Prompts */}
            <div ref={setColRef(3)} className="space-y-5">
              <div className="studio-column-header flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-amber-400/40 bg-amber-500/20 font-mono text-xs font-bold text-amber-200">
                    04A
                  </span>
                  <span className="text-xs font-semibold tracking-[0.02em] text-white">视频提示词编译</span>
                </div>
                {renderColumnExecutingPill(3) ?? (
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-xs text-amber-200">
                    {happywanReport
                      ? `${happywanReport.gates.filter((g) => g.status === 'pass').length}/8 门禁`
                      : '8项门禁'}
                  </span>
                )}
              </div>

              {renderColumnWideProgress(3)}

              {step5?.stale?.isStale && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#e2b354]/35 bg-[#e2b354]/10 px-3 py-2 text-xs text-[#f2d898]">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">上游分镜已更新，待复核</span>
                  </span>
                  {onAckStale && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onAckStale([5]);
                      }}
                      className="shrink-0 rounded-md border border-[#e2b354]/45 bg-[#e2b354]/20 px-2 py-0.5 text-xs font-medium text-[#fae2a8] transition hover:bg-[#e2b354]/30"
                    >
                      确认已复核
                    </button>
                  )}
                </div>
              )}

              {tasks.length === 0 ? (
                <div
                  ref={setNodeRef(EMPTY_PROMPT_NODE_ID)}
                  onClick={() => onSelectNode(EMPTY_PROMPT_NODE_ID)}
                  className={cn(
                    'flow-node border-dashed border-amber-500/40 p-5 text-center',
                    nodeStateClass(EMPTY_PROMPT_NODE_ID)
                  )}
                >
                  <div className="port-in" style={{ background: '#38bdf8' }} />
                  <div className="port-out" style={{ background: '#f59e0b' }} />
                  {renderNodeLiveBanner(EMPTY_PROMPT_NODE_ID)}
                  <Sparkles className="mx-auto h-7 w-7 text-amber-300/70" />
                  <div className="mt-2.5 text-sm font-semibold text-zinc-100">尚未编译视频提示词</div>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                    点击本节点，在右侧检视器触发 AI 编译并自动通过 8 项校验门禁。
                  </p>
                </div>
              ) : (
                tasks.map((task) => {
                  const id = promptNodeId(task.taskNo);
                  const assignedShots = effectiveTaskShots.get(task.taskNo) ?? [];
                  const voiceSeedChar = parseVoiceSeedChar(task.shots);
                  const isVoiceSeed = Boolean(voiceSeedChar);
                  const isMulti = assignedShots.length > 1;
                  const gatePassCount = happywanReport
                    ? happywanReport.gates.filter((g) => g.status === 'pass').length
                    : 0;
                  const isPreviewing = mappingPreview?.taskNo === task.taskNo;

                  return (
                    <div
                      key={id}
                      ref={setNodeRef(id)}
                      onClick={() => onSelectNode(id)}
                      onMouseEnter={() => setHoveredNodeId(id)}
                      onMouseLeave={() => setHoveredNodeId((cur) => (cur === id ? null : cur))}
                      className={cn(
                        'flow-node space-y-2.5 p-3.5',
                        nodeStateClass(id),
                        task.isSkip && 'opacity-75',
                        isVoiceSeed && 'border-fuchsia-500/35',
                        isPreviewing && 'border-sky-400/70'
                      )}
                    >
                      {!isVoiceSeed && <div className="port-in" style={{ background: '#38bdf8' }} />}
                      <div
                        className="port-out"
                        style={{ background: task.isSkip ? '#71717a' : isVoiceSeed ? '#d946ef' : '#f59e0b' }}
                      />
                      {renderNodeLiveBanner(id)}

                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-white">
                          任务 {task.taskNo}
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium',
                            task.isSkip
                              ? 'border-white/15 bg-white/[0.06] text-zinc-400'
                              : isVoiceSeed
                              ? 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200'
                              : isMulti
                              ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                              : 'border-sky-500/35 bg-sky-500/15 text-sky-300'
                          )}
                        >
                          {isVoiceSeed && <Mic className="h-3 w-3" />}
                          {task.isSkip
                            ? 'SKIP 跳过'
                            : isVoiceSeed
                            ? '音色定音 · 480P'
                            : isMulti
                            ? '多镜合并'
                            : '单镜直出'}
                        </span>
                      </div>

                      {/* Source shot pills / Voice-casting role pill */}
                      <div className="flex flex-wrap gap-1.5">
                        {isVoiceSeed ? (
                          <span className="inline-flex items-center gap-1 rounded border border-fuchsia-500/30 bg-fuchsia-500/10 px-2 py-0.5 text-xs font-medium text-fuchsia-200">
                            {voiceSeedChar} · 无背景音抽音建库
                          </span>
                        ) : assignedShots.length > 0 ? (
                          assignedShots.map((s) => (
                            <span
                              key={s}
                              className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-xs text-sky-300"
                            >
                              {s}
                            </span>
                          ))
                        ) : (
                          <span className="text-xs text-zinc-400">{task.shots || '未映射镜号'}</span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-zinc-300">
                        <span>{task.durationSec}s</span>
                        <span>{task.resolution || '—'}</span>
                        <span className={gatePassCount === 8 ? 'text-[#6EE7B7]' : 'text-[#edd08a]'}>
                          {gatePassCount}/8 门禁
                        </span>
                      </div>

                      <p className="line-clamp-3 rounded-lg border border-white/[0.06] bg-[#0b0c10] px-2.5 py-2 text-xs leading-[1.6] text-zinc-300">
                        {task.promptText || '暂无提示词摘要，点击右侧检视器可展开完整源码编辑。'}
                      </p>
                    </div>
                  );
                })
              )}
            </div>

            {/* Col 4: AI Video Clips */}
            <div ref={setColRef(4)} className="space-y-5">
              <div className="studio-column-header flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-emerald-400/40 bg-emerald-500/20 font-mono text-xs font-bold text-emerald-200">
                    04B
                  </span>
                  <span className="text-xs font-semibold tracking-[0.02em] text-white">AI 视频成片</span>
                </div>
                {renderColumnExecutingPill(4) ?? (() => {
                  const seedTasks = videoTasks.filter((t) => Boolean(parseVoiceSeedChar(t.shots)));
                  const mainTasks = videoTasks.filter((t) => !parseVoiceSeedChar(t.shots));
                  const mainDone = mainTasks.filter((t) => Boolean(t.videoUrl)).length;
                  const seedDone = seedTasks.filter((t) => Boolean(t.videoUrl)).length;
                  return (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-xs text-emerald-200">
                      {seedTasks.length > 0
                        ? `正片 ${mainDone}/${mainTasks.length} · 定音 ${seedDone}/${seedTasks.length}`
                        : `${mainDone}/${mainTasks.length} 已生成`}
                    </span>
                  );
                })()}
              </div>

              {(() => {
                const taskCreditsSum = videoTasks.reduce(
                  (sum, t) => sum + (getTaskVideoCredits(t) ?? 0),
                  0
                );
                const pickupCreditsSum = (episode.pickups ?? []).reduce(
                  (sum, p) => sum + (getPickupVideoCredits(p) ?? 0),
                  0
                );
                const totalEpCredits = Math.round((taskCreditsSum + pickupCreditsSum) * 100) / 100;
                if (totalEpCredits <= 0) return null;
                return (
                  <div
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#e2b354]/25 bg-[#e2b354]/[0.07] px-3 py-1.5 text-xs"
                    title={
                      pickupCreditsSum > 0
                        ? `当前生效视频 ${formatCredits(taskCreditsSum)} 积分 + 已出片补镜 ${formatCredits(pickupCreditsSum)} 积分`
                        : '本集当前生效视频的 HappyWan 积分合计'
                    }
                  >
                    <span className="inline-flex items-center gap-1.5 text-zinc-300">
                      <Coins className="h-3.5 w-3.5 text-[#e2b354]" />
                      本集视频积分
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-[#f6dfa2]">
                      {formatCredits(totalEpCredits)} 积分
                    </span>
                  </div>
                );
              })()}

              {videoTasks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.12] bg-[#0d0e13]/60 p-5 text-center text-xs text-zinc-400">
                  等待提示词编译后生成视频任务节点
                </div>
              ) : (
                videoTasks.map((task) => {
                  const id = videoNodeId(task.taskNo);
                  const hasVideo = Boolean(task.videoUrl);
                  const poster = task.videoPosterUrl;
                  const showPoster = Boolean(poster && !brokenPosters.has(poster));
                  const assignedShots = effectiveTaskShots.get(task.taskNo) ?? [];
                  const voiceSeedChar = parseVoiceSeedChar(task.shots);
                  const isVoiceSeed = Boolean(voiceSeedChar);

                  // Compute embedded shot segment widths
                  const shotDurList = assignedShots.map((sn) => {
                    const matched = shots.find((s) => normalizeShotNo(s.shotNo) === normalizeShotNo(sn));
                    return { shotNo: sn, dur: matched?.durationSec || 1 };
                  });
                  const totalDur = shotDurList.reduce((acc, x) => acc + x.dur, 0) || 1;

                  return (
                    <div
                      key={id}
                      ref={setNodeRef(id)}
                      onClick={() => onSelectNode(id)}
                      onMouseEnter={() => setHoveredNodeId(id)}
                      onMouseLeave={() => setHoveredNodeId((cur) => (cur === id ? null : cur))}
                      className={cn(
                        'flow-node space-y-2.5 p-3',
                        nodeStateClass(id),
                        isVoiceSeed && 'border-fuchsia-500/35'
                      )}
                    >
                      <div className="port-in" style={{ background: isVoiceSeed ? '#d946ef' : '#f59e0b' }} />
                      {!isVoiceSeed && <div className="port-out" style={{ background: '#34d399' }} />}
                      {renderNodeLiveBanner(id)}

                      <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg border border-white/[0.1] bg-[#0a0b0f]">
                        {hasVideo && showPoster ? (
                          <img
                            src={poster!}
                            alt={`任务${task.taskNo}成片首帧`}
                            loading="lazy"
                            onError={() => markBrokenPoster(poster!)}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#121614] via-[#0e1014] to-[#08090c] text-center">
                            {isVoiceSeed ? (
                              <Mic className="h-6 w-6 text-fuchsia-300/75" />
                            ) : (
                              <Film className="h-6 w-6 text-zinc-500" />
                            )}
                            <span className="mt-1.5 text-xs text-zinc-400">
                              {hasVideo
                                ? isVoiceSeed
                                  ? `${voiceSeedChar} 定音视频已就绪`
                                  : `任务${task.taskNo} 视频已就绪`
                                : isVoiceSeed
                                ? `待生成 ${voiceSeedChar} 480P 定音`
                                : '待生成视频成片'}
                            </span>
                          </div>
                        )}

                        {hasVideo && (
                          <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/40 bg-black/60 text-white backdrop-blur-sm">
                              <Play className="ml-0.5 h-4 w-4 fill-white" />
                            </div>
                          </div>
                        )}

                        {/* Top badges */}
                        <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-xs font-medium text-zinc-200 backdrop-blur-md">
                          {task.resolution || '—'} · {(task.videoDurationSec ?? task.durationSec).toFixed(1)}s
                        </span>

                        {task.videoVersionCount > 0 && (
                          <span className="absolute right-2 top-2 rounded border border-[#e2b354]/45 bg-black/75 px-1.5 py-0.5 font-mono text-xs font-semibold text-[#edd08a] backdrop-blur-md">
                            {task.videoVersionCount === 1
                              ? `v${task.activeVersionNo ?? 1}`
                              : `v${task.activeVersionNo ?? task.videoVersionCount} / ${task.videoVersionCount}版`}
                          </span>
                        )}

                        {(() => {
                          const adoptedPickupCount = (episode.pickups ?? []).filter(
                            (p) => p.taskNo === task.taskNo && p.adopted && p.status === 'ready'
                          ).length;
                          if (!adoptedPickupCount) return null;
                          return (
                            <span className="absolute bottom-2 left-2 rounded border border-teal-400/50 bg-black/80 px-1.5 py-0.5 font-mono text-xs font-medium text-teal-200 backdrop-blur-md">
                              ✂ 补镜覆轨 ×{adoptedPickupCount}
                            </span>
                          );
                        })()}

                        {(() => {
                          const credits = getTaskVideoCredits(task);
                          if (!hasVideo || credits === undefined) return null;
                          return (
                            <span
                              title="本条生效视频消耗的 HappyWan 积分"
                              className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded border border-[#e2b354]/45 bg-black/80 px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-[#f6dfa2] backdrop-blur-md"
                            >
                              <Coins className="h-3 w-3 text-[#e2b354]" />
                              {formatCredits(credits)} 积分
                            </span>
                          );
                        })()}
                      </div>

                      {/* Embedded shot duration segment bar */}
                      {shotDurList.length > 0 && (
                        <div className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-white/[0.06]">
                          {shotDurList.map((seg, idx) => (
                            <div
                              key={seg.shotNo}
                              title={`${seg.shotNo} (${seg.dur}s)`}
                              className={cn(
                                'h-full',
                                idx % 3 === 0
                                  ? 'bg-[#38bdf8]/80'
                                  : idx % 3 === 1
                                  ? 'bg-[#e2b354]/80'
                                  : 'bg-[#34d399]/80'
                              )}
                              style={{ width: `${(seg.dur / totalDur) * 100}%` }}
                            />
                          ))}
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2 text-xs">
                        {isVoiceSeed ? (
                          <span className="inline-flex min-w-0 items-center gap-1 truncate font-medium text-fuchsia-200">
                            <Mic className="h-3.5 w-3.5 shrink-0 text-fuchsia-300" />
                            <span className="truncate">定音 · {voiceSeedChar}</span>
                          </span>
                        ) : (
                          <span
                            className="truncate font-mono font-medium text-emerald-300"
                            title={assignedShots.join('+')}
                          >
                            任务{task.taskNo} · {formatShotRangeCompact(assignedShots)}
                          </span>
                        )}
                        <span
                          className={cn(
                            'shrink-0',
                            hasVideo ? 'text-[#6EE7B7]' : 'text-zinc-400'
                          )}
                        >
                          {hasVideo ? (isVoiceSeed ? '已自动抽音' : '已出片') : '待生成'}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Col 5: Post-Edit, JianyingPro Draft & Wrap-Up */}
            <div ref={setColRef(5)} className="space-y-4">
              {(() => {
                const pe = episode.postEdit;
                const cue = pe?.cueSheet;
                const film = pe?.finalFilm;
                const filmPoster = film?.posterUrl && !brokenPosters.has(film.posterUrl) ? film.posterUrl : null;
                const badgeText = film ? '已出成片' : pe?.draftReady ? '草稿就绪' : '剪映精剪';
                return (
                  <>
                    <div className="studio-column-header flex items-center justify-between gap-2 px-3 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="flex h-5 w-5 items-center justify-center rounded-md border border-teal-400/40 bg-teal-500/20 font-mono text-xs font-bold text-teal-200">
                          05
                        </span>
                        <span className="text-xs font-semibold tracking-[0.02em] text-white">后期剪辑与成片</span>
                      </div>
                      {renderColumnExecutingPill(5) ?? (
                        <span className="rounded-full bg-teal-500/15 px-2 py-0.5 text-xs text-teal-200">
                          {badgeText}
                        </span>
                      )}
                    </div>

                    <div
                      ref={setNodeRef(ARCHIVE_NODE_ID)}
                      onClick={() => onSelectNode(ARCHIVE_NODE_ID)}
                      onMouseEnter={() => setHoveredNodeId(ARCHIVE_NODE_ID)}
                      onMouseLeave={() =>
                        setHoveredNodeId((cur) => (cur === ARCHIVE_NODE_ID ? null : cur))
                      }
                      className={cn('flow-node space-y-3 p-4', nodeStateClass(ARCHIVE_NODE_ID))}
                    >
                      <div className="port-in" style={{ background: '#34d399' }} />
                      {renderNodeLiveBanner(ARCHIVE_NODE_ID)}

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-white">
                          <Scissors className="h-4 w-4 text-teal-300" />
                          剪映精剪 &amp; 成片定稿
                        </div>
                        {cue && (
                          <span className="rounded bg-teal-500/15 px-1.5 py-0.5 font-mono text-xs text-teal-200">
                            {cue.totalDurationSec.toFixed(1)}s
                          </span>
                        )}
                      </div>

                      {/* 16:9 Final Film Preview or Draft Ready State */}
                      <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg border border-white/[0.1] bg-[#0a0b0f]">
                        {film && filmPoster ? (
                          <img
                            src={filmPoster}
                            alt={`${episode.episodeId} 1080P 成片预览`}
                            loading="lazy"
                            onError={() => markBrokenPoster(filmPoster)}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#0f1c1c] via-[#0d1118] to-[#08090c] px-3 text-center">
                            <Scissors
                              className={cn(
                                'h-6 w-6',
                                film || pe?.draftReady ? 'text-teal-300' : 'text-zinc-500'
                              )}
                            />
                            <span className="mt-1.5 text-xs font-medium text-zinc-200">
                              {film
                                ? '1080P 成片已回流片场'
                                : pe?.draftReady
                                ? '剪映多轨草稿已入箱'
                                : '待 AI 预装剪映多轨草稿'}
                            </span>
                            <span className="mt-0.5 text-xs text-zinc-400">
                              {film
                                ? film.name
                                : cue
                                ? `${cue.stats.videoSubclips} 子段 · ${cue.stats.cueMarkers} 处路标`
                                : `底片就绪 ${pe?.mainVideoReadyCount ?? 0} / ${pe?.mainVideoTotalCount ?? 0}`}
                            </span>
                          </div>
                        )}

                        {film && (
                          <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/40 bg-black/60 text-white backdrop-blur-sm">
                              <Play className="ml-0.5 h-4 w-4 fill-white" />
                            </div>
                          </div>
                        )}

                        {film && (
                          <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-xs font-medium text-teal-200 backdrop-blur-md">
                            1080P 成片
                          </span>
                        )}

                        {film && (pe?.finalFilmVersionCount ?? 0) > 0 && (
                          <span className="absolute right-2 top-2 rounded border border-[#e2b354]/45 bg-black/75 px-1.5 py-0.5 font-mono text-xs font-semibold text-[#edd08a] backdrop-blur-md">
                            v{film.activeVersionNo ?? 1}
                            {(pe?.finalFilmVersionCount ?? 1) > 1 ? ` / ${pe?.finalFilmVersionCount}版` : ''}
                          </span>
                        )}
                      </div>

                      <div className="space-y-2 text-xs">
                        <div className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                          <span className="text-zinc-300">剪映多轨草稿</span>
                          <span
                            className={cn(
                              'font-medium',
                              pe?.draftReady ? 'text-[#6EE7B7]' : 'text-[#edd08a]'
                            )}
                          >
                            {pe?.draftReady
                              ? `已就绪 · ${cue?.stats.cueMarkers ?? 0} 路标`
                              : '待 AI 预装'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                          <span className="text-zinc-300">1080P 成片验收</span>
                          <span
                            className={cn(
                              'font-medium',
                              film ? 'text-[#6EE7B7]' : 'text-zinc-400'
                            )}
                          >
                            {film ? '已回流' : '待剪映导出'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                          <span className="inline-flex items-center gap-1 text-zinc-300">
                            <Archive className="h-3.5 w-3.5 text-teal-300" />
                            定稿账本回写
                          </span>
                          <span
                            className={cn(
                              'font-medium',
                              liveRuns.some((r) => r.run.step === 6 && r.run.taskKind === 'general')
                                ? 'text-sky-300'
                                : step6?.status === 'completed'
                                ? 'text-[#6EE7B7]'
                                : 'text-zinc-400'
                            )}
                          >
                            {liveRuns.some((r) => r.run.step === 6 && r.run.taskKind === 'general')
                              ? 'AI 自动回写中…'
                              : step6?.status === 'completed'
                              ? '已自动回写 · 完结'
                              : '待 AI 自动回写'}
                          </span>
                        </div>
                      </div>

                      {step6 && step6.status !== 'locked' && step6.status !== 'completed' && onStartLedgerSync && (() => {
                        const ledgerRunning = liveRuns.some(
                          (r) => r.run.step === 6 && r.run.taskKind === 'general'
                        );
                        const ledgerBlocked = liveRuns.some(
                          (r) =>
                            r.run.taskKind === 'post_edit' ||
                            (r.run.taskKind === 'general' && (r.run.step <= 3 || r.run.step === 6))
                        );
                        return (
                          <button
                            type="button"
                            disabled={ledgerRunning || ledgerBlocked}
                            onClick={(e) => {
                              e.stopPropagation();
                              onStartLedgerSync();
                            }}
                            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2 text-xs font-semibold text-[#090a0d] shadow-[0_6px_18px_-6px_rgba(226,179,84,0.65)] transition hover:brightness-110 disabled:opacity-50"
                          >
                            {ledgerRunning ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="h-3.5 w-3.5" />
                            )}
                            {ledgerRunning ? 'AI 正在自动回写定稿账本…' : 'AI 自动回写定稿账本'}
                          </button>
                        );
                      })()}

                      {step6?.status === 'completed' && (
                        <div className="rounded-lg border border-[#34D399]/30 bg-[#34D399]/10 px-2.5 py-2 text-xs text-[#6EE7B7]">
                          {episode.nextEpisodeId ? '下一集已就绪，点击右侧检视器前往' : '可开启下一集生产'}
                        </div>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
        </div>
      </div>

      {/* Floating Bottom Lineage Breadcrumb Bar (pinned outside horizontal scroll viewport) */}
      <div className="pointer-events-none absolute inset-x-4 bottom-4 z-30 flex justify-center">
        <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-2xl border border-[#e2b354]/40 bg-[#0d0f17]/95 px-4 py-2.5 shadow-[0_22px_50px_-14px_rgba(0,0,0,0.92),inset_0_1px_0_rgba(255,244,209,0.16)] backdrop-blur-2xl">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-zinc-300">
              <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-[#e2b354]">
                <Radar className="h-3.5 w-3.5" />
                {selectedNodeId ? '全链路血缘：' : '血缘溯源提示：'}
              </span>

              {selectedNodeId ? (
                lineage.orderedPath.map((id, idx) => (
                  <React.Fragment key={id}>
                    {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />}
                    <button
                      type="button"
                      onClick={() => onSelectNode(id)}
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-xs transition',
                        id === selectedNodeId
                          ? 'bg-[#e2b354]/25 font-bold text-[#edd08a]'
                          : 'bg-white/[0.06] text-zinc-200 hover:bg-sky-500/20 hover:text-sky-300'
                      )}
                    >
                      {getNodeDisplayLabel(id)}
                    </button>
                  </React.Fragment>
                ))
              ) : (
                <span className="text-zinc-400">
                  点击画布上任意节点（如 <strong className="text-emerald-300">AI 视频成片</strong>），即可高亮完整上下游血缘链路。
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2.5 text-xs text-zinc-400">
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#e2b354]" />
                节拍
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-purple-400" />
                剧本/质检
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-sky-400" />
                分镜
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-amber-400" />
                提示词
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                AI视频
              </span>
            </div>
          </div>
        </div>
    </div>
  );
};
