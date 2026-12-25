import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Film,
  Image as ImageIcon,
  Layers,
  Lock,
  Mic,
  Music,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  User,
  Volume2,
} from 'lucide-react';
import { RHYTHM_MODE_CONFIG } from '@manju/shared';
import type {
  MediaAssetItem,
  ProjectAssetsPayload,
  ProjectDetail,
  ProjectSummary,
} from '@manju/shared';
import { ApiError, api } from '../api/client';
import { AgentConfigModal } from '../components/AgentConfigModal';
import { CinematicBackdrop } from '../components/CinematicBackdrop';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { CreateSeasonModal } from '../components/CreateSeasonModal';
import { ForceEpisodeModal } from '../components/ForceEpisodeModal';
import { MediaLightbox, type LightboxMedia } from '../components/MediaLightbox';
import { TactileCard } from '../components/TactileCard';
import { useToast } from '../components/Toast';
import { cn, formatBytes, getStepStatusMeta, pad2 } from '../utils/format';
import { usePrefersReducedMotion } from '../utils/motion';
import {
  episodeRoute,
  getRememberedSeasonId,
  platformRoute,
  projectRoute,
  setRememberedSeasonId,
} from '../utils/routes';

type AssetTab = 'season' | 'scenes' | 'propsAndUi' | 'voices' | 'sfx' | 'evidences';

function formatSeasonTitleDisplay(raw: string): string {
  return raw.replace(/_+/g, ' · ');
}

function compactStyleLabel(raw?: string): string {
  if (!raw) return '3D 漫剧';
  const base = raw.split(/[（(]/)[0]?.trim();
  return base || raw;
}

function formatAssetDisplayName(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/_+/g, ' · ');
}

function isImageAsset(item: MediaAssetItem): boolean {
  const ext = item.ext.toLowerCase();
  return ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp';
}

function isSeasonSceneAsset(item: MediaAssetItem): boolean {
  if (item.category === 'scene_season' || item.category === 'scene_shared') return true;
  if (!isImageAsset(item)) return false;
  const hay = `${item.name} ${item.relPath}`;
  return /场景|母图|scene/i.test(hay);
}

