import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Film,
  Layers,
  Pause,
  Play,
  Plus,
  Scissors,
  Sparkles,
} from 'lucide-react';
import type { ProjectDetail, ProjectSummary } from '@manju/shared';
import { api } from '../api/client';
import { AgentConfigModal } from '../components/AgentConfigModal';
import { CinematicBackdrop } from '../components/CinematicBackdrop';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { HubAtmosphereCanvas } from '../components/HubAtmosphereCanvas';
import { TactileCard } from '../components/TactileCard';
import { cn, isTypingTarget, pad2 } from '../utils/format';
import { usePrefersReducedMotion } from '../utils/motion';
import { episodeRoute, projectRoute } from '../utils/routes';

interface GenreConcept {
  id: string;
  genre: string;
  enLabel: string;
  tag: string;
  stylePreset: string;
  posterUrl: string;
  accentHex: string;
  glowClass: string;
}

const SLOT_INSPIRATIONS: readonly GenreConcept[] = [
  {
    id: 'ancient-mystery',
    genre: '古风悬疑',
    enLabel: '悬疑志异',
    tag: '奇案 · 反转 · 暗线',
    stylePreset: '暗黑古风悬疑 3D 漫剧',
    posterUrl: '/hub/ancient-mystery.webp',
    accentHex: '#E11D48',
    glowClass: 'from-rose-500/20 via-amber-500/10 to-transparent',
  },
  {
    id: 'cyber-xianxia',
    genre: '赛博修仙',
    enLabel: '未来玄幻',
    tag: '霓虹 · 算力 · 飞升',
    stylePreset: '赛博修仙 3D 漫剧',
    posterUrl: '/hub/cyber-xianxia.webp',
    accentHex: '#38BDF8',
    glowClass: 'from-sky-400/25 via-cyan-500/10 to-transparent',
  },
  {
    id: 'modern-urban',
    genre: '现代都市',
    enLabel: '当代群像',
    tag: '群像 · 修罗场 · 爽感',
    stylePreset: '现代都市群像 3D 漫剧',
    posterUrl: '/hub/modern-urban.webp',
    accentHex: '#F59E0B',
    glowClass: 'from-amber-400/25 via-yellow-500/10 to-transparent',
  },
  {
    id: 'action-donghua',
    genre: '热血国漫',
    enLabel: '高燃动作',
    tag: '羁绊 · 高燃 · 进阶',
    stylePreset: '高燃热血国漫 3D 漫剧',
    posterUrl: '/hub/action-donghua.webp',
    accentHex: '#F97316',
    glowClass: 'from-orange-500/25 via-amber-500/10 to-transparent',
  },
  {
    id: 'folklore-noir',
    genre: '民俗志怪',
    enLabel: '中式诡谈',
    tag: '异闻 · 诡谲 · 东方美学',
    stylePreset: '东方民俗志怪 3D 漫剧',
    posterUrl: '/hub/ancient-mystery.webp',
    accentHex: '#A855F7',
    glowClass: 'from-purple-500/25 via-amber-500/10 to-transparent',
  },
] as const;

type OrbitalSlot =
  | { kind: 'project'; key: string; project: ProjectSummary; projectIndex: number }
  | { kind: 'empty'; key: string; inspiration: GenreConcept };

const SLOT_OFFSETS = [-2, -1, 0, 1, 2] as const;

