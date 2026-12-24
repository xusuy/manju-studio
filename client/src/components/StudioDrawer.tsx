import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileCode2,
  History,
  Image as ImageIcon,
  Lock,
  Play,
  RefreshCw,
  Search,
  Square,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AgentProfile,
  AgentRunRecord,
  AgentStreamEvent,
  MediaAssetItem,
  MountPlan,
  ProjectAssetsPayload,
  RhythmMode,
  StepNumber,
} from '@manju/shared';
import { api, subscribeAgentRunStream } from '../api/client';
import { cn, formatBytes, formatDurationMs, formatLedgerValue, formatTimeAgo } from '../utils/format';
import type { LightboxMedia } from './MediaLightbox';
import { MarkdownViewer } from './MarkdownViewer';
import { useToast } from './Toast';

export type DrawerTab = 'mount' | 'assets' | 'agent';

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
  scriptSpec?: 90 | 120;
  onOpenLightbox: (media: LightboxMedia) => void;
  onAgentRunningChange?: (running: boolean) => void;
  onRunFinished?: () => void;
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
  onRunFinished,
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

  // Agent tab state
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [mode, setMode] = useState<'dry-run' | 'cli'>('dry-run');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [instruction, setInstruction] = useState('');
  const [runs, setRuns] = useState<AgentRunRecord[]>([]);
  const [activeRun, setActiveRun] = useState<AgentRunRecord | null>(null);
  const [events, setEvents] = useState<AgentStreamEvent[]>([]);
  const [streaming, setStreaming] = useState(false);
  const unsubRef = useRef<(() => void) | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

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

  const loadAgentMeta = useCallback(async () => {
    try {
      const [pList, rList] = await Promise.all([
        api.listAgentProfiles(),
        api.listAgentRuns({ projectId, episodeKey }),
      ]);
      setProfiles(pList);
      setSelectedProfileId((prev) => prev || pList.find((p) => p.enabled)?.id || pList[0]?.id || '');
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
    setActiveRun(null);
    setStreaming(false);
    setRuns([]);
  }, [projectId, seasonId, episodeId]);

  useEffect(() => {
    if (!open) return;
    if (tab === 'mount') void loadMount();
    if (tab === 'assets') void loadAssetsAndLedger();
    if (tab === 'agent') void loadAgentMeta();
  }, [open, tab, focusedStep, rhythmMode, scriptSpec, loadMount, loadAssetsAndLedger, loadAgentMeta]);

  useEffect(() => {
    onAgentRunningChange?.(streaming);
  }, [streaming, onAgentRunningChange]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [events.length]);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
      unsubRef.current = null;
    };
  }, []);

  const attachStream = useCallback(
    (runId: string) => {
      unsubRef.current?.();
      setStreaming(true);
      setEvents([]);
      unsubRef.current = subscribeAgentRunStream(runId, {
        onEvent: (ev) => {
          setEvents((prev) => [...prev.slice(-1500), ev]);
          if (ev.type === 'done') {
            setStreaming(false);
            setActiveRun((prev) =>
              prev && prev.runId === runId
                ? {
                    ...prev,
                    status: ev.data.status,
                    durationMs: ev.data.durationMs,
                    exitCode: ev.data.exitCode,
                  }
                : prev
            );
            void loadAgentMeta();
            onRunFinished?.();
          }
        },
        onError: () => {
          setStreaming(false);
        },
      });
    },
    [loadAgentMeta, onRunFinished]
  );

  const handleStartRun = async () => {
    try {
      const record = await api.startAgentRun({
        projectId,
        seasonId,
        episodeId,
        step: focusedStep,
        mode,
        profileId: mode === 'cli' ? selectedProfileId || undefined : undefined,
        userInstruction: instruction.trim() || undefined,
      });
      setActiveRun(record);
      setRuns((prev) => [record, ...prev.filter((r) => r.runId !== record.runId)]);
      attachStream(record.runId);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '启动 Agent 失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

  const handleCancelRun = async () => {
    if (!activeRun) return;
    try {
      await api.cancelAgentRun(activeRun.runId);
      pushToast({ tone: 'info', title: '已发送中止指令' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '中止失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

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

  if (!open) return null;

  const renderEventLine = (ev: AgentStreamEvent, idx: number) => {
    switch (ev.type) {
      case 'meta':
        return (
          <div key={idx} className="text-[#38BDF8]">
            [meta] run={ev.data.runId} mode={ev.data.mode} step={ev.data.step} (stage{' '}
            {ev.data.stageCode})
          </div>
        );
      case 'mount':
        return (
          <div key={idx} className="text-[#F3C363]">
            [mount] 已装配 {ev.data.files.length} 个文件 · 约{' '}
            {ev.data.totalEstimatedTokens.toLocaleString()} tokens
          </div>
        );
      case 'prompt':
        return (
          <div key={idx} className="rounded bg-white/[0.03] px-2 py-1 text-zinc-400">
            <span className="text-zinc-500">[prompt]</span>{' '}
            <span className="whitespace-pre-wrap">{ev.data.content.slice(0, 320)}</span>
            {ev.data.truncated && <span className="text-zinc-500"> …（已截断）</span>}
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
            [stderr] {ev.data.chunk}
          </div>
        );
      case 'validation':
        return (
          <div key={idx} className="text-[#4ADE80]">
            [validation] {ev.data.kind} 校验已返回结果
          </div>
        );
      case 'status':
        return (
          <div key={idx} className="text-[#7DD3FC]">
            [status] {ev.data.status}
            {ev.data.message ? ` · ${ev.data.message}` : ''}
          </div>
        );
      case 'error':
        return (
          <div key={idx} className="text-[#FCA5A5]">
            [error] ({ev.data.code}) {ev.data.message}
          </div>
        );
      case 'done':
        return (
          <div
            key={idx}
            className={cn(
              'mt-1 border-t border-white/[0.08] pt-1 font-semibold',
              ev.data.status === 'completed' ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'
            )}
          >
            [done] status={ev.data.status} · 耗时 {formatDurationMs(ev.data.durationMs)}
            {ev.data.exitCode !== undefined ? ` · exit=${ev.data.exitCode}` : ''}
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <>
      <aside className="flex h-full w-full shrink-0 flex-col border-l border-white/[0.07] bg-[#0D0E13] sm:w-[380px] lg:w-[400px]">
        {/* Tabs header */}
        <div className="flex h-[56px] shrink-0 items-center justify-between border-b border-white/[0.07] px-3">
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'mount', label: '最小挂载', Icon: FileCode2 },
                { id: 'assets', label: '资产与账本', Icon: Database },
                { id: 'agent', label: 'Agent 终端', Icon: Terminal },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => onTabChange(id)}
                className={cn(
                  'relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition',
                  tab === id
                    ? 'bg-white/[0.08] text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                )}
              >
                <Icon
                  className={cn(
                    'h-3.5 w-3.5',
                    id === 'agent' && streaming && 'text-[#38BDF8]'
                  )}
                />
                {label}
                {id === 'agent' && streaming && (
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#38BDF8]" />
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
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
                  <div className="text-xs font-semibold text-zinc-100">
                    Step {focusedStep} 最小上下文挂载
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    自动装配必需输入，严控 Token 预算
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void loadMount()}
                  className="rounded-md border border-white/10 bg-white/[0.03] p-1.5 text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100"
                  title="刷新挂载"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', mountLoading && 'animate-spin')} />
                </button>
              </div>

              {mountPlan && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border border-white/[0.08] bg-[#111216] px-3 py-2">
                      <div className="text-[10.5px] text-zinc-500">挂载总量</div>
                      <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                        {formatBytes(mountPlan.totalBytes)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/[0.08] bg-[#111216] px-3 py-2">
                      <div className="text-[10.5px] text-zinc-500">估算 Tokens</div>
                      <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#F3C363]">
                        ~{mountPlan.totalEstimatedTokens.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {mountPlan.requiresIsolatedSession && (
                    <div className="rounded-lg border border-[#38BDF8]/25 bg-[#38BDF8]/[0.06] px-3 py-2 text-[11px] text-[#7DD3FC]">
                      该步骤要求独立全新会话执行（强制编审分离）。
                    </div>
                  )}

                  {mountPlan.extraNotes && mountPlan.extraNotes.length > 0 && (
                    <div className="space-y-1 rounded-lg border border-[#E2B354]/25 bg-[#E2B354]/[0.06] px-3 py-2.5 text-[11px] leading-relaxed text-[#EDD08A]">
                      {mountPlan.extraNotes.map((note, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-[#E2B354]" />
                          <span>{note}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    {mountPlan.files.map((f) => (
                      <button
                        key={f.relPath}
                        type="button"
                        onClick={() => f.exists && void handlePreviewMountFile(f.relPath)}
                        className="w-full rounded-lg border border-white/[0.08] bg-[#111216] p-3 text-left transition hover:border-[#E5A93C]/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-zinc-200">
                            {f.readOnly && <Lock className="h-3 w-3 shrink-0 text-[#EF4444]/80" />}
                            <span className="truncate">{f.label}</span>
                          </span>
                          {f.exists ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 shrink-0 text-[#EF4444]" />
                          )}
                        </div>
                        <div className="mt-1 truncate font-mono text-[10.5px] text-zinc-500">
                          {f.relPath}
                        </div>
                        <div className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-400">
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
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-500" />
                <input
                  type="text"
                  value={assetQuery}
                  onChange={(e) => setAssetQuery(e.target.value)}
                  placeholder="检索角色 / 道具 / UI / 场景…"
                  className="w-full rounded-lg border border-white/10 bg-[#111216] py-2 pl-8 pr-3 text-xs text-zinc-100 outline-none focus:border-[#E5A93C]/50"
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
                    className="group overflow-hidden rounded-lg border border-white/[0.08] bg-[#111216] text-left transition hover:border-[#E5A93C]/50"
                  >
                    <div className="aspect-square bg-black/40">
                      {item.ext.toLowerCase() === '.mp4' ? (
                        <div className="flex h-full items-center justify-center text-zinc-500">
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
                    <div className="truncate px-1.5 py-1 text-[10px] text-zinc-300">
                      {item.name}
                    </div>
                  </button>
                ))}
              </div>

              {/* Structured Ledger Summary */}
              {ledger && (
                <div className="space-y-2 border-t border-white/[0.08] pt-3">
                  <div className="text-xs font-semibold text-zinc-100">实时状态账本摘要</div>
                  <div className="max-h-72 space-y-1.5 overflow-auto rounded-lg border border-white/[0.08] bg-[#111216] p-3 font-mono text-[11px]">
                    {Object.entries(ledger).map(([k, v]) => (
                      <div key={k} className="border-b border-white/[0.05] pb-1.5 last:border-b-0">
                        <div className="text-[10.5px] text-[#E5A93C]">{k}</div>
                        <div className="mt-0.5 break-all text-zinc-300">
                          {formatLedgerValue(v)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Agent Terminal */}
          {tab === 'agent' && (
            <div className="flex h-full flex-col gap-3">
              {/* Mode selector */}
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-white/[0.08] bg-[#111216] p-1">
                <button
                  type="button"
                  onClick={() => setMode('dry-run')}
                  className={cn(
                    'rounded-md py-1.5 text-xs font-medium transition',
                    mode === 'dry-run'
                      ? 'bg-[#22C55E]/20 text-[#4ADE80]'
                      : 'text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  Dry-Run 演练
                </button>
                <button
                  type="button"
                  onClick={() => setMode('cli')}
                  className={cn(
                    'rounded-md py-1.5 text-xs font-medium transition',
                    mode === 'cli'
                      ? 'bg-[#38BDF8]/20 text-[#7DD3FC]'
                      : 'text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  本机 CLI
                </button>
              </div>

              {mode === 'cli' && (
                <>
                  <div className="flex items-start gap-2 rounded-lg border border-[#E5A93C]/35 bg-[#E5A93C]/[0.08] px-3 py-2 text-[11px] leading-relaxed text-[#F5D08A]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      本机 CLI 将作为非沙箱本地进程运行，执行前请确认已配置受信任的 Runner。
                    </span>
                  </div>
                  <select
                    value={selectedProfileId}
                    onChange={(e) => setSelectedProfileId(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-[#111216] px-2.5 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-[#38BDF8]/60"
                  >
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.runnerType}){p.enabled ? '' : ' [已禁用]'}
                      </option>
                    ))}
                  </select>
                </>
              )}

              <textarea
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                rows={2}
                placeholder={`可选：给 Step ${focusedStep} Agent 的附加指令…`}
                className="w-full rounded-lg border border-white/10 bg-[#111216] px-3 py-2 text-xs text-zinc-100 outline-none focus:border-[#38BDF8]/60"
              />

              <div className="flex items-center gap-2">
                {streaming ? (
                  <button
                    type="button"
                    onClick={() => void handleCancelRun()}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#EF4444] px-3 py-2 text-xs font-semibold text-white transition hover:brightness-110"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    中止运行
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleStartRun()}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#38BDF8] px-3 py-2 text-xs font-semibold text-[#09090B] transition hover:brightness-110"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    启动 Step {focusedStep} Agent
                  </button>
                )}
              </div>

              {/* SSE Log Terminal */}
              <div className="min-h-[220px] flex-1 overflow-y-auto rounded-lg border border-white/[0.08] bg-[#09090B] p-3 font-mono text-[11px] leading-relaxed scrollbar-thin">
                {events.length === 0 ? (
                  <div className="text-zinc-600">
                    等待启动 Agent 运行… SSE 实时日志将在此输出。
                  </div>
                ) : (
                  <>
                    {events.map((ev, i) => renderEventLine(ev, i))}
                    <div ref={logEndRef} />
                  </>
                )}
              </div>

              {/* Run History */}
              {runs.length > 0 && (
                <div className="space-y-1.5 border-t border-white/[0.08] pt-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                    <History className="h-3.5 w-3.5" />
                    历史运行记录
                  </div>
                  <div className="max-h-32 space-y-1 overflow-y-auto">
                    {runs.slice(0, 8).map((r) => (
                      <button
                        key={r.runId}
                        type="button"
                        onClick={() => {
                          setActiveRun(r);
                          attachStream(r.runId);
                        }}
                        className={cn(
                          'flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left font-mono text-[10.5px] transition',
                          activeRun?.runId === r.runId
                            ? 'border-[#38BDF8]/40 bg-[#38BDF8]/10 text-[#7DD3FC]'
                            : 'border-white/[0.06] bg-[#111216] text-zinc-400 hover:bg-white/[0.04]'
                        )}
                      >
                        <span className="truncate">
                          Step {r.step} · {r.mode}
                        </span>
                        <span className="ml-2 shrink-0">
                          {r.status} · {formatTimeAgo(r.startedAt)}
                        </span>
                      </button>
                    ))}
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
                className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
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
