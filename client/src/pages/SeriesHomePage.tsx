import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Coins,
  Film,
  Image as ImageIcon,
  Layers,
  Lock,
  Maximize2,
  Mic,
  Music,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { RHYTHM_MODE_CONFIG } from '@manju/shared';
import type {
  EpisodeDetail,
  MediaAssetItem,
  MissionControlSnapshot,
  ProjectAssetsPayload,
  ProjectDetail,
  ProjectSummary,
} from '@manju/shared';
import { ApiError, api, subscribeAutopilotStream } from '../api/client';
import { AgentConfigModal } from '../components/AgentConfigModal';
import { AutopilotConfigModal } from '../components/AutopilotConfigModal';
import { CinematicBackdrop } from '../components/CinematicBackdrop';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { CreateSeasonModal } from '../components/CreateSeasonModal';
import { ForceEpisodeModal } from '../components/ForceEpisodeModal';
import { MediaLightbox, type LightboxMedia } from '../components/MediaLightbox';
import { MissionControlPanel } from '../components/MissionControlPanel';
import {
  SeasonScreeningDrawer,
  classifyEpisodeClips,
  type ClassifiedClip,
} from '../components/SeasonScreeningDrawer';
import { SeriesAtmosphereCanvas } from '../components/SeriesAtmosphereCanvas';
import { TactileCard } from '../components/TactileCard';
import { formatCredits } from '../utils/credits';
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

