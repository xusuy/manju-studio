import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Bot,
  ChevronDown,
  ChevronRight,
  Database,
  FileCode2,
  Lock,
  Plus,
  Terminal,
} from 'lucide-react';
import type {
  EpisodeDetail,
  ProjectDetail,
  StepNumber,
  StepSummary,
} from '@manju/shared';
import { ApiError, api } from '../api/client';
import { ForceEpisodeModal } from '../components/ForceEpisodeModal';
import { MediaLightbox, type LightboxMedia } from '../components/MediaLightbox';
import { RuleLibraryModal } from '../components/RuleLibraryModal';
import { StudioDrawer, type DrawerTab } from '../components/StudioDrawer';
import { Step1BeatPanel } from '../components/steps/Step1BeatPanel';
import { Step2ScriptPanel } from '../components/steps/Step2ScriptPanel';
import { Step3QaPanel } from '../components/steps/Step3QaPanel';
import { Step4StoryboardPanel } from '../components/steps/Step4StoryboardPanel';
import { Step5HappyWanPanel } from '../components/steps/Step5HappyWanPanel';
import { Step6LedgerPanel } from '../components/steps/Step6LedgerPanel';
import { Step7ArchivePanel } from '../components/steps/Step7ArchivePanel';
import type { FileBufferState } from '../components/steps/types';
import { useToast } from '../components/Toast';
import {
  cn,
  getBadgeToneClass,
  getStepStatusMeta,
  isTypingTarget,
  pad2,
} from '../utils/format';

