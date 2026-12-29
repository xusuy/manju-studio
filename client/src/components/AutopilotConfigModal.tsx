import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Play,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AutopilotCapabilityCheck,
  AutopilotConcurrencyConfig,
  AutopilotMode,
  AutopilotResolutionPolicy,
  AutopilotState,
  EpisodeBrief,
  ProjectDetail,
  SeasonSummary,
} from '@manju/shared';
import { api } from '../api/client';
import { useToast } from './Toast';
import { cn, pad2 } from '../utils/format';

interface AutopilotConfigModalProps {
  open: boolean;
  project: ProjectDetail | null;
  season: SeasonSummary | null;
  capabilities?: AutopilotCapabilityCheck | null;
  onClose: () => void;
  onStarted?: (state: AutopilotState) => void;
}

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

export const AutopilotConfigModal: React.FC<AutopilotConfigModalProps> = ({
  open,
  project,
  season,
  capabilities,
  onClose,
  onStarted,
}) => {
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

  // Determine whether the current season has a known target episode count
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
    if (knownSeasonTarget && latestEpisode.episodeNumber >= knownSeasonTarget) return false;
    return true;
  }, [latestEpisode, knownSeasonTarget]);

  const nextEpisodeNumber = latestEpisode ? latestEpisode.episodeNumber + 1 : 1;

  const [mode, setMode] = useState<AutopilotMode>('single_episode');
  const [startEpisodeId, setStartEpisodeId] = useState<string>('');
  const [targetEpisodeInput, setTargetEpisodeInput] = useState<string>('');
  const [resolutionPolicy, setResolutionPolicy] =
    useState<AutopilotResolutionPolicy>('from_prompt');
  const [maxEpisodeCredits, setMaxEpisodeCredits] = useState<string>('6000');
  const [unlimitedEpisodeCredits, setUnlimitedEpisodeCredits] = useState<boolean>(false);
  const [maxBatchCredits, setMaxBatchCredits] = useState<string>('20000');
  const [unlimitedBatchCredits, setUnlimitedBatchCredits] = useState<boolean>(false);
  const [postEditMode, setPostEditMode] = useState<'full' | 'rough_only'>('full');
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [concurrency, setConcurrency] = useState<AutopilotConcurrencyConfig>(DEFAULT_CONCURRENCY);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [latestCapabilities, setLatestCapabilities] = useState<AutopilotCapabilityCheck | null>(null);

  useEffect(() => {
    if (!open || !season) return;
    // 优先默认选中未完成的剧集；若已有集数全部完成且最新集账本已结，默认选中「自动新建下一集」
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
      setTargetEpisodeInput('');
    }
    setFormError(null);
    setSubmitting(false);
    setLatestCapabilities(null);
  }, [
    open,
    season,
    episodes,
    unfinishedEpisodes,
    canAutoCreateNext,
    nextEpisodeNumber,
    latestEpisode,
    knownSeasonTarget,
  ]);

  // Refresh latest environment capabilities whenever the modal opens
  useEffect(() => {
    if (!open || !project?.projectId) return;
    let cancelled = false;
    void api
      .getAutopilotSnapshot(project.projectId)
      .then((snap) => {
        if (!cancelled) setLatestCapabilities(snap.capabilities);
      })
      .catch(() => {
        // fallback to parent prop capabilities
      });
    return () => {
      cancelled = true;
    };
  }, [open, project?.projectId]);

  const isAutoNextSelected = startEpisodeId === NEXT_EPISODE_VALUE && canAutoCreateNext;
  const selectedStartEp = useMemo(
    () =>
      isAutoNextSelected
        ? null
        : episodes.find((e) => e.episodeId === startEpisodeId) ?? latestEpisode,
    [isAutoNextSelected, episodes, startEpisodeId, latestEpisode]
  );

  if (!open || !project || !season) return null;

  const activeCapabilities = latestCapabilities ?? capabilities;
  const capsReady = activeCapabilities ? activeCapabilities.ready : true;
  const startEpNum = isAutoNextSelected
    ? nextEpisodeNumber
    : selectedStartEp?.episodeNumber ?? 1;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!capsReady) {
      setFormError('当前项目环境未就绪，请先处理上方预检警告后再启动。');
      return;
    }

    if (!isAutoNextSelected && !selectedStartEp) {
      setFormError('当前季暂无可用剧集，请先创建首集。');
      return;
    }

    let parsedTarget: number | undefined;
    if (mode === 'until_episode') {
      const n = Number(targetEpisodeInput.trim());
      if (!Number.isInteger(n) || n < startEpNum) {
        setFormError(`请输入大于或等于起始集（第 ${pad2(startEpNum)} 集）的正整数目标集号。`);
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
        setFormError('单集积分上限需为正数，或勾选“不限”。');
        return;
      }
      epLimit = Math.round(v * 100) / 100;
    }

    let batchLimit: number | null = null;
    if (!unlimitedBatchCredits) {
      const v = Number(maxBatchCredits.trim());
      if (!Number.isFinite(v) || v <= 0) {
        setFormError('整批总积分上限需为正数，或勾选“不限”。');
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
        concurrency,
      });
      pushToast({
        tone: 'success',
        title: '自动流水线已点火启动',
        description:
          mode === 'single_episode'
            ? `${isAutoNextSelected ? '已自动新建并' : '正在'}推进第 ${pad2(startEpNum)} 集到底`
            : `${isAutoNextSelected ? '已自动新建第 ' + pad2(startEpNum) + ' 集，' : ''}正在连续生产第 ${pad2(startEpNum)} 集至第 ${pad2(parsedTarget)} 集`,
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="自动流水线启动配置"
        className="relative max-h-[90vh] w-full max-w-2xl overflow-hidden rounded-2xl border border-[#E2B354]/30 bg-[#0B0C12]/95 shadow-[0_32px_96px_-24px_rgba(0,0,0,0.95)]"
      >
        {/* Top Ambient Scan Hairline */}
        <div className="h-[2px] w-full bg-gradient-to-r from-[#38BDF8] via-[#E2B354] to-[#38BDF8]" />

        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0E1017]/90 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#E2B354]/40 bg-[#E2B354]/15 text-[#F6DFA2]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-display text-lg font-semibold tracking-[0.04em] text-white">
                自动流水线启动配置
              </h2>
              <p className="text-xs text-zinc-400">
                第 {pad2(season.seasonNumber)} 季 · {season.title}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭配置弹窗"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-zinc-300 transition hover:border-white/25 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="max-h-[calc(90vh-140px)] space-y-5 overflow-y-auto px-6 py-5 scrollbar-thin">
          {/* Capabilities Pre-check */}
          {activeCapabilities && (
            <div
              className={cn(
                'rounded-xl border px-4 py-3 text-xs',
                activeCapabilities.ready
                  ? 'border-emerald-400/30 bg-emerald-500/[0.07] text-emerald-200'
                  : 'border-rose-400/45 bg-rose-500/[0.1] text-rose-100'
              )}
            >
              <div className="flex items-center gap-2 font-semibold">
                {activeCapabilities.ready ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>本机环境与执行器预检通过</span>
                  </>
                ) : (
                  <>
                    <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
                    <span>环境预检未通过，暂无法启动自动流水线</span>
                  </>
                )}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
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
                      'rounded-full border px-2 py-0.5',
                      item.ok
                        ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                        : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                    )}
                  >
                    {item.ok ? '✓' : '×'} {item.label}
                  </span>
                ))}
              </div>
              {activeCapabilities.warnings.length > 0 && (
                <ul className="mt-2.5 list-disc space-y-1 pl-4 text-rose-100/90">
                  {activeCapabilities.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Mode Selection */}
          <div>
            <div className="mb-2 text-xs font-semibold tracking-[0.06em] text-zinc-300">
              生产模式
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {[
                {
                  id: 'single_episode' as AutopilotMode,
                  title: '自动推进本集到底',
                  desc: '自动完成节拍、剧本、质检、分镜补图、视频与剪映归档',
                },
                {
                  id: 'until_episode' as AutopilotMode,
                  title: '连续生产至指定集',
                  desc: '当前集账本回写后自动解锁并创建下一集，流水线并发推进',
                },
              ].map((opt) => {
                const active = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMode(opt.id)}
                    className={cn(
                      'rounded-xl border p-3.5 text-left transition',
                      active
                        ? 'border-[#E2B354]/70 bg-[#E2B354]/[0.1] shadow-[0_0_24px_-12px_rgba(226,179,84,0.7)]'
                        : 'border-white/[0.1] bg-[#0E1017]/80 hover:border-white/[0.22]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          'text-sm font-semibold',
                          active ? 'text-[#FFF0C2]' : 'text-zinc-100'
                        )}
                      >
                        {opt.title}
                      </span>
                      <span
                        className={cn(
                          'h-3.5 w-3.5 rounded-full border-2',
                          active
                            ? 'border-[#E2B354] bg-[#E2B354]'
                            : 'border-zinc-500 bg-transparent'
                        )}
                      />
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      {opt.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Episode Range */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                起始剧集
              </label>
              <select
                value={startEpisodeId}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setStartEpisodeId(nextVal);
                  const nextStartNum =
                    nextVal === NEXT_EPISODE_VALUE
                      ? nextEpisodeNumber
                      : episodes.find((ep) => ep.episodeId === nextVal)?.episodeNumber ?? 1;
                  if (mode === 'until_episode') {
                    const curTarget = Number(targetEpisodeInput.trim());
                    if (!Number.isInteger(curTarget) || curTarget < nextStartNum) {
                      setTargetEpisodeInput(
                        knownSeasonTarget
                          ? String(Math.min(knownSeasonTarget, nextStartNum + 2))
                          : String(nextStartNum + 2)
                      );
                    }
                  }
                }}
                className="w-full rounded-xl border border-white/[0.12] bg-[#0E1017] px-3 py-2 text-sm text-zinc-100 outline-none transition focus:border-[#38BDF8]/70"
              >
                {canAutoCreateNext && (
                  <optgroup label="开启新集（推荐）">
                    <option value={NEXT_EPISODE_VALUE}>
                      + 自动新建并启动 第 {pad2(nextEpisodeNumber)} 集（新集）
                    </option>
                  </optgroup>
                )}
                {unfinishedEpisodes.length > 0 && (
                  <optgroup label="待完成剧集">
                    {unfinishedEpisodes.map((ep) => (
                      <option key={ep.episodeId} value={ep.episodeId}>
                        第 {pad2(ep.episodeNumber)} 集 · {ep.title}（待继续）
                      </option>
                    ))}
                  </optgroup>
                )}
                {completedEpisodes.length > 0 && (
                  <optgroup label="已完成剧集（仅复跑/补剪用）">
                    {completedEpisodes.map((ep) => (
                      <option key={ep.episodeId} value={ep.episodeId}>
                        第 {pad2(ep.episodeNumber)} 集 · {ep.title}（已完成）
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              {isAutoNextSelected ? (
                <p className="mt-1.5 text-[11px] text-[#7DD3FC]">
                  启动后将自动继承第 {pad2(latestEpisode?.episodeNumber ?? 1)} 集定稿账本，新建第{' '}
                  {pad2(nextEpisodeNumber)} 集并直接进入流水线生产。
                </p>
              ) : selectedStartEp && isEpisodeFullyDone(selectedStartEp) ? (
                <p className="mt-1.5 text-[11px] text-amber-300/90">
                  该集全流程已完成；若要生产新集，请选择上方「自动新建并启动 第 {pad2(nextEpisodeNumber)} 集」。
                </p>
              ) : null}
            </div>

            {mode === 'until_episode' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  目标结束集号
                </label>
                <input
                  type="number"
                  min={startEpNum}
                  step={1}
                  placeholder={`请输入 ≥ ${startEpNum} 的集号`}
                  value={targetEpisodeInput}
                  onChange={(e) => setTargetEpisodeInput(e.target.value)}
                  className="w-full rounded-xl border border-white/[0.12] bg-[#0E1017] px-3 py-2 font-mono text-sm text-zinc-100 outline-none transition focus:border-[#38BDF8]/70"
                />
                {knownSeasonTarget && knownSeasonTarget >= startEpNum ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setTargetEpisodeInput(
                          String(Math.min(knownSeasonTarget, startEpNum + 2))
                        )
                      }
                      className="rounded-full border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-2.5 py-0.5 text-[11px] text-[#BAE6FD] transition hover:bg-[#38BDF8]/20"
                    >
                      连产 3 集
                    </button>
                    <button
                      type="button"
                      onClick={() => setTargetEpisodeInput(String(knownSeasonTarget))}
                      className="rounded-full border border-[#E2B354]/40 bg-[#E2B354]/10 px-2.5 py-0.5 text-[11px] text-[#F6DFA2] transition hover:bg-[#E2B354]/20"
                    >
                      至本季第 {pad2(knownSeasonTarget)} 集
                    </button>
                  </div>
                ) : (
                  <p className="mt-1.5 text-[11px] text-zinc-400">
                    本季暂未设定总集数，请手动输入正整数目标集号。
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Video Resolution & Post-Edit */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                视频分辨率策略
              </label>
              <select
                value={resolutionPolicy}
                onChange={(e) =>
                  setResolutionPolicy(e.target.value as AutopilotResolutionPolicy)
                }
                className="w-full rounded-xl border border-white/[0.12] bg-[#0E1017] px-3 py-2 text-sm text-zinc-100 outline-none transition focus:border-[#38BDF8]/70"
              >
                <option value="from_prompt">按提示词预设（推荐）</option>
                <option value="720p">统一 720P</option>
                <option value="480p">统一 480P 极速样片</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                剪映草稿模式
              </label>
              <select
                value={postEditMode}
                onChange={(e) =>
                  setPostEditMode(e.target.value as 'full' | 'rough_only')
                }
                className="w-full rounded-xl border border-white/[0.12] bg-[#0E1017] px-3 py-2 text-sm text-zinc-100 outline-none transition focus:border-[#38BDF8]/70"
              >
                <option value="full">完整多轨草稿（推荐）</option>
                <option value="rough_only">仅纯净粗剪主轨</option>
              </select>
            </div>
          </div>

          {/* Credits Safety Valve */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0E1017]/80 p-4">
            <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-[#F6DFA2]">
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>积分安全阀</span>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs text-zinc-300">
                  <span>单集积分上限</span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-400">
                    <input
                      type="checkbox"
                      checked={unlimitedEpisodeCredits}
                      onChange={(e) => setUnlimitedEpisodeCredits(e.target.checked)}
                      className="rounded border-white/20 bg-transparent accent-[#E2B354]"
                    />
                    不限
                  </label>
                </div>
                <input
                  type="number"
                  min={0.01}
                  step="any"
                  disabled={unlimitedEpisodeCredits}
                  value={maxEpisodeCredits}
                  onChange={(e) => setMaxEpisodeCredits(e.target.value)}
                  className="w-full rounded-lg border border-white/[0.12] bg-[#0B0C12] px-3 py-1.5 font-mono text-sm text-zinc-100 outline-none transition focus:border-[#E2B354]/70 disabled:opacity-40"
                />
              </div>
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs text-zinc-300">
                  <span>整批总积分上限</span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-400">
                    <input
                      type="checkbox"
                      checked={unlimitedBatchCredits}
                      onChange={(e) => setUnlimitedBatchCredits(e.target.checked)}
                      className="rounded border-white/20 bg-transparent accent-[#E2B354]"
                    />
                    不限
                  </label>
                </div>
                <input
                  type="number"
                  min={0.01}
                  step="any"
                  disabled={unlimitedBatchCredits}
                  value={maxBatchCredits}
                  onChange={(e) => setMaxBatchCredits(e.target.value)}
                  className="w-full rounded-lg border border-white/[0.12] bg-[#0B0C12] px-3 py-1.5 font-mono text-sm text-zinc-100 outline-none transition focus:border-[#E2B354]/70 disabled:opacity-40"
                />
              </div>
            </div>
          </div>

          {/* Collapsible Concurrency Slots */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0E1017]/60">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-zinc-300 transition hover:text-white"
            >
              <span className="inline-flex items-center gap-2">
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#38BDF8]" />
                本机并发槽位微调（已按 16GB 内存推荐预设）
              </span>
              {showAdvanced ? (
                <ChevronUp className="h-4 w-4 text-zinc-400" />
              ) : (
                <ChevronDown className="h-4 w-4 text-zinc-400" />
              )}
            </button>

            {showAdvanced && (
              <div className="border-t border-white/[0.06] px-4 py-3.5">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  {[
                    { key: 'text' as const, label: '编剧', min: 1, max: 2 },
                    { key: 'image' as const, label: '补图', min: 1, max: 2 },
                    { key: 'video' as const, label: '视频', min: 1, max: 4 },
                    { key: 'postEdit' as const, label: '剪映', min: 1, max: 1 },
                    { key: 'ledger' as const, label: '账本', min: 1, max: 1 },
                  ].map((slot) => (
                    <div
                      key={slot.key}
                      className="rounded-lg border border-white/[0.08] bg-[#0B0C12] px-3 py-2 text-center"
                    >
                      <div className="text-[11px] text-zinc-400">{slot.label}</div>
                      <select
                        value={concurrency[slot.key]}
                        disabled={slot.min === slot.max}
                        onChange={(e) =>
                          setConcurrency((prev) => ({
                            ...prev,
                            [slot.key]: Number(e.target.value),
                          }))
                        }
                        className="mt-1 w-full rounded bg-[#141722] px-1.5 py-1 text-center font-mono text-xs text-zinc-100 outline-none disabled:opacity-60"
                      >
                        {Array.from(
                          { length: slot.max - slot.min + 1 },
                          (_, i) => slot.min + i
                        ).map((val) => (
                          <option key={val} value={val}>
                            {val} 路
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
                <p className="mt-2.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
                  <Cpu className="h-3.5 w-3.5" />
                  <span>剪映预装与账本回写保持全局单路串行，避免覆盖冲突与内存峰值。</span>
                </p>
              </div>
            )}
          </div>

          {formError && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-400/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{formError}</span>
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.08] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-white/[0.15] bg-white/[0.04] px-5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.1]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !capsReady || (!isAutoNextSelected && !selectedStartEp)}
              className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#E2B354] via-[#F2D388] to-[#38BDF8] px-6 py-2 text-xs font-semibold text-[#060608] shadow-[0_10px_28px_-10px_rgba(56,189,248,0.65)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>{submitting ? '正在点火启动…' : '立即启动自动流水线'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
