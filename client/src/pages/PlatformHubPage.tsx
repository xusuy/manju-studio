import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Plus,
  Sparkles,
} from 'lucide-react';
import type { ProjectDetail, ProjectSummary } from '@manju/shared';
import { api } from '../api/client';
import { AgentConfigModal } from '../components/AgentConfigModal';
import { CinematicBackdrop } from '../components/CinematicBackdrop';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { TactileCard } from '../components/TactileCard';
import { cn, isTypingTarget, pad2 } from '../utils/format';
import { usePrefersReducedMotion } from '../utils/motion';
import { episodeRoute, projectRoute } from '../utils/routes';

const SLOT_INSPIRATIONS = [
  { genre: '古风悬疑', tag: '奇案 · 反转 · 暗线' },
  { genre: '赛博修仙', tag: '霓虹 · 算力 · 飞升' },
  { genre: '现代都市', tag: '群像 · 修罗场 · 爽感' },
  { genre: '热血国漫', tag: '羁绊 · 高燃 · 进阶' },
  { genre: '民俗志怪', tag: '异闻 · 诡谲 · 东方美学' },
] as const;

type OrbitalSlot =
  | { kind: 'project'; key: string; project: ProjectSummary; projectIndex: number }
  | { kind: 'empty'; key: string; inspiration: (typeof SLOT_INSPIRATIONS)[number] };

const SLOT_OFFSETS = [-2, -1, 0, 1, 2] as const;