export const SeriesHomePage: React.FC = () => {
  const { projectId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const reducedMotion = usePrefersReducedMotion();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [assets, setAssets] = useState<ProjectAssetsPayload | null>(null);
  const [heroClips, setHeroClips] = useState<MediaAssetItem[]>([]);
  const [clipsLoading, setClipsLoading] = useState(false);
  const [activeClipIdx, setActiveClipIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [notFoundError, setNotFoundError] = useState<string | null>(null);
  const [assetTab, setAssetTab] = useState<AssetTab>('scenes');
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const autoTabSeasonRef = useRef<string>('');

  const [createOpen, setCreateOpen] = useState(false);
  const [createSeasonOpen, setCreateSeasonOpen] = useState(false);
  const [createSeasonInitialBp, setCreateSeasonInitialBp] = useState<number | null | undefined>(
    undefined
  );
  const [selectedSeasonId, setSelectedSeasonId] = useState<string>('');
  const [agentConfigOpen, setAgentConfigOpen] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxMedia | null>(null);
  const [forceBlock, setForceBlock] = useState<{
    seasonId: string;
    reason: string;
  } | null>(null);

  // Interactive ambient backdrop hover state (350ms leave restore delay)
  const [hoveredBackdropUrl, setHoveredBackdropUrl] = useState<string | null>(null);
  const restoreTimerRef = useRef<number | null>(null);

  const clearRestoreTimer = () => {
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
  };

  const handleBackdropEnter = useCallback((url?: string | null) => {
    if (!url) return;
    clearRestoreTimer();
    setHoveredBackdropUrl(url);
  }, []);

  const handleBackdropLeave = useCallback(() => {
    clearRestoreTimer();
    restoreTimerRef.current = window.setTimeout(() => {
      setHoveredBackdropUrl(null);
      restoreTimerRef.current = null;
    }, 350);
  }, []);

  useEffect(() => {
    return () => clearRestoreTimer();
  }, []);

  const selectSeason = useCallback(
    (nextSeasonId: string) => {
      if (!nextSeasonId) return;
      setSelectedSeasonId(nextSeasonId);
      setActiveClipIdx(0);
      setHoveredBackdropUrl(null);
      clearRestoreTimer();
      setSearchParams({ season: nextSeasonId }, { replace: true });
      setRememberedSeasonId(projectId, nextSeasonId);
    },
    [projectId, setSearchParams]
  );

  const openCreateSeasonModal = useCallback(
    (initialBp: number | null | undefined) => {
      if (project && !project.canCreateNextSeason) {
        pushToast({
          tone: 'warn',
          title: '上一季尚未完结',
          description: project.nextSeasonBlockReason,
        });
        return;
      }
      setCreateSeasonInitialBp(initialBp);
      setCreateSeasonOpen(true);
    },
    [project, pushToast]
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFoundError(null);
    setHoveredBackdropUrl(null);
    setHeroClips([]);
    setActiveClipIdx(0);
    autoTabSeasonRef.current = '';
    clearRestoreTimer();

    Promise.all([
      api.listProjects().catch(() => [] as ProjectSummary[]),
      api.getProject(projectId),
    ])
      .then(([list, detail]) => {
        if (cancelled) return;
        setProjects(list);
        setProject(detail);

        // 4-level deterministic default season resolution:
        // 1. URL ?season= param -> 2. localStorage remembered -> 3. ledger currentSeason -> 4. last season
        const urlSeasonParam = searchParamsRef.current.get('season');
        const rememberedSeasonId = getRememberedSeasonId(projectId);
        const defaultSeason =
          (urlSeasonParam && detail.seasons.find((s) => s.seasonId === urlSeasonParam)) ||
          (rememberedSeasonId &&
            detail.seasons.find((s) => s.seasonId === rememberedSeasonId)) ||
          detail.seasons.find((s) => s.seasonNumber === detail.currentSeason) ||
          detail.seasons[detail.seasons.length - 1];
        const resolvedId = defaultSeason?.seasonId ?? '';
        setSelectedSeasonId(resolvedId);
        if (resolvedId) {
          setRememberedSeasonId(projectId, resolvedId);
          if (urlSeasonParam !== resolvedId) {
            setSearchParams({ season: resolvedId }, { replace: true });
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setProject(null);
        setAssets(null);
        setNotFoundError(err instanceof Error ? err.message : '未找到该剧目或加载失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [projectId, setSearchParams]);

  // Keep selectedSeasonId in sync on browser back/forward ?season= change
  useEffect(() => {
    if (!project) return;
    const urlSeasonParam = searchParams.get('season');
    if (
      urlSeasonParam &&
      urlSeasonParam !== selectedSeasonId &&
      project.seasons.some((s) => s.seasonId === urlSeasonParam)
    ) {
      setSelectedSeasonId(urlSeasonParam);
      setActiveClipIdx(0);
      setRememberedSeasonId(projectId, urlSeasonParam);
    }
  }, [searchParams, project, projectId, selectedSeasonId]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    api
      .getProjectAssets(projectId, selectedSeasonId || undefined)
      .then((assetPayload) => {
        if (cancelled) return;
        setAssets(assetPayload);
        const tabKey = `${projectId}:${selectedSeasonId}`;
        if (autoTabSeasonRef.current !== tabKey) {
          autoTabSeasonRef.current = tabKey;
          setAssetTab(assetPayload.seasonAssets.length > 0 ? 'season' : 'scenes');
        }
      })
      .catch(() => {
        if (!cancelled) setAssets(null);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, selectedSeasonId]);

  const currentSeason = useMemo(() => {
    if (!project || project.seasons.length === 0) return null;
    return (
      project.seasons.find((s) => s.seasonNumber === project.currentSeason) ??
      project.seasons[project.seasons.length - 1]
    );
  }, [project]);

  const selectedSeason = useMemo(() => {
    if (!project || project.seasons.length === 0) return null;
    return (
      project.seasons.find((s) => s.seasonId === selectedSeasonId) ??
      currentSeason
    );
  }, [project, selectedSeasonId, currentSeason]);

  const currentEpisode = useMemo(() => {
    if (!selectedSeason || selectedSeason.episodes.length === 0) return null;
    return selectedSeason.episodes[selectedSeason.episodes.length - 1];
  }, [selectedSeason]);

  const selectedSeasonEpisodes = useMemo(() => {
    if (!selectedSeason) return [];
    return selectedSeason.episodes.map((ep) => ({
      seasonId: selectedSeason.seasonId,
      seasonNumber: selectedSeason.seasonNumber,
      seasonTitle: selectedSeason.title,
      ...ep,
    }));
  }, [selectedSeason]);

  // Fetch generated video clips strictly for the currently selected season
  useEffect(() => {
    if (!project || !selectedSeason) {
      setHeroClips([]);
      setActiveClipIdx(0);
      setClipsLoading(false);
      return;
    }

    let cancelled = false;
    setHeroClips([]);
    setActiveClipIdx(0);

    const clipEps = selectedSeason.episodes.filter((e) => e.hasVideoClip);
    if (clipEps.length === 0) {
      setClipsLoading(false);
      return;
    }

    setClipsLoading(true);
    Promise.all(
      clipEps.slice(-3).map((e) =>
        api
          .getEpisode(project.projectId, selectedSeason.seasonId, e.episodeId)
          .catch(() => null)
      )
    )
      .then((epDetails) => {
        if (cancelled) return;
        const collected: MediaAssetItem[] = [];
        const seen = new Set<string>();
        for (const ed of epDetails) {
          for (const clip of ed?.videoClips ?? []) {
            if (seen.has(clip.url)) continue;
            seen.add(clip.url);
            collected.push(clip);
          }
        }
        setHeroClips(collected);
      })
      .finally(() => {
        if (!cancelled) setClipsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [project, selectedSeason]);

  const uncreatedBlueprints = useMemo(
    () => project?.seasonBlueprints?.filter((bp) => !bp.alreadyCreated) ?? [],
    [project]
  );

  const selectedSeasonBlueprint = useMemo(() => {
    if (!project || !selectedSeason) return null;
    return (
      project.seasonBlueprints?.find(
        (bp) => bp.seasonNumber === selectedSeason.seasonNumber
      ) ?? null
    );
  }, [project, selectedSeason]);

  const isSelectedLedgerSeason = Boolean(
    project && selectedSeason && selectedSeason.seasonNumber === project.currentSeason
  );

  const selectedSeasonCompletedCount = useMemo(() => {
    if (!selectedSeason) return 0;
    return selectedSeason.episodes.filter(
      (ep) => ep.totalSteps > 0 && ep.completedSteps >= ep.totalSteps
    ).length;
  }, [selectedSeason]);

  const progressPct = useMemo(() => {
    if (!project || !selectedSeason) return 0;
    if (isSelectedLedgerSeason) {
      if (project.targetEpisodes <= 0) return 0;
      return Math.min(
        100,
        Math.round((project.completedEpisodes / project.targetEpisodes) * 100)
      );
    }
    const total = selectedSeason.episodes.length;
    if (total <= 0) return 0;
    return Math.min(100, Math.round((selectedSeasonCompletedCount / total) * 100));
  }, [project, selectedSeason, isSelectedLedgerSeason, selectedSeasonCompletedCount]);

  const seasonFirstSceneUrl = useMemo(() => {
    if (!assets) return null;
    const hit = assets.seasonAssets.find(
      (item) => isSeasonSceneAsset(item) && isImageAsset(item)
    );
    return hit?.url ?? null;
  }, [assets]);

  const defaultHeroUrl =
    seasonFirstSceneUrl ?? project?.heroSceneUrl ?? project?.coverGallery?.[0] ?? null;
  const activeBackdropUrl = hoveredBackdropUrl ?? defaultHeroUrl;

  const currentTabItems: MediaAssetItem[] = useMemo(() => {
    if (!assets) return [];
    switch (assetTab) {
      case 'season':
        return assets.seasonAssets;
      case 'scenes':
        return assets.scenes;
      case 'propsAndUi':
        return assets.propsAndUi;
      case 'voices':
        return assets.voices;
      case 'sfx':
        return assets.sfx ?? [];
      case 'evidences':
        return assets.evidences;
      default:
        return [];
    }
  }, [assets, assetTab]);

  const handleEnterStudio = () => {
    if (!project || !selectedSeason || !currentEpisode) {
      pushToast({ tone: 'warn', title: '当前季暂无可打开的剧集' });
      return;
    }
    navigate(episodeRoute(project.projectId, selectedSeason.seasonId, currentEpisode.episodeId));
  };

  const handleCreateNextEpisode = async (force?: boolean, reason?: string) => {
    const targetSeason = selectedSeason ?? currentSeason;
    if (!project || !targetSeason) return;
    try {
      const ep = await api.createNextEpisode(
        project.projectId,
        targetSeason.seasonId,
        force ? { force: true, reason } : undefined
      );
      pushToast({
        tone: 'success',
        title: `已开启新剧集 ${ep.episodeKey}`,
        description: ep.title,
      });
      navigate(episodeRoute(project.projectId, ep.seasonId, ep.episodeId));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STEP_GATE_BLOCKED') {
        setForceBlock({
          seasonId: targetSeason.seasonId,
          reason: err.message,
        });
        return;
      }
      pushToast({
        tone: 'error',
        title: '开启下一集失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

  const openMediaItem = (item: MediaAssetItem) => {
    const ext = item.ext.toLowerCase();
    const kind: LightboxMedia['kind'] =
      ext === '.mp4'
        ? 'video'
        : ext === '.wav' || ext === '.mp3'
        ? 'audio'
        : ext === '.pdf'
        ? 'pdf'
        : 'image';
    setLightbox({
      kind,
      url: item.url,
      title: item.name,
      relPath: item.relPath,
    });
  };

  const hookSentence = useMemo(() => {
    const hook = project?.nextEpisodeHook;
    if (!hook) return '';
    const parts = [hook.location, hook.time, hook.situation].filter(Boolean);
    return parts.join(' · ');
  }, [project]);

  const heroSubtitleText = useMemo(() => {
    if (isSelectedLedgerSeason && hookSentence) {
      return hookSentence;
    }
    if (selectedSeasonBlueprint) {
      const parts = [
        selectedSeasonBlueprint.positioning,
        selectedSeasonBlueprint.coreConflict,
      ].filter(Boolean);
      if (parts.length > 0) return parts.join(' · ');
    }
    return hookSentence;
  }, [isSelectedLedgerSeason, hookSentence, selectedSeasonBlueprint]);

  const activeHeroClip = heroClips[activeClipIdx] ?? heroClips[0] ?? null;
  const heroVideoUrl = activeHeroClip?.url ?? null;
  const heroVideoName = activeHeroClip?.name ?? '片场底片预览';

  const getClipShortLabel = (clip: MediaAssetItem, idx: number): string => {
    const epMatch = clip.relPath?.match(/第(\d+)集/);
    const epTag = epMatch ? `E${epMatch[1].padStart(2, '0')} ` : '';
    const voiceMatch = clip.name.match(/(?:音色定音|首次开声定音)[·・_\-\s]+([^\s_./]+)/);
    if (voiceMatch) return `${epTag}定音·${voiceMatch[1]}`;
    const taskMatch = clip.name.match(/任务(\d{2})/);
    const shotMatch = clip.name.match(/镜\s*\d+/);
    if (taskMatch && shotMatch) return `${epTag}任务${taskMatch[1]}·${shotMatch[0]}`;
    if (taskMatch) return `${epTag}任务${taskMatch[1]}`;
    if (shotMatch) return `${epTag}${shotMatch[0]}`;
    return `${epTag}底片 ${pad2(idx + 1)}`;
  };

  const heroVideoResolution = useMemo(() => {
    const rawMetaRes =
      typeof activeHeroClip?.meta?.resolution === 'string'
        ? activeHeroClip.meta.resolution
        : '';
    const resMatch =
      rawMetaRes.match(/(\d{3,4})p/i) ?? heroVideoName.match(/(\d{3,4})p/i);
    return resMatch ? `${resMatch[1]}P` : null;
  }, [activeHeroClip, heroVideoName]);

  const videoClipLabel = useMemo(() => {
    const shotMatch = heroVideoName.match(/镜\s*\d+|shot\s*\d+/i);
    if (heroVideoResolution) {
      return shotMatch
        ? `${shotMatch[0]} · ${heroVideoResolution}`
        : `底片预览 · ${heroVideoResolution}`;
    }
    return shotMatch ? `${shotMatch[0]} · 底片` : '底片预览';
  }, [heroVideoName, heroVideoResolution]);

  return (
    <div className="relative min-h-screen bg-[#060608] text-zinc-100">
      <div className="film-grain" />

      {/* Full-screen double-buffered ambient backdrop */}
      <div className="fixed inset-0 z-0">
        <CinematicBackdrop
          src={activeBackdropUrl}
          opacity={hoveredBackdropUrl ? 0.34 : 0.3}
          transitionMs={500}
          scaleClass="scale-[1.03]"
          vignette="hero"
        />
      </div>

      {/* Minimal 56px Transparent Floating Top Bar */}
      <header className="fixed inset-x-0 top-0 z-40 h-14 bg-gradient-to-b from-[#060608]/90 to-transparent backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between gap-4 px-5 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to={platformRoute()}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.04] px-3.5 py-1.5 text-[13px] font-medium text-zinc-200 backdrop-blur-md transition hover:border-white/[0.22] hover:bg-white/[0.09] hover:text-white"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">平台星环</span>
            </Link>

            <div className="h-4 w-px bg-white/[0.12]" />

            {/* Project Switcher */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setProjectMenuOpen((v) => !v)}
                className="flex max-w-[240px] items-center gap-2 rounded-full border border-white/[0.12] bg-white/[0.04] px-3.5 py-1.5 text-[13px] font-medium text-zinc-100 backdrop-blur-md transition hover:bg-white/[0.09]"
              >
                <span className="truncate font-display tracking-[0.04em]">
                  {project?.name ?? projectId}
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-zinc-300" />
              </button>
              {projectMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setProjectMenuOpen(false)}
                  />
                  <div className="animate-cinema-in absolute left-0 z-50 mt-2 w-72 rounded-xl border border-white/15 bg-[#13151C] p-1.5 shadow-2xl shadow-black/80">
                    {projects.map((p) => (
                      <button
                        key={p.projectId}
                        type="button"
                        onClick={() => {
                          setProjectMenuOpen(false);
                          navigate(projectRoute(p.projectId));
                        }}
                        className={cn(
                          'flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm transition',
                          p.projectId === projectId
                            ? 'bg-[#E2B354]/15 text-[#EDD08A]'
                            : 'text-zinc-200 hover:bg-white/[0.06]'
                        )}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{p.name}</div>
                          <div className="mt-0.5 font-mono text-xs tabular-nums text-zinc-400">
                            S{pad2(p.currentSeason)} · {p.completedEpisodes}/{p.targetEpisodes} 集
                          </div>
                        </div>
                        {p.projectId === projectId && (
                          <span className="h-2 w-2 rounded-full bg-[#E2B354]" />
                        )}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setAgentConfigOpen(true)}
              className="inline-flex items-center gap-2 rounded-full border border-white/[0.14] bg-white/[0.05] px-3.5 py-1.5 text-[13px] font-medium text-zinc-100 backdrop-blur-md transition hover:border-[#E2B354]/45 hover:bg-white/[0.09] hover:text-white"
            >
              <Sparkles className="h-4 w-4 text-[#EDD08A]" />
              <span className="hidden sm:inline">AI</span>
              <span className="h-1.5 w-1.5 rounded-full bg-[#34D399] shadow-[0_0_8px_rgba(52,211,153,0.75)]" />
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#E2B354] px-4 py-1.5 text-[13px] font-semibold text-[#060608] transition hover:brightness-110"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">新建剧目</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div className="relative z-10">
        {loading ? (
          <div className="flex min-h-screen items-center justify-center">
            <div className="flex flex-col items-center gap-3 text-sm tracking-[0.12em] text-zinc-300">
              <div className="h-6 w-6 animate-spin rounded-full border border-white/15 border-t-[#E2B354]" />
              正在点亮剧目主殿…
            </div>
          </div>
        ) : notFoundError || !project ? (
          <div className="flex min-h-screen flex-col items-center justify-center px-6 text-center">
            <div className="max-w-md rounded-2xl border border-white/[0.1] bg-[#0D0E13]/90 p-8 backdrop-blur-xl">
              <AlertTriangle className="mx-auto h-8 w-8 text-[#E2B354]" />
              <h1 className="mt-4 font-display text-xl font-semibold text-white">
                未找到该剧目
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-zinc-300">
                {notFoundError ?? `剧目标识 "${projectId}" 不存在或已被移除。`}
              </p>
              <Link
                to={platformRoute()}
                className="mt-6 inline-flex items-center gap-1.5 rounded-full bg-[#E2B354] px-5 py-2.5 text-sm font-semibold text-[#060608] transition hover:brightness-110"
              >
                <ArrowLeft className="h-4 w-4" />
                返回平台星环
              </Link>
            </div>
          </div>
        ) : (
          <main className="pb-24">
            {/* Cinematic Poster Hero: natural fluid height with safe top clearance below fixed h-14 header */}
            <section className="mx-auto flex min-h-[460px] w-full max-w-[1440px] flex-col justify-between gap-8 px-5 pb-10 pt-24 sm:px-8">
              {/* Top Row: Season Switcher Bar */}
              <div
                aria-label="分季导航条"
                className="flex w-full flex-wrap items-center gap-2"
              >
                {project.seasons.map((season) => {
                  const active = season.seasonId === selectedSeason?.seasonId;
                  return (
                    <button
                      key={season.seasonId}
                      type="button"
                      onClick={() => selectSeason(season.seasonId)}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-2 rounded-full border px-3.5 py-1.5 text-[13px] font-medium backdrop-blur-md transition duration-200',
                        active
                          ? 'border-[#E2B354]/75 bg-[#E2B354]/20 text-[#F6DFA2] shadow-[0_0_20px_-6px_rgba(226,179,84,0.45)]'
                          : 'border-white/[0.16] bg-[#0D0E13]/80 text-zinc-200 hover:border-white/[0.32] hover:bg-white/[0.1] hover:text-white'
                      )}
                    >
                      <span>
                        第 {pad2(season.seasonNumber)} 季 · {season.title}
                      </span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 font-mono text-xs tabular-nums',
                          active
                            ? 'bg-[#E2B354]/25 text-[#FFF0C2]'
                            : 'bg-white/[0.1] text-zinc-300'
                        )}
                      >
                        {season.episodes.length} 集
                      </span>
                    </button>
                  );
                })}

                {uncreatedBlueprints.map((bp) => {
                  const locked = !project.canCreateNextSeason;
                  return (
                    <button
                      key={`bp-${bp.seasonNumber}`}
                      type="button"
                      aria-disabled={locked || undefined}
                      onClick={() => openCreateSeasonModal(bp.seasonNumber)}
                      title={
                        locked
                          ? project.nextSeasonBlockReason
                          : `点击一键开启第 ${pad2(bp.seasonNumber)} 季：${bp.positioning || bp.suggestedTitle}`
                      }
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5 rounded-full border border-dashed px-3.5 py-1.5 text-[13px] font-medium backdrop-blur-md transition duration-200',
                        locked
                          ? 'cursor-not-allowed border-white/[0.16] bg-[#0D0E13]/40 text-zinc-400 opacity-70 hover:border-white/[0.22] hover:bg-white/[0.04]'
                          : 'border-white/[0.28] bg-[#0D0E13]/55 text-zinc-200 hover:border-[#E2B354]/65 hover:bg-[#E2B354]/15 hover:text-[#F6DFA2]'
                      )}
                    >
                      {locked && <Lock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />}
                      <span>
                        第 {pad2(bp.seasonNumber)} 季 · {formatSeasonTitleDisplay(bp.suggestedTitle)} · 待开启
                      </span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  aria-disabled={!project.canCreateNextSeason || undefined}
                  onClick={() => openCreateSeasonModal(null)}
                  title={!project.canCreateNextSeason ? project.nextSeasonBlockReason : undefined}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] backdrop-blur-md transition duration-200',
                    !project.canCreateNextSeason
                      ? 'cursor-not-allowed border border-dashed border-white/[0.16] bg-[#0D0E13]/40 font-medium text-zinc-400 opacity-70 hover:border-white/[0.22] hover:bg-white/[0.04]'
                      : 'border border-[#E2B354]/45 bg-[#E2B354]/10 font-semibold text-[#F2D898] hover:border-[#E2B354]/75 hover:bg-[#E2B354]/20'
                  )}
                >
                  {!project.canCreateNextSeason ? (
                    <Lock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  ) : (
                    <Plus className="h-3.5 w-3.5 text-[#E2B354]" />
                  )}
                  <span>自定义新季</span>
                </button>
              </div>

              {/* Bottom Row: Editorial Typography & CTAs + Video Monitor / Standby Card */}
              <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between lg:gap-10">
                {/* Bottom-left Pure Editorial Typography */}
                <div className="max-w-2xl animate-cinema-in rounded-2xl bg-gradient-to-t from-[#060608]/55 via-[#060608]/25 to-transparent p-1 sm:bg-none">
                  <div
                    className="font-mono text-[13px] uppercase tracking-[0.16em] text-[#E2B354]"
                    title={project.visualStyle}
                  >
                    第 {pad2(selectedSeason?.seasonNumber ?? project.currentSeason)} 季
                    {selectedSeason ? ` · ${formatSeasonTitleDisplay(selectedSeason.title)}` : ''}
                    {' · '}
                    <span className="text-zinc-200">{compactStyleLabel(project.visualStyle)}</span>
                  </div>

                  <h1 className="mt-3 font-display text-4xl font-semibold leading-[1.1] tracking-[0.04em] text-white sm:text-5xl xl:text-6xl">
                    {project.name}
                  </h1>

                  {heroSubtitleText && (
                    <p className="mt-3.5 max-w-xl text-[15px] leading-7 text-zinc-200 drop-shadow-[0_2px_8px_rgba(0,0,0,0.85)]">
                      {heroSubtitleText}
                    </p>
                  )}

                  {/* Progress line + stats */}
                  <div className="mt-5 max-w-md">
                    <div className="flex items-center justify-between font-mono text-[13px] tabular-nums text-zinc-200">
                      <span>
                        {isSelectedLedgerSeason
                          ? `账本已结 ${project.completedEpisodes} / ${project.targetEpisodes} 集`
                          : `本季已建 ${selectedSeason?.episodes.length ?? 0} 集 · 已归档 ${selectedSeasonCompletedCount} 集`}
                      </span>
                      <span className="text-[#E2B354]">{progressPct}%</span>
                    </div>
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.14]">
                      <div
                        className="h-full rounded-full bg-[#E2B354] transition-all duration-500"
                        style={{
                          width: `${Math.max(
                            progressPct,
                            isSelectedLedgerSeason
                              ? project.completedEpisodes > 0
                                ? 3
                                : 0
                              : selectedSeasonCompletedCount > 0
                              ? 3
                              : 0
                          )}%`,
                        }}
                      />
                    </div>
                  </div>

                  {/* Dual CTAs */}
                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={handleEnterStudio}
                      disabled={!selectedSeason || !currentEpisode}
                      className="inline-flex items-center gap-2 rounded-full bg-[#E2B354] px-6 py-3 text-sm font-semibold text-[#060608] shadow-amber-glow transition duration-200 hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {selectedSeason && currentEpisode
                        ? `进入第 ${pad2(selectedSeason.seasonNumber)} 季 · ${currentEpisode.episodeKey} 工作台`
                        : `进入第 ${pad2(selectedSeason?.seasonNumber ?? project.currentSeason)} 季工作台`}
                      <ArrowRight className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreateNextEpisode()}
                      className="inline-flex items-center gap-2 rounded-full border border-white/[0.2] bg-[#060608]/55 px-6 py-3 text-sm font-semibold text-zinc-100 backdrop-blur-md transition duration-200 hover:border-white/35 hover:bg-white/[0.12]"
                    >
                      <Plus className="h-4 w-4 text-[#E2B354]" />
                      开启第 {pad2(selectedSeason?.seasonNumber ?? project.currentSeason)} 季下一集
                    </button>
                  </div>
                </div>

                {/* Bottom-right Tactile Frameless Rounded Video Preview Card or Standby Guide */}
                {selectedSeason && (
                  <div className="w-full max-w-[320px] shrink-0 xl:max-w-[360px]">
                    {heroVideoUrl ? (
                      <>
                        <TactileCard
                          variant="gold"
                          maxTiltDeg={4.5}
                          liftPx={5}
                          role="button"
                          tabIndex={0}
                          onClick={() =>
                            setLightbox({
                              kind: 'video',
                              url: heroVideoUrl,
                              title: heroVideoName,
                              subtitle: `${project.name} · 第 ${pad2(selectedSeason.seasonNumber)} 季 · ${
                                heroVideoResolution ? `${heroVideoResolution} 成片底片` : '成片底片'
                              }`,
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setLightbox({
                                kind: 'video',
                                url: heroVideoUrl,
                                title: heroVideoName,
                                subtitle: `${project.name} · 第 ${pad2(selectedSeason.seasonNumber)} 季 · ${
                                heroVideoResolution ? `${heroVideoResolution} 成片底片` : '成片底片'
                              }`,
                              });
                            }
                          }}
                          className="group cursor-pointer rounded-2xl bg-black/70"
                        >
                          <div className="relative aspect-video w-full overflow-hidden bg-black">
                            <video
                              key={heroVideoUrl}
                              src={heroVideoUrl}
                              poster={defaultHeroUrl ?? undefined}
                              muted
                              loop
                              autoPlay={!reducedMotion}
                              playsInline
                              preload="auto"
                              className="h-full w-full object-cover opacity-95 transition duration-500 group-hover:scale-[1.04] group-hover:opacity-100"
                            />
                            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#060608]/90 via-transparent to-transparent" />
                            <div className="absolute inset-0 flex items-center justify-center">
                              <div className="flex h-11 w-11 items-center justify-center rounded-full border border-white/35 bg-[#060608]/65 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-md transition duration-200 group-hover:scale-105 group-hover:border-[#E2B354]/65 group-hover:text-[#E2B354]">
                                <Play className="ml-0.5 h-4 w-4 fill-current" />
                              </div>
                            </div>
                            <div className="absolute inset-x-3 bottom-2.5 flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium text-zinc-100 drop-shadow">
                                {videoClipLabel}
                              </span>
                            </div>
                          </div>
                        </TactileCard>

                        {heroClips.length > 1 && (
                          <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
                            {heroClips.map((clip, idx) => {
                              const active = idx === activeClipIdx;
                              return (
                                <button
                                  key={clip.id || clip.url}
                                  type="button"
                                  onClick={() => setActiveClipIdx(idx)}
                                  className={cn(
                                    'rounded-full border px-3 py-1 text-xs font-medium transition',
                                    active
                                      ? 'border-[#E2B354]/60 bg-[#E2B354]/20 text-[#F6DFA2]'
                                      : 'border-white/[0.12] bg-[#0D0E13]/80 text-zinc-300 hover:border-white/30 hover:text-white'
                                  )}
                                >
                                  {getClipShortLabel(clip, idx)}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </>
                    ) : (
                      <TactileCard
                        variant="default"
                        maxTiltDeg={3}
                        liftPx={4}
                        className="rounded-2xl bg-[#0D0E13]/90 backdrop-blur-xl"
                        innerClassName="p-5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-mono text-xs tracking-[0.12em] text-[#E2B354]">
                            <Film className="h-3.5 w-3.5" />
                            第 {pad2(selectedSeason.seasonNumber)} 季监视器
                          </span>
                          <span className="rounded-full border border-white/[0.14] bg-white/[0.06] px-2.5 py-0.5 text-xs text-zinc-200">
                            {clipsLoading ? '读取中…' : '待开拍'}
                          </span>
                        </div>
                        <h3 className="mt-3 font-display text-lg font-semibold tracking-[0.03em] text-white">
                          第 {pad2(selectedSeason.seasonNumber)} 季样片待开拍
                        </h3>
                        <p className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-zinc-300">
                          {selectedSeasonBlueprint?.positioning ||
                            `${selectedSeason.title} 尚未生成本季视频底片，进入首集完成分镜与视频生成后将在此自动轮播。`}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            const firstEp = selectedSeason.episodes[0];
                            if (firstEp) {
                              navigate(
                                episodeRoute(
                                  project.projectId,
                                  selectedSeason.seasonId,
                                  firstEp.episodeId
                                )
                              );
                            } else {
                              void handleCreateNextEpisode();
                            }
                          }}
                          className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[#E2B354]/50 bg-[#E2B354]/15 px-4 py-2 text-[13px] font-semibold text-[#F6DFA2] transition hover:border-[#E2B354]/80 hover:bg-[#E2B354]/25"
                        >
                          <span>前往首集开拍</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </TactileCard>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* Discrepancy subtle hairline notice */}
            {project.progressDiscrepancies.length > 0 && (
              <div className="mx-auto max-w-[1440px] px-5 sm:px-8">
                <div className="flex items-center gap-2.5 border-y border-[#E2B354]/25 py-3 text-[13px] text-[#F2D898]">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[#E2B354]" />
                  <span className="truncate">
                    进度日志与磁盘存在差异：{project.progressDiscrepancies.join('；')}
                  </span>
                </div>
              </div>
            )}

            {/* Protagonist Portrait Wall */}
            <section className="mx-auto mt-10 max-w-[1440px] px-5 sm:px-8">
              <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="font-mono text-xs uppercase tracking-[0.2em] text-zinc-400">
                    CAST & VISUAL ANCHORS
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2.5">
                    <h2 className="font-display text-2xl font-semibold tracking-[0.04em] text-zinc-100">
                      主角团定妆肖像墙
                    </h2>
                    <span className="inline-flex items-center rounded-full border border-[#38BDF8]/40 bg-[#38BDF8]/15 px-2.5 py-0.5 text-xs font-medium text-[#BAE6FD]">
                      全季共享 · {Math.max(project.seasons.length, project.seasonBlueprints?.length ?? 0, 4)} 季常驻复用
                    </span>
                  </div>
                </div>
                <span className="font-mono text-[13px] tabular-nums text-zinc-300">
                  {project.stats.characterCount} 份角色资产
                </span>
              </div>

              {project.featuredCharacters.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/[0.12] py-14 text-center text-sm text-zinc-400">
                  尚未检测到主角团定妆肖像
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-5 md:grid-cols-3 xl:grid-cols-4">
                  {project.featuredCharacters.map((char) => {
                    const hoverBg = char.frontUrl ?? char.sheetUrl;
                    return (
                      <TactileCard
                        key={char.name}
                        variant="default"
                        preserve3d
                        maxTiltDeg={5}
                        liftPx={6}
                        role="button"
                        tabIndex={0}
                        onMouseEnter={() => handleBackdropEnter(hoverBg)}
                        onMouseLeave={handleBackdropLeave}
                        onClick={() => {
                          if (!hoverBg) return;
                          setLightbox({
                            kind: 'image',
                            url: hoverBg,
                            title: `${char.name} · 定妆档案`,
                            subtitle: char.role,
                          });
                        }}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && hoverBg) {
                            e.preventDefault();
                            setLightbox({
                              kind: 'image',
                              url: hoverBg,
                              title: `${char.name} · 定妆档案`,
                              subtitle: char.role,
                            });
                          }
                        }}
                        className="group aspect-[3/4] cursor-pointer rounded-2xl bg-[#0D0E13]"
                      >
                        {/* Clipped portrait & vignette container (keeps translateZ layers truly 3D) */}
                        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
                          {char.frontUrl ? (
                            <img
                              src={char.frontUrl}
                              alt={char.name}
                              className="absolute inset-0 h-full w-full object-cover object-top transition duration-500 group-hover:scale-[1.03]"
                            />
                          ) : (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-b from-[#13151C] to-[#090A0E] text-zinc-400">
                              <User className="h-14 w-14 stroke-[1.2]" />
                              <span className="font-mono text-xs tracking-[0.16em] text-zinc-400">
                                待定妆
                              </span>
                            </div>
                          )}

                          {char.sheetUrl && (
                            <img
                              src={char.sheetUrl}
                              alt={`${char.name} 三视图`}
                              className="absolute inset-0 h-full w-full object-cover object-center opacity-0 transition duration-500 group-hover:opacity-100"
                            />
                          )}

                          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#060608]/95 via-[#060608]/40 to-transparent" />
                        </div>

                        {char.sheetUrl && (
                          <span className="tactile-layer-badge absolute right-3 top-3 z-10 rounded-full border border-white/20 bg-[#060608]/70 px-2.5 py-0.5 font-mono text-xs tracking-[0.06em] text-zinc-100 backdrop-blur-md">
                            三视图
                          </span>
                        )}

                        <div className="tactile-layer-front absolute inset-x-0 bottom-0 z-10 p-5">
                          <div className="font-display text-lg font-semibold tracking-[0.04em] text-white">
                            {char.name}
                          </div>
                          <div className="mt-1 line-clamp-1 text-[13px] text-zinc-300">
                            {char.role}
                          </div>
                          {char.debt !== undefined && (
                            <div className="mt-2 font-mono text-[13px] tabular-nums text-[#E2B354]">
                              欠款 {char.debt.toLocaleString()} 灵石
                            </div>
                          )}
                        </div>
                      </TactileCard>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Episode Progress Rail */}
            <section className="mx-auto mt-16 max-w-[1440px] px-5 sm:px-8">
              <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="font-mono text-xs uppercase tracking-[0.2em] text-zinc-400">
                    EPISODES PIPELINE
                  </div>
                  <h2 className="mt-1 font-display text-2xl font-semibold tracking-[0.04em] text-zinc-100">
                    {selectedSeason
                      ? `第 ${pad2(selectedSeason.seasonNumber)} 季 · 分集生产进度`
                      : '分集生产进度'}
                  </h2>
                </div>
                <span className="font-mono text-[13px] tabular-nums text-zinc-300">
                  {selectedSeason
                    ? `${formatSeasonTitleDisplay(selectedSeason.title)} · 已建 ${selectedSeasonEpisodes.length} 集 · 已归档 ${selectedSeasonCompletedCount} 集`
                    : `已挂载 ${selectedSeasonEpisodes.length} 集`}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {selectedSeasonEpisodes.map((ep) => {
                  const rhythmLabel =
                    RHYTHM_MODE_CONFIG[ep.rhythmMode]?.shortLabel ?? '4拍破功';
                  return (
                    <TactileCard
                      key={`${ep.seasonId}-${ep.episodeId}`}
                      variant="default"
                      maxTiltDeg={3}
                      liftPx={4}
                      role="button"
                      tabIndex={0}
                      onClick={() =>
                        navigate(episodeRoute(project.projectId, ep.seasonId, ep.episodeId))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          navigate(episodeRoute(project.projectId, ep.seasonId, ep.episodeId));
                        }
                      }}
                      className="group cursor-pointer rounded-2xl bg-[#0D0E13]/85 backdrop-blur-md"
                      innerClassName="flex flex-col justify-between p-5"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[13px] font-medium tabular-nums text-[#E2B354]">
                            S{pad2(ep.seasonNumber)} · {ep.episodeKey}
                          </span>
                          <span className="rounded-full border border-white/[0.1] bg-white/[0.04] px-2.5 py-0.5 font-mono text-xs tracking-[0.04em] text-zinc-300">
                            {rhythmLabel}
                          </span>
                        </div>
                        <div className="mt-2.5 line-clamp-1 font-display text-base font-semibold tracking-[0.03em] text-zinc-100 group-hover:text-white">
                          {ep.title || ep.episodeKey}
                        </div>
                      </div>

                      <div className="mt-5">
                        <div className="grid grid-cols-7 gap-1.5">
                          {ep.stepStatuses.map((st, idx) => {
                            const meta = getStepStatusMeta(st);
                            const barClass =
                              st === 'completed'
                                ? 'bg-[#34D399]'
                                : st === 'waiting_gate' || st === 'ready'
                                ? 'bg-[#E2B354]'
                                : st === 'in_progress'
                                ? 'bg-[#38BDF8]'
                                : st === 'blocked_circuit'
                                ? 'bg-[#EF4444]'
                                : 'bg-white/[0.14]';
                            return (
                              <span
                                key={idx}
                                title={`Step ${idx + 1}: ${meta.label}`}
                                className={cn('h-1.5 rounded-full transition-colors', barClass)}
                              />
                            );
                          })}
                        </div>
                        <div className="mt-2.5 flex items-center justify-between font-mono text-xs tabular-nums text-zinc-300">
                          <span className="inline-flex items-center gap-1.5">
                            {ep.hasVideoClip ? (
                              <span className="inline-flex items-center gap-1 text-[#34D399]">
                                <Film className="h-3.5 w-3.5" /> 已有底片
                              </span>
                            ) : (
                              <span className="text-zinc-500">筹备中</span>
                            )}
                          </span>
                          <span>
                            流程 {ep.completedSteps}/{ep.totalSteps} 步
                          </span>
                        </div>
                      </div>
                    </TactileCard>
                  );
                })}

                <button
                  type="button"
                  onClick={() => void handleCreateNextEpisode()}
                  className="flex min-h-[140px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/[0.16] bg-white/[0.02] p-5 text-zinc-300 transition hover:border-[#E2B354]/50 hover:bg-[#E2B354]/[0.05] hover:text-[#E2B354]"
                >
                  <Plus className="h-5 w-5" />
                  <span className="text-sm font-medium tracking-wide">开启下一集</span>
                </button>
              </div>
            </section>

            {/* Studio Asset Library */}
            <section className="mx-auto mt-16 max-w-[1440px] px-5 sm:px-8">
              <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="font-mono text-xs uppercase tracking-[0.2em] text-zinc-400">
                    STUDIO ARCHIVE
                  </div>
                  <h2 className="mt-1 font-display text-2xl font-semibold tracking-[0.04em] text-zinc-100">
                    片场资产库
                  </h2>
                </div>

                <div className="no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto border-b border-white/[0.1]">
                  {(
                    [
                      {
                        id: 'season',
                        label: '本季专属',
                        scope: '本季',
                        count: assets?.seasonAssets.length ?? 0,
                        Icon: Layers,
                      },
                      {
                        id: 'scenes',
                        label: '共享场景',
                        scope: '全季共享',
                        count: assets?.scenes.length ?? 0,
                        Icon: Layers,
                      },
                      {
                        id: 'propsAndUi',
                        label: '道具与UI',
                        scope: '全季共享',
                        count: assets?.propsAndUi.length ?? 0,
                        Icon: ImageIcon,
                      },
                      {
                        id: 'voices',
                        label: '角色音色',
                        scope: '全季共享',
                        count: assets?.voices.length ?? 0,
                        Icon: Mic,
                      },
                      {
                        id: 'sfx',
                        label: '音效与配乐',
                        scope: '全季共享',
                        count: assets?.sfx?.length ?? 0,
                        Icon: Music,
                      },
                      {
                        id: 'evidences',
                        label: '确权证物',
                        scope: '全季共享',
                        count: assets?.evidences.length ?? 0,
                        Icon: ShieldCheck,
                      },
                    ] as const
                  ).map(({ id, label, scope, count, Icon }) => {
                    const active = assetTab === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setAssetTab(id)}
                        className={cn(
                          'relative inline-flex shrink-0 items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium transition',
                          active ? 'text-[#E2B354]' : 'text-zinc-300 hover:text-white'
                        )}
                      >
                        <Icon className="h-4 w-4" />
                        <span>{label}</span>
                        <span
                          className={cn(
                            'hidden rounded-full px-2 py-0.5 text-xs font-medium md:inline-flex',
                            scope === '本季'
                              ? 'bg-[#E2B354]/15 text-[#F2D898]'
                              : 'bg-white/[0.07] text-zinc-300'
                          )}
                        >
                          {scope}
                        </span>
                        <span className="font-mono text-[13px] tabular-nums opacity-80">
                          {count}
                        </span>
                        {active && (
                          <span className="absolute inset-x-2 bottom-0 h-[2px] bg-[#E2B354]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {currentTabItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/[0.14] bg-[#0D0E13]/50 px-6 py-14 text-center text-sm text-zinc-300">
                  {assetTab === 'season' && selectedSeason ? (
                    <div className="space-y-2">
                      <p className="font-medium text-zinc-200">
                        第 {pad2(selectedSeason.seasonNumber)} 季暂无专属场景母图、客串角色或限定道具
                      </p>
                      <p className="font-mono text-[13px] text-zinc-400">
                        归档目录路径：分季生产/{selectedSeason.seasonId}/本季专属资产/
                      </p>
                    </div>
                  ) : assetTab === 'sfx' ? (
                    <div className="space-y-2">
                      <p className="font-medium text-zinc-200">
                        暂无复用音效或配乐文件（剪映预装时将自动以搜索词路标替代）
                      </p>
                      <p className="font-mono text-[13px] text-zinc-400">
                        将定版音效/BGM 放入「共享资产库/05_音效与配乐库/」，后续每集剪映草稿自动铺轨
                      </p>
                    </div>
                  ) : (
                    '当前分类暂无资产文件'
                  )}
                </div>
              ) : assetTab === 'voices' || assetTab === 'sfx' ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {currentTabItems.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-white/[0.1] bg-[#0D0E13]/85 p-4 backdrop-blur-md"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#38BDF8]/15 text-[#38BDF8]">
                          <Volume2 className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-zinc-100" title={item.name}>
                            {formatAssetDisplayName(item.name)}
                          </div>
                          <div className="font-mono text-xs tabular-nums text-zinc-400">
                            {formatBytes(item.size)} · {item.ext.replace(/^\./, '').toUpperCase()}
                          </div>
                        </div>
                      </div>
                      <audio controls preload="none" src={item.url} className="mt-3.5 h-9 w-full" />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
                  {currentTabItems.map((item) => {
                    const isImg = isImageAsset(item);
                    return (
                      <TactileCard
                        key={item.id}
                        variant="default"
                        maxTiltDeg={3.5}
                        liftPx={4}
                        role="button"
                        tabIndex={0}
                        onMouseEnter={() => isImg && handleBackdropEnter(item.url)}
                        onMouseLeave={() => isImg && handleBackdropLeave()}
                        onClick={() => openMediaItem(item)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openMediaItem(item);
                          }
                        }}
                        className="group cursor-pointer rounded-2xl bg-[#0D0E13]/85"
                      >
                        <div className="aspect-video w-full overflow-hidden bg-[#060608]">
                          {item.ext.toLowerCase() === '.pdf' ? (
                            <div className="flex h-full items-center justify-center font-mono text-[13px] text-zinc-300">
                              PDF 证物预览
                            </div>
                          ) : (
                            <img
                              src={item.url}
                              alt={item.name}
                              loading="lazy"
                              className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.04]"
                            />
                          )}
                        </div>
                        <div className="px-3.5 py-3">
                          <div
                            className="truncate text-[13px] font-medium text-zinc-100 group-hover:text-white"
                            title={item.name}
                          >
                            {formatAssetDisplayName(item.name)}
                          </div>
                          <div className="mt-0.5 flex items-center justify-between font-mono text-xs tabular-nums text-zinc-400">
                            <span>{formatBytes(item.size)}</span>
                            <span className="uppercase text-zinc-500">
                              {item.ext.replace(/^\./, '')}
                            </span>
                          </div>
                        </div>
                      </TactileCard>
                    );
                  })}
                </div>
              )}
            </section>
          </main>
        )}
      </div>

      {/* Modals */}
      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(created) => navigate(projectRoute(created.projectId))}
      />
      <CreateSeasonModal
        open={createSeasonOpen}
        project={project}
        initialBlueprintNumber={createSeasonInitialBp}
        onClose={() => setCreateSeasonOpen(false)}
        onCreated={(updated, newSeasonId) => {
          setProject(updated);
          if (newSeasonId) selectSeason(newSeasonId);
          const created = updated.seasons.find((s) => s.seasonId === newSeasonId);
          pushToast({
            tone: 'success',
            title: created
              ? `已开启第 ${pad2(created.seasonNumber)} 季 · ${created.title}`
              : '已开启新一季',
            description: '已自动创建专属目录，并无缝继承全季共享资产与规则库。',
          });
        }}
      />
      <AgentConfigModal
        open={agentConfigOpen}
        onClose={() => setAgentConfigOpen(false)}
      />
      <ForceEpisodeModal
        open={Boolean(forceBlock)}
        blockReason={forceBlock?.reason ?? ''}
        onClose={() => setForceBlock(null)}
        onConfirmForce={(reason) => handleCreateNextEpisode(true, reason)}
      />
      <MediaLightbox media={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
};
