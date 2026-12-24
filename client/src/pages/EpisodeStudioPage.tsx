import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Lock,
  PanelLeft,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { PIPELINE_STAGES } from '@manju/shared';
import type {
  EpisodeDetail,
  EpisodeSettingsReq,
  ProjectDetail,
  StepNumber,
  StepSummary,
} from '@manju/shared';
import { ApiError, api } from '../api/client';
import { CreateSeasonModal } from '../components/CreateSeasonModal';
import { ForceEpisodeModal } from '../components/ForceEpisodeModal';
import { MarkdownViewer } from '../components/MarkdownViewer';
import { MediaLightbox, type LightboxMedia } from '../components/MediaLightbox';
import { RuleLibraryModal } from '../components/RuleLibraryModal';
import { StudioDrawer, type DrawerTab, type RunProgressInfo } from '../components/StudioDrawer';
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
  formatElapsedClock,
  getStepStatusMeta,
  isTypingTarget,
  pad2,
} from '../utils/format';
import { episodeRoute, projectRoute, setRememberedSeasonId } from '../utils/routes';

const STEP_SHORT_LABELS: Record<StepNumber, string> = {
  1: '节拍',
  2: '剧本',
  3: '质检',
  4: '分镜',
  5: '视频',
  6: '账本',
  7: '确权',
};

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

  // Unified page-level file buffers (includes Step 6 tri-files!)
  const [files, setFiles] = useState<Record<string, FileBufferState>>({});
  const filesRef = useRef<Record<string, FileBufferState>>({});
  filesRef.current = files;

  const [validationVersion, setValidationVersion] = useState(0);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [dockAdvancing, setDockAdvancing] = useState(false);
  const loadReqIdRef = useRef(0);
  const routeKey = `${projectId}/${seasonId}/${episodeId}`;
  const routeKeyRef = useRef(routeKey);
  routeKeyRef.current = routeKey;

  // Side panels (default collapsed)
  const [refPanelOpen, setRefPanelOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('agent');
  const [agentRunning, setAgentRunning] = useState(false);
  const [runProgress, setRunProgress] = useState<RunProgressInfo | null>(null);
  const [cancelSignal, setCancelSignal] = useState(0);
  const [clockTick, setClockTick] = useState(() => Date.now());

  useEffect(() => {
    if (!agentRunning && !runProgress?.running) return;
    setClockTick(Date.now());
    const id = window.setInterval(() => setClockTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [agentRunning, runProgress?.running]);

  const runningElapsedLabel = useMemo(() => {
    if (!runProgress?.startedAt) return '';
    const started = Date.parse(runProgress.startedAt);
    if (Number.isNaN(started)) return '';
    return formatElapsedClock(Math.max(0, clockTick - started));
  }, [runProgress?.startedAt, clockTick]);

  // Track narrow viewport (< 1440px) for mutual exclusion of left/right side panels
  const [isWideViewport, setIsWideViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1440 : true
  );

  useEffect(() => {
    const onResize = () => {
      const wide = window.innerWidth >= 1440;
      setIsWideViewport(wide);
      if (!wide) {
        setRefPanelOpen((refOpen) => {
          if (refOpen) {
            setDrawerOpen(false);
          }
          return refOpen;
        });
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Modals
  const [rulesOpen, setRulesOpen] = useState(false);
  const [createSeasonOpen, setCreateSeasonOpen] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxMedia | null>(null);
  const [forceBlock, setForceBlock] = useState<string | null>(null);

  // Compute dirty files across the entire studio (including Step 6 tri-files)
  const dirtyPaths = useMemo(
    () =>
      Object.values(files)
        .filter((f) => f.content !== f.savedContent)
        .map((f) => f.relPath),
    [files]
  );
  const hasAnyDirty = dirtyPaths.length > 0;

  // Browser unload + back button (popstate) warning when unsaved drafts exist
  useEffect(() => {
    if (!hasAnyDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onPopState = () => {
      const ok = window.confirm(
        `当前有 ${dirtyPaths.length} 个文件存在未保存修改。确定放弃未保存草稿并离开当前页面吗？`
      );
      if (!ok) {
        window.history.pushState(null, '', window.location.href);
      }
    };
    window.history.pushState({ manjuDirtyGuard: true }, '', window.location.href);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('popstate', onPopState);
    };
  }, [hasAnyDirty, dirtyPaths.length]);

  const confirmLeaveIfDirty = useCallback(
    (actionLabel: string): boolean => {
      if (!hasAnyDirty) return true;
      return window.confirm(
        `当前有 ${dirtyPaths.length} 个文件存在未保存修改。确定放弃未保存草稿并${actionLabel}吗？`
      );
    },
    [hasAnyDirty, dirtyPaths.length]
  );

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
    if (projectId && seasonId) {
      setRememberedSeasonId(projectId, seasonId);
    }
  }, [projectId, seasonId]);

  useEffect(() => {
    setFiles({});
    void loadEpisode(false);
  }, [loadEpisode]);

  const loadFileIntoBuffer = useCallback(
    async (relPath: string, force = false) => {
      if (!relPath || !projectId) return;
      const existing = filesRef.current[relPath];
      if (!force && existing && (existing.loading || existing.sha256 || existing.exists)) {
        return;
      }
      if (force && existing && existing.content !== existing.savedContent) {
        const confirmed = window.confirm(
          '当前文件有未保存修改，刷新将用磁盘最新版本覆盖本地草稿，确认放弃未保存改动？'
        );
        if (!confirmed) return;
      }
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
            conflictMessage: err instanceof Error ? err.message : '读取文件失败',
          },
        }));
      }
    },
    [projectId]
  );

  const ensureFileLoaded = useCallback(
    (relPath: string) => {
      if (!relPath) return;
      if (!filesRef.current[relPath]) {
        void loadFileIntoBuffer(relPath, false);
      }
    },
    [loadFileIntoBuffer]
  );

  const activeStepSummary = useMemo<StepSummary | undefined>(
    () => episode?.steps.find((s) => s.step === focusedStep),
    [episode, focusedStep]
  );

  const prevStepSummary = useMemo<StepSummary | undefined>(() => {
    if (!episode || focusedStep <= 1) return undefined;
    return episode.steps.find((s) => s.step === focusedStep - 1);
  }, [episode, focusedStep]);

  const nextStepSummary = useMemo<StepSummary | undefined>(() => {
    if (!episode || focusedStep >= 7) return undefined;
    return episode.steps.find((s) => s.step === focusedStep + 1);
  }, [episode, focusedStep]);

  // Auto-load primary file of focused step
  useEffect(() => {
    const relPath = activeStepSummary?.primaryFileRelPath;
    if (relPath && !filesRef.current[relPath]) {
      void loadFileIntoBuffer(relPath, false);
    }
  }, [activeStepSummary?.primaryFileRelPath, validationVersion, loadFileIntoBuffer]);

  // Auto-load previous step primary file when left reference panel is open
  useEffect(() => {
    if (!refPanelOpen) return;
    const prevRel = prevStepSummary?.primaryFileRelPath;
    if (prevRel && !filesRef.current[prevRel]) {
      void loadFileIntoBuffer(prevRel, false);
    }
  }, [refPanelOpen, prevStepSummary?.primaryFileRelPath, loadFileIntoBuffer]);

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
      const entry = filesRef.current[relPath];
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
                '文件已被外部进程或 AI 修改（SHA 冲突），请先刷新最新内容后再编辑。',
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
    [projectId, pushToast, loadEpisode]
  );

  const handleUpdateSettings = useCallback(
    async (patch: EpisodeSettingsReq): Promise<boolean> => {
      if (!projectId || !seasonId || !episodeId) return false;
      const reqRouteKey = routeKeyRef.current;
      setSettingsSaving(true);
      try {
        const updated = await api.updateEpisodeSettings(
          projectId,
          seasonId,
          episodeId,
          patch
        );
        if (reqRouteKey !== routeKeyRef.current) return false;
        setEpisode(updated);
        setValidationVersion((v) => v + 1);
        return true;
      } catch (err) {
        if (reqRouteKey !== routeKeyRef.current) return false;
        pushToast({
          tone: 'error',
          title: '同步剧集节奏设置失败',
          description: err instanceof Error ? err.message : '未知错误',
        });
        return false;
      } finally {
        if (reqRouteKey === routeKeyRef.current) {
          setSettingsSaving(false);
        }
      }
    },
    [projectId, seasonId, episodeId, pushToast]
  );

  const handleSelectStep = useCallback(
    (targetStep: StepNumber) => {
      if (!episode || targetStep === focusedStep) return;
      const target = episode.steps.find((s) => s.step === targetStep);
      if (!target) return;

      if (target.status === 'locked') {
        pushToast({
          tone: 'info',
          title: `Step ${pad2(targetStep)} 尚未解锁`,
          description: target.unlockReason ?? '请先完成前置步骤或人工拍板闸门。',
        });
        return;
      }

      if (!confirmLeaveIfDirty(`切换至 Step ${pad2(targetStep)}`)) return;
      setFocusedStep(targetStep);
    },
    [episode, focusedStep, pushToast, confirmLeaveIfDirty]
  );

  const toggleRefPanel = () => {
    setRefPanelOpen((prev) => {
      const next = !prev;
      if (next && !isWideViewport) {
        setDrawerOpen(false);
      }
      return next;
    });
  };

  const toggleAgentDrawer = () => {
    if (drawerOpen && drawerTab === 'agent') {
      setDrawerOpen(false);
    } else {
      setDrawerTab('agent');
      setDrawerOpen(true);
      if (!isWideViewport) {
        setRefPanelOpen(false);
      }
    }
  };

  // Global keyboard shortcuts: Ctrl+S, Ctrl+J, [ / ]
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        toggleAgentDrawer();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        const relPath = activeStepSummary?.primaryFileRelPath;
        if (relPath && filesRef.current[relPath]?.content !== filesRef.current[relPath]?.savedContent) {
          e.preventDefault();
          void handleSaveFile(relPath);
        }
        return;
      }

      if (!isTypingTarget(e.target)) {
        if (e.key === '[' && focusedStep > 1) {
          handleSelectStep((focusedStep - 1) as StepNumber);
        } else if (e.key === ']' && focusedStep < 7) {
          handleSelectStep((focusedStep + 1) as StepNumber);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeStepSummary?.primaryFileRelPath, handleSaveFile, focusedStep, handleSelectStep]);

  const handleNavigateBack = () => {
    if (!confirmLeaveIfDirty('返回剧目主殿')) return;
    navigate(projectRoute(projectId, seasonId));
  };

  const handleSwitchEpisode = (targetSeasonId: string, targetEpId: string) => {
    setEpMenuOpen(false);
    if (targetSeasonId === seasonId && targetEpId === episodeId) return;
    if (!confirmLeaveIfDirty('切换剧集')) return;
    navigate(episodeRoute(projectId, targetSeasonId, targetEpId));
  };

  const handleCreateNextEpisode = async (force?: boolean, reason?: string) => {
    if (!confirmLeaveIfDirty('开启下一集')) return;
    try {
      const ep = await api.createNextEpisode(
        projectId,
        seasonId,
        force ? { force: true, reason } : undefined
      );
      pushToast({ tone: 'success', title: `已开启 ${ep.episodeKey}` });
      navigate(episodeRoute(projectId, ep.seasonId, ep.episodeId));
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

  // Bottom floating Dock primary advance action
  const step1Approved = useMemo(() => {
    const s1 = episode?.steps.find((s) => s.step === 1);
    return s1?.gateStatus === 'approved' || s1?.gateStatus === 'legacy_inferred';
  }, [episode]);

  const activeFileBuf = activeStepSummary?.primaryFileRelPath
    ? files[activeStepSummary.primaryFileRelPath]
    : undefined;
  const activeFileDirty = Boolean(
    activeFileBuf && activeFileBuf.content !== activeFileBuf.savedContent
  );
  const activeFileConflict = Boolean(activeFileBuf?.conflictMessage);

  const dockPrimaryState = useMemo(() => {
    if (!activeStepSummary) {
      return { label: '下一步 →', disabled: true, hint: '' };
    }

    if (focusedStep === 1 && !step1Approved) {
      if (!activeFileBuf || activeFileBuf.loading) {
        return { label: '正在加载节拍表…', disabled: true, hint: '等待节拍表加载完成后再拍板' };
      }
      if (activeFileBuf.exists && !activeFileBuf.sha256) {
        return { label: '校验信息缺失', disabled: true, hint: '请先刷新最新内容' };
      }
      if (activeFileDirty) {
        return { label: '请先保存节拍表', disabled: true, hint: '保存后方可拍板推进' };
      }
      if (activeFileBuf.saving) {
        return { label: '保存中…', disabled: true, hint: '' };
      }
      if (activeFileConflict) {
        return { label: '存在版本冲突', disabled: true, hint: '请先刷新最新内容' };
      }
      if (settingsSaving) {
        return { label: '同步设置中…', disabled: true, hint: '' };
      }
      return { label: '确认拍板，进入剧本 →', disabled: false, hint: '' };
    }

    if (focusedStep === 7) {
      if (episode?.nextEpisodeId) {
        return { label: '进入下一集 →', disabled: false, hint: '' };
      }
      return { label: '开启下一集 →', disabled: false, hint: '' };
    }

    if (nextStepSummary?.status === 'locked') {
      return {
        label: `待解锁：${STEP_SHORT_LABELS[nextStepSummary.step]}`,
        disabled: true,
        hint: nextStepSummary.unlockReason ?? '请先完成当前步骤闸门',
      };
    }

    return {
      label: `进入下一步：${nextStepSummary ? STEP_SHORT_LABELS[nextStepSummary.step] : ''} →`,
      disabled: false,
      hint: '',
    };
  }, [
    activeStepSummary,
    focusedStep,
    step1Approved,
    activeFileBuf,
    activeFileDirty,
    activeFileConflict,
    settingsSaving,
    nextStepSummary,
    episode?.nextEpisodeId,
  ]);

  const handleDockPrimaryAction = async () => {
    if (!episode || !activeStepSummary || dockPrimaryState.disabled) return;

    if (focusedStep === 1 && !step1Approved) {
      const reqRouteKey = routeKeyRef.current;
      setDockAdvancing(true);
      try {
        const updated = await api.approveBeat(projectId, seasonId, episode.episodeId, {
          approved: true,
          expectedSha256: activeFileBuf?.sha256 || undefined,
        });
        if (reqRouteKey !== routeKeyRef.current) return;
        setEpisode(updated);
        pushToast({ tone: 'success', title: '已拍板，正在进入卡秒剧本' });
        setFocusedStep(2);
      } catch (err) {
        if (reqRouteKey !== routeKeyRef.current) return;
        pushToast({
          tone: 'error',
          title: '拍板失败',
          description: err instanceof Error ? err.message : '未知错误',
        });
      } finally {
        if (reqRouteKey === routeKeyRef.current) {
          setDockAdvancing(false);
        }
      }
      return;
    }

    if (focusedStep === 7) {
      if (episode.nextEpisodeId) {
        if (!confirmLeaveIfDirty('进入下一集')) return;
        navigate(episodeRoute(projectId, seasonId, episode.nextEpisodeId));
        return;
      }
      await handleCreateNextEpisode();
      return;
    }

    if (nextStepSummary) {
      handleSelectStep(nextStepSummary.step);
    }
  };

  const currentEpisodeLabel = useMemo(() => {
    if (!episode) return episodeId;
    if (episode.title && episode.title !== episode.episodeId) {
      return `${episode.episodeKey} · ${episode.title}`;
    }
    return episode.episodeKey;
  }, [episode, episodeId]);

  const nextUncreatedBlueprint = useMemo(
    () => project?.seasonBlueprints?.find((bp) => !bp.alreadyCreated) ?? null,
    [project]
  );

  const hasMultipleSeasons = (project?.seasons.length ?? 0) > 1;

  const renderStepPanel = (step: StepSummary) => {
    const relPath = step.primaryFileRelPath ?? '';
    const props = {
      projectId,
      seasonId,
      episode: episode!,
      stepSummary: step,
      fileState: relPath ? files[relPath] : undefined,
      filesMap: files,
      onEnsureFile: ensureFileLoaded,
      onEditContent: handleEditContent,
      onSaveFile: handleSaveFile,
      onReloadFile: (p: string) => loadFileIntoBuffer(p, true),
      onRefreshEpisode: () => loadEpisode(true),
      onUpdateSettings: handleUpdateSettings,
      settingsSaving,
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

  const prevStepBuf = prevStepSummary?.primaryFileRelPath
    ? files[prevStepSummary.primaryFileRelPath]
    : undefined;

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-[#060608] text-zinc-100">
      <div className="film-grain" />

      {/* Top 56px Linear Progressive Rail Bar */}
      <header className="relative z-40 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0D0E13]/92 px-4 backdrop-blur-xl sm:px-6">
        {/* Left: Back + Episode Switcher */}
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={handleNavigateBack}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/[0.12] bg-white/[0.04] text-zinc-200 transition hover:border-white/[0.22] hover:bg-white/[0.09] hover:text-white"
            title="返回剧目主殿"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          <div className="relative flex min-w-0 items-center gap-1.5 text-[13px]">
            <span className="hidden max-w-[120px] truncate font-display text-zinc-300 md:inline">
              {project?.name ?? projectId}
            </span>
            <span className="hidden text-zinc-600 md:inline">/</span>
            <button
              type="button"
              onClick={() => setEpMenuOpen((v) => !v)}
              title={currentEpisodeLabel}
              className="inline-flex max-w-[260px] xl:max-w-[300px] items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.04] px-3 py-1 font-medium text-zinc-100 transition hover:bg-white/[0.09]"
            >
              <span className="truncate font-mono text-[13px] tabular-nums">
                {currentEpisodeLabel}
              </span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-300" />
            </button>

            {hasAnyDirty && (
              <span
                className="hidden h-2 w-2 rounded-full bg-[#E2B354] sm:inline-block"
                title={`有 ${dirtyPaths.length} 个未保存草稿`}
              />
            )}

            {epMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setEpMenuOpen(false)} />
                <div className="animate-cinema-in absolute left-0 top-10 z-40 w-80 overflow-hidden rounded-xl border border-white/[0.12] bg-[#13151C]/96 shadow-cinema-card backdrop-blur-xl">
                  <div className="max-h-[65vh] overflow-y-auto p-1.5 scrollbar-thin">
                    {(project?.seasons ?? []).map((season) => (
                      <div key={season.seasonId} className={cn(hasMultipleSeasons && 'mb-1.5 last:mb-0')}>
                        {hasMultipleSeasons && (
                          <div className="px-3 pb-1 pt-1.5 font-mono text-xs tracking-[0.06em] text-zinc-400">
                            第 {pad2(season.seasonNumber)} 季 · {season.title}
                          </div>
                        )}
                        {season.episodes.map((ep) => {
                          const rowLabel =
                            ep.title && ep.title !== ep.episodeId
                              ? `${ep.episodeKey} · ${ep.title}`
                              : ep.episodeKey;
                          const isCurrent =
                            season.seasonId === seasonId && ep.episodeId === episodeId;
                          return (
                            <button
                              key={`${season.seasonId}-${ep.episodeId}`}
                              type="button"
                              onClick={() => handleSwitchEpisode(season.seasonId, ep.episodeId)}
                              title={rowLabel}
                              className={cn(
                                'flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition',
                                isCurrent
                                  ? 'bg-[#E2B354]/14 text-[#EDD08A]'
                                  : 'text-zinc-200 hover:bg-white/[0.06]'
                              )}
                            >
                              <span className="truncate">{rowLabel}</span>
                              <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-400">
                                {ep.completedSteps}/7
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                  <div className="space-y-0.5 border-t border-white/[0.08] p-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEpMenuOpen(false);
                        void handleCreateNextEpisode();
                      }}
                      className="flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] font-medium text-[#E2B354] transition hover:bg-[#E2B354]/10"
                    >
                      <Plus className="h-4 w-4" />
                      开启下一集
                    </button>
                    {(() => {
                      const nextSeasonLocked = Boolean(project && !project.canCreateNextSeason);
                      return (
                        <button
                          type="button"
                          aria-disabled={nextSeasonLocked || undefined}
                          title={nextSeasonLocked ? project?.nextSeasonBlockReason : undefined}
                          onClick={() => {
                            setEpMenuOpen(false);
                            if (nextSeasonLocked) {
                              pushToast({
                                tone: 'warn',
                                title: '上一季尚未完结',
                                description: project?.nextSeasonBlockReason,
                              });
                              return;
                            }
                            setCreateSeasonOpen(true);
                          }}
                          className={cn(
                            'flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] font-medium transition',
                            nextSeasonLocked
                              ? 'cursor-not-allowed text-zinc-400 opacity-70 hover:bg-white/[0.04]'
                              : 'text-[#7DD3FC] hover:bg-[#38BDF8]/10'
                          )}
                        >
                          {nextSeasonLocked ? (
                            <Lock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          ) : (
                            <Plus className="h-4 w-4" />
                          )}
                          {nextUncreatedBlueprint
                            ? `开启第 ${pad2(nextUncreatedBlueprint.seasonNumber)} 季`
                            : '开启新一季'}
                        </button>
                      );
                    })()}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Center: Linear 7-Step Horizontal Progress Rail (Desktop) */}
        {episode && (
          <nav
            aria-label="制作进度轨道"
            className="hidden items-center lg:flex"
          >
            {episode.steps.map((s, idx) => {
              const active = focusedStep === s.step;
              const completed = s.status === 'completed';
              const locked = s.status === 'locked';
              const blocked = s.status === 'blocked_circuit';
              return (
                <React.Fragment key={s.step}>
                  <button
                    type="button"
                    onClick={() => handleSelectStep(s.step)}
                    title={`Step ${pad2(s.step)} ${s.title}${locked && s.unlockReason ? ` · ${s.unlockReason}` : ''}`}
                    className={cn(
                      'group inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[13px] transition duration-200',
                      active
                        ? 'bg-[#E2B354]/15 text-[#E2B354]'
                        : completed
                        ? 'text-[#34D399] hover:bg-white/[0.06]'
                        : blocked
                        ? 'text-[#FCA5A5] hover:bg-white/[0.06]'
                        : locked
                        ? 'text-zinc-400 hover:text-zinc-200'
                        : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                    )}
                  >
                    <span
                      className={cn(
                        'flex h-5 w-5 items-center justify-center rounded-full font-mono text-xs tabular-nums transition',
                        active
                          ? 'text-[#E2B354] drop-shadow-[0_0_8px_rgba(226,179,84,0.65)]'
                          : completed
                          ? 'text-[#34D399]'
                          : ''
                      )}
                    >
                      {completed && !active ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : locked ? (
                        <Lock className="h-3 w-3" />
                      ) : (
                        pad2(s.step)
                      )}
                    </span>
                    <span className={cn(active ? 'font-semibold' : 'font-medium')}>
                      {STEP_SHORT_LABELS[s.step]}
                    </span>
                  </button>
                  {idx < episode.steps.length - 1 && (
                    <span
                      className={cn(
                        'mx-0.5 h-px w-2.5 transition-colors',
                        completed ? 'bg-[#34D399]/50' : 'bg-white/[0.14]'
                      )}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </nav>
        )}

        {/* Right: Exactly 3 restrained buttons */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={toggleRefPanel}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-medium transition',
              refPanelOpen
                ? 'border-[#E2B354]/45 bg-[#E2B354]/12 text-[#F2D898]'
                : 'border-white/[0.12] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09] hover:text-white'
            )}
          >
            <PanelLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">对照上一步</span>
          </button>

          <button
            type="button"
            onClick={() => setRulesOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.04] px-3 py-1.5 text-[13px] font-medium text-zinc-200 transition hover:bg-white/[0.09] hover:text-white"
          >
            <BookOpen className="h-3.5 w-3.5 text-zinc-300" />
            <span className="hidden sm:inline">规则库</span>
          </button>

          <button
            type="button"
            onClick={toggleAgentDrawer}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition',
              agentRunning
                ? 'border-[#E2B354]/55 bg-[#E2B354]/14 text-[#EDD08A] shadow-[0_0_16px_-4px_rgba(226,179,84,0.45)]'
                : drawerOpen && drawerTab === 'agent'
                ? 'border-[#E2B354]/45 bg-[#E2B354]/12 text-[#EDD08A]'
                : 'border-white/[0.12] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09] hover:text-white'
            )}
          >
            <Sparkles className={cn('h-3.5 w-3.5', agentRunning ? 'animate-pulse text-[#EDD08A]' : 'text-[#EDD08A]')} />
            <span className="font-medium">
              {agentRunning && runningElapsedLabel ? `AI · ${runningElapsedLabel}` : 'AI'}
            </span>
            {agentRunning && (
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#E2B354]" />
            )}
          </button>
        </div>
      </header>

      {/* Narrow Screen Scrollable Pill Rail */}
      {episode && (
        <div className="no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-white/[0.08] bg-[#0D0E13]/85 px-4 py-2 lg:hidden">
          {episode.steps.map((s) => {
            const active = focusedStep === s.step;
            const completed = s.status === 'completed';
            const locked = s.status === 'locked';
            return (
              <button
                key={s.step}
                type="button"
                onClick={() => handleSelectStep(s.step)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-1 font-mono text-xs transition',
                  active
                    ? 'border-[#E2B354]/50 bg-[#E2B354]/14 text-[#E2B354]'
                    : completed
                    ? 'border-[#34D399]/30 bg-[#34D399]/[0.08] text-[#34D399]'
                    : locked
                    ? 'border-white/[0.08] text-zinc-400'
                    : 'border-white/[0.12] text-zinc-300'
                )}
              >
                {pad2(s.step)} {STEP_SHORT_LABELS[s.step]}
              </button>
            );
          })}
        </div>
      )}

      {/* Main Three-Column Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Read-Only Reference Panel (340px) */}
        {refPanelOpen && (
          <aside className="flex h-full w-full shrink-0 flex-col border-r border-white/[0.08] bg-[#0D0E13] sm:w-[340px]">
            <div className="flex h-[54px] shrink-0 items-center justify-between border-b border-white/[0.08] px-4">
              <div className="min-w-0">
                <div className="font-mono text-xs uppercase tracking-[0.16em] text-zinc-400">
                  {focusedStep === 1 ? 'LEDGER HOOK' : `STEP ${pad2((focusedStep - 1) as StepNumber)} REF`}
                </div>
                <div className="truncate text-[13px] font-medium text-zinc-100">
                  {focusedStep === 1
                    ? '账本无缝衔接状态'
                    : prevStepSummary?.title ?? '上一步参考'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRefPanelOpen(false)}
                className="rounded-md p-1.5 text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
                aria-label="关闭对照栏"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5 scrollbar-thin">
              {focusedStep === 1 ? (
                <div className="space-y-4 text-sm leading-relaxed">
                  {project?.nextEpisodeHook &&
                  (project.nextEpisodeHook.location ||
                    project.nextEpisodeHook.time ||
                    project.nextEpisodeHook.situation) ? (
                    <>
                      {project.nextEpisodeHook.location && (
                        <div>
                          <div className="font-mono text-xs uppercase tracking-[0.16em] text-zinc-400">
                            衔接场景
                          </div>
                          <div className="mt-1 text-zinc-100">
                            {project.nextEpisodeHook.location}
                          </div>
                        </div>
                      )}
                      {project.nextEpisodeHook.time && (
                        <div>
                          <div className="font-mono text-xs uppercase tracking-[0.16em] text-zinc-400">
                            时间节点
                          </div>
                          <div className="mt-1 font-mono text-zinc-200">
                            {project.nextEpisodeHook.time}
                          </div>
                        </div>
                      )}
                      {project.nextEpisodeHook.situation && (
                        <div>
                          <div className="font-mono text-xs uppercase tracking-[0.16em] text-zinc-400">
                            开场悬念
                          </div>
                          <p className="mt-1 leading-7 text-zinc-200">
                            {project.nextEpisodeHook.situation}
                          </p>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="py-8 text-center text-sm text-zinc-400">
                      当前账本暂无下集衔接钩子记录。
                    </div>
                  )}
                </div>
              ) : prevStepBuf?.loading ? (
                <div className="py-10 text-center font-mono text-[13px] text-zinc-400">
                  正在加载上一步文件…
                </div>
              ) : prevStepBuf?.content ? (
                <MarkdownViewer content={prevStepBuf.content} />
              ) : (
                <div className="py-8 text-center text-sm text-zinc-400">
                  上一步暂无可对照的文本文件。
                </div>
              )}
            </div>
          </aside>
        )}

        {/* Central Single-Step Focused Canvas */}
        <main className="relative min-w-0 flex-1 overflow-y-auto px-5 pb-28 pt-6 sm:px-8 scrollbar-thin">
          <div className="mx-auto max-w-[920px]">
            {loading ? (
              <div className="flex flex-col items-center justify-center gap-3 py-28 text-sm tracking-[0.12em] text-zinc-300">
                <div className="h-6 w-6 animate-spin rounded-full border border-white/15 border-t-[#E2B354]" />
                正在加载工作台…
              </div>
            ) : error || !episode || !activeStepSummary ? (
              <div className="rounded-2xl border border-white/[0.1] bg-[#0D0E13] p-8 text-center">
                <AlertTriangle className="mx-auto h-7 w-7 text-[#EF4444]" />
                <p className="mt-3 text-base text-zinc-100">{error ?? '未找到剧集数据'}</p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => navigate(projectRoute(projectId, seasonId))}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.16] bg-white/[0.04] px-5 py-2.5 text-sm font-medium text-zinc-200 transition hover:bg-white/[0.1]"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    返回剧目主殿
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadEpisode(false)}
                    className="rounded-full bg-[#E2B354] px-5 py-2.5 text-sm font-semibold text-[#060608] transition hover:brightness-110"
                  >
                    重试
                  </button>
                </div>
              </div>
            ) : (
              <div key={focusedStep} className="animate-step-in space-y-6">
                {/* Step Editorial Title Header */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[13px] uppercase tracking-[0.16em]">
                    <span className="text-[#E2B354]">
                      Step {pad2(activeStepSummary.step)} · 阶段 {activeStepSummary.stageCode}
                    </span>
                    <span className="text-zinc-600">/</span>
                    <span className="text-zinc-300">{activeStepSummary.role}</span>
                    <span
                      className={cn(
                        'ml-auto tracking-[0.08em]',
                        getStepStatusMeta(activeStepSummary.status).textClass
                      )}
                    >
                      {getStepStatusMeta(activeStepSummary.status).label}
                    </span>
                  </div>
                  <h1 className="font-display text-3xl font-semibold tracking-[0.04em] text-white sm:text-[34px]">
                    {activeStepSummary.title}
                  </h1>
                  <p className="text-[15px] leading-7 text-zinc-300">
                    {PIPELINE_STAGES.find((s) => s.step === activeStepSummary.step)?.description}
                  </p>
                </div>

                {/* Subtle discrepancy hairline notice */}
                {episode.progressDiscrepancies.length > 0 && (
                  <div className="flex items-center gap-2 border-l-2 border-[#E2B354]/60 pl-3.5 text-[13px] text-[#F2D898]">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-[#E2B354]" />
                    <span>{episode.progressDiscrepancies.join('；')}</span>
                  </div>
                )}

                {/* Stale upstream banner */}
                {activeStepSummary.stale?.isStale && (
                  <div className="flex items-center gap-2 border-l-2 border-[#E2B354]/70 bg-[#E2B354]/[0.06] px-4 py-3 text-[13px] text-[#F2D898]">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-[#E2B354]" />
                    <span>
                      上游文件 <code className="font-mono">{activeStepSummary.stale.upstreamFile}</code>{' '}
                      已更新：{activeStepSummary.stale.reason}
                    </span>
                  </div>
                )}

                {/* Only the active step renders here */}
                {renderStepPanel(activeStepSummary)}
              </div>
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
          rhythmMode={episode?.rhythmMode}
          scriptSpec={episode?.scriptSpec}
          onOpenLightbox={setLightbox}
          onAgentRunningChange={setAgentRunning}
          onRunProgressChange={setRunProgress}
          cancelSignal={cancelSignal}
          onRunFinished={() => {
            void loadEpisode(true);
            setFiles((prev) => {
              const next: Record<string, FileBufferState> = {};
              for (const [k, v] of Object.entries(prev)) {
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

      {/* Centered Floating Frosted Glass Director Dock + Background AI Progress Capsule */}
      {!loading && episode && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2.5 px-4">
          {runProgress?.running && !drawerOpen && (
            <div className="pointer-events-auto animate-cinema-in relative w-full max-w-xl overflow-hidden rounded-2xl border border-[#E2B354]/35 bg-[#13151C]/92 px-4 py-2.5 shadow-dock backdrop-blur-xl">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
                  <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#E2B354]" />
                  <span className="truncate font-medium text-white">
                    ✦ {runProgress.headline}
                  </span>
                  <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[#EDD08A]">
                    · {runProgress.percent}%
                    {runningElapsedLabel ? ` · ${runningElapsedLabel}` : ''}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerTab('agent');
                      setDrawerOpen(true);
                    }}
                    className="rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-zinc-100 transition hover:bg-white/[0.12]"
                  >
                    展开查看
                  </button>
                  <button
                    type="button"
                    onClick={() => setCancelSignal((n) => n + 1)}
                    className="rounded-full border border-[#EF4444]/40 bg-[#EF4444]/15 px-2.5 py-1 text-xs font-medium text-[#FCA5A5] transition hover:bg-[#EF4444]/25"
                  >
                    停止
                  </button>
                </div>
              </div>
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#E2B354] via-[#F2D898] to-[#38BDF8] transition-all duration-500 ease-out"
                  style={{ width: `${Math.max(4, Math.min(100, runProgress.percent))}%` }}
                />
              </div>
            </div>
          )}

          <div className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#13151C]/88 p-1.5 shadow-dock backdrop-blur-xl">
            <button
              type="button"
              disabled={focusedStep <= 1}
              onClick={() => handleSelectStep((focusedStep - 1) as StepNumber)}
              className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium text-zinc-200 transition hover:bg-white/[0.08] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">上一步</span>
            </button>

            <span className="h-4 w-px bg-white/[0.12]" />

            <button
              type="button"
              onClick={toggleAgentDrawer}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium transition',
                drawerOpen && drawerTab === 'agent'
                  ? 'bg-[#E2B354]/18 text-[#EDD08A]'
                  : 'text-zinc-200 hover:bg-white/[0.08] hover:text-white'
              )}
            >
              <span>✦ AI 创作</span>
            </button>

            <button
              type="button"
              disabled={dockPrimaryState.disabled || dockAdvancing}
              title={dockPrimaryState.hint || undefined}
              onClick={() => void handleDockPrimaryAction()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#E2B354] px-5 py-2 text-sm font-semibold text-[#060608] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <span>{dockAdvancing ? '处理中…' : dockPrimaryState.label}</span>
              {!dockPrimaryState.label.includes('→') && !dockAdvancing && (
                <ArrowRight className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      )}

      {/* Modals & Lightbox */}
      <CreateSeasonModal
        open={createSeasonOpen}
        project={project}
        onClose={() => setCreateSeasonOpen(false)}
        onCreated={(updated, newSeasonId, newFirstEpisodeId) => {
          setProject(updated);
          const created = updated.seasons.find((s) => s.seasonId === newSeasonId);
          pushToast({
            tone: 'success',
            title: created
              ? `已开启第 ${pad2(created.seasonNumber)} 季 · ${created.title}`
              : '已开启新一季',
          });
          if (newSeasonId && newFirstEpisodeId && confirmLeaveIfDirty('进入新季第 01 集')) {
            navigate(episodeRoute(projectId, newSeasonId, newFirstEpisodeId));
          }
        }}
      />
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