export const EpisodeStudioPage: React.FC = () => {
  const { projectId = '', seasonId = '', episodeId = '' } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [episode, setEpisode] = useState<EpisodeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [focusedStep, setFocusedStep] = useState<StepNumber>(1);
  const [epMenuOpen, setEpMenuOpen] = useState(false);

  // File buffers keyed by relPath
  const [files, setFiles] = useState<Record<string, FileBufferState>>({});
  const [validationVersion, setValidationVersion] = useState(0);
  const loadReqIdRef = useRef(0);

  // Right context drawer (default collapsed)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('mount');
  const [agentRunning, setAgentRunning] = useState(false);

  // Modals
  const [rulesOpen, setRulesOpen] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxMedia | null>(null);
  const [forceBlock, setForceBlock] = useState<string | null>(null);

  const loadEpisode = useCallback(
    async (keepFocus = false) => {
      if (!projectId || !seasonId || !episodeId) return;
      const reqId = ++loadReqIdRef.current;
      if (!keepFocus) setLoading(true);
      setError(null);
      try {
        const [proj, ep] = await Promise.all([
          api.getProject(projectId),
          api.getEpisode(projectId, seasonId, episodeId),
        ]);
        if (reqId !== loadReqIdRef.current) return;
        setProject(proj);
        setEpisode(ep);
        if (!keepFocus) {
          const active =
            ep.steps.find(
              (s) =>
                s.status === 'waiting_gate' ||
                s.status === 'blocked_circuit' ||
                s.status === 'in_progress' ||
                s.status === 'ready'
            ) ?? ep.steps[0];
          if (active) setFocusedStep(active.step);
        }
      } catch (err) {
        if (reqId !== loadReqIdRef.current) return;
        setError(err instanceof Error ? err.message : '加载剧集工作台失败');
      } finally {
        if (reqId === loadReqIdRef.current) {
          setLoading(false);
        }
      }
    },
    [projectId, seasonId, episodeId]
  );

  useEffect(() => {
    setFiles({});
    void loadEpisode(false);
  }, [loadEpisode]);

  const loadFileIntoBuffer = useCallback(
    async (relPath: string, force = false) => {
      if (!relPath || !projectId) return;
      if (!force && files[relPath] && !files[relPath].loading) return;
      setFiles((prev) => ({
        ...prev,
        [relPath]: {
          relPath,
          content: prev[relPath]?.content ?? '',
          savedContent: prev[relPath]?.savedContent ?? '',
          sha256: prev[relPath]?.sha256 ?? '',
          readOnly: prev[relPath]?.readOnly ?? false,
          exists: prev[relPath]?.exists ?? false,
          loading: true,
          saving: false,
          conflictMessage: null,
        },
      }));
      try {
        const res = await api.readFile(projectId, relPath);
        setFiles((prev) => ({
          ...prev,
          [relPath]: {
            relPath: res.relPath,
            content: res.content,
            savedContent: res.content,
            sha256: res.sha256,
            readOnly: res.readOnly,
            exists: res.exists,
            loading: false,
            saving: false,
            conflictMessage: null,
          },
        }));
      } catch (err) {
        setFiles((prev) => ({
          ...prev,
          [relPath]: {
            ...(prev[relPath] ?? {
              relPath,
              content: '',
              savedContent: '',
              sha256: '',
              readOnly: false,
              exists: false,
              saving: false,
              conflictMessage: null,
            }),
            loading: false,
            conflictMessage:
              err instanceof Error ? err.message : '读取文件失败',
          },
        }));
      }
    },
    [projectId, files]
  );

  // Auto-load primary file when focused step changes
  const activeStepSummary = useMemo<StepSummary | undefined>(
    () => episode?.steps.find((s) => s.step === focusedStep),
    [episode, focusedStep]
  );

  useEffect(() => {
    const relPath = activeStepSummary?.primaryFileRelPath;
    if (relPath && !files[relPath]) {
      void loadFileIntoBuffer(relPath, false);
    }
  }, [activeStepSummary?.primaryFileRelPath, validationVersion]);

  const handleEditContent = useCallback((relPath: string, nextContent: string) => {
    setFiles((prev) => {
      const existing = prev[relPath];
      if (!existing) {
        return {
          ...prev,
          [relPath]: {
            relPath,
            content: nextContent,
            savedContent: '',
            sha256: '',
            readOnly: false,
            exists: false,
            loading: false,
            saving: false,
            conflictMessage: null,
          },
        };
      }
      return {
        ...prev,
        [relPath]: { ...existing, content: nextContent },
      };
    });
  }, []);

  const handleSaveFile = useCallback(
    async (relPath: string) => {
      const entry = files[relPath];
      if (!entry || entry.readOnly || entry.saving) return;
      if (entry.content === entry.savedContent) return;

      setFiles((prev) => ({
        ...prev,
        [relPath]: { ...prev[relPath], saving: true, conflictMessage: null },
      }));
      try {
        const res = await api.writeFile(projectId, {
          relPath,
          content: entry.content,
          expectedSha256: entry.sha256,
        });
        setFiles((prev) => ({
          ...prev,
          [relPath]: {
            ...prev[relPath],
            savedContent: entry.content,
            sha256: res.sha256,
            exists: true,
            saving: false,
            conflictMessage: null,
          },
        }));
        pushToast({ tone: 'success', title: '文件已保存' });
        await loadEpisode(true);
      } catch (err) {
        if (err instanceof ApiError && err.code === 'FILE_CONFLICT') {
          setFiles((prev) => ({
            ...prev,
            [relPath]: {
              ...prev[relPath],
              saving: false,
              conflictMessage:
                '文件已被外部进程或 Agent 修改（SHA 冲突），请先刷新最新内容后再编辑。',
            },
          }));
          pushToast({
            tone: 'error',
            title: '保存冲突 (409 FILE_CONFLICT)',
            description: '磁盘文件版本已更新，请点击刷新最新内容。',
          });
          return;
        }
        setFiles((prev) => ({
          ...prev,
          [relPath]: { ...prev[relPath], saving: false },
        }));
        pushToast({
          tone: 'error',
          title: '保存失败',
          description: err instanceof Error ? err.message : '未知错误',
        });
      }
    },
    [files, projectId, pushToast, loadEpisode]
  );

  // Global keyboard shortcuts: Ctrl+S, [ / ], Ctrl+J
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setDrawerTab('agent');
        setDrawerOpen((v) => !v);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        const relPath = activeStepSummary?.primaryFileRelPath;
        if (relPath) {
          e.preventDefault();
          void handleSaveFile(relPath);
        }
        return;
      }

      if (!isTypingTarget(e.target)) {
        if (e.key === '[') {
          setFocusedStep((s) => (s > 1 ? ((s - 1) as StepNumber) : s));
        } else if (e.key === ']') {
          setFocusedStep((s) => (s < 7 ? ((s + 1) as StepNumber) : s));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeStepSummary?.primaryFileRelPath, handleSaveFile]);

  const handleOpenAgentForStep = (step: StepNumber) => {
    setFocusedStep(step);
    setDrawerTab('agent');
    setDrawerOpen(true);
  };

  const toggleDrawerTab = (tab: DrawerTab) => {
    if (drawerOpen && drawerTab === tab) {
      setDrawerOpen(false);
    } else {
      setDrawerTab(tab);
      setDrawerOpen(true);
    }
  };

  const handleCreateNextEpisode = async (force?: boolean, reason?: string) => {
    try {
      const ep = await api.createNextEpisode(
        projectId,
        seasonId,
        force ? { force: true, reason } : undefined
      );
      pushToast({
        tone: 'success',
        title: `已开启 ${ep.episodeKey}`,
      });
      navigate(
        `/project/${encodeURIComponent(projectId)}/season/${encodeURIComponent(
          ep.seasonId
        )}/episode/${encodeURIComponent(ep.episodeId)}`
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STEP_GATE_BLOCKED') {
        setForceBlock(err.message);
        return;
      }
      pushToast({
        tone: 'error',
        title: '开启下一集失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

  const currentSeasonEpisodes = useMemo(() => {
    const s = project?.seasons.find((x) => x.seasonId === seasonId);
    return s?.episodes ?? [];
  }, [project, seasonId]);

  const renderStepPanel = (step: StepSummary) => {
    const relPath = step.primaryFileRelPath ?? '';
    const props = {
      projectId,
      seasonId,
      episode: episode!,
      stepSummary: step,
      fileState: relPath ? files[relPath] : undefined,
      onEditContent: handleEditContent,
      onSaveFile: handleSaveFile,
      onReloadFile: (p: string) => loadFileIntoBuffer(p, true),
      onRefreshEpisode: () => loadEpisode(true),
      onOpenLightbox: setLightbox,
      validationVersion,
    };

    switch (step.step) {
      case 1:
        return <Step1BeatPanel {...props} />;
      case 2:
        return <Step2ScriptPanel {...props} />;
      case 3:
        return <Step3QaPanel {...props} />;
      case 4:
        return <Step4StoryboardPanel {...props} />;
      case 5:
        return <Step5HappyWanPanel {...props} />;
      case 6:
        return <Step6LedgerPanel {...props} />;
      case 7:
      default:
        return <Step7ArchivePanel {...props} />;
    }
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#09090B] text-zinc-100">
      {/* Minimal 52px Top Bar */}
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#111216] px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <Link
            to="/"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
            title="返回片场首页"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>

          {/* Breadcrumb & episode switcher */}
          <div className="relative flex min-w-0 items-center gap-1.5 text-xs">
            <span className="hidden max-w-[140px] truncate text-zinc-400 md:inline">
              {project?.name ?? projectId}
            </span>
            <span className="hidden text-zinc-600 md:inline">/</span>
            <span className="hidden font-mono text-zinc-400 lg:inline">
              S{pad2(episode?.seasonNumber ?? 1)}
            </span>
            <span className="hidden text-zinc-600 lg:inline">/</span>
            <button
              type="button"
              onClick={() => setEpMenuOpen((v) => !v)}
              className="inline-flex max-w-[200px] items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 font-medium text-zinc-100 transition hover:bg-white/[0.08]"
            >
              <span className="truncate font-mono text-[11.5px]">
                {episode ? `${episode.episodeKey} ${episode.title}` : episodeId}
              </span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            </button>

            {epMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setEpMenuOpen(false)}
                />
                <div className="animate-cinema-in absolute left-0 top-9 z-40 w-60 rounded-xl border border-white/[0.1] bg-[#181920] p-1.5 shadow-cinema-card">
                  {currentSeasonEpisodes.map((ep) => (
                    <button
                      key={ep.episodeId}
                      type="button"
                      onClick={() => {
                        setEpMenuOpen(false);
                        navigate(
                          `/project/${encodeURIComponent(projectId)}/season/${encodeURIComponent(
                            seasonId
                          )}/episode/${encodeURIComponent(ep.episodeId)}`
                        );
                      }}
                      className={cn(
                        'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition',
                        ep.episodeId === episodeId
                          ? 'bg-[#E5A93C]/15 text-[#F3C363]'
                          : 'text-zinc-300 hover:bg-white/[0.05]'
                      )}
                    >
                      <span className="truncate">
                        {ep.episodeKey} · {ep.title}
                      </span>
                      <span className="ml-2 font-mono text-[10px] tabular-nums text-zinc-500">
                        {ep.completedSteps}/7
                      </span>
                    </button>
                  ))}
                  <div className="mt-1 border-t border-white/[0.08] pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEpMenuOpen(false);
                        void handleCreateNextEpisode();
                      }}
                      className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-[#E5A93C] transition hover:bg-[#E5A93C]/10"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      开启下一集
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Center 7-step compact indicator pills */}
        {episode && (
          <div className="hidden items-center gap-1 xl:flex">
            {episode.steps.map((s) => {
              const meta = getStepStatusMeta(s.status);
              const active = focusedStep === s.step;
              return (
                <button
                  key={s.step}
                  type="button"
                  onClick={() => setFocusedStep(s.step)}
                  title={`Step ${s.step} (${s.stageCode}) ${s.title} · ${meta.label}`}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10.5px] transition',
                    active
                      ? 'border-[#E5A93C]/55 bg-[#E5A93C]/15 text-[#F3C363]'
                      : 'border-white/[0.06] bg-white/[0.02] text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
                  {s.step}
                </button>
              );
            })}
          </div>
        )}

        {/* Right Drawer Toggle Group */}
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="hidden items-center rounded-lg border border-white/[0.08] bg-[#0D0E12] p-0.5 sm:flex">
            {(
              [
                { id: 'mount', label: '最小挂载', Icon: FileCode2 },
                { id: 'assets', label: '资产与账本', Icon: Database },
                { id: 'agent', label: 'Agent 终端', Icon: Terminal },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = drawerOpen && drawerTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleDrawerTab(id)}
                  className={cn(
                    'relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition',
                    active
                      ? 'bg-white/[0.1] text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  <Icon
                    className={cn(
                      'h-3.5 w-3.5',
                      id === 'agent' && agentRunning && 'text-[#38BDF8]'
                    )}
                  />
                  <span className="hidden lg:inline">{label}</span>
                  {id === 'agent' && agentRunning && (
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#38BDF8]" />
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setRulesOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-300 transition hover:bg-white/[0.08]"
            title="规则库只读阅览"
          >
            <BookOpen className="h-3.5 w-3.5 text-[#EF4444]/80" />
            <span className="hidden md:inline">规则库</span>
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Centered Progressive 7-Step Main Canvas */}
        <main className="min-w-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 scrollbar-thin">
          <div className="mx-auto max-w-[960px] space-y-3 pb-20">
            {loading ? (
              <div className="flex flex-col items-center justify-center gap-3 py-24 text-xs text-zinc-500">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-white/10 border-t-[#E5A93C]" />
                正在加载 7 步制作流水线…
              </div>
            ) : error || !episode ? (
              <div className="rounded-xl border border-[#EF4444]/35 bg-[#181920] p-6 text-center">
                <AlertTriangle className="mx-auto h-7 w-7 text-[#EF4444]" />
                <p className="mt-2 text-sm text-zinc-100">{error ?? '未找到剧集数据'}</p>
                <button
                  type="button"
                  onClick={() => void loadEpisode(false)}
                  className="mt-4 rounded-lg bg-[#E5A93C] px-4 py-1.5 text-xs font-semibold text-[#09090B]"
                >
                  重试
                </button>
              </div>
            ) : (
              <>
                {/* Discrepancy bar */}
                {episode.progressDiscrepancies.length > 0 && (
                  <div className="flex items-start gap-2 rounded-xl border border-[#E5A93C]/30 bg-[#E5A93C]/[0.07] px-4 py-2.5 text-xs text-[#F5D08A]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E5A93C]" />
                    <div>
                      <span className="font-medium">进度差异提示：</span>
                      {episode.progressDiscrepancies.join('；')}
                    </div>
                  </div>
                )}

                {/* 7-Step Vertical Progressive Accordion */}
                {episode.steps.map((step) => {
                  const isFocused = focusedStep === step.step;
                  const meta = getStepStatusMeta(step.status);
                  const isLocked = step.status === 'locked';

                  return (
                    <section
                      key={step.step}
                      className={cn(
                        'overflow-hidden rounded-xl border transition-all duration-200 ease-cinema',
                        isFocused
                          ? 'border-[#E5A93C]/40 bg-[#111216] shadow-cinema-card'
                          : isLocked
                          ? 'border-white/[0.05] bg-[#111216]/50 opacity-70'
                          : 'border-white/[0.08] bg-[#111216]/85 hover:border-white/15'
                      )}
                    >
                      {/* Step Header Bar */}
                      <div
                        className={cn(
                          'flex flex-wrap items-center justify-between gap-2 px-4 py-3',
                          isFocused && 'border-b border-white/[0.08]'
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => setFocusedStep(step.step)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <div
                            className={cn(
                              'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-semibold tabular-nums',
                              isFocused
                                ? 'bg-[#E5A93C] text-[#09090B]'
                                : step.status === 'completed'
                                ? 'bg-[#22C55E]/15 text-[#4ADE80]'
                                : step.status === 'blocked_circuit'
                                ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                                : 'bg-white/[0.06] text-zinc-400'
                            )}
                          >
                            {step.step}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-zinc-100">
                                {step.title}
                              </span>
                              <span className="font-mono text-[10.5px] text-zinc-500">
                                阶段 {step.stageCode}
                              </span>
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px]',
                                  meta.pillClass
                                )}
                              >
                                <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
                                {meta.label}
                              </span>
                              {step.badges.map((b, bi) => (
                                <span
                                  key={bi}
                                  className={cn(
                                    'rounded border px-1.5 py-0.5 text-[10px]',
                                    getBadgeToneClass(b.tone)
                                  )}
                                >
                                  {b.label}
                                </span>
                              ))}
                            </div>

                            {isLocked && step.unlockReason && !isFocused && (
                              <div className="mt-1 flex items-center gap-1 text-[11px] text-zinc-500">
                                <Lock className="h-3 w-3" />
                                解锁前提：{step.unlockReason}
                              </div>
                            )}
                          </div>

                          {isFocused ? (
                            <ChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
                          )}
                        </button>

                        {!isLocked && (
                          <button
                            type="button"
                            onClick={() => handleOpenAgentForStep(step.step)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-2.5 py-1 text-[11px] font-medium text-[#7DD3FC] transition hover:bg-[#38BDF8]/20"
                          >
                            <Bot className="h-3 w-3" />
                            用 Agent 执行此步
                          </button>
                        )}
                      </div>

                      {/* Stale upstream review banner */}
                      {step.stale?.isStale && (
                        <div className="flex items-center gap-2 border-b border-[#E5A93C]/25 bg-[#E5A93C]/[0.07] px-4 py-2 text-xs text-[#F5D08A]">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#E5A93C]" />
                          <span>
                            上游文件 <code className="font-mono">{step.stale.upstreamFile}</code>{' '}
                            已更新：{step.stale.reason}（建议复核本步内容）
                          </span>
                        </div>
                      )}

                      {/* Expanded Body */}
                      {isFocused && (
                        <div className="animate-cinema-in p-4 sm:p-5">
                          {isLocked && (
                            <div className="mb-4 flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5 text-xs text-zinc-400">
                              <Lock className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                当前步骤尚未解锁：{step.unlockReason ?? '请先完成前置步骤或人工闸门。'}
                              </span>
                            </div>
                          )}
                          {renderStepPanel(step)}
                        </div>
                      )}
                    </section>
                  );
                })}
              </>
            )}
          </div>
        </main>

        {/* Right Collapsible Context Drawer */}
        <StudioDrawer
          open={drawerOpen}
          tab={drawerTab}
          onTabChange={setDrawerTab}
          onClose={() => setDrawerOpen(false)}
          projectId={projectId}
          seasonId={seasonId}
          episodeId={episodeId}
          episodeKey={episode?.episodeKey}
          focusedStep={focusedStep}
          onOpenLightbox={setLightbox}
          onAgentRunningChange={setAgentRunning}
          onRunFinished={() => {
            void loadEpisode(true);
            setFiles((prev) => {
              const next: Record<string, FileBufferState> = {};
              for (const [k, v] of Object.entries(prev)) {
                // Keep dirty buffers so user edits are never overwritten
                if (v.content !== v.savedContent) {
                  next[k] = v;
                }
              }
              return next;
            });
            setValidationVersion((v) => v + 1);
          }}
        />
      </div>

      {/* Modals & Lightbox */}
      <RuleLibraryModal
        open={rulesOpen}
        projectId={projectId}
        onClose={() => setRulesOpen(false)}
      />
      <ForceEpisodeModal
        open={Boolean(forceBlock)}
        blockReason={forceBlock ?? ''}
        onClose={() => setForceBlock(null)}
        onConfirmForce={(reason) => handleCreateNextEpisode(true, reason)}
      />
      <MediaLightbox media={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
};