function compactStyleLabel(raw?: string): string {
  if (!raw) return '3D 漫剧';
  const base = raw.split(/[（(]/)[0]?.trim();
  return base || raw;
}

export const PlatformHubPage: React.FC = () => {
  const navigate = useNavigate();
  const reducedMotion = usePrefersReducedMotion();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [agentConfigOpen, setAgentConfigOpen] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isCompactLaptop = viewportWidth < 1440;

  // Smooth damped mouse parallax tilt (±3deg)
  const targetTiltRef = useRef({ rx: 0, ry: 0 });
  const currentTiltRef = useRef({ rx: 0, ry: 0 });
  const stageTiltElRef = useRef<HTMLDivElement | null>(null);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listProjects();
      setProjects(list);
      setActiveIndex((prev) => (list.length === 0 ? 0 : Math.min(prev, list.length - 1)));
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法加载漫剧项目列表');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  // Smooth rAF damping loop for mouse micro-parallax (disabled under prefers-reduced-motion)
  useEffect(() => {
    if (reducedMotion) {
      if (stageTiltElRef.current) {
        stageTiltElRef.current.style.transform = 'rotateX(0deg) rotateY(0deg)';
      }
      return;
    }

    let rafId = 0;
    const tick = () => {
      const cur = currentTiltRef.current;
      const tgt = targetTiltRef.current;
      cur.rx += (tgt.rx - cur.rx) * 0.08;
      cur.ry += (tgt.ry - cur.ry) * 0.08;
      if (stageTiltElRef.current) {
        stageTiltElRef.current.style.transform = `rotateX(${cur.rx.toFixed(3)}deg) rotateY(${cur.ry.toFixed(3)}deg)`;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (reducedMotion) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    // ±3deg damped micro-tilt
    targetTiltRef.current = {
      rx: -ny * 4.5,
      ry: nx * 6,
    };
  };

  const handleStageMouseLeave = () => {
    targetTiltRef.current = { rx: 0, ry: 0 };
  };

  const totalCount = projects.length;

  const stepActive = useCallback(
    (delta: number) => {
      if (totalCount <= 1) return;
      setActiveIndex((prev) => (prev + delta + totalCount) % totalCount);
    },
    [totalCount]
  );

  // Keyboard arrow navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (createOpen || agentConfigOpen || isTypingTarget(e.target)) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepActive(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepActive(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createOpen, agentConfigOpen, stepActive]);

  const focusedProject = projects[activeIndex] ?? null;
  const ambientUrl = focusedProject?.heroSceneUrl ?? focusedProject?.coverGallery?.[0] ?? null;

  // Build exactly 5 orbital slots
  const orbitalSlots = useMemo<Array<{ offset: number; slot: OrbitalSlot }>>(() => {
    if (projects.length === 0) {
      return SLOT_OFFSETS.map((offset, idx) => ({
        offset,
        slot: {
          kind: 'empty',
          key: `empty-${idx}`,
          inspiration: SLOT_INSPIRATIONS[idx % SLOT_INSPIRATIONS.length],
        },
      }));
    }

    if (projects.length >= 5) {
      return SLOT_OFFSETS.map((offset) => {
        const idx = (activeIndex + offset + projects.length) % projects.length;
        const p = projects[idx];
        return {
          offset,
          slot: {
            kind: 'project',
            key: `proj-${p.projectId}-${offset}`,
            project: p,
            projectIndex: idx,
          },
        };
      });
    }

    // Real projects < 5: center active project, arrange other real projects symmetrically around it,
    // fill remaining slots with translucent empty creation slots.
    const slotMap = new Map<number, OrbitalSlot>();
    slotMap.set(0, {
      kind: 'project',
      key: `proj-${projects[activeIndex].projectId}`,
      project: projects[activeIndex],
      projectIndex: activeIndex,
    });

    const preferredOrder = [1, -1, 2, -2];
    const others: Array<{ project: ProjectSummary; idx: number }> = [];
    for (let i = 1; i < projects.length; i++) {
      const idx = (activeIndex + i) % projects.length;
      others.push({ project: projects[idx], idx });
    }

    others.forEach((item, i) => {
      const offset = preferredOrder[i];
      if (offset !== undefined) {
        slotMap.set(offset, {
          kind: 'project',
          key: `proj-${item.project.projectId}`,
          project: item.project,
          projectIndex: item.idx,
        });
      }
    });

    let inspIdx = 0;
    return SLOT_OFFSETS.map((offset) => {
      const existing = slotMap.get(offset);
      if (existing) return { offset, slot: existing };
      const inspiration = SLOT_INSPIRATIONS[inspIdx % SLOT_INSPIRATIONS.length];
      inspIdx += 1;
      return {
        offset,
        slot: {
          kind: 'empty',
          key: `empty-slot-${offset}`,
          inspiration,
        },
      };
    });
  }, [projects, activeIndex]);

  // Platform overview stats
  const platformStats = useMemo(() => {
    let totalEpisodes = 0;
    let totalAssets = 0;
    let totalClips = 0;
    for (const p of projects) {
      for (const s of p.seasons) {
        totalEpisodes += s.episodes.length;
      }
      totalAssets +=
        p.stats.characterCount +
        p.stats.propAndUiCount +
        p.stats.sceneCount +
        p.stats.voiceCount +
        p.stats.evidenceCount;
      totalClips += p.stats.videoClipCount;
    }
    return {
      projectCount: projects.length,
      totalEpisodes,
      totalAssets,
      totalClips,
    };
  }, [projects]);

  const getDirectStudioRoute = (p: ProjectSummary): string => {
    const season =
      p.seasons.find((s) => s.seasonNumber === p.currentSeason) ??
      p.seasons[p.seasons.length - 1];
    const ep = season?.episodes[season.episodes.length - 1];
    if (season && ep) {
      return episodeRoute(p.projectId, season.seasonId, ep.episodeId);
    }
    return projectRoute(p.projectId);
  };

  const handleProjectCreated = (created: ProjectDetail) => {
    navigate(projectRoute(created.projectId));
  };

  const getSlotGeometry = (offset: number): React.CSSProperties => {
    const abs = Math.abs(offset);
    if (offset === 0) {
      return {
        transform: 'translate3d(-50%, -50%, 84px) rotateY(0deg) scale(1)',
        opacity: 1,
        zIndex: 30,
      };
    }
    const stepX = isCompactLaptop ? 215 : 265;
    const tx = offset * stepX;
    const tz = abs === 1 ? -90 : -195;
    const ry = offset > 0 ? (abs === 1 ? -20 : -30) : abs === 1 ? 20 : 30;
    const scale = abs === 1 ? (isCompactLaptop ? 0.84 : 0.86) : isCompactLaptop ? 0.7 : 0.72;
    const opacity = abs === 1 ? 0.82 : 0.52;
    return {
      transform: `translate3d(calc(-50% + ${tx}px), -50%, ${tz}px) rotateY(${ry}deg) scale(${scale})`,
      opacity,
      zIndex: abs === 1 ? 20 : 10,
    };
  };

  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-[#060608] text-zinc-100">
      {/* Subtle film grain overlay */}
      <div className="film-grain" />

      {/* Dynamic Ambient Backdrop (~14% + heavy blur + radial vignette) */}
      <CinematicBackdrop
        src={ambientUrl}
        opacity={0.14}
        blurClass="blur-3xl"
        scaleClass="scale-110"
        transitionMs={600}
        vignette="platform"
      />

      {/* Minimal 56px Transparent Floating Top Bar */}
      <header className="fixed inset-x-0 top-0 z-40 h-14">
        <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between px-6 sm:px-10">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2B354]/30 bg-[#E2B354]/[0.08] text-[#E2B354]">
              <Clapperboard className="h-4 w-4" />
            </div>
            <div className="flex items-baseline gap-2.5">
              <span className="font-display text-base font-semibold tracking-[0.06em] text-zinc-100">
                漫剧片场
              </span>
              <span className="hidden font-mono text-xs uppercase tracking-[0.2em] text-zinc-400 sm:inline">
                Manju Studio
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setAgentConfigOpen(true)}
              className="inline-flex items-center gap-2 rounded-full border border-white/[0.14] bg-white/[0.05] px-4 py-2 text-[13px] font-medium text-zinc-100 backdrop-blur-md transition duration-200 hover:border-[#E2B354]/45 hover:bg-white/[0.09] hover:text-white"
            >
              <Sparkles className="h-4 w-4 text-[#EDD08A]" />
              <span>AI</span>
              <span className="h-1.5 w-1.5 rounded-full bg-[#34D399] shadow-[0_0_8px_rgba(52,211,153,0.75)]" />
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#E2B354] px-4 py-2 text-[13px] font-semibold text-[#060608] transition duration-200 hover:brightness-110"
            >
              <Plus className="h-4 w-4" />
              <span>新建剧目</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main 3D Orbital Floating Stage */}
      <main
        className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 pb-16 pt-20"
        onMouseMove={handleStageMouseMove}
        onMouseLeave={handleStageMouseLeave}
      >
        {loading ? (
          <div className="flex flex-col items-center gap-3 text-sm tracking-[0.12em] text-zinc-300">
            <div className="h-6 w-6 animate-spin rounded-full border border-white/15 border-t-[#E2B354]" />
            <span>正在唤醒片场星环…</span>
          </div>
        ) : error ? (
          <div className="max-w-md rounded-2xl border border-white/[0.1] bg-[#0D0E13]/90 p-8 text-center backdrop-blur-xl">
            <AlertTriangle className="mx-auto h-7 w-7 text-[#EF4444]" />
            <h2 className="mt-4 font-display text-xl text-zinc-100">未能连接片场后端</h2>
            <p className="mt-2 text-sm leading-relaxed text-zinc-300">{error}</p>
            <button
              type="button"
              onClick={() => void loadProjects()}
              className="mt-5 rounded-full bg-[#E2B354] px-5 py-2.5 text-sm font-semibold text-[#060608] transition hover:brightness-110"
            >
              重新连接
            </button>
          </div>
        ) : (
          <div className="relative flex w-full max-w-[1380px] flex-col items-center">
            {/* Eyebrow */}
            <div
              className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/[0.1] bg-[#0D0E13]/75 px-3.5 py-1 font-mono text-xs uppercase tracking-[0.18em] text-zinc-300 backdrop-blur-md"
              title={focusedProject?.visualStyle}
            >
              {focusedProject ? (
                <>
                  <span className="text-[#E2B354]">SEASON {pad2(focusedProject.currentSeason)}</span>
                  <span className="text-zinc-600">·</span>
                  <span>{compactStyleLabel(focusedProject.visualStyle)}</span>
                </>
              ) : (
                'ORBITAL SHOWCASE · 筹备星环'
              )}
            </div>

            {/* 3D Perspective Stage */}
            <div
              className={cn(
                'relative w-full select-none',
                isCompactLaptop ? 'h-[400px]' : 'h-[470px]'
              )}
              style={{ perspective: '1400px' }}
            >
              <div
                ref={stageTiltElRef}
                className="relative h-full w-full"
                style={{ transformStyle: 'preserve-3d' }}
              >
                {orbitalSlots.map(({ offset, slot }) => {
                  const isCenter = offset === 0;
                  const floatDelay = `${(offset + 2) * 0.9}s`;
                  const floatDuration = `${6.5 + (Math.abs(offset) % 3) * 0.7}s`;
                  const coverUrl =
                    slot.kind === 'project'
                      ? slot.project.heroSceneUrl ?? slot.project.coverGallery?.[0]
                      : undefined;

                  return (
                    <div
                      key={slot.key}
                      className="absolute left-1/2 top-1/2 transition-[transform,opacity] duration-500 ease-cinema"
                      style={getSlotGeometry(offset)}
                    >
                      <div
                        className={cn(!reducedMotion && 'animate-orbital-float')}
                        style={
                          !reducedMotion
                            ? { animationDelay: floatDelay, animationDuration: floatDuration }
                            : undefined
                        }
                      >
                        {slot.kind === 'project' ? (
                          <div className="relative">
                            {/* Ambient pedestal floor glow under center focused poster */}
                            {isCenter && (
                              <div className="orbital-floor-glow" aria-hidden="true" />
                            )}
                            <TactileCard
                              variant={isCenter ? 'gold' : 'default'}
                              maxTiltDeg={isCenter ? 5 : 3}
                              liftPx={isCenter ? 6 : 5}
                              preserve3d={isCenter}
                              onClick={() => {
                                if (isCenter) {
                                  navigate(projectRoute(slot.project.projectId));
                                } else {
                                  setActiveIndex(slot.projectIndex);
                                }
                              }}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  if (isCenter) {
                                    navigate(projectRoute(slot.project.projectId));
                                  } else {
                                    setActiveIndex(slot.projectIndex);
                                  }
                                }
                              }}
                              className={cn(
                                'group cursor-pointer rounded-2xl bg-[#0D0E13]',
                                isCompactLaptop ? 'h-[360px] w-[280px]' : 'h-[420px] w-[320px]',
                                !isCenter && 'hover:opacity-100'
                              )}
                              innerClassName="flex flex-col justify-end"
                            >
                              {/* Clipped artwork & vignette container (keeps translateZ layers truly 3D) */}
                              <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
                                {coverUrl ? (
                                  <img
                                    src={coverUrl}
                                    alt={slot.project.name}
                                    draggable={false}
                                    className={cn(
                                      'absolute inset-0 h-full w-full object-cover object-center transition duration-500 ease-cinema',
                                      isCenter
                                        ? 'opacity-95 group-hover:scale-[1.03]'
                                        : 'opacity-80 group-hover:opacity-95'
                                    )}
                                  />
                                ) : (
                                  <div className="hero-fallback-bg absolute inset-0" />
                                )}

                                {/* Poster Vignette (mid layer) */}
                                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#060608]/95 via-[#060608]/50 to-transparent" />
                                <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#060608]/50 via-transparent to-transparent" />
                              </div>

                              {/* Subtle top badge (floating layer with dark scrim for high contrast) */}
                              <div
                                className={cn(
                                  'absolute inset-x-4 top-4 z-10 flex items-center justify-between font-mono text-xs tracking-[0.1em] text-zinc-100',
                                  isCenter && 'tactile-layer-badge'
                                )}
                              >
                                <span className="rounded-full border border-white/15 bg-[#060608]/75 px-2.5 py-0.5 backdrop-blur-md">
                                  S{pad2(slot.project.currentSeason)}
                                </span>
                                <span className="rounded-full border border-white/15 bg-[#060608]/75 px-2.5 py-0.5 tabular-nums backdrop-blur-md">
                                  {slot.project.completedEpisodes}/{slot.project.targetEpisodes} EP
                                </span>
                              </div>

                              {/* Center/Side typography (floating 18px layer on center poster) */}
                              <div
                                className={cn(
                                  'relative z-10 p-5',
                                  isCenter && 'tactile-layer-front'
                                )}
                              >
                                <h2
                                  className={cn(
                                    'font-display font-semibold leading-tight tracking-[0.04em] text-white',
                                    isCenter
                                      ? isCompactLaptop
                                        ? 'text-2xl'
                                        : 'text-3xl'
                                      : 'text-xl'
                                  )}
                                >
                                  {slot.project.name}
                                </h2>
                                <p
                                  className="mt-1.5 line-clamp-1 text-[13px] text-zinc-200"
                                  title={slot.project.visualStyle}
                                >
                                  {compactStyleLabel(slot.project.visualStyle)} · {slot.project.stats.videoClipCount} 条底片
                                </p>

                                {/* Hairline progress */}
                                <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/[0.14]">
                                  <div
                                    className="h-full bg-[#E2B354] shadow-[0_0_8px_rgba(226,179,84,0.65)]"
                                    style={{
                                      width: `${
                                        slot.project.targetEpisodes > 0
                                          ? Math.min(
                                              100,
                                              Math.round(
                                                (slot.project.completedEpisodes /
                                                  slot.project.targetEpisodes) *
                                                  100
                                              )
                                            )
                                          : 0
                                      }%`,
                                    }}
                                  />
                                </div>

                                {/* Center dual CTAs */}
                                {isCenter && (
                                  <div
                                    className="mt-4 flex items-center gap-2"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => navigate(projectRoute(slot.project.projectId))}
                                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[#E2B354] px-4 py-2.5 text-sm font-semibold text-[#060608] shadow-[0_8px_20px_-8px_rgba(226,179,84,0.65)] transition hover:brightness-110"
                                    >
                                      进入剧目主殿
                                      <ArrowRight className="h-4 w-4" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => navigate(getDirectStudioRoute(slot.project))}
                                      className="rounded-full border border-white/[0.2] bg-[#060608]/70 px-3.5 py-2.5 text-sm font-medium text-zinc-100 backdrop-blur-md transition hover:border-white/40 hover:bg-white/[0.15]"
                                    >
                                      工作台
                                    </button>
                                  </div>
                                )}
                              </div>
                            </TactileCard>
                          </div>
                        ) : (
                          /* Empty Frosted Glass Tactile Creation Slot */
                          <TactileCard
                            variant="default"
                            maxTiltDeg={3.5}
                            liftPx={5}
                            onClick={() => setCreateOpen(true)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setCreateOpen(true);
                              }
                            }}
                            className={cn(
                              'group cursor-pointer rounded-2xl bg-[#0D0E13]/65 backdrop-blur-xl',
                              isCompactLaptop ? 'h-[360px] w-[280px]' : 'h-[420px] w-[320px]',
                              isCenter && 'bg-[#0D0E13]/80'
                            )}
                            innerClassName="flex flex-col items-center justify-center px-6 text-center"
                          >
                            {/* Subtle breathing inner halo */}
                            <div
                              className={cn(
                                'pointer-events-none absolute h-44 w-44 rounded-full bg-[#E2B354]/[0.08] blur-3xl',
                                !reducedMotion && 'animate-slot-glow'
                              )}
                            />
                            <div className="relative z-10 flex h-12 w-12 items-center justify-center rounded-full border border-white/[0.18] bg-white/[0.06] text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition duration-300 group-hover:scale-105 group-hover:border-[#E2B354]/55 group-hover:text-[#E2B354]">
                              <Plus className="h-5 w-5" />
                            </div>
                            <div className="relative z-10 mt-5 font-mono text-[13px] uppercase tracking-[0.18em] text-zinc-300 transition group-hover:text-[#E2B354]">
                              筹备新剧槽
                            </div>
                            <div className="relative z-10 mt-2 font-display text-lg font-semibold tracking-[0.06em] text-zinc-100 group-hover:text-white">
                              {slot.inspiration.genre}
                            </div>
                            <div className="relative z-10 mt-2 text-[13px] tracking-[0.06em] text-zinc-300">
                              {slot.inspiration.tag}
                            </div>
                          </TactileCard>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Left / Right Orbit Switchers */}
              {projects.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => stepActive(-1)}
                    aria-label="上一部剧目"
                    className="absolute left-2 top-1/2 z-40 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/[0.14] bg-[#0D0E13]/80 text-zinc-200 backdrop-blur-md transition hover:border-[#E2B354]/50 hover:text-[#E2B354] sm:left-6"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => stepActive(1)}
                    aria-label="下一部剧目"
                    className="absolute right-2 top-1/2 z-40 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/[0.14] bg-[#0D0E13]/80 text-zinc-200 backdrop-blur-md transition hover:border-[#E2B354]/50 hover:text-[#E2B354] sm:right-6"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                </>
              )}
            </div>

            {/* Focused project caption + pagination dots */}
            {focusedProject && (
              <div className="mt-2 max-w-2xl truncate text-center text-sm text-zinc-300">
                当前聚焦：<strong className="font-medium text-zinc-100">{focusedProject.name}</strong>
                <span className="mx-2 text-zinc-600">·</span>
                <span>已完成 {focusedProject.completedEpisodes}/{focusedProject.targetEpisodes} 集</span>
                <span className="mx-2 text-zinc-600">·</span>
                <span>{focusedProject.stats.videoClipCount} 条底片</span>
              </div>
            )}

            {projects.length > 1 && (
              <div className="mt-3 flex items-center gap-2">
                {projects.map((p, idx) => (
                  <button
                    key={p.projectId}
                    type="button"
                    onClick={() => setActiveIndex(idx)}
                    aria-label={`聚焦 ${p.name}`}
                    className={cn(
                      'h-1.5 rounded-full transition-all duration-300',
                      idx === activeIndex
                        ? 'w-8 bg-[#E2B354]'
                        : 'w-2.5 bg-white/25 hover:bg-white/45'
                    )}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Bottom Minimal Single-Row Platform Summary Strip */}
      <footer className="fixed inset-x-0 bottom-0 z-30 border-t border-white/[0.08] bg-[#060608]/80 backdrop-blur-md">
        <div className="mx-auto flex h-12 max-w-[1440px] items-center justify-between gap-4 px-6 text-[13px] sm:px-10">
          <div className="flex items-center gap-6 font-mono tabular-nums text-zinc-300">
            <span>
              剧目 <strong className="ml-1 font-medium text-zinc-100">{platformStats.projectCount}</strong>
            </span>
            <span>
              总集数 <strong className="ml-1 font-medium text-zinc-100">{platformStats.totalEpisodes}</strong>
            </span>
            <span className="hidden sm:inline">
              资产 <strong className="ml-1 font-medium text-zinc-100">{platformStats.totalAssets}</strong>
            </span>
            <span className="hidden sm:inline">
              底片 <strong className="ml-1 font-medium text-[#34D399]">{platformStats.totalClips}</strong>
            </span>
          </div>
          <div className="hidden font-mono text-xs tracking-[0.14em] text-zinc-400 md:block">
            {projects.length > 1 ? '← / → 切换剧目 · ENTER 进入主殿' : 'ENTER 进入剧目主殿 · 点击两侧筹备槽新建剧目'}
          </div>
        </div>
      </footer>

      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleProjectCreated}
      />
      <AgentConfigModal
        open={agentConfigOpen}
        onClose={() => setAgentConfigOpen(false)}
      />
    </div>
  );
};
