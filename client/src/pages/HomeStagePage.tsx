import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  Clapperboard,
  Film,
  Image as ImageIcon,
  Layers,
  MapPin,
  Mic,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type {
  MediaAssetItem,
  ProjectAssetsPayload,
  ProjectDetail,
  ProjectSummary,
} from '@manju/shared';
import { ApiError, api } from '../api/client';
import { AgentConfigModal } from '../components/AgentConfigModal';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { ForceEpisodeModal } from '../components/ForceEpisodeModal';
import { MediaLightbox, type LightboxMedia } from '../components/MediaLightbox';
import { useToast } from '../components/Toast';
import { cn, formatBytes, getStepStatusMeta, pad2 } from '../utils/format';

type AssetTab = 'scenes' | 'propsAndUi' | 'voices' | 'evidences';

export const HomeStagePage: React.FC = () => {
  const navigate = useNavigate();
  const { pushToast } = useToast();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [assets, setAssets] = useState<ProjectAssetsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [assetTab, setAssetTab] = useState<AssetTab>('scenes');
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [agentConfigOpen, setAgentConfigOpen] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxMedia | null>(null);
  const [forceBlock, setForceBlock] = useState<{
    seasonId: string;
    reason: string;
  } | null>(null);

  const loadProjects = useCallback(async (preferId?: string) => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listProjects();
      setProjects(list);
      if (list.length === 0) {
        setSelectedId(null);
        setProject(null);
        setAssets(null);
      } else {
        const targetId =
          preferId && list.some((p) => p.projectId === preferId)
            ? preferId
            : list[0].projectId;
        setSelectedId(targetId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法加载漫剧项目列表');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    Promise.all([api.getProject(selectedId), api.getProjectAssets(selectedId)])
      .then(([detail, assetPayload]) => {
        if (cancelled) return;
        setProject(detail);
        setAssets(assetPayload);
      })
      .catch((err) => {
        if (cancelled) return;
        pushToast({
          tone: 'error',
          title: '加载剧目详情失败',
          description: err instanceof Error ? err.message : '请稍后重试',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, pushToast]);

  const currentSeason = useMemo(() => {
    if (!project || project.seasons.length === 0) return null;
    return (
      project.seasons.find((s) => s.seasonNumber === project.currentSeason) ??
      project.seasons[project.seasons.length - 1]
    );
  }, [project]);

  const currentEpisode = useMemo(() => {
    if (!currentSeason || currentSeason.episodes.length === 0) return null;
    return currentSeason.episodes[currentSeason.episodes.length - 1];
  }, [currentSeason]);

  const allEpisodes = useMemo(() => {
    if (!project) return [];
    return project.seasons.flatMap((season) =>
      season.episodes.map((ep) => ({
        seasonId: season.seasonId,
        seasonNumber: season.seasonNumber,
        seasonTitle: season.title,
        ...ep,
      }))
    );
  }, [project]);

  const progressPct = useMemo(() => {
    if (!project || project.targetEpisodes <= 0) return 0;
    return Math.min(
      100,
      Math.round((project.completedEpisodes / project.targetEpisodes) * 100)
    );
  }, [project]);

  const handleEnterStudio = () => {
    if (!project || !currentSeason || !currentEpisode) {
      pushToast({ tone: 'warn', title: '当前项目暂无可打开的剧集' });
      return;
    }
    navigate(
      `/project/${encodeURIComponent(project.projectId)}/season/${encodeURIComponent(
        currentSeason.seasonId
      )}/episode/${encodeURIComponent(currentEpisode.episodeId)}`
    );
  };

  const handleCreateNextEpisode = async (force?: boolean, reason?: string) => {
    if (!project || !currentSeason) return;
    try {
      const ep = await api.createNextEpisode(
        project.projectId,
        currentSeason.seasonId,
        force ? { force: true, reason } : undefined
      );
      pushToast({
        tone: 'success',
        title: `已开启新剧集 ${ep.episodeKey}`,
        description: ep.title,
      });
      navigate(
        `/project/${encodeURIComponent(project.projectId)}/season/${encodeURIComponent(
          ep.seasonId
        )}/episode/${encodeURIComponent(ep.episodeId)}`
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STEP_GATE_BLOCKED') {
        setForceBlock({
          seasonId: currentSeason.seasonId,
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

  const currentTabItems: MediaAssetItem[] = useMemo(() => {
    if (!assets) return [];
    switch (assetTab) {
      case 'scenes':
        return assets.scenes;
      case 'propsAndUi':
        return assets.propsAndUi;
      case 'voices':
        return assets.voices;
      case 'evidences':
        return assets.evidences;
      default:
        return [];
    }
  }, [assets, assetTab]);

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      {/* Top frosted glass navbar */}
      <header className="fixed inset-x-0 top-0 z-40 border-b border-white/[0.08] bg-[#09090B]/70 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-5 sm:px-8">
          <div className="flex min-w-0 items-center gap-4">
            {/* Brand */}
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5A93C]/40 bg-[#E5A93C]/15 text-[#E5A93C]">
                <Clapperboard className="h-4 w-4" />
              </div>
              <div className="hidden sm:block">
                <div className="text-[13px] font-semibold tracking-wide text-zinc-100">
                  漫剧片场
                </div>
                <div className="font-mono text-xs uppercase tracking-[0.16em] text-zinc-400">
                  Manju Studio
                </div>
              </div>
            </div>

            <div className="h-5 w-px bg-white/[0.08]" />

            {/* Project Switcher */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setProjectMenuOpen((v) => !v)}
                className="flex max-w-[220px] items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:bg-white/[0.07]"
              >
                <Film className="h-3.5 w-3.5 shrink-0 text-[#E5A93C]" />
                <span className="truncate">{project?.name ?? '选择漫剧项目'}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              </button>
              {projectMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setProjectMenuOpen(false)}
                  />
                  <div className="animate-cinema-in absolute left-0 z-20 mt-1.5 w-64 rounded-xl border border-white/[0.1] bg-[#181920] p-1.5 shadow-cinema-card">
                    {projects.length === 0 ? (
                      <div className="px-3 py-2 text-xs text-zinc-400">暂无项目</div>
                    ) : (
                      projects.map((p) => (
                        <button
                          key={p.projectId}
                          type="button"
                          onClick={() => {
                            setSelectedId(p.projectId);
                            setProjectMenuOpen(false);
                          }}
                          className={cn(
                            'flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition',
                            p.projectId === selectedId
                              ? 'bg-[#E5A93C]/15 text-[#F3C363]'
                              : 'text-zinc-300 hover:bg-white/[0.05]'
                          )}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium">{p.name}</div>
                            <div className="mt-0.5 font-mono text-xs text-zinc-400">
                              S{pad2(p.currentSeason)} · {p.completedEpisodes}/{p.targetEpisodes} 集
                            </div>
                          </div>
                          {p.projectId === selectedId && (
                            <span className="h-1.5 w-1.5 rounded-full bg-[#E5A93C]" />
                          )}
                        </button>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#09090B] transition hover:brightness-110"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">新建漫剧项目</span>
              <span className="sm:hidden">新建</span>
            </button>
            <button
              type="button"
              onClick={() => setAgentConfigOpen(true)}
              className="inline-flex items-center gap-2 rounded-full border border-white/[0.14] bg-white/[0.05] px-3.5 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-[#E2B354]/45 hover:bg-white/[0.09] hover:text-white"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#EDD08A]" />
              <span className="hidden sm:inline">AI</span>
              <span className="h-1.5 w-1.5 rounded-full bg-[#34D399]" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      {loading ? (
        <div className="flex min-h-screen items-center justify-center pt-14">
          <div className="flex flex-col items-center gap-3 text-xs text-zinc-400">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-white/10 border-t-[#E5A93C]" />
            正在点亮片场主舞台…
          </div>
        </div>
      ) : error ? (
        <div className="flex min-h-screen items-center justify-center px-6 pt-14">
          <div className="max-w-md rounded-xl border border-[#EF4444]/35 bg-[#181920] p-6 text-center shadow-cinema-card">
            <AlertTriangle className="mx-auto h-8 w-8 text-[#EF4444]" />
            <h2 className="mt-3 text-sm font-semibold text-zinc-100">未能连接片场后端</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">{error}</p>
            <button
              type="button"
              onClick={() => void loadProjects()}
              className="mt-4 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#09090B] transition hover:brightness-110"
            >
              重新连接
            </button>
          </div>
        </div>
      ) : !project ? (
        <div className="hero-fallback-bg flex min-h-screen flex-col items-center justify-center px-6 pt-14 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#E5A93C]/35 bg-[#E5A93C]/10 text-[#E5A93C]">
            <Clapperboard className="h-7 w-7" />
          </div>
          <h1 className="mt-5 text-2xl font-semibold tracking-tight text-zinc-50">
            欢迎来到漫剧片场
          </h1>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-zinc-400">
            当前工作区还没有挂载漫剧项目。创建首个项目后即可体验 5 步渐进式节拍、剧本质检、分镜、视频与后期流水线。
          </p>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#E5A93C] px-5 py-2.5 text-sm font-semibold text-[#09090B] shadow-amber-glow transition hover:brightness-110"
          >
            <Plus className="h-4 w-4" />
            新建漫剧项目
          </button>
        </div>
      ) : (
        <main className="pb-16">
          {/* Full-bleed Cinema Hero Stage (~72vh) */}
          <section className="relative flex min-h-[540px] h-[72vh] max-h-[760px] w-full items-end overflow-hidden pt-14">
            {/* Backdrop image or dark-gold fallback */}
            {project.heroSceneUrl ? (
              <img
                src={project.heroSceneUrl}
                alt={project.name}
                className="absolute inset-0 h-full w-full scale-[1.01] object-cover object-center"
              />
            ) : (
              <div className="hero-fallback-bg absolute inset-0" />
            )}

            {/* Multi-layer cinematic vignette */}
            <div className="hero-vignette-x absolute inset-0" />
            <div className="hero-vignette-y absolute inset-0" />
            {/* Subtle top amber rim glow */}
            <div className="pointer-events-none absolute -top-24 left-1/4 h-72 w-[520px] rounded-full bg-[#E5A93C]/[0.06] blur-3xl" />

            <div className="relative z-10 mx-auto flex w-full max-w-[1440px] flex-col justify-between gap-8 px-5 pb-12 sm:px-8 lg:flex-row lg:items-end">
              {/* Left Hero Info */}
              <div className="max-w-2xl animate-cinema-in">
                <div className="inline-flex items-center gap-2 rounded-full border border-[#E5A93C]/35 bg-[#09090B]/60 px-3 py-1 backdrop-blur-md">
                  <Sparkles className="h-3.5 w-3.5 text-[#E5A93C]" />
                  <span className="text-[13px] font-medium tracking-wide text-[#F3C363]">
                    {project.visualStyle}
                  </span>
                </div>

                <h1 className="mt-4 text-4xl font-bold tracking-tight text-white sm:text-5xl lg:text-6xl">
                  {project.name}
                </h1>

                {/* Season / Episode progress bar */}
                <div className="mt-5 max-w-md">
                  <div className="flex items-center justify-between text-xs text-zinc-300">
                    <span>
                      第 <span className="font-mono tabular-nums">{pad2(project.currentSeason)}</span> 季
                      {currentSeason ? ` · ${currentSeason.title}` : ''}
                    </span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      已完成 {project.completedEpisodes} / {project.targetEpisodes} 集 ({progressPct}%)
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/15">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#E5A93C] to-[#F3C363] transition-all duration-500"
                      style={{ width: `${Math.max(progressPct, project.completedEpisodes > 0 ? 3 : 0)}%` }}
                    />
                  </div>
                </div>

                {/* Next episode hook from ledger */}
                {project.nextEpisodeHook &&
                  (project.nextEpisodeHook.situation ||
                    project.nextEpisodeHook.location ||
                    project.nextEpisodeHook.time) && (
                    <div className="mt-5 max-w-xl rounded-xl border border-white/[0.1] bg-[#111216]/75 p-3.5 backdrop-blur-md">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-medium uppercase tracking-wider text-[#E5A93C]">
                        <span>下集开场无缝衔接</span>
                        {project.nextEpisodeHook.location && (
                          <span className="inline-flex items-center gap-1 rounded bg-white/[0.06] px-1.5 py-0.5 font-normal normal-case text-zinc-300">
                            <MapPin className="h-3 w-3 text-[#E5A93C]" />
                            {project.nextEpisodeHook.location}
                          </span>
                        )}
                        {project.nextEpisodeHook.time && (
                          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono font-normal normal-case text-zinc-300">
                            {project.nextEpisodeHook.time}
                          </span>
                        )}
                      </div>
                      {project.nextEpisodeHook.situation && (
                        <p className="mt-1.5 text-[13px] leading-relaxed text-zinc-200">
                          {project.nextEpisodeHook.situation}
                        </p>
                      )}
                    </div>
                  )}

                {/* Dual primary CTAs */}
                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleEnterStudio}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#E5A93C] px-5 py-2.5 text-sm font-semibold text-[#09090B] shadow-amber-glow transition duration-200 hover:brightness-110"
                  >
                    进入当前工作台
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCreateNextEpisode()}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-[#111216]/60 px-5 py-2.5 text-sm font-medium text-zinc-100 backdrop-blur-md transition duration-200 hover:border-white/35 hover:bg-white/10"
                  >
                    <Plus className="h-4 w-4 text-[#E5A93C]" />
                    开启下一集
                  </button>
                </div>
              </div>

              {/* Bottom-right PiP Video Preview Card */}
              {project.heroVideoUrl && (
                <button
                  type="button"
                  onClick={() =>
                    setLightbox({
                      kind: 'video',
                      url: project.heroVideoUrl!,
                      title: project.heroVideoName ?? '片场底片预览',
                      subtitle: `${project.name} · 1080P 成片底片`,
                    })
                  }
                  className="group relative w-full max-w-[300px] shrink-0 overflow-hidden rounded-xl border border-white/15 bg-[#111216]/90 text-left shadow-cinema-card backdrop-blur-md transition duration-200 hover:border-[#E5A93C]/50"
                >
                  <div className="flex items-center justify-between border-b border-white/[0.08] px-3 py-1.5 font-mono text-xs text-zinc-300">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
                      MONITOR · LIVE
                    </span>
                    <span>点击有声全屏</span>
                  </div>
                  <div className="relative aspect-video w-full bg-black">
                    <video
                      src={project.heroVideoUrl}
                      muted
                      loop
                      autoPlay
                      playsInline
                      className="h-full w-full object-cover opacity-85 transition duration-200 group-hover:scale-[1.03] group-hover:opacity-100"
                    />
                    <div className="absolute inset-0 flex items-center justify-center bg-black/25 transition group-hover:bg-black/10">
                      <div className="flex h-11 w-11 items-center justify-center rounded-full border border-white/30 bg-[#09090B]/65 text-[#E5A93C] backdrop-blur-sm transition group-hover:scale-105">
                        <Play className="ml-0.5 h-5 w-5 fill-current" />
                      </div>
                    </div>
                  </div>
                  <div className="truncate px-3 py-2 font-mono text-xs text-zinc-200">
                    {project.heroVideoName ?? '底片预览.mp4'}
                  </div>
                </button>
              )}
            </div>
          </section>

          {/* Discrepancy Notice (if any) */}
          {project.progressDiscrepancies.length > 0 && (
            <div className="mx-auto mt-4 max-w-[1440px] px-5 sm:px-8">
              <div className="flex items-start gap-2.5 rounded-xl border border-[#E5A93C]/30 bg-[#E5A93C]/[0.07] px-4 py-3 text-xs text-[#F5D08A]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#E5A93C]" />
                <div className="space-y-0.5">
                  <div className="font-medium">检测到进度日志与磁盘实况存在差异</div>
                  <ul className="list-disc pl-4 text-[#F5D08A]/85">
                    {project.progressDiscrepancies.map((msg, i) => (
                      <li key={i}>{msg}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* Featured Characters Wall */}
          <section className="mx-auto mt-10 max-w-[1440px] px-5 sm:px-8">
            <div className="mb-4 flex items-end justify-between">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  主角团定妆卡墙
                </h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  悬停切换三视图母板 · 点击放大检视细节
                </p>
              </div>
              <span className="font-mono text-xs tabular-nums text-zinc-400">
                共 {project.stats.characterCount} 份角色资产
              </span>
            </div>

            {project.featuredCharacters.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 bg-[#111216] p-8 text-center text-xs text-zinc-400">
                尚未在资产库中检测到主角团定妆图
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {project.featuredCharacters.map((char) => (
                  <button
                    key={char.name}
                    type="button"
                    onClick={() => {
                      const url = char.frontUrl ?? char.sheetUrl;
                      if (!url) return;
                      setLightbox({
                        kind: 'image',
                        url,
                        title: `${char.name} · 定妆档案`,
                        subtitle: char.role,
                      });
                    }}
                    className="group relative aspect-[3/4] overflow-hidden rounded-xl border border-white/[0.08] bg-[#111216] text-left transition duration-200 hover:border-[#E5A93C]/45"
                  >
                    {char.frontUrl ? (
                      <img
                        src={char.frontUrl}
                        alt={char.name}
                        className="absolute inset-0 h-full w-full object-cover object-top transition duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center bg-[#181920] text-zinc-400">
                        <ImageIcon className="h-8 w-8" />
                      </div>
                    )}
                    {/* Crossfade turnaround sheet on hover */}
                    {char.sheetUrl && (
                      <img
                        src={char.sheetUrl}
                        alt={`${char.name} 三视图`}
                        className="absolute inset-0 h-full w-full object-cover object-center opacity-0 transition duration-300 group-hover:opacity-100"
                      />
                    )}
                    {char.sheetUrl && (
                      <span className="absolute right-2.5 top-2.5 rounded border border-white/15 bg-[#09090B]/70 px-2 py-0.5 font-mono text-xs text-zinc-200 backdrop-blur-sm transition group-hover:border-[#E5A93C]/50 group-hover:text-[#F3C363]">
                        三视图
                      </span>
                    )}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#09090B]/95 via-[#09090B]/70 to-transparent p-3.5 pt-10">
                      <div className="text-sm font-semibold text-zinc-50">{char.name}</div>
                      <div className="mt-0.5 line-clamp-1 text-xs text-zinc-300">
                        {char.role}
                      </div>
                      {char.debt !== undefined && (
                        <div className="mt-1.5 inline-flex items-center gap-1 rounded border border-[#E5A93C]/30 bg-[#E5A93C]/10 px-2 py-0.5 font-mono text-xs tabular-nums text-[#F3C363]">
                          欠款 {char.debt.toLocaleString()} 灵石
                        </div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Episode Film-strip Rail */}
          <section className="mx-auto mt-12 max-w-[1440px] px-5 sm:px-8">
            <div className="mb-4 flex items-end justify-between">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  分集生产胶片轨
                </h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  点击任意剧集直达 5 步渐进式制作工作台
                </p>
              </div>
              <span className="font-mono text-xs tabular-nums text-zinc-400">
                已挂载 {allEpisodes.length} 集
              </span>
            </div>

            <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#111216]">
              {/* Film perforations top */}
              <div className="film-perforations h-3 w-full border-b border-white/[0.06] opacity-70" />
              <div className="flex gap-3.5 overflow-x-auto p-4 scrollbar-thin">
                {allEpisodes.map((ep) => (
                  <button
                    key={`${ep.seasonId}-${ep.episodeId}`}
                    type="button"
                    onClick={() =>
                      navigate(
                        `/project/${encodeURIComponent(
                          project.projectId
                        )}/season/${encodeURIComponent(
                          ep.seasonId
                        )}/episode/${encodeURIComponent(ep.episodeId)}`
                      )
                    }
                    className="group flex w-[250px] shrink-0 flex-col rounded-xl border border-white/[0.08] bg-[#181920] p-4 text-left transition duration-200 hover:-translate-y-0.5 hover:border-[#E5A93C]/50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold tabular-nums text-[#E5A93C]">
                        S{pad2(ep.seasonNumber)} · {ep.episodeKey}
                      </span>
                      {ep.hasVideoClip && (
                        <span className="inline-flex items-center gap-1 rounded border border-[#22C55E]/30 bg-[#22C55E]/10 px-2 py-0.5 text-xs text-[#4ADE80]">
                          <Film className="h-2.5 w-2.5" />
                          有底片
                        </span>
                      )}
                    </div>
                    <div className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100 group-hover:text-white">
                      {ep.title || ep.episodeKey}
                    </div>
                    <div className="mt-4 flex items-center justify-between">
                      <div className="flex items-center gap-1.5" title="5 步流水线状态">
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
                          const stageDots = [
                            { label: '01 节拍策划', status: s[0] ?? 'locked' },
                            { label: '02 剧本×质检', status: stage2 },
                            { label: '03 分镜拆解', status: s[3] ?? 'locked' },
                            { label: '04 视频出片', status: s[4] ?? 'locked' },
                            { label: '05 后期与账本', status: s[5] ?? 'locked' },
                          ] as const;
                          return stageDots.map((stage, idx) => {
                            const meta = getStepStatusMeta(stage.status);
                            return (
                              <span
                                key={idx}
                                title={`${stage.label}：${meta.label}`}
                                className={cn('h-2 w-2 rounded-full', meta.dotClass)}
                              />
                            );
                          });
                        })()}
                      </div>
                      <span className="font-mono text-xs tabular-nums text-zinc-300">
                        {ep.completedSteps}/{ep.totalSteps}
                      </span>
                    </div>
                  </button>
                ))}

                {/* Create Next Episode ghost card */}
                <button
                  type="button"
                  onClick={() => void handleCreateNextEpisode()}
                  className="flex w-[190px] shrink-0 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-4 text-zinc-400 transition hover:border-[#E5A93C]/50 hover:bg-[#E5A93C]/[0.05] hover:text-[#F3C363]"
                >
                  <Plus className="h-5 w-5" />
                  <span className="text-xs font-medium">开启下一集</span>
                </button>
              </div>
              {/* Film perforations bottom */}
              <div className="film-perforations h-3 w-full border-t border-white/[0.06] opacity-70" />
            </div>
          </section>

          {/* Asset Gallery */}
          <section className="mx-auto mt-12 max-w-[1440px] px-5 sm:px-8">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  资产库精选画廊
                </h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  场景母图、道具与全息 UI 母板、音色母带试听及确权证物
                </p>
              </div>

              <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#111216] p-1">
                {(
                  [
                    { id: 'scenes', label: '场景母图', count: assets?.scenes.length ?? 0, Icon: Layers },
                    {
                      id: 'propsAndUi',
                      label: '道具与 UI',
                      count: assets?.propsAndUi.length ?? 0,
                      Icon: ImageIcon,
                    },
                    { id: 'voices', label: '音色母带', count: assets?.voices.length ?? 0, Icon: Mic },
                    {
                      id: 'evidences',
                      label: '确权证物',
                      count: assets?.evidences.length ?? 0,
                      Icon: ShieldCheck,
                    },
                  ] as const
                ).map(({ id, label, count, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setAssetTab(id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition',
                      assetTab === id
                        ? 'bg-[#E5A93C]/20 text-[#F3C363]'
                        : 'text-zinc-400 hover:text-zinc-200'
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{label}</span>
                    <span className="font-mono text-xs tabular-nums opacity-80">{count}</span>
                  </button>
                ))}
              </div>
            </div>

            {currentTabItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 bg-[#111216] p-10 text-center text-xs text-zinc-400">
                当前分类暂无资产文件
              </div>
            ) : assetTab === 'voices' ? (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {currentTabItems.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-white/[0.08] bg-[#111216] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#38BDF8]/15 text-[#38BDF8]">
                          <Volume2 className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-zinc-100">
                            {item.name}
                          </div>
                          <div className="font-mono text-xs tabular-nums text-zinc-400">
                            {formatBytes(item.size)} · {item.ext.toUpperCase()}
                          </div>
                        </div>
                      </div>
                    </div>
                    <audio
                      controls
                      preload="none"
                      src={item.url}
                      className="mt-3 h-9 w-full"
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
                {currentTabItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openMediaItem(item)}
                    className="group overflow-hidden rounded-xl border border-white/[0.08] bg-[#111216] text-left transition duration-200 hover:border-[#E5A93C]/45"
                  >
                    <div className="aspect-video w-full overflow-hidden bg-[#0D0E12]">
                      {item.ext.toLowerCase() === '.pdf' ? (
                        <div className="flex h-full items-center justify-center text-xs text-zinc-400">
                          PDF 证物预览
                        </div>
                      ) : (
                        <img
                          src={item.url}
                          alt={item.name}
                          loading="lazy"
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                        />
                      )}
                    </div>
                    <div className="px-3 py-2.5">
                      <div className="truncate text-xs font-medium text-zinc-200">
                        {item.name}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-xs text-zinc-400">
                        {formatBytes(item.size)} · {item.relPath}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Studio Stats Footer Strip */}
          <section className="mx-auto mt-12 max-w-[1440px] px-5 sm:px-8">
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-white/[0.08] bg-[#111216] p-4 sm:grid-cols-4 lg:grid-cols-7">
              {[
                { label: '角色资产', value: project.stats.characterCount },
                { label: '道具 / UI', value: project.stats.propAndUiCount },
                { label: '场景母图', value: project.stats.sceneCount },
                { label: '音色母带', value: project.stats.voiceCount },
                { label: '成片底片', value: project.stats.videoClipCount },
                { label: '确权证物', value: project.stats.evidenceCount },
                { label: '锁定规则', value: project.stats.ruleCount },
              ].map((stat) => (
                <div key={stat.label} className="rounded-lg bg-white/[0.02] px-3 py-2">
                  <div className="text-xs text-zinc-400">{stat.label}</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
                    {stat.value}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </main>
      )}

      {/* Modals & Lightbox */}
      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(created) => {
          pushToast({
            tone: 'success',
            title: `项目「${created.name}」创建成功`,
          });
          void loadProjects(created.projectId);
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
