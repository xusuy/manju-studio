import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  Coins,
  Film,
  Loader2,
  Maximize2,
  Mic,
  Play,
  Scissors,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { EpisodeBrief, EpisodeDetail, MediaAssetItem, SeasonSummary } from '@manju/shared';
import { cn, formatBytes, pad2 } from '../utils/format';
import { formatCredits, getClipVideoCredits, getPickupVideoCredits } from '../utils/credits';

export type ClipCategory = 'final' | 'main' | 'pickup' | 'voice';
type ClipFilter = 'all' | ClipCategory;

export interface ClassifiedClip {
  clip: MediaAssetItem;
  kind: ClipCategory;
  shortLabel: string;
  subLabel: string;
  resolution: string | null;
  creditCost?: number;
  durationSec?: number;
  adopted?: boolean;
  episodeId: string;
  episodeNumber: number;
  episodeKey: string;
  episodeTitle: string;
}

export function extractClipResolution(clip: MediaAssetItem): string | null {
  const rawMetaRes =
    typeof clip.meta?.resolution === 'string' ? clip.meta.resolution : '';
  const match =
    rawMetaRes.match(/(\d{3,4})p/i) ??
    clip.name.match(/(\d{3,4})p/i) ??
    clip.relPath.match(/(\d{3,4})p/i);
  return match ? `${match[1]}P` : null;
}