function compactStyleLabel(raw?: string): string {
  if (!raw) return '3D 漫剧';
  const base = raw.split(/[（(]/)[0]?.trim();
  return base || raw;
}

/** Smooth rAF numeric count-up for bottom dock KPIs */
function useAnimatedNumber(target: number, enabled: boolean): number {
  const [val, setVal] = useState(enabled ? 0 : target);
  const prevRef = useRef(enabled ? 0 : target);

  useEffect(() => {
    if (!enabled) {
      prevRef.current = target;
      setVal(target);
      return;
    }
    const startVal = prevRef.current;
    const diff = target - startVal;
    if (diff === 0) return;
    const startTs = performance.now();
    const duration = 760;
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTs) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = Math.round(startVal + diff * eased);
      setVal(next);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        prevRef.current = target;
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [target, enabled]);

  return val;
}

export const PlatformHubPage: React.FC = () => {
  const navigate = useNavigate();
  const reducedMotion = usePrefersReducedMotion();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createPresetStyle, setCreatePresetStyle] = useState<string | undefined>(undefined);
  const [agentConfigOpen, setAgentConfigOpen] = useState(false);
  const [hoveredSlotKey, setHoveredSlotKey] = useState<string | null>(null);
  const [heroVideoReady, setHeroVideoReady] = useState(false);
  const [heroVideoPaused, setHeroVideoPaused] = useState(false);
  const [brokenPosters, setBrokenPosters] = useState<Record<string, boolean>>({});
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );

  const heroVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isCompactLaptop = viewportWidth < 1440;

  // Damped 3D stage tilt & shared cursor telemetry for atmosphere canvas
  const targetTiltRef = useRef({ rx: 0, ry: 0 });
  const currentTiltRef = useRef({ rx: 0, ry: 0 });
  const stageTiltElRef = useRef<HTMLDivElement | null>(null);
  const cursorRef = useRef({ x: 0, y: 0, vx: 0, vy: 0, active: false });

  // Horizontal swipe / drag gesture to rotate orbital ring
  const dragRef = useRef<{ active: boolean; startX: number; moved: boolean }>({
    active: false,
    startX: 0,
    moved: false,
  });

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

  // Smooth rAF damping loop for 3D stage micro-parallax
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
      cur.rx += (tgt.rx - cur.rx) * 0.075;
      cur.ry += (tgt.ry - cur.ry) * 0.075;
      if (stageTiltElRef.current) {
        stageTiltElRef.current.style.transform = `rotateX(${cur.rx.toFixed(3)}deg) rotateY(${cur.ry.toFixed(3)}deg)`;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  const totalCount = projects.length;

  const stepActive = useCallback(
    (delta: number) => {
      if (totalCount <= 1) return;
      setActiveIndex((prev) => (prev + delta + totalCount) % totalCount);
    },
    [totalCount]
  );

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;

    const prev = cursorRef.current;
    cursorRef.current = {
      x: nx,
      y: ny,
      vx: nx - prev.x,
      vy: ny - prev.y,
      active: true,
    };

    if (!reducedMotion) {
      targetTiltRef.current = {
        rx: -ny * 5.2,
        ry: nx * 6.8,
      };
    }

    if (dragRef.current.active && Math.abs(e.clientX - dragRef.current.startX) > 48) {
      const dir = e.clientX - dragRef.current.startX > 0 ? -1 : 1;
      dragRef.current.startX = e.clientX;
      dragRef.current.moved = true;
      stepActive(dir);
    }
  };

  const handleStageMouseLeave = () => {
    targetTiltRef.current = { rx: 0, ry: 0 };
    cursorRef.current.active = false;
    dragRef.current.active = false;
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragRef.current = { active: true, startX: e.clientX, moved: false };
  };

  const handleStagePointerUp = () => {
    dragRef.current.active = false;
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (totalCount <= 1) return;
    const primaryDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
    if (Math.abs(primaryDelta) > 28) {
      stepActive(primaryDelta > 0 ? 1 : -1);
    }
  };

  // Keyboard shortcuts: ← / → switch project, Enter enters focused project
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (createOpen || agentConfigOpen || isTypingTarget(e.target)) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepActive(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepActive(1);
      } else if (e.key === 'Enter' && projects[activeIndex]) {
        e.preventDefault();
        navigate(projectRoute(projects[activeIndex].projectId));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createOpen, agentConfigOpen, stepActive, projects, activeIndex, navigate]);

  const focusedProject = projects[activeIndex] ?? null;

  useEffect(() => {
    setHeroVideoReady(false);
    setHeroVideoPaused(false);
  }, [focusedProject?.projectId, focusedProject?.heroVideoUrl]);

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

  // Dynamic ambient backdrop + volumetric color accent shift on hover
  const hoveredSlot = useMemo(
    () => orbitalSlots.find((x) => x.slot.key === hoveredSlotKey)?.slot ?? null,
    [orbitalSlots, hoveredSlotKey]
  );

  const activeAccentHex = useMemo(() => {
    if (hoveredSlot?.kind === 'empty') return hoveredSlot.inspiration.accentHex;
    return '#E2B354';
  }, [hoveredSlot]);

  const ambientUrl = useMemo(() => {
    if (hoveredSlot?.kind === 'empty' && !brokenPosters[hoveredSlot.inspiration.id]) {
      return hoveredSlot.inspiration.posterUrl;
    }
    if (hoveredSlot?.kind === 'project') {
      return hoveredSlot.project.heroSceneUrl ?? hoveredSlot.project.coverGallery?.[0] ?? null;
    }
    return focusedProject?.heroSceneUrl ?? focusedProject?.coverGallery?.[0] ?? null;
  }, [hoveredSlot, focusedProject, brokenPosters]);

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

  const animProjects = useAnimatedNumber(platformStats.projectCount, !reducedMotion && !loading);
  const animEpisodes = useAnimatedNumber(platformStats.totalEpisodes, !reducedMotion && !loading);
  const animAssets = useAnimatedNumber(platformStats.totalAssets, !reducedMotion && !loading);
  const animClips = useAnimatedNumber(platformStats.totalClips, !reducedMotion && !loading);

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

  const openCreateWithGenre = (stylePreset?: string) => {
    setCreatePresetStyle(stylePreset);
    setCreateOpen(true);
  };

  const handleProjectCreated = (created: ProjectDetail) => {
    navigate(projectRoute(created.projectId));
  };

  const toggleHeroVideo = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = heroVideoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
      setHeroVideoPaused(false);
    } else {
      el.pause();
      setHeroVideoPaused(true);
    }
  };

  const getSlotGeometry = (offset: number): React.CSSProperties => {
    const abs = Math.abs(offset);
    if (offset === 0) {
      return {
        transform: 'translate3d(-50%, -50%, 96px) rotateY(0deg) scale(1)',
        opacity: 1,
        zIndex: 30,
      };
    }
    const stepX = isCompactLaptop ? 248 : 308;
    const tx = offset * stepX;
    const ty = abs === 1 ? 10 : 22;
    const tz = abs === 1 ? -95 : -215;
    const ry = offset > 0 ? (abs === 1 ? -20 : -32) : abs === 1 ? 20 : 32;
    const scale = abs === 1 ? (isCompactLaptop ? 0.82 : 0.84) : isCompactLaptop ? 0.67 : 0.69;
    const opacity = abs === 1 ? 0.9 : 0.62;
    return {
      transform: `translate3d(calc(-50% + ${tx}px), calc(-50% + ${ty}px), ${tz}px) rotateY(${ry}deg) scale(${scale})`,
      opacity,
      zIndex: abs === 1 ? 20 : 10,
    };
  };

  const heroTitleDisplay =
    hoveredSlot?.kind === 'empty'
      ? `探索新题材 · ${hoveredSlot.inspiration.genre}`
      : focusedProject
      ? focusedProject.name
      : '漫剧全流程可视化片场';

  const heroEyebrowText =
    hoveredSlot?.kind === 'empty'
      ? `${hoveredSlot.inspiration.enLabel} · ${hoveredSlot.inspiration.tag}`
      : focusedProject
      ? `第 ${pad2(focusedProject.currentSeason)} 季 · ${
          focusedProject.orientation === 'portrait' ? '竖屏 9:16' : '横屏 16:9'
        } · ${compactStyleLabel(focusedProject.visualStyle)}`
      : '导演片场 · 星环剧目展台';

  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-[#060608] text-zinc-100">
      {/* Subtle film grain texture */}
      <div className="film-grain" />

      {/* Dynamic Ambient Cinema Backdrop (reacts to hovered/focused card) */}
      <CinematicBackdrop
        src={ambientUrl}
        opacity={0.18}
        blurClass="blur-3xl"
        scaleClass="scale-110"
        transitionMs={700}
        vignette="platform"
      />

      {/* Interactive Volumetric Light Wells, Rotating Astrolabe & 60fps Gold-Dust Canvas */}
      <HubAtmosphereCanvas accentHex={activeAccentHex} cursorRef={cursorRef} />

      {/* Minimal Floating Top Command Bar */}
      <header className="fixed inset-x-0 top-0 z-40 h-16">
        <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between px-6 sm:px-10">
          <div className="hub-reveal-up flex items-center gap-3.5" style={{ animationDelay: '40ms' }}>
            <div className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-[#E2B354]/40 bg-gradient-to-br from-[#E2B354]/20 via-[#151720] to-[#090A0F] text-[#F2D48E] shadow-[0_0_24px_-6px_rgba(226,179,84,0.55)]">
              <Clapperboard className="h-4 w-4" />
            </div>
            <div className="flex items-baseline gap-2.5">
              <span className="font-display text-lg font-semibold tracking-[0.08em] text-white">
                漫剧片场
              </span>
              <span className="hidden items-center gap-1.5 text-xs tracking-[0.14em] text-zinc-400 sm:inline-flex">
                <span>全流程制片台</span>
                <span className="h-1 w-1 rounded-full bg-[#E2B354]/70" />
                <span className="text-[#E2B354]/85">导演中枢</span>
              </span>
            </div>
          </div>

          <div className="hub-reveal-up flex items-center gap-2.5" style={{ animationDelay: '100ms' }}>
            <button
              type="button"
              onClick={() => setAgentConfigOpen(true)}
              className="group inline-flex items-center gap-2 rounded-full border border-white/[0.14] bg-[#0D0E13]/75 px-4 py-2 text-[13px] font-medium text-zinc-100 backdrop-blur-xl transition duration-200 hover:border-[#E2B354]/50 hover:bg-[#141620]/90 hover:text-white active:scale-[0.97]"
            >
              <Sparkles className="h-4 w-4 text-[#EDD08A] transition duration-300 group-hover:rotate-12" />
              <span>AI</span>
              <span className="h-2 w-2 rounded-full bg-[#34D399] shadow-[0_0_10px_rgba(52,211,153,0.85)]" />
            </button>
            <button
              type="button"
              onClick={() => openCreateWithGenre(undefined)}
              className="hub-cta-gold inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#E2B354] via-[#F2D388] to-[#D9A23E] px-4 py-2 text-[13px] font-semibold text-[#060608] shadow-[0_10px_28px_-10px_rgba(226,179,84,0.75)] hover:brightness-110"
            >
              <Plus className="h-4 w-4" />
              <span>新建剧目</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main 3D Orbital Director's Showcase Stage */}
      <main
        className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 pb-20 pt-16"
        onMouseMove={handleStageMouseMove}
        onMouseLeave={handleStageMouseLeave}
        onPointerDown={handleStagePointerDown}
        onPointerUp={handleStagePointerUp}
        onWheel={handleStageWheel}
      >
        {loading ? (
          <div className="flex flex-col items-center gap-4 text-sm tracking-[0.14em] text-zinc-300">
            <div className="relative flex h-12 w-12 items-center justify-center">
              <div className="absolute inset-0 animate-spin rounded-full border border-[#E2B354]/20 border-t-[#E2B354]" />
              <Sparkles className="h-5 w-5 text-[#E2B354]" />
            </div>
            <span>正在唤醒片场星环…</span>
          </div>
        ) : error ? (
          <div className="max-w-md rounded-2xl border border-white/[0.12] bg-[#0D0E13]/90 p-8 text-center shadow-2xl backdrop-blur-xl">
            <AlertTriangle className="mx-auto h-7 w-7 text-[#EF4444]" />
            <h2 className="mt-4 font-display text-xl text-zinc-100">未能连接片场后端</h2>
            <p className="mt-2 text-sm leading-relaxed text-zinc-300">{error}</p>
            <button
              type="button"
              onClick={() => void loadProjects()}
              className="mt-5 rounded-full bg-[#E2B354] px-5 py-2.5 text-sm font-semibold text-[#060608] transition hover:brightness-110 active:scale-[0.97]"
            >
              重新连接
            </button>
          </div>
        ) : (
          <div className="relative flex w-full max-w-[1420px] flex-col items-center">
            {/* Editorial Kinetic Title Header */}
            <div
              className="hub-reveal-up mb-3 flex flex-col items-center text-center"
              style={{ animationDelay: '120ms' }}
            >
              <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.12] bg-[#0D0E13]/80 px-3.5 py-1 font-mono text-xs uppercase tracking-[0.2em] text-zinc-200 shadow-[0_8px_24px_-12px_rgba(0,0,0,0.8)] backdrop-blur-xl transition-colors duration-500">
                <span
                  className="h-2 w-2 rounded-full transition-colors duration-500"
                  style={{
                    backgroundColor: activeAccentHex,
                    boxShadow: `0 0 10px ${activeAccentHex}`,
                  }}
                />
                <span>{heroEyebrowText}</span>
              </div>

              <h1
                key={heroTitleDisplay}
                className={cn(
                  'hub-gold-shimmer-text mt-2.5 font-display font-semibold tracking-[0.08em] transition-all duration-300',
                  isCompactLaptop ? 'text-2xl sm:text-3xl' : 'text-3xl sm:text-4xl'
                )}
              >
                {heroTitleDisplay}
              </h1>

              {/* Sleek non-overlapping studio capability strip */}
              <div className="mt-2 hidden items-center gap-3 text-xs text-zinc-400 sm:inline-flex">
                <span className="inline-flex items-center gap-1.5 text-zinc-300">
                  <Layers className="h-3.5 w-3.5 text-[#E2B354]" />
                  全流程 AI 编排 · 节拍 → 分镜 → 成片
                </span>
                <span className="text-zinc-700">|</span>
                <span className="inline-flex items-center gap-1.5 text-zinc-300">
                  <Scissors className="h-3.5 w-3.5 text-[#5EEAD4]" />
                  剪映多轨草稿直通
                </span>
              </div>
            </div>

            {/* 3D Perspective Orbital Ring */}
            <div
              className={cn(
                'relative w-full select-none',
                isCompactLaptop ? 'h-[390px]' : 'h-[465px]'
              )}
              style={{ perspective: '1500px' }}
            >
              <div
                ref={stageTiltElRef}
                className="relative h-full w-full"
                style={{ transformStyle: 'preserve-3d' }}
              >
                {orbitalSlots.map(({ offset, slot }) => {
                  const isCenter = offset === 0;
                  const floatDelay = `${(offset + 2) * 0.85}s`;
                  const floatDuration = `${6.2 + (Math.abs(offset) % 3) * 0.75}s`;
                  const coverUrl =
                    slot.kind === 'project'
                      ? slot.project.heroSceneUrl ?? slot.project.coverGallery?.[0]
                      : slot.inspiration.posterUrl;
                  const isHovered = hoveredSlotKey === slot.key;

                  return (
                    <div
                      key={slot.key}
                      className="absolute left-1/2 top-1/2 transition-[transform,opacity] duration-500 ease-cinema"
                      style={getSlotGeometry(offset)}
                      onMouseEnter={() => setHoveredSlotKey(slot.key)}
                      onMouseLeave={() =>
                        setHoveredSlotKey((cur) => (cur === slot.key ? null : cur))
                      }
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
                            {/* Ambient gilded floor reflection glow */}
                            {isCenter && (
                              <div className="orbital-floor-glow" aria-hidden="true" />
                            )}

                            <TactileCard
                              variant={isCenter ? 'gold' : 'default'}
                              maxTiltDeg={isCenter ? 6 : 3.5}
                              liftPx={isCenter ? 8 : 6}
                              preserve3d={isCenter}
                              onClick={() => {
                                if (dragRef.current.moved) return;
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
                                isCenter && !reducedMotion && 'hub-hero-rim',
                                isCompactLaptop ? 'h-[358px] w-[282px]' : 'h-[430px] w-[332px]',
                                !isCenter && 'hover:opacity-100'
                              )}
                              innerClassName="flex flex-col justify-end"
                            >
                              {/* Clipped media artwork + live looping video reel + anamorphic sweep */}
                              <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
                                {coverUrl ? (
                                  <img
                                    src={coverUrl}
                                    alt={slot.project.name}
                                    draggable={false}
                                    className={cn(
                                      'absolute inset-0 h-full w-full object-cover object-center transition duration-700 ease-cinema',
                                      isCenter && !slot.project.heroVideoUrl && !reducedMotion && 'animate-hub-ken-burns',
                                      isCenter
                                        ? 'opacity-95 group-hover:scale-[1.04]'
                                        : 'opacity-85 group-hover:opacity-100'
                                    )}
                                  />
                                ) : (
                                  <div className="hero-fallback-bg absolute inset-0" />
                                )}

                                {/* Real looping muted 3D donghua reel on center hero steelbook */}
                                {isCenter && slot.project.heroVideoUrl && !reducedMotion && (
                                  <video
                                    ref={heroVideoRef}
                                    key={slot.project.heroVideoUrl}
                                    src={slot.project.heroVideoUrl}
                                    poster={coverUrl}
                                    autoPlay
                                    muted
                                    loop
                                    playsInline
                                    onCanPlay={() => setHeroVideoReady(true)}
                                    className={cn(
                                      'absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-700',
                                      heroVideoReady ? 'opacity-95' : 'opacity-0'
                                    )}
                                  />
                                )}

                                {/* Anamorphic specular light sweep */}
                                {isCenter && !reducedMotion && <div className="hub-anamorphic-sweep" />}

                                {/* Cinema poster vignette */}
                                <div className="absolute inset-0 bg-gradient-to-t from-[#050508] via-[#060608]/55 to-transparent" />
                                <div className="absolute inset-0 bg-gradient-to-b from-[#060608]/60 via-transparent to-transparent" />
                              </div>

                              {/* Floating top cinema telemetry bar */}
                              <div
                                className={cn(
                                  'absolute inset-x-4 top-4 z-20 flex items-center justify-between gap-2 font-mono text-xs tracking-[0.1em] text-zinc-100',
                                  isCenter && 'tactile-layer-badge'
                                )}
                              >
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#060608]/75 px-2.5 py-0.5 backdrop-blur-md">
                                  {isCenter && slot.project.heroVideoUrl && heroVideoReady && !heroVideoPaused && (
                                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#34D399]" />
                                  )}
                                  第 {pad2(slot.project.currentSeason)} 季
                                </span>

                                <div className="flex items-center gap-1.5">
                                  <span className="rounded-full border border-white/15 bg-[#060608]/75 px-2.5 py-0.5 tabular-nums backdrop-blur-md">
                                    {slot.project.completedEpisodes}/{slot.project.targetEpisodes} 集
                                  </span>
                                  {isCenter && slot.project.heroVideoUrl && !reducedMotion && (
                                    <button
                                      type="button"
                                      onClick={toggleHeroVideo}
                                      title={heroVideoPaused ? '播放片花预览' : '暂停片花预览'}
                                      aria-label={heroVideoPaused ? '播放片花预览' : '暂停片花预览'}
                                      className="flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-[#060608]/80 text-zinc-200 backdrop-blur-md transition hover:border-[#E2B354]/60 hover:text-[#F2D48E]"
                                    >
                                      {heroVideoPaused ? (
                                        <Play className="ml-0.5 h-3 w-3" />
                                      ) : (
                                        <Pause className="h-3 w-3" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Center / Side 3D foreground typography & magnetic CTAs */}
                              <div
                                className={cn(
                                  'relative z-10 p-5',
                                  isCenter && 'tactile-layer-front'
                                )}
                              >
                                {/* Crisp Screen Orientation Spec Badge (横屏 16:9 / 竖屏 9:16) */}
                                <div className="mb-2 flex items-center gap-2">
                                  <span
                                    className={cn(
                                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium backdrop-blur-md',
                                      slot.project.orientation === 'portrait'
                                        ? 'border-[#C084FC]/45 bg-[#060608]/75 text-[#E9D5FF]'
                                        : 'border-[#38BDF8]/40 bg-[#060608]/75 text-[#BAE6FD]'
                                    )}
                                  >
                                    {slot.project.orientation === 'portrait' ? (
                                      <span
                                        className="inline-block h-3.5 w-2 rounded-[2px] border border-current bg-current/15"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <span
                                        className="inline-block h-2.5 w-3.5 rounded-[2px] border border-current bg-current/15"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span>
                                      {slot.project.orientation === 'portrait' ? '竖屏' : '横屏'}
                                    </span>
                                    <span className="font-mono opacity-85">
                                      {slot.project.aspectRatio || (slot.project.orientation === 'portrait' ? '9:16' : '16:9')}
                                    </span>
                                  </span>
                                </div>

                                <h2
                                  className={cn(
                                    'font-display font-semibold leading-tight tracking-[0.05em] text-white',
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
                                  className="mt-1.5 flex items-center gap-1.5 text-[13px] text-zinc-200"
                                  title={slot.project.visualStyle}
                                >
                                  <Film className="h-3.5 w-3.5 shrink-0 text-[#E2B354]" />
                                  <span className="truncate">
                                    {compactStyleLabel(slot.project.visualStyle)} · {slot.project.stats.videoClipCount} 条底片
                                  </span>
                                </p>

                                {/* Glowing hairline season progress */}
                                <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/[0.15]">
                                  <div
                                    className="h-full bg-gradient-to-r from-[#E2B354] via-[#FFF2C6] to-[#E2B354] shadow-[0_0_12px_rgba(226,179,84,0.85)] transition-all duration-700"
                                    style={{
                                      width: `${
                                        slot.project.targetEpisodes > 0
                                          ? Math.max(
                                              6,
                                              Math.min(
                                                100,
                                                Math.round(
                                                  (slot.project.completedEpisodes /
                                                    slot.project.targetEpisodes) *
                                                    100
                                                )
                                              )
                                            )
                                          : 8
                                      }%`,
                                    }}
                                  />
                                </div>

                                {isCenter && (
                                  <div
                                    className="mt-4 flex items-center gap-2"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => navigate(projectRoute(slot.project.projectId))}
                                      className="hub-cta-gold inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-[#E2B354] via-[#F2D388] to-[#D9A23E] px-4 py-2.5 text-sm font-semibold text-[#060608] shadow-[0_12px_28px_-10px_rgba(226,179,84,0.8)] hover:brightness-110"
                                    >
                                      <span>进入剧目主殿</span>
                                      <ArrowRight className="h-4 w-4" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => navigate(getDirectStudioRoute(slot.project))}
                                      className="rounded-full border border-white/[0.22] bg-[#060608]/75 px-3.5 py-2.5 text-sm font-medium text-zinc-100 backdrop-blur-md transition hover:border-[#E2B354]/55 hover:bg-white/[0.15] active:scale-[0.97]"
                                    >
                                      工作台
                                    </button>
                                  </div>
                                )}
                              </div>
                            </TactileCard>
                          </div>
                        ) : (
                          /* Bespoke Concept Art Orbital Genre Creation Card */
                          <TactileCard
                            variant="default"
                            maxTiltDeg={4.5}
                            liftPx={8}
                            onClick={() => {
                              if (dragRef.current.moved) return;
                              openCreateWithGenre(slot.inspiration.stylePreset);
                            }}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openCreateWithGenre(slot.inspiration.stylePreset);
                              }
                            }}
                            className={cn(
                              'group cursor-pointer rounded-2xl bg-[#0D0E13]',
                              isCompactLaptop ? 'h-[358px] w-[282px]' : 'h-[430px] w-[332px]',
                              isHovered && 'ring-1 ring-[#E2B354]/45'
                            )}
                            innerClassName="flex flex-col justify-between"
                          >
                            {/* Bespoke 3:4 theatrical genre artwork with slow Ken Burns motion */}
                            <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
                              {!brokenPosters[slot.inspiration.id] ? (
                                <img
                                  src={slot.inspiration.posterUrl}
                                  alt={slot.inspiration.genre}
                                  draggable={false}
                                  onError={() =>
                                    setBrokenPosters((prev) => ({
                                      ...prev,
                                      [slot.inspiration.id]: true,
                                    }))
                                  }
                                  className={cn(
                                    'absolute inset-0 h-full w-full object-cover object-center transition duration-700 ease-cinema',
                                    !reducedMotion && 'animate-hub-ken-burns',
                                    isHovered
                                      ? 'opacity-95 saturate-110'
                                      : 'opacity-75 saturate-90'
                                  )}
                                  style={{
                                    animationDelay: `${Math.abs(offset) * -4.2}s`,
                                  }}
                                />
                              ) : (
                                <div className="hero-fallback-bg absolute inset-0" />
                              )}

                              {/* Genre accent volumetric veil on hover */}
                              <div
                                className={cn(
                                  'absolute inset-0 bg-gradient-to-tr transition-opacity duration-500',
                                  slot.inspiration.glowClass,
                                  isHovered ? 'opacity-80' : 'opacity-30'
                                )}
                              />

                              {/* Deep cinema readability vignette */}
                              <div className="absolute inset-0 bg-gradient-to-t from-[#050508] via-[#060608]/50 to-transparent" />
                              <div className="absolute inset-0 bg-gradient-to-b from-[#060608]/65 via-transparent to-transparent" />
                            </div>

                            {/* Top concept slot pill (mirrored cleanly on right flank so center card never covers it) */}
                            <div
                              className={cn(
                                'relative z-10 flex items-center justify-between px-4 pt-4',
                                offset > 0 && 'flex-row-reverse'
                              )}
                            >
                              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#060608]/75 px-2.5 py-0.5 font-mono text-xs tracking-[0.12em] text-zinc-200 backdrop-blur-md">
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: slot.inspiration.accentHex }}
                                />
                                筹备剧槽
                              </span>
                              <span className="flex h-8 w-8 items-center justify-center rounded-full border border-white/20 bg-[#060608]/75 text-zinc-200 backdrop-blur-md transition duration-300 group-hover:scale-110 group-hover:border-[#E2B354]/70 group-hover:bg-[#E2B354] group-hover:text-[#060608]">
                                <Plus className="h-4 w-4" />
                              </span>
                            </div>

                            {/* Bottom genre showcase title + hover CTA (bilaterally aligned away from center card) */}
                            <div
                              className={cn(
                                'relative z-10 flex flex-col p-5',
                                offset > 0 ? 'items-end text-right' : 'items-start text-left'
                              )}
                            >
                              <div className="font-mono text-xs uppercase tracking-[0.2em] text-zinc-300">
                                {slot.inspiration.enLabel}
                              </div>
                              <div className="mt-1 font-display text-2xl font-semibold tracking-[0.06em] text-white">
                                {slot.inspiration.genre}
                              </div>
                              <div className="mt-1.5 text-[13px] tracking-[0.05em] text-zinc-300">
                                {slot.inspiration.tag}
                              </div>
                              <div className="mt-3.5 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.07] px-3 py-1.5 text-xs font-medium text-zinc-100 backdrop-blur-md transition duration-300 group-hover:border-[#E2B354]/60 group-hover:bg-[#E2B354]/20 group-hover:text-[#F6DFA2]">
                                <Plus className="h-3.5 w-3.5" />
                                <span>以此题材立项开拍</span>
                              </div>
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
                    className="absolute left-2 top-1/2 z-40 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full border border-white/[0.16] bg-[#0D0E13]/85 text-zinc-200 shadow-2xl backdrop-blur-xl transition hover:border-[#E2B354]/60 hover:text-[#F2D48E] active:scale-95 sm:left-6"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => stepActive(1)}
                    aria-label="下一部剧目"
                    className="absolute right-2 top-1/2 z-40 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full border border-white/[0.16] bg-[#0D0E13]/85 text-zinc-200 shadow-2xl backdrop-blur-xl transition hover:border-[#E2B354]/60 hover:text-[#F2D48E] active:scale-95 sm:right-6"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                </>
              )}
            </div>

            {/* Pagination dots (when multiple dramas exist) */}
            {projects.length > 1 && (
              <div className="mt-2 flex items-center gap-2">
                {projects.map((p, idx) => (
                  <button
                    key={p.projectId}
                    type="button"
                    onClick={() => setActiveIndex(idx)}
                    aria-label={`聚焦 ${p.name}`}
                    className={cn(
                      'h-1.5 rounded-full transition-all duration-300',
                      idx === activeIndex
                        ? 'w-9 bg-[#E2B354] shadow-[0_0_10px_rgba(226,179,84,0.7)]'
                        : 'w-2.5 bg-white/25 hover:bg-white/50'
                    )}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Floating Glassmorphic Cinema Command Dock */}
      <footer className="pointer-events-none fixed inset-x-4 bottom-4 z-30 flex justify-center">
        <div
          className="hub-reveal-up pointer-events-auto flex w-full max-w-[1160px] items-center justify-between gap-4 rounded-2xl border border-white/[0.11] bg-[#0B0C12]/80 px-5 py-2.5 text-[13px] shadow-[0_20px_50px_-18px_rgba(0,0,0,0.95)] backdrop-blur-2xl"
          style={{ animationDelay: '240ms' }}
        >
          <div className="flex items-center gap-5 font-mono tabular-nums text-zinc-300 sm:gap-7">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#E2B354] shadow-[0_0_8px_rgba(226,179,84,0.8)]" />
              剧目 <strong className="ml-0.5 font-semibold text-white">{animProjects}</strong>
            </span>
            <span>
              总集数 <strong className="ml-0.5 font-semibold text-white">{animEpisodes}</strong>
            </span>
            <span className="hidden sm:inline">
              资产 <strong className="ml-0.5 font-semibold text-white">{animAssets}</strong>
            </span>
            <span className="hidden sm:inline">
              底片 <strong className="ml-0.5 font-semibold text-[#34D399]">{animClips}</strong>
            </span>
          </div>

          <div className="hidden items-center gap-2 font-mono text-xs tracking-[0.12em] text-zinc-400 md:flex">
            {projects.length > 1 ? (
              <>
                <kbd className="rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 text-zinc-200">
                  ←/→
                </kbd>
                <span>切换剧目</span>
                <span className="text-zinc-600">·</span>
              </>
            ) : null}
            <kbd className="rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 text-zinc-200">
              ENTER
            </kbd>
            <span>进入剧目主殿</span>
            <span className="text-zinc-600">·</span>
            <span>点击两侧题材海报快速立项</span>
          </div>
        </div>
      </footer>

      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleProjectCreated}
        initialVisualStyle={createPresetStyle}
      />
      <AgentConfigModal
        open={agentConfigOpen}
        onClose={() => setAgentConfigOpen(false)}
      />
    </div>
  );
};
