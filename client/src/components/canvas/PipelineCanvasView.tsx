import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronRight,
  Clapperboard,
  FileCheck2,
  Film,
  Layers,
  Minus,
  Play,
  Plus,
  Radar,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { RHYTHM_MODE_CONFIG } from '@manju/shared';
import type {
  EpisodeDetail,
  HappyWanTaskItem,
  HappyWanValidationReport,
  StoryboardShotItem,
  StoryboardValidationReport,
} from '@manju/shared';
import { cn } from '../../utils/format';
import {
  ARCHIVE_NODE_ID,
  BEAT_NODE_ID,
  EMPTY_PROMPT_NODE_ID,
  EMPTY_SHOT_NODE_ID,
  SCRIPT_QA_NODE_ID,
  buildGraphEdges,
  computeLineage,
  getNodeDisplayLabel,
  getShotPosterInfo,
  normalizeShotNo,
  promptNodeId,
  resolveTaskShots,
  shotNodeId,
  videoNodeId,
} from './canvasTypes';

interface WirePath {
  id: string;
  d: string;
  color: string;
  active: boolean;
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
  onOpenAiTab?: () => void;
}

const WORLD_WIDTH = 2000;
const EMPTY_SHOTS: StoryboardShotItem[] = [];
const EMPTY_TASKS: HappyWanTaskItem[] = [];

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
  onOpenAiTab,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const colRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const [zoom, setZoom] = useState(0.85);
  const [wires, setWires] = useState<WirePath[]>([]);
  const [svgSize, setSvgSize] = useState({ width: WORLD_WIDTH, height: 960 });
  const [brokenPosters, setBrokenPosters] = useState<Set<string>>(new Set());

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

      const hasSelection = Boolean(selectedNodeId);
      const active = hasSelection && lineage.relatedEdges.has(edge.id);
      const dimmed = hasSelection && !active;

      nextWires.push({
        id: edge.id,
        d,
        color: edge.color,
        active,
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
          a.dimmed !== b.dimmed
        ) {
          return nextWires;
        }
      }
      return prev;
    });
  }, [edges, zoom, selectedNodeId, lineage.relatedEdges]);

  useLayoutEffect(() => {
    const raf = requestAnimationFrame(() => recomputeWires());
    return () => cancelAnimationFrame(raf);
  }, [recomputeWires, shots.length, tasks.length, mappingPreview]);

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
    if (!selectedNodeId) return '';
    if (selectedNodeId === id) return 'is-selected';
    if (lineage.relatedNodes.has(id)) return 'is-lineage';
    return 'is-dimmed';
  };

  const rhythmLabel = RHYTHM_MODE_CONFIG[episode.rhythmMode]?.label ?? episode.rhythmMode;

  const markBrokenPoster = (url: string) => {
    setBrokenPosters((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };

  const zoomOut = () => setZoom((z) => Math.max(0.55, Math.round((z - 0.1) * 100) / 100));
  const zoomIn = () => setZoom((z) => Math.min(1.25, Math.round((z + 0.1) * 100) / 100));
  const zoomFit = () => {
    const vp = viewportRef.current;
    if (!vp) {
      setZoom(0.85);
      return;
    }
    const fit = Math.min(1, Math.max(0.58, (vp.clientWidth - 24) / WORLD_WIDTH));
    setZoom(Math.round(fit * 100) / 100);
    vp.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Sub-toolbar: 5-Stage Quick Jump + Zoom + AI Status */}
      <div className="z-20 flex h-12 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-white/[0.06] bg-[#0b0c10]/90 px-3 sm:px-5 no-scrollbar">
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="mr-1 hidden text-xs text-zinc-400 sm:inline">快速定位:</span>
          <button
            type="button"
            onClick={() => focusColumn(0)}
            className="rounded-md border border-[#e2b354]/30 bg-[#e2b354]/12 px-2.5 py-1 text-xs font-medium text-[#e2b354] transition hover:bg-[#e2b354]/20"
          >
            01 节拍
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          <button
            type="button"
            onClick={() => focusColumn(1)}
            className="rounded-md border border-purple-500/30 bg-purple-500/12 px-2.5 py-1 text-xs font-medium text-purple-300 transition hover:bg-purple-500/20"
          >
            02 剧本×质检
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          <button
            type="button"
            onClick={() => focusColumn(2)}
            className="rounded-md border border-sky-500/30 bg-sky-500/12 px-2.5 py-1 text-xs font-medium text-sky-300 transition hover:bg-sky-500/20"
          >
            03 分镜拆解
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          <button
            type="button"
            onClick={() => focusColumn(3)}
            className="rounded-md border border-amber-500/30 bg-amber-500/12 px-2.5 py-1 text-xs font-medium text-amber-300 transition hover:bg-amber-500/20"
          >
            04 提示词→AI视频
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
          <button
            type="button"
            onClick={() => focusColumn(5)}
            className="rounded-md border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-1 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20"
          >
            05 账本&amp;确权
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

          {agentRunning && (
            <button
              type="button"
              onClick={onOpenAiTab}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#e2b354]/45 bg-[#e2b354]/14 px-2.5 py-1 text-xs font-medium text-[#edd08a] transition hover:bg-[#e2b354]/22"
            >
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#e2b354]" />
              <span className="max-w-[160px] truncate">{agentProgressText || 'AI 运行中…'}</span>
            </button>
          )}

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
        className="dot-grid relative flex-1 cursor-grab overflow-auto active:cursor-grabbing"
      >
        <div
          ref={worldRef}
          className="relative origin-top-left p-8 pb-32"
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
                stroke={w.active ? w.color : w.color}
                strokeOpacity={w.active ? 0.95 : w.dimmed ? 0.1 : 0.34}
                strokeWidth={w.active ? 2.6 : 1.7}
                strokeLinecap="round"
                className={w.active ? 'wire-active' : undefined}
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
              <div className="flex items-center justify-between border-b border-[#e2b354]/25 px-1 pb-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[#e2b354]/20 font-mono text-xs font-bold text-[#e2b354]">
                    01
                  </span>
                  <span className="text-xs font-semibold text-zinc-100">节拍策划</span>
                </div>
                <span className="rounded bg-[#e2b354]/15 px-1.5 py-0.5 text-xs text-[#e2b354]">
                  AI生成+拍板
                </span>
              </div>

              <div
                ref={setNodeRef(BEAT_NODE_ID)}
                onClick={() => onSelectNode(BEAT_NODE_ID)}
                className={cn('flow-node p-4', nodeStateClass(BEAT_NODE_ID))}
              >
                <div className="port-out" style={{ background: '#e2b354' }} />
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded border border-[#e2b354]/30 bg-[#e2b354]/12 px-2 py-0.5 text-xs font-medium text-[#e2b354]">
                    {rhythmLabel}
                  </span>
                  <span className="font-mono text-xs tabular-nums text-zinc-300">
                    {episode.scriptSpec}s
                  </span>
                </div>

                <h3 className="mt-3 text-sm font-semibold text-white">
                  {episode.title || episode.episodeKey}
                </h3>
                <p className="mt-1.5 line-clamp-4 text-xs leading-relaxed text-zinc-300">
                  {beatSummaryText || '尚未生成节拍草案，点击右侧检视器可按剧集大纲自动规划或调用 AI 生成。'}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-white/[0.08] pt-3">
                  {beatApproved ? (
                    <span className="inline-flex items-center gap-1 rounded border border-[#34D399]/35 bg-[#34D399]/12 px-2 py-0.5 text-xs font-medium text-[#6EE7B7]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已拍板
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded border border-[#e2b354]/35 bg-[#e2b354]/12 px-2 py-0.5 text-xs font-medium text-[#edd08a]">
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
              <div className="flex items-center justify-between border-b border-purple-500/25 px-1 pb-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md bg-purple-500/20 font-mono text-xs font-bold text-purple-300">
                    02
                  </span>
                  <span className="text-xs font-semibold text-zinc-100">剧本×独立质检</span>
                </div>
                <span className="rounded bg-purple-500/15 px-1.5 py-0.5 text-xs text-purple-300">
                  编审分离
                </span>
              </div>

              <div
                ref={setNodeRef(SCRIPT_QA_NODE_ID)}
                onClick={() => onSelectNode(SCRIPT_QA_NODE_ID)}
                className={cn('flow-node space-y-3 p-4', nodeStateClass(SCRIPT_QA_NODE_ID))}
              >
                <div className="port-in" style={{ background: '#e2b354' }} />
                <div className="port-out" style={{ background: '#a855f7' }} />

                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 rounded border border-purple-500/30 bg-purple-500/12 px-2 py-0.5 text-xs font-medium text-purple-300">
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
                  <div className="flex items-center gap-1.5 rounded-lg border border-[#e2b354]/35 bg-[#e2b354]/10 px-2.5 py-1.5 text-xs text-[#f2d898]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>上游已更新，建议复核</span>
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
              </div>
            </div>

            {/* Col 2: Storyboard Shots */}
            <div ref={setColRef(2)} className="space-y-3.5">
              <div className="flex items-center justify-between border-b border-sky-500/25 px-1 pb-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md bg-sky-500/20 font-mono text-xs font-bold text-sky-300">
                    03
                  </span>
                  <span className="text-xs font-semibold text-zinc-100">AI 分镜拆解</span>
                </div>
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-xs text-sky-300">
                  {shots.length} 镜
                </span>
              </div>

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
                        <span className="font-mono text-xs font-semibold text-white">{norm}</span>
                        {assignedTask && (
                          <span className="rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 font-mono text-xs text-amber-300">
                            → 任务{assignedTask}
                          </span>
                        )}
                      </div>

                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-300">
                        {shot.actionPrompt || shot.framing || '暂无动作描述'}
                      </p>

                      {step4?.stale?.isStale && (
                        <div className="mt-2 flex items-center gap-1 text-xs text-[#f2d898]">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>上游剧本已变更，待复核</span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Col 3: HappyWan Prompts */}
            <div ref={setColRef(3)} className="space-y-5">
              <div className="flex items-center justify-between border-b border-amber-500/30 px-1 pb-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md bg-amber-500/20 font-mono text-xs font-bold text-amber-300">
                    04A
                  </span>
                  <span className="text-xs font-semibold text-zinc-100">视频提示词编译</span>
                </div>
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-xs text-amber-300">
                  {happywanReport
                    ? `${happywanReport.gates.filter((g) => g.status === 'pass').length}/8 门禁`
                    : '8项门禁'}
                </span>
              </div>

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
                      className={cn(
                        'flow-node space-y-2.5 p-3.5',
                        nodeStateClass(id),
                        task.isSkip && 'opacity-75',
                        isPreviewing && 'border-sky-400/70'
                      )}
                    >
                      <div className="port-in" style={{ background: '#38bdf8' }} />
                      <div
                        className="port-out"
                        style={{ background: task.isSkip ? '#71717a' : '#f59e0b' }}
                      />

                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-white">
                          任务 {task.taskNo}
                        </span>
                        <span
                          className={cn(
                            'rounded border px-1.5 py-0.5 text-xs font-medium',
                            task.isSkip
                              ? 'border-white/15 bg-white/[0.06] text-zinc-400'
                              : isMulti
                              ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                              : 'border-sky-500/35 bg-sky-500/12 text-sky-300'
                          )}
                        >
                          {task.isSkip ? 'SKIP 跳过' : isMulti ? '多镜合并' : '单镜直出'}
                        </span>
                      </div>

                      {/* Source shot pills */}
                      <div className="flex flex-wrap gap-1.5">
                        {assignedShots.length > 0 ? (
                          assignedShots.map((s) => (
                            <span
                              key={s}
                              className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-xs text-sky-300"
                            >
                              {s}
                            </span>
                          ))
                        ) : (
                          <span className="text-xs text-zinc-500">{task.shots || '未映射镜号'}</span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-zinc-300">
                        <span>{task.durationSec}s</span>
                        <span>{task.resolution || '—'}</span>
                        <span className={gatePassCount === 8 ? 'text-[#6EE7B7]' : 'text-[#edd08a]'}>
                          {gatePassCount}/8 门禁
                        </span>
                      </div>

                      <p className="line-clamp-3 rounded-lg border border-white/[0.06] bg-[#0b0c10] p-2 text-xs leading-relaxed text-zinc-300">
                        {task.promptText || '暂无提示词摘要，点击右侧检视器可展开完整源码编辑。'}
                      </p>

                      {step5?.stale?.isStale && (
                        <div className="flex items-center gap-1 text-xs text-[#f2d898]">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>上游分镜已更新，待复核</span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Col 4: AI Video Clips */}
            <div ref={setColRef(4)} className="space-y-5">
              <div className="flex items-center justify-between border-b border-emerald-500/30 px-1 pb-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md bg-emerald-500/20 font-mono text-xs font-bold text-emerald-300">
                    04B
                  </span>
                  <span className="text-xs font-semibold text-zinc-100">AI 视频成片</span>
                </div>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-xs text-emerald-300">
                  {videoTasks.filter((t) => Boolean(t.videoUrl)).length}/{videoTasks.length} 已生成
                </span>
              </div>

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
                      className={cn('flow-node space-y-2.5 p-3', nodeStateClass(id))}
                    >
                      <div className="port-in" style={{ background: '#f59e0b' }} />
                      <div className="port-out" style={{ background: '#34d399' }} />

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
                            <Film className="h-6 w-6 text-zinc-500" />
                            <span className="mt-1.5 text-xs text-zinc-400">
                              {hasVideo ? `任务${task.taskNo} 视频已就绪` : '待生成视频成片'}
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
                            v{task.activeVersionNo ?? task.videoVersionCount} · {task.videoVersionCount}版
                          </span>
                        )}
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
                        <span className="truncate font-mono font-medium text-emerald-300">
                          任务{task.taskNo} ← {assignedShots.join('+') || '—'}
                        </span>
                        <span className="shrink-0 text-zinc-400">
                          {hasVideo ? '已出片' : '待生成'}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Col 5: Ledger & Archive */}
            <div ref={setColRef(5)} className="space-y-4">
              <div className="flex items-center justify-between border-b border-teal-500/30 px-1 pb-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md bg-teal-500/20 font-mono text-xs font-bold text-teal-300">
                    05
                  </span>
                  <span className="text-xs font-semibold text-zinc-100">账本回写 &amp; 确权</span>
                </div>
                <span className="rounded bg-teal-500/15 px-1.5 py-0.5 text-xs text-teal-300">
                  闭环归档
                </span>
              </div>

              <div
                ref={setNodeRef(ARCHIVE_NODE_ID)}
                onClick={() => onSelectNode(ARCHIVE_NODE_ID)}
                className={cn('flow-node space-y-3 p-4', nodeStateClass(ARCHIVE_NODE_ID))}
              >
                <div className="port-in" style={{ background: '#34d399' }} />

                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Archive className="h-4 w-4 text-teal-300" />
                  三文件闭环 &amp; 红果确权
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                    <span className="text-zinc-300">Step 6 账本回写</span>
                    <span
                      className={cn(
                        'font-medium',
                        step6?.status === 'completed' ? 'text-[#6EE7B7]' : 'text-[#edd08a]'
                      )}
                    >
                      {step6?.status === 'completed' ? '已回写' : '待确认'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                    <span className="text-zinc-300">Step 7 确权归档</span>
                    <span
                      className={cn(
                        'font-medium',
                        episode.episodeArchiveDone ? 'text-[#6EE7B7]' : 'text-zinc-400'
                      )}
                    >
                      {episode.episodeArchiveDone ? '已归档' : '待归档'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                    <span className="inline-flex items-center gap-1 text-zinc-300">
                      <ShieldCheck className="h-3.5 w-3.5 text-[#34D399]" />
                      确权证物
                    </span>
                    <span className="font-mono text-zinc-200">
                      {episode.projectSharedEvidences.length} 份
                    </span>
                  </div>
                </div>

                {(step6?.status === 'completed' || step7?.status === 'completed') && (
                  <div className="rounded-lg border border-[#34D399]/30 bg-[#34D399]/10 px-2.5 py-2 text-xs text-[#6EE7B7]">
                    {episode.nextEpisodeId ? '下一集已就绪，点击右侧检视器前往' : '可开启下一集生产'}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Floating Bottom Lineage Breadcrumb Bar */}
        <div className="pointer-events-none sticky bottom-4 z-30 mx-4 flex justify-center">
          <div className="pointer-events-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#e2b354]/40 bg-[#11131a]/95 px-4 py-2.5 shadow-2xl shadow-black/70 backdrop-blur-xl">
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
    </div>
  );
};