export function classifyEpisodeClips(detail: EpisodeDetail): ClassifiedClip[] {
  const result: ClassifiedClip[] = [];
  const seen = new Set<string>();

  const buildItem = (clip: MediaAssetItem, kind: ClipCategory, idx: number): ClassifiedClip => {
    const cleanName = clip.name.replace(/\.[^.]+$/, '');
    const resolution = extractClipResolution(clip);

    let shortLabel = cleanName.replace(/_+/g, ' · ');
    let subLabel = cleanName;

    if (kind === 'final') {
      shortLabel = resolution ? `${resolution} 剪映成片` : '1080P 剪映成片';
      subLabel = cleanName.replace(/_+/g, ' · ');
    } else if (kind === 'voice') {
      const voiceMatch = cleanName.match(/(?:音色定音|首次开声定音)[·・_\-\s]+([^\s_./]+)/);
      const taskMatch = cleanName.match(/任务(\d{2})/);
      if (voiceMatch) {
        shortLabel = `定音 · ${voiceMatch[1]}`;
      } else if (taskMatch) {
        shortLabel = `任务${taskMatch[1]} · 音色定音`;
      } else {
        shortLabel = `音色定音 ${pad2(idx + 1)}`;
      }
      subLabel = cleanName.replace(/_+/g, ' · ');
    } else {
      const taskMatch = cleanName.match(/任务(\d{2})/);
      const shotMatch = cleanName.match(/镜\s*\d+(?:\s*[-–—~至]\s*\d+)?/);
      if (taskMatch && shotMatch) {
        shortLabel = `任务${taskMatch[1]} · ${shotMatch[0].replace(/\s+/g, '')}`;
      } else if (taskMatch) {
        shortLabel = `任务${taskMatch[1]}`;
      } else if (shotMatch) {
        shortLabel = shotMatch[0].replace(/\s+/g, '');
      } else {
        shortLabel = `底片 ${pad2(idx + 1)}`;
      }
      const stripped = cleanName
        .replace(/^任务\d{2}[_\-\s]*/, '')
        .replace(/^镜\s*\d+(?:\s*[-–—~至]\s*\d+)?[_\-\s]*/, '')
        .replace(/_+/g, ' · ')
        .trim();
      subLabel = stripped || cleanName.replace(/_+/g, ' · ');
    }

    return {
      clip,
      kind,
      shortLabel,
      subLabel,
      resolution,
      creditCost: kind === 'final' ? undefined : getClipVideoCredits(clip),
      episodeId: detail.episodeId,
      episodeNumber: detail.episodeNumber,
      episodeKey: detail.episodeKey,
      episodeTitle: detail.title,
    };
  };

  // 1. Exported 1080P final film first
  if (detail.postEdit?.finalFilm && !seen.has(detail.postEdit.finalFilm.url)) {
    seen.add(detail.postEdit.finalFilm.url);
    result.push(buildItem(detail.postEdit.finalFilm, 'final', 0));
  }

  // 2. Separate main story clips and 480P dry voice-casting clips (never drop any!)
  const mainClips: MediaAssetItem[] = [];
  const voiceClips: MediaAssetItem[] = [];
  for (const clip of detail.videoClips ?? []) {
    if (seen.has(clip.url)) continue;
    seen.add(clip.url);
    const isVoice =
      /^任务9\d_/.test(clip.name) || /音色定音|首次开声定音/.test(clip.name);
    if (isVoice) {
      voiceClips.push(clip);
    } else {
      mainClips.push(clip);
    }
  }

  mainClips.forEach((clip, idx) => result.push(buildItem(clip, 'main', idx)));

  // 3. Ready pickup shots (局部补镜 -> 01B_补镜覆轨)
  for (const pk of detail.pickups ?? []) {
    if (pk.status !== 'ready' || !pk.videoUrl || seen.has(pk.videoUrl)) continue;
    seen.add(pk.videoUrl);
    const relPath = pk.videoRelPath || pk.pickupId;
    const rawName = relPath.split('/').pop() || `${pk.pickupId}.mp4`;
    const shotsText =
      pk.shotNos && pk.shotNos.length > 0
        ? pk.shotNos.join('+')
        : pk.shotNo || '';
    const rangeText = `${pk.startSec.toFixed(1)}–${pk.endSec.toFixed(1)}s`;
    const shortLabel = shotsText
      ? `补镜 · 任务${pk.taskNo} · ${shotsText}（${rangeText}）`
      : `补镜 · 任务${pk.taskNo}（${rangeText}）`;
    const subLabel = pk.instruction?.trim()
      ? `${pk.adopted ? '已覆轨' : '未采用'} · ${pk.instruction.trim()}`
      : pk.adopted
      ? '已采用覆轨（01B_补镜覆轨）'
      : '候选补镜（未采用）';
    const syntheticClip: MediaAssetItem = {
      id: `pickup:${pk.pickupId}`,
      name: rawName,
      relPath,
      url: pk.videoUrl,
      posterUrl: pk.videoPosterUrl,
      category: 'video_clip',
      size: 0,
      ext: '.mp4',
    };
    result.push({
      clip: syntheticClip,
      kind: 'pickup',
      shortLabel,
      subLabel,
      resolution: pk.resolution ? pk.resolution.toUpperCase() : null,
      creditCost: getPickupVideoCredits(pk),
      durationSec: pk.actualDurationSec ?? pk.durationSec,
      adopted: pk.adopted,
      episodeId: detail.episodeId,
      episodeNumber: detail.episodeNumber,
      episodeKey: detail.episodeKey,
      episodeTitle: detail.title,
    });
  }

  voiceClips.forEach((clip, idx) => result.push(buildItem(clip, 'voice', idx)));

  return result;
}

interface SeasonScreeningDrawerProps {
  open: boolean;
  onClose: () => void;
  projectName: string;
  season: SeasonSummary | null;
  initialEpisodeId?: string | null;
  initialClipUrl?: string | null;
  loadEpisodeDetail: (episodeId: string) => Promise<EpisodeDetail | null>;
  getCachedEpisodeDetail: (episodeId: string) => EpisodeDetail | undefined;
  onSelectForMonitor: (episodeId: string, clipUrl: string) => void;
  onOpenFullscreen: (item: ClassifiedClip) => void;
  onOpenWorkbench: (episodeId: string) => void;
  lightboxOpen: boolean;
  reducedMotion?: boolean;
}