/** Scroll-triggered smooth reveal section (respects prefers-reduced-motion) */
const RevealSection: React.FC<{
  children: React.ReactNode;
  className?: string;
  reducedMotion?: boolean;
}> = ({ children, className, reducedMotion }) => {
  const ref = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(Boolean(reducedMotion));

  useEffect(() => {
    if (reducedMotion) {
      setVisible(true);
      return;
    }
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { threshold: 0.08, rootMargin: '0px 0px -40px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [reducedMotion]);

  return (
    <section
      ref={ref}
      className={cn(
        !reducedMotion && 'series-reveal',
        (visible || reducedMotion) && 'is-visible',
        className
      )}
    >
      {children}
    </section>
  );
};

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
  const [monitorEpisodeId, setMonitorEpisodeId] = useState<string>('');
  const [monitorClips, setMonitorClips] = useState<ClassifiedClip[]>([]);
  const [clipsLoading, setClipsLoading] = useState(false);
  const [activeClipUrl, setActiveClipUrl] = useState<string>('');
  const [clipMenuOpen, setClipMenuOpen] = useState(false);
  const [screeningDrawer, setScreeningDrawer] = useState<{
    open: boolean;
    episodeId?: string | null;
    clipUrl?: string | null;
  }>({ open: false });
  const episodeCacheRef = useRef<Map<string, EpisodeDetail>>(new Map());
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
  const [autopilotConfigOpen, setAutopilotConfigOpen] = useState(false);
  const [missionSnapshot, setMissionSnapshot] = useState<MissionControlSnapshot | null>(null);
  const missionPanelRef = useRef<HTMLDivElement | null>(null);
  const seenRecentIdsRef = useRef<Set<string>>(new Set());
  const snapshotInitializedRef = useRef<boolean>(false);
  const monitorEpisodeIdRef = useRef<string>('');
  monitorEpisodeIdRef.current = monitorEpisodeId;
  const activeClipUrlRef = useRef<string>('');
  activeClipUrlRef.current = activeClipUrl;
  const [lightbox, setLightbox] = useState<LightboxMedia | null>(null);
  const [forceBlock, setForceBlock] = useState<{
    seasonId: string;
    reason: string;
  } | null>(null);

  // Scroll telemetry for floating glass header & top hairline progress
  const [scrollState, setScrollState] = useState({ scrolled: false, ratio: 0 });

  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      setScrollState({
        scrolled: y > 24,
        ratio: Math.min(1, Math.max(0, y / max)),
      });
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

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
      setActiveClipUrl('');
      setClipMenuOpen(false);
      setScreeningDrawer({ open: false });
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
    episodeCacheRef.current.clear();
    setMonitorEpisodeId('');
    setMonitorClips([]);
    setActiveClipUrl('');
    setScreeningDrawer({ open: false });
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

  useEffect(() => {
    if (!project) return;
    const urlSeasonParam = searchParams.get('season');
    if (
      urlSeasonParam &&
      urlSeasonParam !== selectedSeasonId &&
      project.seasons.some((s) => s.seasonId === urlSeasonParam)
    ) {
      setSelectedSeasonId(urlSeasonParam);
      setActiveClipUrl('');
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

  // Subscribe to Autopilot Mission Control SSE stream with fallback polling
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    seenRecentIdsRef.current.clear();
    snapshotInitializedRef.current = false;

    const applySnapshot = (snap: MissionControlSnapshot) => {
      if (cancelled) return;
      setMissionSnapshot(snap);

      const newlyCompleted = snap.recentEvents.filter(
        (ev) => !seenRecentIdsRef.current.has(ev.id)
      );
      if (snapshotInitializedRef.current && newlyCompleted.length > 0) {
        let shouldRefreshProject = false;
        for (const ev of newlyCompleted) {
          episodeCacheRef.current.delete(`${projectId}:${ev.seasonId}:${ev.episodeId}`);
          if (ev.status === 'completed') shouldRefreshProject = true;
        }
        if (shouldRefreshProject) {
          void api
            .getProject(projectId)
            .then((detail) => {
              if (!cancelled) setProject(detail);
            })
            .catch(() => {
              // ignore transient refresh errors
            });
        }
      }
      for (const ev of snap.recentEvents) {
        seenRecentIdsRef.current.add(ev.id);
      }
      snapshotInitializedRef.current = true;
    };

    void api
      .getAutopilotSnapshot(projectId)
      .then(applySnapshot)
      .catch(() => {
        // SSE or fallback poll will recover
      });

    let fallbackTimer: number | null = null;
    const ensurePolling = () => {
      if (fallbackTimer !== null) return;
      fallbackTimer = window.setInterval(() => {
        void api
          .getAutopilotSnapshot(projectId)
          .then(applySnapshot)
          .catch(() => {
            // keep retrying silently
          });
      }, 6000);
    };

    const unsub = subscribeAutopilotStream(projectId, {
      onSnapshot: (snap) => {
        if (fallbackTimer !== null) {
          window.clearInterval(fallbackTimer);
          fallbackTimer = null;
        }
        applySnapshot(snap);
      },
      onError: () => {
        ensurePolling();
      },
    });

    return () => {
      cancelled = true;
      unsub();
      if (fallbackTimer !== null) {
        window.clearInterval(fallbackTimer);
      }
    };
  }, [projectId]);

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

  const getCachedEpisodeDetail = useCallback(
    (episodeId: string): EpisodeDetail | undefined => {
      if (!project || !selectedSeason) return undefined;
      return episodeCacheRef.current.get(
        `${project.projectId}:${selectedSeason.seasonId}:${episodeId}`
      );
    },
    [project, selectedSeason]
  );

  const loadEpisodeDetail = useCallback(
    async (episodeId: string): Promise<EpisodeDetail | null> => {
      if (!project || !selectedSeason || !episodeId) return null;
      const cacheKey = `${project.projectId}:${selectedSeason.seasonId}:${episodeId}`;
      const cached = episodeCacheRef.current.get(cacheKey);
      if (cached) return cached;
      try {
        const detail = await api.getEpisode(
          project.projectId,
          selectedSeason.seasonId,
          episodeId
        );
        episodeCacheRef.current.set(cacheKey, detail);
        return detail;
      } catch {
        return null;
      }
    },
    [project, selectedSeason]
  );

  const filmedEpisodeCount = useMemo(
    () => selectedSeason?.episodes.filter((e) => e.hasVideoClip).length ?? 0,
    [selectedSeason]
  );

  // Lazy-load ONLY the latest filmed episode for the Hero Monitor (1 lightweight request even in 60+ episode seasons;
  // every other episode and clip is instantly accessible on-demand inside the Season Screening Drawer).
  useEffect(() => {
    if (!project || !selectedSeason) {
      setMonitorEpisodeId('');
      setMonitorClips([]);
      setActiveClipUrl('');
      setClipMenuOpen(false);
      setClipsLoading(false);
      return;
    }

    let cancelled = false;
    setClipMenuOpen(false);

    const clipEps = selectedSeason.episodes.filter((e) => e.hasVideoClip);
    if (clipEps.length === 0) {
      setMonitorEpisodeId('');
      setMonitorClips([]);
      setActiveClipUrl('');
      setClipsLoading(false);
      return;
    }

    const currentMonitorId = monitorEpisodeIdRef.current;
    const stillValid = currentMonitorId && clipEps.some((e) => e.episodeId === currentMonitorId);
    const targetEpisodeId = stillValid ? currentMonitorId : clipEps[clipEps.length - 1].episodeId;
    if (!stillValid) {
      setMonitorEpisodeId(targetEpisodeId);
      setClipsLoading(true);
    }

    void loadEpisodeDetail(targetEpisodeId)
      .then((detail) => {
        if (cancelled) return;
        const classified = detail ? classifyEpisodeClips(detail) : [];
        const currentClipUrl = activeClipUrlRef.current;
        const isVoiceSelected =
          Boolean(stillValid && currentClipUrl) &&
          classified.some((c) => c.clip.url === currentClipUrl && c.kind === 'voice');
        const preferred = classified.filter((c) => c.kind !== 'voice');
        const list = isVoiceSelected
          ? classified
          : preferred.length > 0
          ? preferred
          : classified;
        setMonitorClips(list);
        setActiveClipUrl((prev) => {
          if (stillValid && prev && list.some((item) => item.clip.url === prev)) {
            return prev;
          }
          return list[0]?.clip.url ?? '';
        });
      })
      .finally(() => {
        if (!cancelled) setClipsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [project, selectedSeason, loadEpisodeDetail]);

  const handleSelectForMonitor = useCallback(
    async (episodeId: string, clipUrl: string) => {
      setMonitorEpisodeId(episodeId);
      setActiveClipUrl(clipUrl);
      const detail = await loadEpisodeDetail(episodeId);
      if (!detail) return;
      const classified = classifyEpisodeClips(detail);
      const isVoiceSelected = classified.some(
        (c) => c.clip.url === clipUrl && c.kind === 'voice'
      );
      const list = isVoiceSelected
        ? classified
        : classified.filter((c) => c.kind !== 'voice');
      setMonitorClips(list.length > 0 ? list : classified);
    },
    [loadEpisodeDetail]
  );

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
        title: `已开启新剧集 第 ${pad2(ep.episodeNumber)} 集`,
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
    if (selectedSeasonBlueprint) {
      const conflict = selectedSeasonBlueprint.coreConflict?.trim();
      const positioning = selectedSeasonBlueprint.positioning?.trim();
      if (conflict) return conflict;
      if (positioning) return positioning;
    }
    return '';
  }, [selectedSeasonBlueprint]);

  const activeMonitorIdx = useMemo(() => {
    if (monitorClips.length === 0) return -1;
    const hit = monitorClips.findIndex((c) => c.clip.url === activeClipUrl);
    return hit >= 0 ? hit : 0;
  }, [monitorClips, activeClipUrl]);

  const activeMonitorItem =
    activeMonitorIdx >= 0 ? monitorClips[activeMonitorIdx] : null;
  const heroVideoUrl = activeMonitorItem?.clip.url ?? null;
  const heroVideoName = activeMonitorItem?.clip.name ?? '片场底片预览';
  const heroVideoResolution = activeMonitorItem?.resolution ?? null;
  const heroVideoCredits = activeMonitorItem?.creditCost;
  const videoClipLabel = activeMonitorItem
    ? `第 ${pad2(activeMonitorItem.episodeNumber)} 集 · ${activeMonitorItem.shortLabel}`
    : '片场实拍预览';

  const stepMonitorClip = (delta: -1 | 1) => {
    if (monitorClips.length <= 1 || activeMonitorIdx < 0) return;
    const nextIdx = (activeMonitorIdx + delta + monitorClips.length) % monitorClips.length;
    setActiveClipUrl(monitorClips[nextIdx].clip.url);
  };

  return (
    <div className="relative min-h-screen bg-[#060608] text-zinc-100">
      <div className="film-grain" />

      {/* Full-screen double-buffered cinema backdrop */}
      <div className="fixed inset-0 z-0">
        <CinematicBackdrop
          src={activeBackdropUrl}
          opacity={hoveredBackdropUrl ? 0.36 : 0.32}
          transitionMs={550}
          scaleClass="scale-[1.04]"
          vignette="hero"
        />
      </div>

      {/* 60fps gilded ember dust, soft top volumetric light well & damped pointer spotlight */}
      <SeriesAtmosphereCanvas accentHex="#E2B354" />

      {/* Floating Glass Header + Liquid-Gold Scroll Progress Hairline */}
      <header
        className={cn(
          'fixed inset-x-0 top-0 z-40 h-16 transition-all duration-300',
          scrollState.scrolled
            ? 'border-b border-white/[0.08] bg-[#060608]/85 shadow-[0_12px_36px_-18px_rgba(0,0,0,0.9)] backdrop-blur-2xl'
            : 'bg-gradient-to-b from-[#060608]/85 via-[#060608]/40 to-transparent backdrop-blur-sm'
        )}
      >
        <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between gap-4 px-5 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to={platformRoute()}
              className="group inline-flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-[#0D0E13]/75 px-3.5 py-1.5 text-[13px] font-medium text-zinc-200 backdrop-blur-xl transition duration-200 hover:border-[#E2B354]/50 hover:bg-white/[0.1] hover:text-white active:scale-[0.97]"
            >
              <ArrowLeft className="h-4 w-4 transition-transform duration-200 group-hover:-translate-x-0.5" />
              <span className="hidden sm:inline">平台星环</span>
            </Link>

            <div className="h-4 w-px bg-white/[0.12]" />

            {/* Project Switcher */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setProjectMenuOpen((v) => !v)}
                className="flex max-w-[260px] items-center gap-2 rounded-full border border-white/[0.14] bg-[#0D0E13]/75 px-3.5 py-1.5 text-[13px] font-medium text-zinc-100 backdrop-blur-xl transition hover:border-[#E2B354]/45 hover:bg-white/[0.1]"
              >
                <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[#E2B354]" />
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
                  <div className="animate-cinema-in absolute left-0 z-50 mt-2 w-72 rounded-2xl border border-white/15 bg-[#12141C]/95 p-1.5 shadow-2xl shadow-black/90 backdrop-blur-2xl">
                    {projects.map((p) => (
                      <button
                        key={p.projectId}
                        type="button"
                        onClick={() => {
                          setProjectMenuOpen(false);
                          navigate(projectRoute(p.projectId));
                        }}
                        className={cn(
                          'flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition',
                          p.projectId === projectId
                            ? 'bg-[#E2B354]/15 text-[#F6DFA2]'
                            : 'text-zinc-200 hover:bg-white/[0.06]'
                        )}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{p.name}</div>
                          <div className="mt-0.5 font-mono text-xs tabular-nums text-zinc-400">
                            第 {pad2(p.currentSeason)} 季 · {p.completedEpisodes}/{p.targetEpisodes} 集
                          </div>
                        </div>
                        {p.projectId === projectId && (
                          <span className="h-2 w-2 rounded-full bg-[#E2B354] shadow-[0_0_8px_rgba(226,179,84,0.85)]" />
                        )}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {missionSnapshot && (
              <button
                type="button"
                onClick={() => {
                  if (missionSnapshot.autopilot.status === 'running') {
                    missionPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  } else {
                    setAutopilotConfigOpen(true);
                  }
                }}
                className={cn(
                  'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium backdrop-blur-xl transition active:scale-[0.97]',
                  missionSnapshot.autopilot.status === 'running'
                    ? 'border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#BAE6FD] shadow-[0_0_20px_-8px_rgba(56,189,248,0.8)]'
                    : missionSnapshot.autopilot.status === 'paused'
                    ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                    : 'border-white/[0.14] bg-[#0D0E13]/75 text-zinc-200 hover:border-[#38BDF8]/45 hover:text-white'
                )}
              >
                <Activity
                  className={cn(
                    'h-3.5 w-3.5',
                    missionSnapshot.autopilot.status === 'running'
                      ? 'animate-pulse text-[#38BDF8]'
                      : missionSnapshot.autopilot.status === 'paused'
                      ? 'text-amber-300'
                      : 'text-zinc-400'
                  )}
                />
                <span className="hidden sm:inline">
                  {missionSnapshot.autopilot.status === 'running'
                    ? `自动生产 ${missionSnapshot.activeTasks.length} 路`
                    : missionSnapshot.autopilot.status === 'paused'
                    ? '流水线已暂停'
                    : '自动流水线'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setAgentConfigOpen(true)}
              className="group inline-flex items-center gap-2 rounded-full border border-white/[0.14] bg-[#0D0E13]/75 px-3.5 py-1.5 text-[13px] font-medium text-zinc-100 backdrop-blur-xl transition hover:border-[#E2B354]/50 hover:bg-[#141620]/90 hover:text-white active:scale-[0.97]"
            >
              <Sparkles className="h-4 w-4 text-[#EDD08A] transition duration-300 group-hover:rotate-12" />
              <span className="hidden sm:inline">AI</span>
              <span className="h-2 w-2 rounded-full bg-[#34D399] shadow-[0_0_10px_rgba(52,211,153,0.85)]" />
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="hub-cta-gold inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#E2B354] via-[#F2D388] to-[#D9A23E] px-4 py-1.5 text-[13px] font-semibold text-[#060608] shadow-[0_10px_28px_-10px_rgba(226,179,84,0.75)] hover:brightness-110"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">新建剧目</span>
            </button>
          </div>
        </div>

        {/* Scroll progress liquid-gold hairline */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-white/[0.04]">
          <div
            className="h-full bg-gradient-to-r from-[#E2B354] via-[#FFF0C2] to-[#38BDF8] shadow-[0_0_10px_rgba(226,179,84,0.8)] transition-[width] duration-150 ease-out"
            style={{ width: `${(scrollState.ratio * 100).toFixed(1)}%` }}
          />
        </div>
      </header>

      {/* Main Content */}
      <div className="relative z-10">
        {loading ? (
          <div className="flex min-h-screen items-center justify-center">
            <div className="flex flex-col items-center gap-4 text-sm tracking-[0.14em] text-zinc-300">
              <div className="relative flex h-12 w-12 items-center justify-center">
                <div className="absolute inset-0 animate-spin rounded-full border border-[#E2B354]/20 border-t-[#E2B354]" />
                <Sparkles className="h-5 w-5 text-[#E2B354]" />
              </div>
              <span>正在点亮剧目主殿…</span>
            </div>
          </div>
        ) : notFoundError || !project ? (
          <div className="flex min-h-screen flex-col items-center justify-center px-6 text-center">
            <div className="max-w-md rounded-2xl border border-white/[0.12] bg-[#0D0E13]/90 p-8 shadow-2xl backdrop-blur-xl">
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
          <main className="pb-28">
            {/* Flagship Cinema Hero Stage */}
            <section className="mx-auto flex min-h-[540px] w-full max-w-[1440px] flex-col justify-between gap-10 px-5 pb-14 pt-24 sm:px-8">
              {/* Top Row: Illuminated Season Switcher Ribbon */}
              <div
                aria-label="分季导航条"
                className="hub-reveal-up flex w-full flex-wrap items-center gap-2"
                style={{ animationDelay: '40ms' }}
              >
                {project.seasons.map((season) => {
                  const active = season.seasonId === selectedSeason?.seasonId;
                  return (
                    <button
                      key={season.seasonId}
                      type="button"
                      onClick={() => selectSeason(season.seasonId)}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-2 rounded-full border px-4 py-1.5 text-[13px] font-medium backdrop-blur-xl transition duration-200 active:scale-[0.98]',
                        active
                          ? 'border-[#E2B354]/80 bg-gradient-to-r from-[#E2B354]/25 via-[#E2B354]/15 to-[#E2B354]/20 text-[#FFF0C2] shadow-[0_0_26px_-6px_rgba(226,179,84,0.65)]'
                          : 'border-white/[0.15] bg-[#0D0E13]/75 text-zinc-200 hover:border-white/[0.32] hover:bg-white/[0.1] hover:text-white'
                      )}
                    >
                      {active && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[#E2B354] shadow-[0_0_8px_rgba(226,179,84,0.9)]" />
                      )}
                      <span>
                        第 {pad2(season.seasonNumber)} 季 · {season.title}
                      </span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 font-mono text-xs tabular-nums',
                          active
                            ? 'bg-[#E2B354]/25 text-[#FFF4D1]'
                            : 'bg-white/[0.08] text-zinc-300'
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
                        'inline-flex shrink-0 items-center gap-1.5 rounded-full border border-dashed px-3.5 py-1.5 text-[13px] font-medium backdrop-blur-xl transition duration-200',
                        locked
                          ? 'cursor-not-allowed border-white/[0.14] bg-[#0D0E13]/45 text-zinc-400 opacity-75 hover:border-white/[0.22]'
                          : 'border-white/[0.28] bg-[#0D0E13]/60 text-zinc-200 hover:border-[#E2B354]/70 hover:bg-[#E2B354]/15 hover:text-[#F6DFA2]'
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
                    'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] backdrop-blur-xl transition duration-200',
                    !project.canCreateNextSeason
                      ? 'cursor-not-allowed border border-dashed border-white/[0.14] bg-[#0D0E13]/45 font-medium text-zinc-400 opacity-75'
                      : 'border border-[#E2B354]/50 bg-[#E2B354]/15 font-semibold text-[#F6DFA2] hover:border-[#E2B354]/80 hover:bg-[#E2B354]/25'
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

              {/* Main Hero Split: Left Compact Info + Monitor, Right Mission Control Hall */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
                {/* Left Column (5 cols): Compact Series Info + Compact 16:9 Live Monitor */}
                <div
                  className="hub-reveal-up flex flex-col justify-between gap-5 lg:col-span-5"
                  style={{ animationDelay: '110ms' }}
                >
                  <div>
                    <div
                      className="inline-flex flex-wrap items-center gap-2 rounded-full border border-[#E2B354]/30 bg-[#0D0E13]/75 px-3 py-1 text-xs tracking-[0.1em] text-[#F2D48E] backdrop-blur-xl"
                      title={project.visualStyle}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-[#E2B354] shadow-[0_0_10px_rgba(226,179,84,0.9)]" />
                      <span>
                        第 {pad2(selectedSeason?.seasonNumber ?? project.currentSeason)} 季
                        {selectedSeason ? ` · ${formatSeasonTitleDisplay(selectedSeason.title)}` : ''}
                      </span>
                      <span className="text-zinc-500">/</span>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 font-medium',
                          project.orientation === 'portrait' ? 'text-[#E9D5FF]' : 'text-[#BAE6FD]'
                        )}
                      >
                        {project.orientation === 'portrait' ? '竖屏 9:16' : '横屏 16:9'}
                      </span>
                      <span className="text-zinc-500">/</span>
                      <span className="text-zinc-200">{compactStyleLabel(project.visualStyle)}</span>
                    </div>

                    <h1 className="hub-gold-shimmer-text mt-3 font-display text-3xl font-semibold leading-[1.14] tracking-[0.05em] sm:text-4xl">
                      {project.name}
                    </h1>

                    {heroSubtitleText && (
                      <p className="mt-2.5 line-clamp-2 border-l-2 border-[#E2B354]/60 pl-3 text-[13px] leading-6 text-zinc-300">
                        {heroSubtitleText}
                      </p>
                    )}

                    {/* Compact 4-Tile Telemetry Strip */}
                    <div className="mt-4 grid grid-cols-4 gap-2">
                      {[
                        { label: '角色定妆', val: project.stats.characterCount, accent: 'text-[#F2D48E]' },
                        { label: '场景母图', val: project.stats.sceneCount, accent: 'text-[#7DD3FC]' },
                        { label: '道具与UI', val: project.stats.propAndUiCount, accent: 'text-[#C4B5FD]' },
                        { label: '实拍底片', val: project.stats.videoClipCount, accent: 'text-[#6EE7B7]' },
                      ].map((stat) => (
                        <div
                          key={stat.label}
                          className="rounded-xl border border-white/[0.1] bg-[#0B0C12]/72 px-2.5 py-2 backdrop-blur-xl"
                        >
                          <div className="truncate text-[11px] text-zinc-400">{stat.label}</div>
                          <div className={cn('mt-0.5 font-mono text-base font-semibold tabular-nums', stat.accent)}>
                            {stat.val}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Season Progress Hairline */}
                    <div className="mt-3.5">
                      <div className="flex items-center justify-between font-mono text-xs tabular-nums text-zinc-200">
                        <span>
                          {isSelectedLedgerSeason
                            ? `账本已结 ${project.completedEpisodes} / ${project.targetEpisodes} 集`
                            : `本季已建 ${selectedSeason?.episodes.length ?? 0} 集 · 已归档 ${selectedSeasonCompletedCount} 集`}
                        </span>
                        <span className="font-semibold text-[#F2D48E]">{progressPct}%</span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.12]">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#E2B354] via-[#FFF2C6] to-[#E2B354] shadow-[0_0_12px_rgba(226,179,84,0.8)] transition-all duration-700"
                          style={{
                            width: `${Math.max(
                              progressPct,
                              isSelectedLedgerSeason
                                ? project.completedEpisodes > 0
                                  ? 4
                                  : 0
                                : selectedSeasonCompletedCount > 0
                                ? 4
                                : 0
                            )}%`,
                          }}
                        />
                      </div>
                    </div>

                    {/* Compact Triple CTAs */}
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleEnterStudio}
                        disabled={!selectedSeason || !currentEpisode}
                        className="hub-cta-gold inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#E2B354] via-[#F2D388] to-[#D9A23E] px-4 py-2 text-xs font-semibold text-[#060608] shadow-[0_12px_28px_-10px_rgba(226,179,84,0.85)] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {selectedSeason && currentEpisode
                          ? `进入第 ${pad2(currentEpisode.episodeNumber)} 集工作台`
                          : '进入当前集工作台'}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setAutopilotConfigOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#38BDF8]/50 bg-[#38BDF8]/15 px-4 py-2 text-xs font-semibold text-[#BAE6FD] backdrop-blur-xl transition hover:border-[#38BDF8]/80 hover:bg-[#38BDF8]/25 active:scale-[0.97]"
                      >
                        <Activity className="h-3.5 w-3.5" />
                        自动流水线
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCreateNextEpisode()}
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.18] bg-[#0B0C12]/72 px-4 py-2 text-xs font-semibold text-zinc-100 backdrop-blur-xl transition hover:border-[#E2B354]/55 hover:bg-white/[0.12] active:scale-[0.97]"
                      >
                        <Plus className="h-3.5 w-3.5 text-[#E2B354]" />
                        开启下一集
                      </button>
                    </div>
                  </div>

                  {/* Compact Flagship 16:9 DIT Cinema Monitor */}
                  {selectedSeason && (
                    <div className="relative w-full">
                      {heroVideoUrl ? (
                        <>
                          <div className="relative">
                            <TactileCard
                              variant="gold"
                              maxTiltDeg={3.5}
                              liftPx={4}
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
                              className={cn(
                                'group cursor-pointer rounded-2xl bg-black/80',
                                !reducedMotion && 'hub-hero-rim'
                              )}
                            >
                              <div className="relative aspect-video w-full overflow-hidden rounded-[inherit] bg-black">
                                <video
                                  key={heroVideoUrl}
                                  src={heroVideoUrl}
                                  poster={defaultHeroUrl ?? undefined}
                                  muted
                                  loop
                                  autoPlay={!reducedMotion}
                                  playsInline
                                  preload="auto"
                                  className="h-full w-full object-cover opacity-95 transition duration-700 group-hover:scale-[1.03] group-hover:opacity-100"
                                />
                                {!reducedMotion && <div className="hub-anamorphic-sweep" />}
                                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#060608]/90 via-transparent to-[#060608]/45" />

                                <div className="absolute inset-x-3 top-2.5 flex items-center justify-between gap-2 font-mono text-[11px] text-zinc-100">
                                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#060608]/75 px-2 py-0.5 backdrop-blur-md">
                                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#34D399]" />
                                    实时监看
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {heroVideoResolution && (
                                      <span className="rounded-full border border-[#E2B354]/45 bg-[#060608]/75 px-2 py-0.5 text-[#F6DFA2] backdrop-blur-md">
                                        {heroVideoResolution}
                                      </span>
                                    )}
                                    {heroVideoCredits !== undefined && (
                                      <span
                                        title="该视频片段消耗的 HappyWan 积分"
                                        className="inline-flex items-center gap-1 rounded-full border border-[#E2B354]/45 bg-[#060608]/80 px-2 py-0.5 font-semibold tabular-nums text-[#F6DFA2] backdrop-blur-md"
                                      >
                                        <Coins className="h-3 w-3 text-[#E2B354]" />
                                        {formatCredits(heroVideoCredits)}
                                      </span>
                                    )}
                                    <span className="rounded-full border border-white/15 bg-[#060608]/75 px-2 py-0.5 tabular-nums backdrop-blur-md">
                                      {pad2(Math.max(1, activeMonitorIdx + 1))}/{pad2(Math.max(1, monitorClips.length))}
                                    </span>
                                  </div>
                                </div>

                                <div className="absolute inset-0 flex items-center justify-center">
                                  <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/35 bg-[#060608]/65 text-white backdrop-blur-md transition duration-200 group-hover:scale-110 group-hover:border-[#E2B354]/75 group-hover:text-[#F6DFA2]">
                                    <Play className="ml-0.5 h-4 w-4 fill-current" />
                                  </div>
                                </div>

                                <div className="absolute inset-x-3 bottom-2.5 flex items-center justify-between gap-2">
                                  <span className="truncate text-xs font-medium text-zinc-100 drop-shadow">
                                    {videoClipLabel}
                                  </span>
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-white/15 bg-[#060608]/75 px-2 py-0.5 text-[11px] text-zinc-200 backdrop-blur-md transition group-hover:border-[#E2B354]/50 group-hover:text-[#F6DFA2]">
                                    <Maximize2 className="h-3 w-3" />
                                    全屏检视
                                  </span>
                                </div>
                              </div>
                            </TactileCard>
                          </div>

                          <div className="relative mt-2.5 flex items-center justify-between gap-2 rounded-full border border-white/[0.1] bg-[#0B0C12]/80 px-2 py-1 backdrop-blur-xl">
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                disabled={monitorClips.length <= 1}
                                onClick={() => stepMonitorClip(-1)}
                                aria-label="上一条片段"
                                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/[0.1] bg-white/[0.04] text-zinc-200 transition hover:border-[#E2B354]/55 hover:text-[#F6DFA2] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <ChevronLeft className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={monitorClips.length <= 1}
                                onClick={() => stepMonitorClip(1)}
                                aria-label="下一条片段"
                                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/[0.1] bg-white/[0.04] text-zinc-200 transition hover:border-[#E2B354]/55 hover:text-[#F6DFA2] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            </div>

                            <div className="relative min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() => setClipMenuOpen((v) => !v)}
                                className="flex w-full items-center justify-between gap-1.5 rounded-full px-2 py-0.5 text-left text-xs text-zinc-200 transition hover:bg-white/[0.06] hover:text-white"
                              >
                                <span className="truncate font-medium">
                                  {videoClipLabel}
                                </span>
                                <ChevronDown
                                  className={cn(
                                    'h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-200',
                                    clipMenuOpen && 'rotate-180 text-[#E2B354]'
                                  )}
                                />
                              </button>

                              {clipMenuOpen && (
                                <>
                                  <div
                                    className="fixed inset-0 z-30"
                                    onClick={() => setClipMenuOpen(false)}
                                  />
                                  <div className="animate-cinema-in absolute bottom-9 left-0 right-0 z-40 min-w-[260px] overflow-hidden rounded-2xl border border-white/15 bg-[#12141C]/95 p-1.5 shadow-2xl shadow-black/90 backdrop-blur-2xl">
                                    <div className="flex items-center justify-between px-2.5 py-1.5 text-xs text-zinc-400">
                                      <span>
                                        {activeMonitorItem
                                          ? `第 ${pad2(activeMonitorItem.episodeNumber)} 集 · 全部片段`
                                          : '本集片段'}
                                      </span>
                                      <span className="font-mono tabular-nums">
                                        共 {monitorClips.length} 条
                                      </span>
                                    </div>
                                    <div className="max-h-56 space-y-0.5 overflow-y-auto scrollbar-thin">
                                      {monitorClips.map((item, idx) => {
                                        const active = idx === activeMonitorIdx;
                                        return (
                                          <button
                                            key={item.clip.id || item.clip.url}
                                            type="button"
                                            onClick={() => {
                                              setActiveClipUrl(item.clip.url);
                                              setClipMenuOpen(false);
                                            }}
                                            className={cn(
                                              'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition',
                                              active
                                                ? 'bg-[#E2B354]/15 font-semibold text-[#FFF0C2]'
                                                : 'text-zinc-200 hover:bg-white/[0.06]'
                                            )}
                                          >
                                            <span className="truncate">
                                              {item.shortLabel}
                                            </span>
                                            <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-400">
                                              {item.resolution ?? pad2(idx + 1)}
                                            </span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                    <div className="mt-1 border-t border-white/[0.08] pt-1">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setClipMenuOpen(false);
                                          setScreeningDrawer({
                                            open: true,
                                            episodeId: monitorEpisodeId || undefined,
                                            clipUrl: heroVideoUrl,
                                          });
                                        }}
                                        className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-medium text-[#F6DFA2] transition hover:bg-[#E2B354]/15"
                                      >
                                        <span>打开全季片库 · 自由切换任意集片段</span>
                                        <ArrowRight className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                </>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                setClipMenuOpen(false);
                                setScreeningDrawer({
                                  open: true,
                                  episodeId: monitorEpisodeId || undefined,
                                  clipUrl: heroVideoUrl,
                                });
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#E2B354]/40 bg-[#E2B354]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#FFF0C2] transition hover:border-[#E2B354]/75 hover:bg-[#E2B354]/25 active:scale-95"
                            >
                              <Film className="h-3 w-3 text-[#E2B354]" />
                              <span>全季片库</span>
                            </button>
                          </div>
                        </>
                      ) : (
                        <TactileCard
                          variant="default"
                          maxTiltDeg={3}
                          liftPx={4}
                          className="rounded-2xl bg-[#0D0E13]/85 backdrop-blur-2xl"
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
                          <h3 className="mt-2 font-display text-base font-semibold tracking-[0.04em] text-white">
                            第 {pad2(selectedSeason.seasonNumber)} 季样片待开拍
                          </h3>
                          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-zinc-300">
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
                            className="mt-3.5 inline-flex items-center gap-1.5 rounded-full border border-[#E2B354]/55 bg-[#E2B354]/15 px-3.5 py-1.5 text-xs font-semibold text-[#F6DFA2] transition hover:border-[#E2B354]/85 hover:bg-[#E2B354]/25 active:scale-[0.97]"
                          >
                            <span>前往首集开拍</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </TactileCard>
                      )}
                    </div>
                  )}
                </div>

                {/* Right Column (7 cols): Futuristic Mission Control Hall */}
                <div
                  ref={missionPanelRef}
                  className="hub-reveal-up flex min-h-[500px] flex-col lg:col-span-7"
                  style={{ animationDelay: '180ms' }}
                >
                  <MissionControlPanel
                    projectId={project.projectId}
                    seasonId={selectedSeason?.seasonId ?? ''}
                    snapshot={missionSnapshot}
                    onOpenConfig={() => setAutopilotConfigOpen(true)}
                    onSnapshotChange={(next) => setMissionSnapshot(next)}
                    className="flex-1"
                  />
                </div>
              </div>
            </section>

            <div className="mx-auto max-w-[1440px] px-5 sm:px-8">
              <div className="series-section-divider" />
            </div>

            {/* Discrepancy subtle hairline notice */}
            {project.progressDiscrepancies.length > 0 && (
              <div className="mx-auto mt-6 max-w-[1440px] px-5 sm:px-8">
                <div className="flex items-center gap-2.5 rounded-xl border border-[#E2B354]/30 bg-[#E2B354]/[0.07] px-4 py-3 text-[13px] text-[#F2D898] backdrop-blur-md">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[#E2B354]" />
                  <span className="truncate">
                    进度日志与磁盘存在差异：{project.progressDiscrepancies.join('；')}
                  </span>
                </div>
              </div>
            )}

            {/* Protagonist Collector Portrait Wall */}
            <RevealSection
              reducedMotion={reducedMotion}
              className="mx-auto mt-14 max-w-[1440px] px-5 sm:px-8"
            >
              <div className="mb-7 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="text-xs tracking-[0.16em] text-[#E2B354]/85">
                    主角定妆与视觉锚点
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3">
                    <h2 className="font-display text-2xl font-semibold tracking-[0.06em] text-white sm:text-3xl">
                      主角团定妆肖像墙
                    </h2>
                    <span className="inline-flex items-center rounded-full border border-[#38BDF8]/35 bg-[#38BDF8]/15 px-3 py-0.5 text-xs font-medium text-[#BAE6FD]">
                      全季共享 · {Math.max(project.seasons.length, project.seasonBlueprints?.length ?? 0, 4)} 季常驻复用
                    </span>
                  </div>
                </div>
                <span className="rounded-full border border-white/[0.1] bg-[#0D0E13]/75 px-3.5 py-1 font-mono text-[13px] tabular-nums text-zinc-300 backdrop-blur-md">
                  {project.stats.characterCount} 份定妆档案
                </span>
              </div>

              {project.featuredCharacters.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/[0.12] py-14 text-center text-sm text-zinc-400">
                  尚未检测到主角团定妆肖像
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-5 md:grid-cols-3 xl:grid-cols-4">
                  {project.featuredCharacters.map((char, cIdx) => {
                    const hoverBg = char.frontUrl ?? char.sheetUrl;
                    const hasPortrait = Boolean(char.frontUrl);
                    return (
                      <TactileCard
                        key={char.name}
                        variant={hasPortrait ? 'gold' : 'default'}
                        preserve3d
                        maxTiltDeg={5.5}
                        liftPx={7}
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
                        {/* Clipped artwork / luxury pending crest */}
                        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
                          {char.frontUrl ? (
                            <img
                              src={char.frontUrl}
                              alt={char.name}
                              className="absolute inset-0 h-full w-full object-cover object-top transition duration-700 ease-cinema group-hover:scale-[1.05]"
                            />
                          ) : (
                            <div className="relative flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-[#151722] via-[#0E1017] to-[#07080C]">
                              {/* Luxury gilded crest emblem for upcoming cast */}
                              <div className="absolute h-44 w-44 rounded-full bg-[#E2B354]/[0.07] blur-3xl transition duration-500 group-hover:bg-[#E2B354]/[0.14]" />
                              <svg viewBox="0 0 180 180" className="relative h-36 w-36 opacity-65" fill="none">
                                <circle
                                  cx="90"
                                  cy="90"
                                  r="76"
                                  stroke="rgba(226,179,84,0.28)"
                                  strokeWidth="1"
                                  strokeDasharray="3 8"
                                  className={!reducedMotion ? 'hub-astrolabe-cw' : undefined}
                                  style={{ transformOrigin: '90px 90px' }}
                                />
                                <circle
                                  cx="90"
                                  cy="90"
                                  r="54"
                                  stroke="rgba(255,255,255,0.14)"
                                  strokeWidth="1"
                                />
                                <polygon
                                  points="90,26 106,74 154,90 106,106 90,154 74,106 26,90 74,74"
                                  stroke="rgba(226,179,84,0.35)"
                                  strokeWidth="1"
                                  fill="rgba(226,179,84,0.05)"
                                />
                              </svg>
                              <span className="mt-2 font-mono text-xs tracking-[0.14em] text-[#E2B354]/80">
                                角色 {pad2(cIdx + 1)} · 待定妆
                              </span>
                            </div>
                          )}

                          {char.sheetUrl && (
                            <img
                              src={char.sheetUrl}
                              alt={`${char.name} 三视图`}
                              className="absolute inset-0 h-full w-full object-cover object-center opacity-0 transition duration-500 ease-cinema group-hover:opacity-100"
                            />
                          )}

                          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#050508] via-[#060608]/45 to-transparent" />
                          <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#060608]/45 via-transparent to-transparent" />
                        </div>

                        {/* Top Corner Cast Index + Turnaround Switch Indicator */}
                        <div className="tactile-layer-badge absolute inset-x-3.5 top-3.5 z-10 flex items-center justify-between gap-2">
                          <span className="rounded-full border border-white/15 bg-[#060608]/70 px-2.5 py-0.5 font-mono text-xs tracking-[0.08em] text-zinc-300 backdrop-blur-md">
                            #{pad2(cIdx + 1)}
                          </span>
                          {char.sheetUrl && (
                            <span className="rounded-full border border-white/20 bg-[#060608]/75 px-2.5 py-0.5 font-mono text-xs tracking-[0.06em] text-zinc-100 backdrop-blur-md transition duration-300 group-hover:border-[#E2B354]/65 group-hover:bg-[#E2B354]/20 group-hover:text-[#FFF0C2]">
                              三视图
                            </span>
                          )}
                        </div>

                        {/* Floating 3D Bottom Cast Plaque */}
                        <div className="tactile-layer-front absolute inset-x-0 bottom-0 z-10 p-5">
                          <div className="font-display text-xl font-semibold tracking-[0.05em] text-white">
                            {char.name}
                          </div>
                          <div className="mt-1 line-clamp-1 text-[13px] text-zinc-300">
                            {char.role}
                          </div>
                          {char.debt !== undefined && (
                            <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-[#E2B354]/30 bg-[#060608]/75 px-2.5 py-0.5 font-mono text-xs tabular-nums text-[#F6DFA2] backdrop-blur-md">
                              <span className="h-1.5 w-1.5 rounded-full bg-[#E2B354]" />
                              欠款 {char.debt.toLocaleString()} 灵石
                            </div>
                          )}
                        </div>
                      </TactileCard>
                    );
                  })}
                </div>
              )}
            </RevealSection>

            <div className="mx-auto mt-16 max-w-[1440px] px-5 sm:px-8">
              <div className="series-section-divider" />
            </div>

            {/* Episode Production Rail (Cinema Slate Cards) */}
            <RevealSection
              reducedMotion={reducedMotion}
              className="mx-auto mt-14 max-w-[1440px] px-5 sm:px-8"
            >
              <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="text-xs tracking-[0.16em] text-[#E2B354]/85">
                    分集制片流水线
                  </div>
                  <h2 className="mt-1.5 font-display text-2xl font-semibold tracking-[0.06em] text-white sm:text-3xl">
                    {selectedSeason
                      ? `第 ${pad2(selectedSeason.seasonNumber)} 季 · 分集生产进度`
                      : '分集生产进度'}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  {filmedEpisodeCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setScreeningDrawer({
                          open: true,
                          episodeId: monitorEpisodeId || undefined,
                          clipUrl: heroVideoUrl,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#E2B354]/40 bg-[#E2B354]/15 px-3.5 py-1.5 text-xs font-semibold text-[#FFF0C2] backdrop-blur-md transition hover:border-[#E2B354]/75 hover:bg-[#E2B354]/25 active:scale-95"
                    >
                      <Film className="h-3.5 w-3.5 text-[#E2B354]" />
                      <span>打开全季片库</span>
                    </button>
                  )}
                  <span className="rounded-full border border-white/[0.1] bg-[#0D0E13]/75 px-3.5 py-1 font-mono text-[13px] tabular-nums text-zinc-300 backdrop-blur-md">
                    {selectedSeason
                      ? `${formatSeasonTitleDisplay(selectedSeason.title)} · 已建 ${selectedSeasonEpisodes.length} 集 · 已归档 ${selectedSeasonCompletedCount} 集`
                      : `已挂载 ${selectedSeasonEpisodes.length} 集`}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {selectedSeasonEpisodes.map((ep) => {
                  const rhythmLabel =
                    RHYTHM_MODE_CONFIG[ep.rhythmMode]?.shortLabel ?? '4拍破功';
                  const epPct =
                    ep.totalSteps > 0 ? Math.round((ep.completedSteps / ep.totalSteps) * 100) : 0;
                  return (
                    <TactileCard
                      key={`${ep.seasonId}-${ep.episodeId}`}
                      variant={ep.hasVideoClip ? 'gold' : 'default'}
                      maxTiltDeg={3.5}
                      liftPx={5}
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
                      className="group cursor-pointer rounded-2xl bg-[#0D0E13]/85 backdrop-blur-xl"
                      innerClassName="flex flex-col justify-between p-5"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-mono text-[13px] font-semibold tabular-nums text-[#F2D48E]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#E2B354]" />
                            第 {pad2(ep.seasonNumber)} 季 · 第 {pad2(ep.episodeNumber)} 集
                          </span>
                          <span className="rounded-full border border-white/[0.12] bg-white/[0.05] px-2.5 py-0.5 font-mono text-xs tracking-[0.04em] text-zinc-300">
                            {rhythmLabel}
                          </span>
                        </div>
                        <div className="mt-3 line-clamp-1 font-display text-lg font-semibold tracking-[0.04em] text-zinc-100 group-hover:text-white">
                          {ep.title || `第 ${pad2(ep.episodeNumber)} 集`}
                        </div>
                      </div>

                      <div className="mt-6">
                        {(() => {
                          const s = ep.stepStatuses;
                          const stage2 =
                            s[1] === 'completed' && s[2] === 'completed'
                              ? 'completed'
                              : s[2] === 'blocked_circuit'
                              ? 'blocked_circuit'
                              : s[1] === 'in_progress' || s[2] === 'in_progress'
                              ? 'in_progress'
                              : s[1] === 'locked' && s[2] === 'locked'
                              ? 'locked'
                              : 'ready';
                          const stageBars = [
                            { label: '01 节拍策划', status: s[0] ?? 'locked' },
                            { label: '02 剧本×质检', status: stage2 },
                            { label: '03 分镜拆解', status: s[3] ?? 'locked' },
                            { label: '04 视频出片', status: s[4] ?? 'locked' },
                            { label: '05 后期与账本', status: s[5] ?? 'locked' },
                          ] as const;
                          return (
                            <div className="grid grid-cols-5 gap-1.5">
                              {stageBars.map((stage, idx) => {
                                const meta = getStepStatusMeta(stage.status);
                                const barClass =
                                  stage.status === 'completed'
                                    ? 'bg-[#34D399] shadow-[0_0_8px_rgba(52,211,153,0.55)]'
                                    : stage.status === 'waiting_gate' || stage.status === 'ready'
                                    ? 'bg-[#E2B354] shadow-[0_0_8px_rgba(226,179,84,0.55)]'
                                    : stage.status === 'in_progress'
                                    ? 'bg-[#38BDF8] shadow-[0_0_8px_rgba(56,189,248,0.6)]'
                                    : stage.status === 'blocked_circuit'
                                    ? 'bg-[#EF4444]'
                                    : 'bg-white/[0.14]';
                                return (
                                  <span
                                    key={idx}
                                    title={`${stage.label}：${meta.label}`}
                                    className={cn('h-1.5 rounded-full transition-colors', barClass)}
                                  />
                                );
                              })}
                            </div>
                          );
                        })()}
                        <div className="mt-3 flex items-center justify-between font-mono text-xs tabular-nums text-zinc-300">
                          <span className="inline-flex items-center gap-1.5">
                            {ep.hasVideoClip ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setScreeningDrawer({
                                    open: true,
                                    episodeId: ep.episodeId,
                                    clipUrl: null,
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-full border border-[#34D399]/35 bg-[#34D399]/10 px-2.5 py-0.5 text-xs font-medium text-[#6EE7B7] transition hover:border-[#34D399]/70 hover:bg-[#34D399]/20"
                              >
                                <Film className="h-3.5 w-3.5" /> 检视片段
                              </button>
                            ) : (
                              <span className="text-zinc-400">筹备制作中</span>
                            )}
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-zinc-300 transition group-hover:text-[#F6DFA2]">
                            <span>
                              {ep.completedSteps}/{ep.totalSteps} 步 · {epPct}%
                            </span>
                            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
                          </span>
                        </div>
                      </div>
                    </TactileCard>
                  );
                })}

                <button
                  type="button"
                  onClick={() => void handleCreateNextEpisode()}
                  className="group flex min-h-[164px] flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-white/[0.16] bg-[#0D0E13]/55 p-6 text-zinc-300 backdrop-blur-xl transition duration-300 hover:border-[#E2B354]/60 hover:bg-[#E2B354]/[0.07] hover:text-[#F6DFA2] active:scale-[0.98]"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-full border border-white/[0.16] bg-white/[0.04] transition duration-300 group-hover:scale-110 group-hover:border-[#E2B354]/65 group-hover:bg-[#E2B354]/20 group-hover:text-[#F6DFA2]">
                    <Plus className="h-5 w-5" />
                  </div>
                  <span className="font-display text-base font-medium tracking-[0.06em]">
                    开启下一集生产
                  </span>
                </button>
              </div>
            </RevealSection>

            <div className="mx-auto mt-16 max-w-[1440px] px-5 sm:px-8">
              <div className="series-section-divider" />
            </div>

            {/* Studio Asset Vault */}
            <RevealSection
              reducedMotion={reducedMotion}
              className="mx-auto mt-14 max-w-[1440px] px-5 sm:px-8"
            >
              <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="text-xs tracking-[0.16em] text-[#E2B354]/85">
                    片场数字资产库
                  </div>
                  <h2 className="mt-1.5 font-display text-2xl font-semibold tracking-[0.06em] text-white sm:text-3xl">
                    片场资产库
                  </h2>
                </div>

                {/* Glassmorphic Segmented Pill Tab Bar */}
                <div className="no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl border border-white/[0.1] bg-[#0B0C12]/80 p-1.5 backdrop-blur-xl">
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
                        scope: '全季',
                        count: assets?.scenes.length ?? 0,
                        Icon: Layers,
                      },
                      {
                        id: 'propsAndUi',
                        label: '道具与UI',
                        scope: '全季',
                        count: assets?.propsAndUi.length ?? 0,
                        Icon: ImageIcon,
                      },
                      {
                        id: 'voices',
                        label: '角色音色',
                        scope: '全季',
                        count: assets?.voices.length ?? 0,
                        Icon: Mic,
                      },
                      {
                        id: 'sfx',
                        label: '音效与配乐',
                        scope: '全季',
                        count: assets?.sfx?.length ?? 0,
                        Icon: Music,
                      },
                      {
                        id: 'evidences',
                        label: '确权证物',
                        scope: '全季',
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
                          'inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-medium transition duration-200',
                          active
                            ? 'bg-gradient-to-r from-[#E2B354]/25 to-[#E2B354]/15 text-[#FFF0C2] shadow-[inset_0_1px_0_rgba(255,244,209,0.25)] ring-1 ring-[#E2B354]/45'
                            : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                        )}
                      >
                        <Icon className={cn('h-3.5 w-3.5', active ? 'text-[#E2B354]' : 'text-zinc-400')} />
                        <span>{label}</span>
                        <span
                          className={cn(
                            'hidden rounded-full px-1.5 py-0.5 text-xs md:inline-flex',
                            scope === '本季'
                              ? 'bg-[#E2B354]/15 text-[#F6DFA2]'
                              : 'bg-white/[0.07] text-zinc-400'
                          )}
                        >
                          {scope}
                        </span>
                        <span className="font-mono text-xs tabular-nums opacity-85">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {currentTabItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/[0.14] bg-[#0D0E13]/55 px-6 py-16 text-center text-sm text-zinc-300 backdrop-blur-xl">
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
                        暂无复用音效或配乐文件（剪映预装时将自动以隐藏路标 + 搜索词提示）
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
                  {currentTabItems.map((item) => {
                    const isSfx = assetTab === 'sfx';
                    return (
                      <div
                        key={item.id}
                        className="card-tactile rounded-2xl bg-[#0D0E13]/85 p-4 backdrop-blur-xl"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-3">
                            <div
                              className={cn(
                                'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border',
                                isSfx
                                  ? 'border-teal-400/35 bg-teal-400/15 text-teal-300'
                                  : 'border-sky-400/35 bg-sky-400/15 text-sky-300'
                              )}
                            >
                              {isSfx ? <Music className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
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

                          {/* Subtle Studio Equalizer Ornament */}
                          <div className="flex h-5 items-end gap-0.5 opacity-60" aria-hidden="true">
                            {[0, 0.25, 0.5, 0.15].map((delay, bIdx) => (
                              <span
                                key={bIdx}
                                className={cn(
                                  'w-1 rounded-full',
                                  isSfx ? 'bg-teal-300' : 'bg-sky-300',
                                  !reducedMotion && 'series-eq-bar'
                                )}
                                style={{
                                  height: `${45 + ((bIdx * 23) % 55)}%`,
                                  animationDelay: `${delay}s`,
                                }}
                              />
                            ))}
                          </div>
                        </div>
                        <audio controls preload="none" src={item.url} className="mt-3.5 h-9 w-full" />
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
                  {currentTabItems.map((item) => {
                    const isImg = isImageAsset(item);
                    return (
                      <TactileCard
                        key={item.id}
                        variant="default"
                        maxTiltDeg={4}
                        liftPx={5}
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
                        className="group cursor-pointer rounded-2xl bg-[#0D0E13]/85 backdrop-blur-xl"
                      >
                        <div className="relative aspect-video w-full overflow-hidden rounded-t-[inherit] bg-[#060608]">
                          {item.ext.toLowerCase() === '.pdf' ? (
                            <div className="flex h-full items-center justify-center font-mono text-[13px] text-zinc-300">
                              PDF 证物预览
                            </div>
                          ) : (
                            <img
                              src={item.url}
                              alt={item.name}
                              loading="lazy"
                              className="h-full w-full object-cover transition duration-500 ease-cinema group-hover:scale-[1.06]"
                            />
                          )}
                          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#060608]/65 via-transparent to-transparent opacity-60 transition group-hover:opacity-25" />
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
            </RevealSection>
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
      <AutopilotConfigModal
        open={autopilotConfigOpen}
        project={project}
        season={selectedSeason}
        capabilities={missionSnapshot?.capabilities ?? null}
        onClose={() => setAutopilotConfigOpen(false)}
        onStarted={() => {
          void api
            .getAutopilotSnapshot(projectId)
            .then((snap) => setMissionSnapshot(snap))
            .catch(() => {
              // SSE will push the latest snapshot
            });
          missionPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }}
      />
      <ForceEpisodeModal
        open={Boolean(forceBlock)}
        blockReason={forceBlock?.reason ?? ''}
        onClose={() => setForceBlock(null)}
        onConfirmForce={(reason) => handleCreateNextEpisode(true, reason)}
      />
      <SeasonScreeningDrawer
        open={screeningDrawer.open}
        onClose={() => setScreeningDrawer({ open: false })}
        projectName={project?.name ?? projectId}
        season={selectedSeason}
        initialEpisodeId={screeningDrawer.episodeId ?? monitorEpisodeId}
        initialClipUrl={screeningDrawer.clipUrl}
        loadEpisodeDetail={loadEpisodeDetail}
        getCachedEpisodeDetail={getCachedEpisodeDetail}
        onSelectForMonitor={(epId, url) => void handleSelectForMonitor(epId, url)}
        onOpenFullscreen={(item) => {
          if (!project || !selectedSeason) return;
          setLightbox({
            kind: 'video',
            url: item.clip.url,
            title: `第 ${pad2(item.episodeNumber)} 集 · ${item.shortLabel}`,
            subtitle: `${project.name} · 第 ${pad2(selectedSeason.seasonNumber)} 季 · ${
              item.resolution ? `${item.resolution} 片段` : '片场片段'
            }`,
          });
        }}
        onOpenWorkbench={(epId) => {
          if (!project || !selectedSeason) return;
          navigate(episodeRoute(project.projectId, selectedSeason.seasonId, epId));
        }}
        lightboxOpen={Boolean(lightbox)}
        reducedMotion={reducedMotion}
      />
      <MediaLightbox media={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
};