export const SeasonScreeningDrawer: React.FC<SeasonScreeningDrawerProps> = ({
  open,
  onClose,
  projectName,
  season,
  initialEpisodeId,
  initialClipUrl,
  loadEpisodeDetail,
  getCachedEpisodeDetail,
  onSelectForMonitor,
  onOpenFullscreen,
  onOpenWorkbench,
  lightboxOpen,
  reducedMotion,
}) => {
  const [selectedEpId, setSelectedEpId] = useState<string>('');
  const [epDetail, setEpDetail] = useState<EpisodeDetail | null>(null);
  const [epLoading, setEpLoading] = useState(false);
  const [activeUrl, setActiveUrl] = useState<string>('');
  const [clipFilter, setClipFilter] = useState<ClipFilter>('all');
  const [epScope, setEpScope] = useState<'filmed' | 'all'>('filmed');
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement | null>(null);

  const episodes = season?.episodes ?? [];
  const filmedEpisodes = useMemo(
    () => episodes.filter((ep) => ep.hasVideoClip),
    [episodes]
  );
  const seasonTotalCredits = useMemo(
    () =>
      Math.round(
        episodes.reduce((sum, ep) => sum + (ep.totalCredits ?? 0), 0) * 100
      ) / 100,
    [episodes]
  );

  // Initialize selected episode & clip when drawer opens
  useEffect(() => {
    if (!open || !season) return;
    setQuery('');
    setClipFilter('all');

    const filmedCount = season.episodes.filter((e) => e.hasVideoClip).length;
    setEpScope(filmedCount > 0 ? 'filmed' : 'all');

    const fallbackEp =
      (initialEpisodeId && season.episodes.find((e) => e.episodeId === initialEpisodeId)) ||
      season.episodes
        .slice()
        .reverse()
        .find((e) => e.hasVideoClip) ||
      season.episodes[0];

    const targetEpId = fallbackEp?.episodeId ?? '';
    setSelectedEpId(targetEpId);
    setActiveUrl(initialClipUrl ?? '');
  }, [open, season, initialEpisodeId, initialClipUrl]);

  // Load episode detail on-demand whenever selectedEpId changes while open
  useEffect(() => {
    if (!open || !selectedEpId) {
      setEpDetail(null);
      setEpLoading(false);
      return;
    }

    const cached = getCachedEpisodeDetail(selectedEpId);
    if (cached) {
      setEpDetail(cached);
      setEpLoading(false);
      return;
    }

    let cancelled = false;
    setEpLoading(true);
    loadEpisodeDetail(selectedEpId)
      .then((detail) => {
        if (cancelled) return;
        setEpDetail(detail);
      })
      .finally(() => {
        if (!cancelled) setEpLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, selectedEpId, getCachedEpisodeDetail, loadEpisodeDetail]);

  const allEpisodeClips = useMemo(
    () => (epDetail ? classifyEpisodeClips(epDetail) : []),
    [epDetail]
  );

  const counts = useMemo(() => {
    let finalCount = 0;
    let mainCount = 0;
    let pickupCount = 0;
    let voiceCount = 0;
    for (const c of allEpisodeClips) {
      if (c.kind === 'final') finalCount += 1;
      else if (c.kind === 'main') mainCount += 1;
      else if (c.kind === 'pickup') pickupCount += 1;
      else voiceCount += 1;
    }
    return {
      total: allEpisodeClips.length,
      final: finalCount,
      main: mainCount,
      pickup: pickupCount,
      voice: voiceCount,
    };
  }, [allEpisodeClips]);

  // Search filtering: smartly matches both episode index & current episode clips
  const trimmedQuery = query.trim().toLowerCase();

  const scopedEpisodes: EpisodeBrief[] = useMemo(() => {
    const base = epScope === 'filmed' && filmedEpisodes.length > 0 ? filmedEpisodes : episodes;
    if (!trimmedQuery) return base;
    const matched = base.filter((ep) => {
      const hay = `${ep.episodeKey} 第${ep.episodeNumber}集 第${pad2(ep.episodeNumber)}集 e${pad2(ep.episodeNumber)} e${ep.episodeNumber} ${ep.title}`.toLowerCase();
      return hay.includes(trimmedQuery);
    });
    // If query didn't match any episode number/title, keep the rail visible so user can search clip names
    return matched.length > 0 ? matched : base;
  }, [epScope, filmedEpisodes, episodes, trimmedQuery]);

  const visibleClips = useMemo(() => {
    let list =
      clipFilter === 'all'
        ? allEpisodeClips
        : allEpisodeClips.filter((c) => c.kind === clipFilter);

    if (trimmedQuery) {
      const epMetaHay = epDetail
        ? `${epDetail.episodeKey} 第${epDetail.episodeNumber}集 第${pad2(epDetail.episodeNumber)}集 e${pad2(epDetail.episodeNumber)} ${epDetail.title}`.toLowerCase()
        : '';
      const matchedClips = list.filter((item) => {
        const hay = `${item.shortLabel} ${item.subLabel} ${item.clip.name} ${item.resolution ?? ''}`.toLowerCase();
        return hay.includes(trimmedQuery);
      });
      if (matchedClips.length > 0 || !epMetaHay.includes(trimmedQuery)) {
        list = matchedClips;
      }
    }
    return list;
  }, [allEpisodeClips, clipFilter, trimmedQuery, epDetail]);

  const activeClip = useMemo(() => {
    if (visibleClips.length === 0) return null;
    return visibleClips.find((c) => c.clip.url === activeUrl) ?? visibleClips[0];
  }, [visibleClips, activeUrl]);

  const activeIndex = useMemo(() => {
    if (!activeClip) return -1;
    return visibleClips.findIndex((c) => c.clip.url === activeClip.clip.url);
  }, [visibleClips, activeClip]);

  const handleSelectClip = (item: ClassifiedClip) => {
    setActiveUrl(item.clip.url);
    onSelectForMonitor(item.episodeId, item.clip.url);
  };

  const handleStepClip = (delta: -1 | 1) => {
    if (visibleClips.length <= 1 || activeIndex < 0) return;
    const nextIdx = (activeIndex + delta + visibleClips.length) % visibleClips.length;
    const target = visibleClips[nextIdx];
    if (target) handleSelectClip(target);
  };

  // Keyboard shortcuts (Esc to close, Left/Right to step clips)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (lightboxOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleStepClip(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleStepClip(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Lock body scroll while open
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  if (!open || !season) return null;

  const selectedEpBrief =
    episodes.find((e) => e.episodeId === selectedEpId) ?? null;

  return (
    <div
      className="fixed inset-0 z-[90] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`${projectName} 第 ${pad2(season.seasonNumber)} 季全季片库`}
    >
      {/* Dimmed Backdrop */}
      <div
        className="fixed inset-0 bg-[#040508]/75 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* Slide-Over Screening Console */}
      <div
        className={cn(
          'relative z-10 flex h-full w-full max-w-[980px] flex-col border-l border-white/[0.12] bg-[#090A0F]/95 shadow-[-24px_0_80px_rgba(0,0,0,0.85)] backdrop-blur-2xl',
          !reducedMotion && 'cinema-drawer-in'
        )}
      >
        {/* Top Luminous Gold Accent Hairline */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px]"
          style={{
            background:
              'linear-gradient(90deg, rgba(226,179,84,0.08) 0%, rgba(226,179,84,0.72) 45%, rgba(255,242,198,0.85) 60%, rgba(226,179,84,0.12) 100%)',
          }}
        />

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-xs tracking-[0.14em] text-[#E2B354]">
              <Clapperboard className="h-3.5 w-3.5 shrink-0" />
              <span>第 {pad2(season.seasonNumber)} 季 · 全季片库</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-xl font-semibold tracking-[0.04em] text-white">
                全季片库与片段检视
              </h2>
              <span className="rounded-full border border-white/[0.12] bg-white/[0.05] px-2.5 py-0.5 font-mono text-xs tabular-nums text-zinc-300">
                已开拍 {filmedEpisodes.length} / {episodes.length} 集
              </span>
              {seasonTotalCredits > 0 && (
                <span
                  title="本季所有剧集（含历史版本与已出片补镜）的 HappyWan 总消耗积分"
                  className="inline-flex items-center gap-1 rounded-full border border-[#E2B354]/40 bg-[#E2B354]/12 px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-[#F6DFA2]"
                >
                  <Coins className="h-3 w-3 text-[#E2B354]" />
                  本季累计 {formatCredits(seasonTotalCredits)} 积分
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Search Box */}
            <div className="relative w-52 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜集数、标题或片段名…"
                className="w-full rounded-full border border-white/[0.12] bg-white/[0.05] py-1.5 pl-8 pr-8 text-xs text-zinc-100 placeholder:text-zinc-500 transition focus:border-[#E2B354]/60 focus:bg-white/[0.08] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="清空搜索"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭全季片库"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/[0.12] bg-white/[0.05] text-zinc-300 transition hover:border-white/25 hover:bg-white/[0.1] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Main Split Body */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Rail: Episode Directory (handles 60+ episodes smoothly) */}
          <aside className="flex shrink-0 flex-col border-b border-white/[0.08] bg-[#0B0C12]/70 md:w-72 md:border-b-0 md:border-r">
            <div className="flex items-center justify-between gap-1.5 border-b border-white/[0.07] px-3 py-2.5">
              <div className="inline-flex rounded-full border border-white/[0.1] bg-black/40 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setEpScope('filmed')}
                  className={cn(
                    'rounded-full px-2.5 py-1 font-medium transition',
                    epScope === 'filmed'
                      ? 'bg-[#E2B354]/20 text-[#FFF0C2]'
                      : 'text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  有底片 ({filmedEpisodes.length})
                </button>
                <button
                  type="button"
                  onClick={() => setEpScope('all')}
                  className={cn(
                    'rounded-full px-2.5 py-1 font-medium transition',
                    epScope === 'all'
                      ? 'bg-white/[0.12] text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  全部 ({episodes.length})
                </button>
              </div>
              <span className="font-mono text-xs tabular-nums text-zinc-500">
                {scopedEpisodes.length} 集
              </span>
            </div>

            <div className="flex gap-1.5 overflow-x-auto px-2.5 py-2 scrollbar-thin md:flex-1 md:flex-col md:overflow-x-hidden md:overflow-y-auto md:px-2.5 md:py-2.5">
              {scopedEpisodes.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-zinc-400">
                  暂无符合条件的剧集
                </div>
              ) : (
                scopedEpisodes.map((ep) => {
                  const isActive = ep.episodeId === selectedEpId;
                  const isDone = ep.totalSteps > 0 && ep.completedSteps >= ep.totalSteps;
                  return (
                    <button
                      key={ep.episodeId}
                      type="button"
                      onClick={() => {
                        setSelectedEpId(ep.episodeId);
                        setClipFilter('all');
                      }}
                      className={cn(
                        'group relative flex shrink-0 items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition md:w-full',
                        isActive
                          ? 'border-[#E2B354]/45 bg-[#E2B354]/15 text-white shadow-[0_8px_24px_-14px_rgba(226,179,84,0.6)]'
                          : 'border-transparent bg-transparent text-zinc-300 hover:border-white/[0.08] hover:bg-white/[0.05] hover:text-white'
                      )}
                    >
                      {isActive && (
                        <span className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-[#E2B354]" />
                      )}
                      <span
                        className={cn(
                          'shrink-0 rounded-md px-2 py-0.5 font-mono text-xs font-semibold tabular-nums',
                          isActive
                            ? 'bg-[#E2B354]/25 text-[#FFF0C2]'
                            : 'bg-white/[0.06] text-zinc-300 group-hover:bg-white/[0.1]'
                        )}
                      >
                        第{pad2(ep.episodeNumber)}集
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium">
                          {ep.title || `第 ${pad2(ep.episodeNumber)} 集`}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 font-mono text-xs text-zinc-400">
                          <span
                            className={cn(
                              'h-1.5 w-1.5 shrink-0 rounded-full',
                              isDone
                                ? 'bg-[#34D399]'
                                : ep.hasVideoClip
                                ? 'bg-[#E2B354]'
                                : 'bg-zinc-600'
                            )}
                          />
                          <span className="shrink-0">
                            {isDone
                              ? '已归档'
                              : ep.hasVideoClip
                              ? '可检视底片'
                              : `${ep.completedSteps}/${ep.totalSteps} 步`}
                          </span>
                          {typeof ep.totalDurationSec === 'number' && ep.totalDurationSec > 0 && (
                            <span
                              title="本集视频总时长"
                              className="ml-auto inline-flex shrink-0 items-center gap-0.5 tabular-nums text-zinc-300"
                            >
                              <Clock className="h-3 w-3 text-zinc-500" />
                              {ep.totalDurationSec.toFixed(1)}s
                            </span>
                          )}
                        </div>
                        {typeof ep.totalCredits === 'number' && ep.totalCredits > 0 && (
                          <div
                            title="本集总消耗积分（含所有视频版本与已出片补镜）"
                            className="mt-1 inline-flex items-center gap-1 rounded border border-[#E2B354]/30 bg-[#E2B354]/[0.1] px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[#F6DFA2]"
                          >
                            <Coins className="h-3 w-3 shrink-0 text-[#E2B354]" />
                            <span>{formatCredits(ep.totalCredits)} 积分</span>
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Pane: Screening Deck + Full Episode Clip List */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {epLoading ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-zinc-400">
                <Loader2 className="h-6 w-6 animate-spin text-[#E2B354]" />
                <span className="text-sm">正在调取本集全部视频底片…</span>
              </div>
            ) : allEpisodeClips.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.12] bg-white/[0.04] text-[#E2B354]">
                  <Film className="h-6 w-6" />
                </div>
                <h3 className="mt-4 font-display text-lg font-semibold text-white">
                  {selectedEpBrief
                    ? `第 ${pad2(selectedEpBrief.episodeNumber)} 集 · ${selectedEpBrief.title || '待命名'} 尚无视频底片`
                    : '该集尚无视频底片'}
                </h3>
                <p className="mt-1.5 max-w-sm text-sm text-zinc-400">
                  进入该集工作台完成视频生成后，所有主线片段、音色定音与 1080P 成片都会自动汇聚于此随时点播。
                </p>
                {selectedEpBrief && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenWorkbench(selectedEpBrief.episodeId);
                    }}
                    className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#E2B354] to-[#F2D388] px-5 py-2 text-xs font-semibold text-[#060608] transition hover:brightness-110"
                  >
                    前往第 {pad2(selectedEpBrief.episodeNumber)} 集工作台
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Top: Integrated Cinema Screening Deck */}
                <div className="shrink-0 border-b border-white/[0.08] bg-black/50 p-4 sm:p-5">
                  <div className="relative overflow-hidden rounded-2xl border border-white/[0.12] bg-black shadow-[0_20px_50px_rgba(0,0,0,0.8)]">
                    <div className="relative aspect-video max-h-[300px] w-full bg-black">
                      {activeClip ? (
                        <video
                          key={activeClip.clip.url}
                          src={activeClip.clip.url}
                          controls
                          autoPlay={!reducedMotion}
                          playsInline
                          preload="auto"
                          className="h-full w-full object-contain bg-black"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-sm text-zinc-400">
                          当前筛选条件下暂无片段
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Active Clip Metadata & Quick Controls */}
                  {activeClip && (
                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-xs font-medium',
                              activeClip.kind === 'final'
                                ? 'border-[#E2B354]/45 bg-[#E2B354]/15 text-[#FFF0C2]'
                                : activeClip.kind === 'pickup'
                                ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                                : activeClip.kind === 'voice'
                                ? 'border-[#A78BFA]/45 bg-[#A78BFA]/15 text-[#DDD6FE]'
                                : 'border-[#38BDF8]/40 bg-[#38BDF8]/15 text-[#BAE6FD]'
                            )}
                          >
                            {activeClip.kind === 'final' ? (
                              <Sparkles className="h-3 w-3" />
                            ) : activeClip.kind === 'pickup' ? (
                              <Scissors className="h-3 w-3" />
                            ) : activeClip.kind === 'voice' ? (
                              <Mic className="h-3 w-3" />
                            ) : (
                              <Film className="h-3 w-3" />
                            )}
                            {activeClip.kind === 'final'
                              ? '成片'
                              : activeClip.kind === 'pickup'
                              ? activeClip.adopted
                                ? '局部补镜 · 已覆轨'
                                : '局部补镜'
                              : activeClip.kind === 'voice'
                              ? '音色定音'
                              : '主线片段'}
                          </span>
                          <span className="truncate text-sm font-semibold text-white">
                            第 {pad2(activeClip.episodeNumber)} 集 · {activeClip.shortLabel}
                          </span>
                          {activeClip.resolution && (
                            <span className="rounded-full border border-white/[0.12] bg-white/[0.06] px-2 py-0.5 font-mono text-xs text-zinc-200">
                              {activeClip.resolution}
                            </span>
                          )}
                          {activeClip.creditCost !== undefined && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#E2B354]/45 bg-[#E2B354]/15 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-[#F6DFA2]">
                              <Coins className="h-3 w-3 text-[#E2B354]" />
                              消耗 {formatCredits(activeClip.creditCost)} 积分
                            </span>
                          )}
                          {(activeClip.clip.versionCount ?? 0) > 1 && (
                            <span className="rounded-full border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 font-mono text-xs text-zinc-300">
                              共 {activeClip.clip.versionCount} 版
                            </span>
                          )}
                        </div>
                        <div
                          className="mt-1 truncate font-mono text-xs text-zinc-400"
                          title={activeClip.subLabel || activeClip.clip.name}
                        >
                          {activeClip.subLabel}
                          {activeClip.clip.size > 0
                            ? ` · ${formatBytes(activeClip.clip.size)}`
                            : activeClip.durationSec
                            ? ` · ${activeClip.durationSec.toFixed(1)}s`
                            : ''}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleStepClip(-1)}
                          disabled={visibleClips.length <= 1}
                          title="上一条片段 (←)"
                          className="flex h-8 w-8 items-center justify-center rounded-full border border-white/[0.12] bg-white/[0.05] text-zinc-200 transition hover:border-[#E2B354]/55 hover:text-[#F6DFA2] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <ChevronLeft className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStepClip(1)}
                          disabled={visibleClips.length <= 1}
                          title="下一条片段 (→)"
                          className="flex h-8 w-8 items-center justify-center rounded-full border border-white/[0.12] bg-white/[0.05] text-zinc-200 transition hover:border-[#E2B354]/55 hover:text-[#F6DFA2] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenFullscreen(activeClip)}
                          className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-[#E2B354]/55 hover:bg-[#E2B354]/15 hover:text-[#FFF0C2]"
                        >
                          <Maximize2 className="h-3.5 w-3.5" />
                          全屏检视
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenWorkbench(activeClip.episodeId);
                          }}
                          className="inline-flex items-center gap-1 rounded-full border border-[#E2B354]/40 bg-[#E2B354]/15 px-3 py-1.5 text-xs font-medium text-[#F6DFA2] transition hover:border-[#E2B354]/75 hover:bg-[#E2B354]/25"
                        >
                          去工作台
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Middle: Category Filter Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] bg-[#0B0C12]/60 px-4 py-2.5 sm:px-5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'all', label: '全部片段', count: counts.total },
                        ...(counts.final > 0
                          ? [{ id: 'final' as const, label: '1080P 成片', count: counts.final }]
                          : []),
                        { id: 'main', label: '主线片段', count: counts.main },
                        ...(counts.pickup > 0
                          ? [{ id: 'pickup' as const, label: '局部补镜', count: counts.pickup }]
                          : []),
                        ...(counts.voice > 0
                          ? [{ id: 'voice' as const, label: '音色定音', count: counts.voice }]
                          : []),
                      ] as Array<{ id: ClipFilter; label: string; count: number }>
                    ).map((tab) => {
                      const active = clipFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setClipFilter(tab.id)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition',
                            active
                              ? 'border-[#E2B354]/50 bg-[#E2B354]/15 text-[#FFF0C2]'
                              : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/[0.16] hover:text-white'
                          )}
                        >
                          <span>{tab.label}</span>
                          <span
                            className={cn(
                              'font-mono text-xs tabular-nums',
                              active ? 'text-[#E2B354]' : 'text-zinc-500'
                            )}
                          >
                            {tab.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <span className="font-mono text-xs tabular-nums text-zinc-400">
                    {activeIndex >= 0
                      ? `${pad2(activeIndex + 1)} / ${pad2(visibleClips.length)}`
                      : `00 / ${pad2(visibleClips.length)}`}
                  </span>
                </div>

                {/* Bottom: Scrollable Full Clip Slate Grid */}
                <div className="flex-1 overflow-y-auto p-4 scrollbar-thin sm:p-5">
                  {visibleClips.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-white/[0.12] bg-white/[0.02] p-8 text-center text-sm text-zinc-400">
                      未找到匹配的片段，请切换分类或清空搜索词。
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {visibleClips.map((item, idx) => {
                        const isPlaying = activeClip?.clip.url === item.clip.url;
                        return (
                          <button
                            key={item.clip.id || item.clip.url}
                            type="button"
                            onClick={() => handleSelectClip(item)}
                            className={cn(
                              'group relative flex flex-col justify-between rounded-xl border p-3.5 text-left transition duration-200',
                              isPlaying
                                ? 'border-[#E2B354]/60 bg-[#E2B354]/[0.12] shadow-[0_12px_30px_-16px_rgba(226,179,84,0.65)]'
                                : 'border-white/[0.08] bg-white/[0.03] hover:border-white/[0.18] hover:bg-white/[0.06]'
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    'rounded-full px-2 py-0.5 font-mono text-xs font-medium',
                                    item.kind === 'final'
                                      ? 'bg-[#E2B354]/20 text-[#FFF0C2]'
                                      : item.kind === 'pickup'
                                      ? 'bg-emerald-500/20 text-emerald-200'
                                      : item.kind === 'voice'
                                      ? 'bg-[#A78BFA]/20 text-[#DDD6FE]'
                                      : 'bg-[#38BDF8]/15 text-[#BAE6FD]'
                                  )}
                                >
                                  {item.kind === 'final'
                                    ? '成片'
                                    : item.kind === 'pickup'
                                    ? item.adopted
                                      ? '补镜 · 已覆轨'
                                      : '补镜'
                                    : item.kind === 'voice'
                                    ? '定音'
                                    : '主线'}
                                </span>
                                {item.resolution && (
                                  <span className="font-mono text-xs text-zinc-400">
                                    {item.resolution}
                                  </span>
                                )}
                                {item.creditCost !== undefined && (
                                  <span className="inline-flex items-center gap-0.5 font-mono text-xs font-medium tabular-nums text-[#F6DFA2]">
                                    <Coins className="h-3 w-3 text-[#E2B354]" />
                                    {formatCredits(item.creditCost)} 积分
                                  </span>
                                )}
                              </div>

                              {isPlaying ? (
                                <span className="inline-flex items-center gap-1.5 font-mono text-xs text-[#F6DFA2]">
                                  <span className="inline-flex h-3 items-end gap-[2px]">
                                    <span
                                      className="series-eq-bar h-full w-[2px] rounded-full bg-[#E2B354]"
                                      style={{ animationDelay: '0ms' }}
                                    />
                                    <span
                                      className="series-eq-bar h-full w-[2px] rounded-full bg-[#E2B354]"
                                      style={{ animationDelay: '220ms' }}
                                    />
                                    <span
                                      className="series-eq-bar h-full w-[2px] rounded-full bg-[#E2B354]"
                                      style={{ animationDelay: '440ms' }}
                                    />
                                  </span>
                                  放映中
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 font-mono text-xs tabular-nums text-zinc-500 group-hover:text-zinc-300">
                                  <Play className="h-3 w-3 opacity-0 transition group-hover:opacity-100" />
                                  {pad2(idx + 1)}
                                </span>
                              )}
                            </div>

                            <div className="mt-2.5 truncate text-[13px] font-semibold text-zinc-100 group-hover:text-white">
                              {item.shortLabel}
                            </div>

                            <div className="mt-1 flex items-center justify-between gap-2 font-mono text-xs text-zinc-400">
                              <span className="truncate" title={item.subLabel || item.clip.name}>
                                {item.subLabel}
                              </span>
                              <span className="shrink-0 tabular-nums text-zinc-500">
                                {item.clip.size > 0
                                  ? formatBytes(item.clip.size)
                                  : item.durationSec
                                  ? `${item.durationSec.toFixed(1)}s`
                                  : '—'}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
