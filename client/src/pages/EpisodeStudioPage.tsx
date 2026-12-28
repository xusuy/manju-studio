import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  Clapperboard,
  FileCheck2,
  GitBranch,
  Lock,
  PanelRight,
  Plus,
  Sparkles,
} from 'lucide-react';
import type {
  AgentProgressPayload,
  AgentRunRecord,
  AgentStreamEvent,
  AgentTaskKind,
  EpisodeDetail,
  EpisodeSettingsReq,
  GeneratedAssetItem,
  HappyWanValidationReport,
  ProjectAssetsPayload,
  ProjectDetail,
  ScriptValidationReport,
  StepNumber,
  StoryboardValidationReport,
  VideoPickupItem,
} from '@manju/shared';
import { ApiError, api, subscribeAgentRunStream } from '../api/client';
import { AgentConfigModal } from '../components/AgentConfigModal';
import { CreateSeasonModal } from '../components/CreateSeasonModal';
import { ForceEpisodeModal } from '../components/ForceEpisodeModal';
import { MediaLightbox, type LightboxMedia } from '../components/MediaLightbox';
import { RuleLibraryModal } from '../components/RuleLibraryModal';
import type { FileBufferState } from '../components/steps/types';
import { useToast } from '../components/Toast';
import {
  ARCHIVE_NODE_ID,
  EMPTY_PROMPT_NODE_ID,
  EMPTY_SHOT_NODE_ID,
  promptNodeId,
  resolveDefaultFocusNodeId,
  shotNodeId,
  type InspectorTab,
  type LiveRunEntry,
  type MainViewMode,
  type ScriptQaChainStage,
  type StoryboardChainStage,
} from '../components/canvas/canvasTypes';
import {
  HappyWanGenModal,
  type HappyWanConfirmPayload,
} from '../components/canvas/HappyWanGenModal';
import {
  PickupShotModal,
  type PickupShotRangeOption,
} from '../components/canvas/PickupShotModal';
import { NodeInspectorDrawer } from '../components/canvas/NodeInspectorDrawer';
import { PipelineCanvasView } from '../components/canvas/PipelineCanvasView';
import { ScriptQaFusionView } from '../components/canvas/ScriptQaFusionView';
import { SourceEditorModal } from '../components/canvas/SourceEditorModal';
import { cn, formatDurationMs, formatElapsedClock, pad2 } from '../utils/format';
import { episodeRoute, projectRoute, setRememberedSeasonId } from '../utils/routes';

export const EpisodeStudioPage: React.FC = () => {
  const { projectId = '', seasonId = '', episodeId = '' } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();

  // Core data state
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [episode, setEpisode] = useState<EpisodeDetail | null>(null);
  const [projectAssets, setProjectAssets] = useState<ProjectAssetsPayload | null>(null);
  const [scriptReport, setScriptReport] = useState<ScriptValidationReport | null>(null);
  const [storyboardReport, setStoryboardReport] = useState<StoryboardValidationReport | null>(null);
  const [happywanReport, setHappywanReport] = useState<HappyWanValidationReport | null>(null);
  const [validatingScript, setValidatingScript] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settingsSaving, setSettingsSaving] = useState(false);

  // View & selection state
  const [viewMode, setViewMode] = useState<MainViewMode>('canvas');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [canvasFocusReq, setCanvasFocusReq] = useState<{ nodeId: string; seq: number } | null>(null);
  const initialFocusedRouteRef = useRef<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('node');
  const [epMenuOpen, setEpMenuOpen] = useState(false);
  const [mappingPreview, setMappingPreview] = useState<{ taskNo: string; shotNos: string[] } | null>(null);
  const [mediaRefreshKey, setMediaRefreshKey] = useState(0);

  // Unified file buffers
  const [files, setFiles] = useState<Record<string, FileBufferState>>({});
  const filesRef = useRef<Record<string, FileBufferState>>({});
  filesRef.current = files;

  // Modals
  const [agentConfigOpen, setAgentConfigOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [createSeasonOpen, setCreateSeasonOpen] = useState(false);
  const [forceBlock, setForceBlock] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxMedia | null>(null);
  const [fileModal, setFileModal] = useState<{
    open: boolean;
    title: string;
    relPath: string;
    initialMode: 'visual' | 'source';
  }>({ open: false, title: '', relPath: '', initialMode: 'source' });
  const [hwModal, setHwModal] = useState<{
    open: boolean;
    taskNo: string;
    resolution?: string;
  }>({ open: false, taskNo: '' });
  const [pickupModal, setPickupModal] = useState<{
    open: boolean;
    taskNo: string;
    parentVideoUrl: string;
    parentDurationSec: number;
    shotRanges: PickupShotRangeOption[];
    initialShotNo?: string;
    initialShotNos?: string[];
    initialStartSec?: number;
    initialEndSec?: number;
    existingPickup?: VideoPickupItem | null;
  }>({
    open: false,
    taskNo: '',
    parentVideoUrl: '',
    parentDurationSec: 0,
    shotRanges: [],
  });

  // Unified AI run state
  const [dryRunPreview, setDryRunPreview] = useState(false);
  const [aiRuns, setAiRuns] = useState<AgentRunRecord[]>([]);
  const [aiActiveRun, setAiActiveRun] = useState<AgentRunRecord | null>(null);
  const [liveRunsMap, setLiveRunsMap] = useState<Record<string, LiveRunEntry>>({});
  const [executingPromptTaskNo, setExecutingPromptTaskNo] = useState<string | null>(null);
  const [scriptQaChain, setScriptQaChain] = useState<{
    routeKey: string;
    dryRun: boolean;
    repairAttempted: boolean;
    stage: ScriptQaChainStage;
  } | null>(null);
  const scriptQaChainRef = useRef<{
    routeKey: string;
    dryRun: boolean;
    repairAttempted: boolean;
    stage: ScriptQaChainStage;
  } | null>(null);
  scriptQaChainRef.current = scriptQaChain;
  const [storyboardChain, setStoryboardChain] = useState<{
    routeKey: string;
    dryRun: boolean;
    stage: StoryboardChainStage;
  } | null>(null);
  const storyboardChainRef = useRef<{
    routeKey: string;
    dryRun: boolean;
    stage: StoryboardChainStage;
  } | null>(null);
  storyboardChainRef.current = storyboardChain;
  const [newlyGeneratedAssets, setNewlyGeneratedAssets] = useState<{
    runId: string;
    assets: GeneratedAssetItem[];
  } | null>(null);
  const startAiRunRef = useRef<
    ((params: {
      step: StepNumber;
      taskKind?: AgentTaskKind;
      dryRun?: boolean;
      userInstruction?: string;
      targetAssetRelPath?: string;
      happywanTaskNo?: string;
      happywanResolution?: '480p' | '720p' | '1080p';
      happywanSeed?: number;
      confirmToken?: string;
      postEditMode?: 'full' | 'rough_only';
      autoChainQa?: boolean;
      autoChainImages?: boolean;
      keepChain?: boolean;
    }) => Promise<void>) | null
  >(null);
  const [aiEvents, setAiEvents] = useState<AgentStreamEvent[]>([]);
  const [aiProgress, setAiProgress] = useState<AgentProgressPayload | null>(null);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const unsubRef = useRef<(() => void) | null>(null);
  const liveUnsubsRef = useRef<Map<string, () => void>>(new Map());
  const aiProgressRef = useRef<AgentProgressPayload | null>(null);
  aiProgressRef.current = aiProgress;
  const aiActiveRunRef = useRef<AgentRunRecord | null>(null);
  aiActiveRunRef.current = aiActiveRun;
  const liveRunsMapRef = useRef<Record<string, LiveRunEntry>>({});
  liveRunsMapRef.current = liveRunsMap;
  const liveRuns = useMemo(
    () => Object.values(liveRunsMap).filter((x) => x.run.status === 'running'),
    [liveRunsMap]
  );
  const anyLiveStreaming = liveRuns.length > 0;
  const primaryLiveRun = useMemo(() => {
    if (liveRuns.length === 0) return null;
    const focused = aiActiveRun
      ? liveRuns.find((x) => x.run.runId === aiActiveRun.runId)
      : undefined;
    return focused ?? liveRuns[0];
  }, [liveRuns, aiActiveRun]);

  const loadReqIdRef = useRef(0);
  const routeKey = `${projectId}/${seasonId}/${episodeId}`;
  const routeKeyRef = useRef(routeKey);
  routeKeyRef.current = routeKey;

  // Clock ticker for running AI (strictly tied to liveRuns.length > 0)
  useEffect(() => {
    if (!anyLiveStreaming) return;
    setClockTick(Date.now());
    const id = window.setInterval(() => setClockTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [anyLiveStreaming]);

  const runningElapsedLabel = useMemo(() => {
    if (!primaryLiveRun?.run.startedAt) return '';
    const started = Date.parse(primaryLiveRun.run.startedAt);
    if (Number.isNaN(started)) return '';
    return formatElapsedClock(Math.max(0, clockTick - started));
  }, [primaryLiveRun?.run.startedAt, clockTick]);

  // Unsaved draft protection
  const dirtyPaths = useMemo(
    () =>
      Object.values(files)
        .filter((f) => f.content !== f.savedContent)
        .map((f) => f.relPath),
    [files]
  );
  const hasAnyDirty = dirtyPaths.length > 0;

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

  // File buffer operations
  const loadFileIntoBuffer = useCallback(
    async (relPath: string, force = false) => {
      if (!relPath || !projectId) return;
      const existing = filesRef.current[relPath];
      if (!force && existing && (existing.loading || existing.sha256 || existing.exists)) {
        return;
      }
      if (force && existing && existing.content !== existing.savedContent) {
        const ok = window.confirm(
          '当前文件有未保存修改，刷新将用磁盘最新版本覆盖本地草稿，确认继续？'
        );
        if (!ok) return;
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
        void refreshAllData(true);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, pushToast]
  );

  // Data fetching
  const refreshAssets = useCallback(async () => {
    if (!projectId) return;
    try {
      const a = await api.getProjectAssets(projectId, seasonId);
      setProjectAssets(a);
    } catch {
      // silent background fetch
    }
  }, [projectId, seasonId]);

  const refreshReports = useCallback(
    async (
      ep?: EpisodeDetail
    ): Promise<{
      sb: StoryboardValidationReport | null;
      hw: HappyWanValidationReport | null;
    }> => {
      if (!projectId || !seasonId || !episodeId) return { sb: null, hw: null };
      const targetEp = ep ?? episode;
      const hasScript = targetEp?.steps.find((s) => s.step === 2)?.fileExists;
      const hasSb = targetEp?.steps.find((s) => s.step === 4)?.fileExists;
      const hasHw = targetEp?.steps.find((s) => s.step === 5)?.fileExists;

      const [, sb, hw] = await Promise.all([
        hasScript
          ? api
              .validateScript(projectId, seasonId, episodeId, {
                spec: targetEp?.scriptSpec,
                rhythmMode: targetEp?.rhythmMode,
              })
              .then((r) => {
                setScriptReport(r);
                return r;
              })
              .catch(() => {
                setScriptReport(null);
                return null;
              })
          : Promise.resolve().then(() => {
              setScriptReport(null);
              return null;
            }),
        hasSb
          ? api
              .validateStoryboard(projectId, seasonId, episodeId, {})
              .then((r) => {
                setStoryboardReport(r);
                return r;
              })
              .catch(() => {
                setStoryboardReport(null);
                return null;
              })
          : Promise.resolve().then(() => {
              setStoryboardReport(null);
              return null;
            }),
        hasHw
          ? api
              .validateHappyWan(projectId, seasonId, episodeId, {})
              .then((r) => {
                setHappywanReport(r);
                return r;
              })
              .catch(() => {
                setHappywanReport(null);
                return null;
              })
          : Promise.resolve().then(() => {
              setHappywanReport(null);
              return null;
            }),
      ]);
      return { sb, hw };
    },
    [projectId, seasonId, episodeId, episode]
  );

  const refreshAllData = useCallback(
    async (keepLoading = false) => {
      if (!projectId || !seasonId || !episodeId) return;
      const reqId = ++loadReqIdRef.current;
      if (!keepLoading) setLoading(true);
      setError(null);
      try {
        const [proj, ep, assets] = await Promise.all([
          api.getProject(projectId),
          api.getEpisode(projectId, seasonId, episodeId),
          api.getProjectAssets(projectId, seasonId).catch(() => null),
        ]);
        if (reqId !== loadReqIdRef.current) return;
        setProject(proj);
        setEpisode(ep);
        if (assets) setProjectAssets(assets);

        // Preload or refresh clean primary text files for steps 1, 2, 3, 4, 5
        for (const s of ep.steps) {
          if (!s.primaryFileRelPath) continue;
          const existing = filesRef.current[s.primaryFileRelPath];
          if (!existing || existing.content === existing.savedContent) {
            void loadFileIntoBuffer(s.primaryFileRelPath, Boolean(existing));
          }
        }
        const { sb, hw } = await refreshReports(ep);
        if (reqId !== loadReqIdRef.current) return;

        // On first load of this episode, automatically focus the current in-progress node & open its inspector
        if (initialFocusedRouteRef.current !== routeKeyRef.current) {
          initialFocusedRouteRef.current = routeKeyRef.current;
          let runningRecord = aiActiveRunRef.current;
          if (!runningRecord && ep.activeRunId) {
            runningRecord = await api.getAgentRun(ep.activeRunId).catch(() => null);
          }
          if (reqId !== loadReqIdRef.current) return;
          const focusId = resolveDefaultFocusNodeId(
            ep,
            sb?.shots ?? [],
            hw?.tasks ?? [],
            runningRecord
          );
          setSelectedNodeId(focusId);
          setInspectorTab('node');
          setInspectorOpen(true);
          setCanvasFocusReq((prev) => ({ nodeId: focusId, seq: (prev?.seq ?? 0) + 1 }));
        }
      } catch (err) {
        if (reqId !== loadReqIdRef.current) return;
        setError(err instanceof Error ? err.message : '加载剧集工作台失败');
      } finally {
        if (reqId === loadReqIdRef.current) setLoading(false);
      }
    },
    [projectId, seasonId, episodeId, loadFileIntoBuffer, refreshReports]
  );

  const refreshEpisodeOnly = useCallback(async () => {
    if (!projectId || !seasonId || !episodeId) return;
    try {
      const ep = await api.getEpisode(projectId, seasonId, episodeId);
      setEpisode(ep);
      void refreshReports(ep);
    } catch {
      // ignore
    }
  }, [projectId, seasonId, episodeId, refreshReports]);

  const handleAckStale = useCallback(
    async (steps: StepNumber[]) => {
      if (!projectId || !seasonId || !episodeId || steps.length === 0) return;
      try {
        const ep = await api.ackStale(projectId, seasonId, episodeId, { steps });
        setEpisode(ep);
        void refreshReports(ep);
        pushToast({
          tone: 'success',
          title: '已确认复核',
          description: '已同步最新上游版本基线。',
        });
      } catch (err) {
        pushToast({
          tone: 'error',
          title: '确认复核失败',
          description: err instanceof Error ? err.message : '请稍后重试',
        });
      }
    },
    [projectId, seasonId, episodeId, refreshReports, pushToast]
  );

  useEffect(() => {
    if (projectId && seasonId) {
      setRememberedSeasonId(projectId, seasonId);
    }
  }, [projectId, seasonId]);

  useEffect(() => {
    unsubRef.current?.();
    unsubRef.current = null;
    for (const fn of liveUnsubsRef.current.values()) fn();
    liveUnsubsRef.current.clear();
    setLiveRunsMap({});
    setAiActiveRun(null);
    setAiEvents([]);
    setAiProgress(null);
    setScriptQaChain(null);
    setStoryboardChain(null);
    setNewlyGeneratedAssets(null);
    setExecutingPromptTaskNo(null);
    setMappingPreview(null);
    setFiles({});
    initialFocusedRouteRef.current = null;
    setSelectedNodeId(null);
    setCanvasFocusReq(null);
    void refreshAllData(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, seasonId, episodeId]);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
      unsubRef.current = null;
      for (const fn of liveUnsubsRef.current.values()) fn();
      liveUnsubsRef.current.clear();
    };
  }, []);

  // Auto-upgrade placeholder selection once real shots or prompt tasks are compiled
  useEffect(() => {
    if (
      selectedNodeId === EMPTY_SHOT_NODE_ID &&
      storyboardReport &&
      storyboardReport.shots.length > 0
    ) {
      setSelectedNodeId(shotNodeId(storyboardReport.shots[0].shotNo));
    }
  }, [selectedNodeId, storyboardReport]);

  useEffect(() => {
    if (
      selectedNodeId === EMPTY_PROMPT_NODE_ID &&
      happywanReport &&
      happywanReport.tasks.length > 0
    ) {
      setSelectedNodeId(promptNodeId(happywanReport.tasks[0].taskNo));
    }
  }, [selectedNodeId, happywanReport]);

  const loadRuns = useCallback(async () => {
    try {
      const list = await api.listAgentRuns({ projectId, episodeKey: episode?.episodeKey });
      setAiRuns(list);
      // Reconcile any stale liveRunsMap entries that have already finished on the server
      const statusById = new Map(list.map((r) => [r.runId, r]));
      const staleIds = Object.keys(liveRunsMapRef.current).filter((id) => {
        const srv = statusById.get(id);
        return srv && srv.status !== 'running';
      });
      if (staleIds.length > 0) {
        for (const id of staleIds) {
          liveUnsubsRef.current.get(id)?.();
          liveUnsubsRef.current.delete(id);
        }
        setLiveRunsMap((prev) => {
          const next = { ...prev };
          for (const id of staleIds) delete next[id];
          return next;
        });
      }
    } catch {
      // ignore
    }
  }, [projectId, episode?.episodeKey]);

  const handleValidateScriptDraft = async (showToast = false) => {
    if (!episode) return;
    const scriptRel = episode.steps.find((s) => s.step === 2)?.primaryFileRelPath ?? '';
    const content = scriptRel ? filesRef.current[scriptRel]?.content : undefined;
    if (content !== undefined && !content.trim()) {
      setScriptReport(null);
      if (showToast) {
        pushToast({ tone: 'info', title: '尚未生成剧本内容，请先生成或编写后再校验' });
      }
      return;
    }
    setValidatingScript(true);
    try {
      const report = await api.validateScript(projectId, seasonId, episode.episodeId, {
        content,
        spec: episode.scriptSpec,
        rhythmMode: episode.rhythmMode,
      });
      setScriptReport(report);
      if (showToast) {
        pushToast({
          tone: report.passed ? 'success' : 'warn',
          title: report.passed
            ? `剧本校验通过（${report.totalChars} 字）`
            : `发现 ${report.issues.length} 项待关注问题`,
        });
      }
    } catch (err) {
      if (showToast) {
        pushToast({
          tone: 'error',
          title: '校验失败',
          description: err instanceof Error ? err.message : '未知错误',
        });
      }
    } finally {
      setValidatingScript(false);
    }
  };

  // Unified AI runner (supports multiple parallel video_gen streams simultaneously)
  const attachRunStream = useCallback(
    (runId: string, initialRun: AgentRunRecord, focusThisRun = true) => {
      // Unsubscribe any prior listener for the SAME runId only (never interrupt sibling parallel runs!)
      liveUnsubsRef.current.get(runId)?.();
      liveUnsubsRef.current.delete(runId);

      setLiveRunsMap((prev) => ({
        ...prev,
        [runId]: { run: initialRun, progress: null },
      }));

      if (focusThisRun) {
        unsubRef.current?.();
        unsubRef.current = null;
        setAiEvents([]);
        setAiProgress(null);
        setAiActiveRun(initialRun);
      }

      let lastErr = '';

      const unsub = subscribeAgentRunStream(runId, {
        onEvent: (ev) => {
          const isFocused = aiActiveRunRef.current?.runId === runId;
          if (isFocused) {
            setAiEvents((prev) => [...prev.slice(-1500), ev]);
          }
          if (ev.type === 'error') {
            lastErr = ev.data.message.replace(/^Error:\s*/i, '');
          }
          if (ev.type === 'meta') {
            setLiveRunsMap((prev) => {
              const cur = prev[runId];
              if (!cur) return prev;
              return {
                ...prev,
                [runId]: {
                  ...cur,
                  run: {
                    ...cur.run,
                    engineLabel: ev.data.engineLabel || cur.run.engineLabel,
                    taskKind: ev.data.taskKind || cur.run.taskKind,
                    startedAt: ev.data.startedAt || cur.run.startedAt,
                  },
                },
              };
            });
            if (isFocused) {
              setAiActiveRun((prev) =>
                prev && prev.runId === runId
                  ? {
                      ...prev,
                      engineLabel: ev.data.engineLabel || prev.engineLabel,
                      taskKind: ev.data.taskKind || prev.taskKind,
                      startedAt: ev.data.startedAt || prev.startedAt,
                    }
                  : prev
              );
            }
          }
          if (ev.type === 'progress') {
            setLiveRunsMap((prev) => {
              const cur = prev[runId];
              if (!cur) return prev;
              return { ...prev, [runId]: { ...cur, progress: ev.data } };
            });
            if (isFocused) {
              setAiProgress(ev.data);
            }
            if (
              initialRun.step === 4 &&
              (initialRun.taskKind ?? 'general') === 'general' &&
              ev.data.headline?.includes('自动补齐')
            ) {
              setStoryboardChain((prev) =>
                prev && prev.stage !== 'generating_images'
                  ? { ...prev, stage: 'generating_images' }
                  : prev ?? {
                      routeKey: routeKeyRef.current,
                      dryRun: false,
                      stage: 'generating_images',
                    }
              );
            }
          }
          if (ev.type === 'done') {
            liveUnsubsRef.current.delete(runId);
            const finalStatus = ev.data.status;

            setLiveRunsMap((prev) => {
              const next = { ...prev };
              delete next[runId];
              return next;
            });

            const remainingRunning = Object.values(liveRunsMapRef.current).filter(
              (x) => x.run.runId !== runId && x.run.status === 'running'
            );

            const finishedProgress: AgentProgressPayload = {
              phase: 'finalizing',
              percent: finalStatus === 'completed' ? 100 : aiProgressRef.current?.percent ?? 0,
              headline:
                finalStatus === 'completed'
                  ? 'AI 已完成'
                  : finalStatus === 'cancelled'
                  ? '已手动停止'
                  : '执行未成功',
              detail:
                finalStatus === 'completed'
                  ? `耗时 ${formatDurationMs(ev.data.durationMs)}`
                  : lastErr || `耗时 ${formatDurationMs(ev.data.durationMs)}`,
              engineLabel: 'AI',
              ts: new Date().toISOString(),
            };

            if (remainingRunning.length > 0) {
              // If the focused run just finished while sibling parallel run(s) are still active,
              // promote the next active sibling so single-run indicators stay accurate.
              if (isFocused) {
                const nextActive = remainingRunning[0];
                setAiActiveRun(nextActive.run);
                setAiProgress(nextActive.progress);
              }
            } else {
              // All live runs have finished: settle active run to the final completed record
              setAiProgress(finishedProgress);
              setAiActiveRun((prev) => {
                const base = prev && prev.runId === runId ? prev : initialRun;
                return {
                  ...base,
                  status: finalStatus,
                  endedAt: base.endedAt || new Date().toISOString(),
                  durationMs: ev.data.durationMs,
                  exitCode: ev.data.exitCode,
                  errorMessage: lastErr || base.errorMessage,
                };
              });
            }

            const finishedStep = initialRun.step;
            const finishedKind = initialRun.taskKind ?? 'general';
            const activeChain = scriptQaChainRef.current;
            const sameRouteChain =
              activeChain && activeChain.routeKey === routeKeyRef.current ? activeChain : null;
            const activeSbChain = storyboardChainRef.current;
            const sameRouteSbChain =
              activeSbChain && activeSbChain.routeKey === routeKeyRef.current ? activeSbChain : null;

            // Preserve dirty drafts, clear clean cached files so they reload fresh from disk
            setFiles((prev) => {
              const next: Record<string, FileBufferState> = {};
              for (const [k, v] of Object.entries(prev)) {
                if (v.content !== v.savedContent) {
                  next[k] = v;
                }
              }
              return next;
            });
            setMediaRefreshKey((k) => k + 1);
            void refreshAllData(true);
            void loadRuns();

            if (finalStatus !== 'completed') {
              if (sameRouteChain) setScriptQaChain(null);
              if (sameRouteSbChain) setStoryboardChain(null);
              if (finalStatus === 'failed') {
                pushToast({
                  tone: 'error',
                  title: 'AI 执行未成功',
                  description: lastErr || '请展开 AI 进度面板查看详情',
                });
              }
              return;
            }

            // Backend now auto-runs missing-asset image generation right inside Step 4 (no manual click / survives refresh).
            // Keep Step 4 completion UX crisp for both standalone image_gen and unified storyboard+auto-image runs.
            if (finishedStep === 4 && (finishedKind === 'general' || finishedKind === 'image_gen')) {
              if (sameRouteSbChain) setStoryboardChain(null);
              const genAssets = ev.data.generatedAssets ?? [];
              if (genAssets.length > 0) {
                setNewlyGeneratedAssets({ runId, assets: genAssets });
                setInspectorTab('node');
                setInspectorOpen(true);
                const firstShot = genAssets.find((g) => g.referencedShots && g.referencedShots.length > 0)
                  ?.referencedShots?.[0];
                if (firstShot) {
                  setSelectedNodeId(shotNodeId(firstShot));
                }
                pushToast({
                  tone: 'success',
                  title:
                    finishedKind === 'general'
                      ? `分镜拆解完成，并已自动补齐 ${genAssets.length} 张缺失资产图`
                      : `AI 已补齐 ${genAssets.length} 张资产图`,
                  description: '已在右侧面板直接展开目检验收画廊，无需去资产库翻找。',
                });
                return;
              }

              if (finishedKind === 'general') {
                void (async () => {
                  try {
                    const sbReport = await api.validateStoryboard(projectId, seasonId, episodeId, {});
                    const missingRefs = [
                      ...new Set(
                        sbReport.shots.flatMap((s) =>
                          s.resolvedAssets.filter((a) => !a.existsOnDisk).map((a) => a.ref)
                        )
                      ),
                    ];
                    if (sbReport.shots.length > 0) {
                      setSelectedNodeId(shotNodeId(sbReport.shots[0].shotNo));
                    }
                    if (missingRefs.length === 0) {
                      pushToast({
                        tone: 'success',
                        title: `分镜拆解完成（${sbReport.shotCount} 镜）`,
                        description: '全部引用资产均已齐备，可直接进入 04A 编译视频提示词。',
                      });
                    } else {
                      pushToast({
                        tone: 'warn',
                        title: `分镜拆解完成，但仍有 ${missingRefs.length} 项缺图未补齐`,
                        description: `缺失资产：${missingRefs.slice(0, 4).join('、')}（可在右侧面板核对日志或重新补绘）`,
                      });
                    }
                  } catch {
                    pushToast({
                      tone: 'success',
                      title: '分镜拆解完成',
                      description: `耗时 ${formatDurationMs(ev.data.durationMs)}`,
                    });
                  }
                })();
                return;
              }

              pushToast({
                tone: 'info',
                title: 'AI 补图执行完成',
                description: sameRouteSbChain?.dryRun
                  ? '当前为演练模式，未实际写入图片。'
                  : '未检测到新增图片文件，请查看 AI 日志或剩余缺图提示。',
              });
              return;
            }

            // Auto-chain: Step 2 (Script) -> [optional 1 auto-repair if deterministic rules failed] -> Step 3 (Isolated QA)
            if (finishedStep === 2 && finishedKind === 'general' && sameRouteChain) {
              void (async () => {
                try {
                  const latestEp = await api.getEpisode(projectId, seasonId, episodeId);
                  if (routeKeyRef.current !== sameRouteChain.routeKey) return;
                  const s2 = latestEp.steps.find((s) => s.step === 2);
                  const s3 = latestEp.steps.find((s) => s.step === 3);

                  if (s3 && s3.status !== 'locked' && !latestEp.circuitBreakerTripped) {
                    setScriptQaChain({ ...sameRouteChain, stage: 'qa' });
                    pushToast({
                      tone: 'info',
                      title: '①/2 剧本已生成，自动启动独立质检',
                      description: '正在新会话中执行编审分离终审质检…',
                    });
                    await startAiRunRef.current?.({
                      step: 3,
                      dryRun: sameRouteChain.dryRun,
                      keepChain: true,
                    });
                    return;
                  }

                  if (
                    s2?.validationStatus === 'fail' &&
                    !sameRouteChain.repairAttempted &&
                    !sameRouteChain.dryRun
                  ) {
                    const report = await api
                      .validateScript(projectId, seasonId, episodeId, {
                        spec: latestEp.scriptSpec,
                        rhythmMode: latestEp.rhythmMode,
                      })
                      .catch(() => null);
                    if (routeKeyRef.current !== sameRouteChain.routeKey) return;
                    const errList = (report?.issues ?? [])
                      .filter((i) => i.severity === 'error')
                      .map((i) => `[${i.rule}] ${i.message}`)
                      .slice(0, 5)
                      .join('；');
                    setScriptQaChain({
                      ...sameRouteChain,
                      repairAttempted: true,
                      stage: 'repairing',
                    });
                    pushToast({
                      tone: 'warn',
                      title: '检测到规则偏差，AI 自动修正后再质检',
                      description: errList || '正在对齐时长与字数规格…',
                    });
                    await startAiRunRef.current?.({
                      step: 2,
                      dryRun: false,
                      keepChain: true,
                      userInstruction: `刚才生成的剧本未通过基础规则校验（实测 ${report?.totalChars ?? '未知'} 字 / ${report?.totalDurationSec ?? '未知'} 秒，要求时长 ${report?.durationRange.min ?? ''}–${report?.durationRange.max ?? ''} 秒、字数硬上限 ${report?.charLimit.hardMax ?? ''} 字；报错：${errList || '请核对时间轴连续性、字数与红线禁词'}）。请严格修正上述全部问题并覆写目标剧本文件。`,
                    });
                    return;
                  }

                  setScriptQaChain(null);
                  pushToast({
                    tone: 'warn',
                    title: '剧本已生成，但有基础规则报错',
                    description: '请先在双栏中查看并修正后再启动独立质检。',
                  });
                } catch {
                  setScriptQaChain(null);
                }
              })();
              return;
            }

            if (finishedStep === 3 && finishedKind === 'general') {
              if (sameRouteChain) setScriptQaChain(null);
              void (async () => {
                try {
                  const latestEp = await api.getEpisode(projectId, seasonId, episodeId);
                  const s3 = latestEp.steps.find((s) => s.step === 3);
                  const s6 = latestEp.steps.find((s) => s.step === 6);
                  if (s3?.validationStatus === 'pass') {
                    if (
                      initialRun.mode === 'cli' &&
                      s6 &&
                      s6.status !== 'completed' &&
                      s6.status !== 'locked'
                    ) {
                      pushToast({
                        tone: 'success',
                        title: '独立质检 PASS，正在后台自动回写定稿账本',
                        description: '回写完成即解锁下一集；您可同步开始「03 · 分镜拆解」，互不阻塞。',
                      });
                      await startAiRunRef.current?.({
                        step: 6,
                        taskKind: 'general',
                        dryRun: false,
                        keepChain: true,
                      });
                      return;
                    }
                    pushToast({
                      tone: 'success',
                      title: '剧本生成并独立质检 PASS',
                      description: '已自动解锁「03 · 分镜拆解」与定稿账本回写。',
                    });
                  } else if (s3?.validationStatus === 'fail') {
                    pushToast({
                      tone: 'warn',
                      title: `独立质检未通过（打回 ${latestEp.qaRejectCount}/${latestEp.maxQaRetries || 3}）`,
                      description: '已保留质检意见，可一键让 AI 按意见修订并重检。',
                    });
                  } else {
                    pushToast({
                      tone: 'success',
                      title: '独立质检完成',
                      description: `耗时 ${formatDurationMs(ev.data.durationMs)}`,
                    });
                  }
                } catch {
                  pushToast({
                    tone: 'success',
                    title: 'AI 生成完成',
                    description: `耗时 ${formatDurationMs(ev.data.durationMs)}`,
                  });
                }
              })();
              return;
            }

            if (finishedStep === 5 && finishedKind === 'general') {
              void (async () => {
                try {
                  const latestEp = await api.getEpisode(projectId, seasonId, episodeId);
                  const s5 = latestEp.steps.find((s) => s.step === 5);
                  const s6 = latestEp.steps.find((s) => s.step === 6);
                  if (
                    initialRun.mode === 'cli' &&
                    s5?.status === 'completed' &&
                    s6 &&
                    s6.status !== 'completed' &&
                    s6.status !== 'locked'
                  ) {
                    pushToast({
                      tone: 'success',
                      title: '视频提示词编译通过，正在后台自动回写定稿账本',
                      description: '不阻塞视频生成，您可直接提交 04B 视频任务。',
                    });
                    await startAiRunRef.current?.({
                      step: 6,
                      taskKind: 'general',
                      dryRun: false,
                      keepChain: true,
                    });
                    return;
                  }
                } catch {
                  // ignore auto-chain fallback
                }
                pushToast({
                  tone: 'success',
                  title: '视频提示词编译完成',
                  description: `耗时 ${formatDurationMs(ev.data.durationMs)}`,
                });
              })();
              return;
            }

            if (finishedStep === 6 && finishedKind === 'general') {
              pushToast({
                tone: 'success',
                title: '定稿账本已由 AI 自动回写完成',
                description: `耗时 ${formatDurationMs(ev.data.durationMs)} · 本集进度已更新并解锁下一集`,
              });
              return;
            }

            if (finishedKind === 'post_edit') {
              void (async () => {
                try {
                  const latestEp = await api.getEpisode(projectId, seasonId, episodeId);
                  const s6 = latestEp.steps.find((s) => s.step === 6);
                  if (
                    initialRun.mode === 'cli' &&
                    s6 &&
                    s6.status !== 'completed' &&
                    s6.status !== 'locked'
                  ) {
                    pushToast({
                      tone: 'success',
                      title: '剪映多轨草稿已预装，正在自动回写定稿账本',
                      description: `耗时 ${formatDurationMs(ev.data.durationMs)} · 账本写完将自动标为完结`,
                    });
                    await startAiRunRef.current?.({
                      step: 6,
                      taskKind: 'general',
                      dryRun: false,
                      keepChain: true,
                    });
                    return;
                  }
                } catch {
                  // ignore auto-chain fallback
                }
                pushToast({
                  tone: 'success',
                  title: '剪映多轨草稿已预装完成',
                  description: `耗时 ${formatDurationMs(ev.data.durationMs)} · 可直接打开剪映专业版与右侧操作单`,
                });
              })();
              return;
            }

            if (finishedKind === 'video_gen' && initialRun.happywanTaskNo) {
              pushToast({
                tone: 'success',
                title: `任务 ${initialRun.happywanTaskNo} 视频已出片`,
                description: `耗时 ${formatDurationMs(ev.data.durationMs)}`,
              });
              return;
            }

            pushToast({
              tone: 'success',
              title: 'AI 生成完成',
              description: `耗时 ${formatDurationMs(ev.data.durationMs)}`,
            });
          }
        },
        onError: () => {
          liveUnsubsRef.current.delete(runId);
          setLiveRunsMap((prev) => {
            const next = { ...prev };
            delete next[runId];
            return next;
          });
          setAiActiveRun((prev) =>
            prev && prev.runId === runId && prev.status === 'running'
              ? {
                  ...prev,
                  status: 'interrupted',
                  errorMessage: '本地后端服务重启或连接断开，任务已中断（请核对后重新提交或续查）',
                }
              : prev
          );
          setAiProgress((prev) =>
            prev && aiActiveRunRef.current?.runId === runId
              ? {
                  ...prev,
                  phase: 'finalizing',
                  headline: '任务已中断',
                  detail: '本地后端服务重启或连接断开，请重新提交',
                  ts: new Date().toISOString(),
                }
              : prev
          );
          pushToast({
            tone: 'warn',
            title:
              initialRun.taskKind === 'video_gen' && initialRun.happywanTaskNo
                ? `任务 ${initialRun.happywanTaskNo} 连接已中断`
                : 'AI 任务连接已中断',
            description: '本地后端曾发生重启导致进程终止，请确认后重新提交。',
          });
          void loadRuns();
        },
      });
      liveUnsubsRef.current.set(runId, unsub);
    },
    [projectId, seasonId, episodeId, pushToast, refreshAllData, loadRuns]
  );

  const handleStartAiRun = useCallback(
    async (params: {
      step: StepNumber;
      taskKind?: AgentTaskKind;
      dryRun?: boolean;
      userInstruction?: string;
      targetAssetRelPath?: string;
      happywanTaskNo?: string;
      happywanResolution?: '480p' | '720p' | '1080p';
      happywanSeed?: number;
      confirmToken?: string;
      postEditMode?: 'full' | 'rough_only';
      autoChainQa?: boolean;
      autoChainImages?: boolean;
      keepChain?: boolean;
    }) => {
      if (!projectId || !seasonId || !episodeId) return;
      const shouldChainQa =
        !params.keepChain &&
        params.step === 2 &&
        (!params.taskKind || params.taskKind === 'general') &&
        params.autoChainQa !== false;
      const shouldChainImages =
        !params.keepChain &&
        params.step === 4 &&
        (!params.taskKind || params.taskKind === 'general') &&
        params.autoChainImages !== false;
      if (shouldChainQa) {
        setScriptQaChain({
          routeKey: routeKeyRef.current,
          dryRun: Boolean(params.dryRun),
          repairAttempted: false,
          stage: 'writing',
        });
        setStoryboardChain(null);
      } else if (shouldChainImages) {
        setStoryboardChain({
          routeKey: routeKeyRef.current,
          dryRun: Boolean(params.dryRun),
          stage: 'splitting',
        });
        setScriptQaChain(null);
      } else if (!params.keepChain) {
        setScriptQaChain(null);
        setStoryboardChain(null);
      }
      try {
        const record = await api.startAgentRun({
          projectId,
          seasonId,
          episodeId,
          step: params.step,
          mode: params.dryRun ? 'dry-run' : 'cli',
          taskKind: params.taskKind ?? 'general',
          userInstruction: params.userInstruction,
          targetAssetRelPath: params.targetAssetRelPath,
          happywanTaskNo: params.happywanTaskNo,
          happywanResolution: params.happywanResolution,
          happywanSeed: params.happywanSeed,
          confirmToken: params.confirmToken,
          postEditMode: params.postEditMode,
        });
        const inferredPromptTask =
          params.step === 5 && params.taskKind !== 'video_gen'
            ? params.userInstruction?.match(/任务\s*(\d{2})/)?.[1] ?? null
            : null;
        setExecutingPromptTaskNo(inferredPromptTask);
        setAiRuns((prev) => [record, ...prev.filter((r) => r.runId !== record.runId)]);
        setInspectorOpen(true);
        attachRunStream(record.runId, record);
      } catch (err) {
        setScriptQaChain(null);
        setStoryboardChain(null);
        pushToast({
          tone: 'error',
          title: '启动 AI 失败',
          description: err instanceof Error ? err.message : '未知错误',
        });
      }
    },
    [projectId, seasonId, episodeId, attachRunStream, pushToast]
  );
  startAiRunRef.current = handleStartAiRun;

  const handleCancelAiRun = useCallback(async (targetRunId?: string) => {
    const id = targetRunId ?? aiActiveRunRef.current?.runId ?? Object.keys(liveRunsMapRef.current)[0];
    if (!id) return;
    const entry = liveRunsMapRef.current[id];
    if (!entry || entry.run.taskKind !== 'video_gen') {
      setScriptQaChain(null);
      setStoryboardChain(null);
    }
    try {
      await api.cancelAgentRun(id);
      pushToast({
        tone: 'info',
        title: entry?.run.happywanTaskNo ? `已停止任务 ${entry.run.happywanTaskNo}` : '已发送停止指令',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '停止失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  }, [pushToast]);

  const handleConfirmHappyWan = (payload: HappyWanConfirmPayload) => {
    const active = Object.values(liveRunsMapRef.current).filter((x) => x.run.status === 'running');
    const promptBlocked = active.some(
      (x) =>
        x.run.taskKind === 'general' &&
        x.run.step === 5 &&
        (!x.run.happywanTaskNo || x.run.happywanTaskNo === payload.taskNo)
    );
    if (promptBlocked) {
      pushToast({
        tone: 'warn',
        title: `任务 ${payload.taskNo} 的提示词正在编译/重编中`,
        description: '请等待提示词编译完成并落盘后再提交视频生成',
      });
      return;
    }
    void handleStartAiRun({
      step: 5,
      taskKind: 'video_gen',
      dryRun: payload.dryRun,
      happywanTaskNo: payload.taskNo,
      happywanResolution: payload.resolution,
      happywanSeed: payload.seed,
      confirmToken: payload.confirmToken,
    });
  };

  // Settings update
  const handleUpdateSettings = useCallback(
    async (patch: EpisodeSettingsReq): Promise<boolean> => {
      if (!projectId || !seasonId || !episodeId) return false;
      const key = routeKeyRef.current;
      setSettingsSaving(true);
      try {
        const updated = await api.updateEpisodeSettings(projectId, seasonId, episodeId, patch);
        if (key !== routeKeyRef.current) return false;
        setEpisode(updated);
        if (patch.scriptSpec !== undefined) {
          const beatPath = updated.steps[0]?.primaryFileRelPath;
          if (beatPath) void loadFileIntoBuffer(beatPath, true);
        }
        void refreshReports(updated);
        return true;
      } catch (err) {
        if (key !== routeKeyRef.current) return false;
        pushToast({
          tone: 'error',
          title: '同步剧集节奏设置失败',
          description: err instanceof Error ? err.message : '未知错误',
        });
        return false;
      } finally {
        if (key === routeKeyRef.current) setSettingsSaving(false);
      }
    },
    [projectId, seasonId, episodeId, pushToast, refreshReports, loadFileIntoBuffer]
  );

  // Navigation & Episode creation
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
      const ep = await api.createNextEpisode(projectId, seasonId, {
        ...(force ? { force: true, reason } : {}),
        skipAutoBeat: true,
      });
      let aiStarted = false;
      try {
        await api.startAgentRun({
          projectId,
          seasonId: ep.seasonId,
          episodeId: ep.episodeId,
          step: 1,
          mode: 'cli',
          taskKind: 'general',
        });
        aiStarted = true;
      } catch (startErr) {
        pushToast({
          tone: 'warn',
          title: `已开启第 ${pad2(ep.episodeNumber)} 集（待手动启动 AI 节拍）`,
          description:
            startErr instanceof Error ? startErr.message : '请点击第 1 步「启动 AI 生成」',
        });
      }
      if (aiStarted) {
        pushToast({
          tone: 'success',
          title: `已开启第 ${pad2(ep.episodeNumber)} 集，AI 正按新规设计节拍…`,
        });
      }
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

  const handleCreateOrEnterNextEpisode = () => {
    if (episode?.nextEpisodeId) {
      if (!confirmLeaveIfDirty('进入下一集')) return;
      navigate(episodeRoute(projectId, seasonId, episode.nextEpisodeId));
      return;
    }
    void handleCreateNextEpisode();
  };

  const handleOpenFileModal = (
    title: string,
    relPath: string,
    initialMode: 'visual' | 'source' = 'source'
  ) => {
    if (!filesRef.current[relPath]) {
      void loadFileIntoBuffer(relPath, false);
    }
    setFileModal({ open: true, title, relPath, initialMode });
  };

  // Derived summaries
  const currentEpisodeLabel = useMemo(() => {
    if (!episode) return episodeId;
    const epNumLabel = `第 ${pad2(episode.episodeNumber)} 集`;
    const seasonPrefix =
      (project?.seasons.length ?? 0) > 1 ? `第 ${pad2(episode.seasonNumber)} 季 · ` : '';
    if (episode.title && episode.title !== episode.episodeId && episode.title !== epNumLabel) {
      return `${seasonPrefix}${epNumLabel} · ${episode.title}`;
    }
    return `${seasonPrefix}${epNumLabel}`;
  }, [episode, episodeId, project?.seasons.length]);

  const beatRelPath = episode?.steps.find((s) => s.step === 1)?.primaryFileRelPath ?? '';
  const scriptRelPath = episode?.steps.find((s) => s.step === 2)?.primaryFileRelPath ?? '';
  const qaRelPath = episode?.steps.find((s) => s.step === 3)?.primaryFileRelPath ?? '';

  const beatSummaryText = useMemo(() => {
    const raw = beatRelPath ? files[beatRelPath]?.content ?? '' : '';
    return raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('---') && !l.startsWith('|'))
      .map((l) =>
        l
          .replace(/^[-*>]\s+/, '')
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          .replace(/`([^`]+)`/g, '$1')
      )
      .slice(0, 3)
      .join(' ');
  }, [beatRelPath, files]);

  const handleValidateStoryboardDraft = useCallback(async () => {
    if (!episode) return;
    const sbRel = episode.steps.find((s) => s.step === 4)?.primaryFileRelPath ?? '';
    const content = sbRel ? filesRef.current[sbRel]?.content : undefined;
    try {
      const report = await api.validateStoryboard(projectId, seasonId, episode.episodeId, {
        content: content || undefined,
      });
      setStoryboardReport(report);
      pushToast({
        tone: report.passed ? 'success' : 'warn',
        title: report.passed
          ? `分镜校验通过（共 ${report.shotCount} 镜）`
          : `分镜校验发现 ${report.issues.length} 项问题`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '分镜校验失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  }, [episode, projectId, seasonId, pushToast]);

  const handleValidateHappyWanDraft = useCallback(async () => {
    if (!episode) return;
    const hwRel = episode.steps.find((s) => s.step === 5)?.primaryFileRelPath ?? '';
    const content = hwRel ? filesRef.current[hwRel]?.content : undefined;
    try {
      const report = await api.validateHappyWan(projectId, seasonId, episode.episodeId, {
        content: content || undefined,
      });
      setHappywanReport(report);
      pushToast({
        tone: report.passed ? 'success' : 'warn',
        title: report.passed
          ? 'HappyWan 8 项门禁校验全部通过'
          : 'HappyWan 门禁校验存在待处理项',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'HappyWan 校验失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  }, [episode, projectId, seasonId, pushToast]);

  const handleSelectHistoryRun = useCallback(
    (run: AgentRunRecord) => {
      if (run.status === 'running') {
        attachRunStream(run.runId, run, true);
        return;
      }
      unsubRef.current?.();
      setAiActiveRun(run);
      setAiEvents([]);
      setAiProgress(null);
      unsubRef.current = subscribeAgentRunStream(run.runId, {
        onEvent: (ev) => {
          setAiEvents((prev) => [...prev.slice(-1500), ev]);
          if (ev.type === 'progress') setAiProgress(ev.data);
          if (ev.type === 'done') {
            setAiActiveRun((prev) =>
              prev && prev.runId === run.runId
                ? { ...prev, status: ev.data.status, durationMs: ev.data.durationMs }
                : prev
            );
          }
        },
        onError: () => {},
      });
    },
    [attachRunStream]
  );

  // Auto-restore ALL running SSE subscriptions if active runs exist on the server after reload
  useEffect(() => {
    const activeRunId = episode?.activeRunId;
    if (!activeRunId || !episode?.episodeKey) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await api.listAgentRuns({ projectId, episodeKey: episode.episodeKey });
        if (cancelled) return;
        setAiRuns(list);
        const runningList = list.filter((r) => r.status === 'running');
        runningList.forEach((r, idx) => {
          if (!liveUnsubsRef.current.has(r.runId)) {
            attachRunStream(r.runId, r, idx === 0 && !aiActiveRunRef.current);
          }
        });
      } catch {
        // ignore restore error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [episode?.activeRunId, episode?.episodeKey, projectId, attachRunStream]);

  const qaVerdict = useMemo<'pass' | 'fail' | 'pending'>(() => {
    const step3 = episode?.steps.find((s) => s.step === 3);
    if (!step3?.fileExists) return 'pending';
    if (episode?.circuitBreakerTripped || step3.validationStatus === 'fail') return 'fail';
    if (step3.validationStatus === 'pass') return 'pass';
    return 'pending';
  }, [episode]);

  const qaIssueCount = scriptReport?.issues.length ?? 0;
  const hasMultipleSeasons = (project?.seasons.length ?? 0) > 1;
  const nextUncreatedBlueprint = useMemo(
    () => project?.seasonBlueprints?.find((bp) => !bp.alreadyCreated) ?? null,
    [project]
  );

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-[#060608] text-zinc-100">
      <div className="film-grain" />

      {/* Top 56px Director's Mastering Console Header */}
      <header className="relative z-40 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-gradient-to-b from-[#10121a]/95 to-[#090a0f]/95 px-3 shadow-[0_10px_30px_-16px_rgba(0,0,0,0.9)] backdrop-blur-xl sm:px-5">
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px opacity-75"
          style={{
            background:
              'linear-gradient(90deg, transparent 0%, rgba(226,179,84,0.35) 28%, rgba(255,244,209,0.45) 50%, rgba(56,189,248,0.3) 72%, transparent 100%)',
          }}
        />
        {/* Left: Back + Project / Episode Switcher */}
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={handleNavigateBack}
            className="group inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/[0.14] bg-white/[0.05] text-zinc-200 transition hover:border-[#e2b354]/50 hover:bg-white/[0.1] hover:text-white active:scale-95"
            title="返回剧目主殿"
          >
            <ArrowLeft className="h-4 w-4 transition-transform duration-200 group-hover:-translate-x-0.5" />
          </button>

          <div className="relative flex min-w-0 items-center gap-2 text-xs">
            <span className="hidden max-w-[150px] items-center gap-1.5 truncate font-display text-[13px] font-semibold tracking-[0.04em] text-zinc-200 md:inline-flex">
              <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[#e2b354]" />
              <span className="truncate">{project?.name ?? projectId}</span>
            </span>
            <span className="hidden text-zinc-600 md:inline">/</span>
            <button
              type="button"
              onClick={() => setEpMenuOpen((v) => !v)}
              title={currentEpisodeLabel}
              className="inline-flex max-w-[240px] items-center gap-1.5 rounded-full border border-white/[0.14] bg-[#0e1017]/90 px-3 py-1 font-medium text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition hover:border-[#e2b354]/45 hover:bg-white/[0.09] xl:max-w-[300px]"
            >
              <span className="truncate font-mono text-xs tabular-nums">
                {currentEpisodeLabel}
              </span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-300" />
            </button>

            {hasAnyDirty && (
              <span
                className="hidden h-2 w-2 rounded-full bg-[#e2b354] sm:inline-block"
                title={`有 ${dirtyPaths.length} 个未保存草稿`}
              />
            )}

            {epMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setEpMenuOpen(false)} />
                <div className="animate-cinema-in absolute left-0 top-10 z-50 w-80 overflow-hidden rounded-xl border border-white/15 bg-[#13151c] shadow-2xl shadow-black/80">
                  <div className="max-h-[65vh] overflow-y-auto p-1.5 scrollbar-thin">
                    {(project?.seasons ?? []).map((season) => (
                      <div key={season.seasonId} className={cn(hasMultipleSeasons && 'mb-1.5 last:mb-0')}>
                        {hasMultipleSeasons && (
                          <div className="px-3 pb-1 pt-1.5 font-mono text-xs text-zinc-400">
                            第 {pad2(season.seasonNumber)} 季 · {season.title}
                          </div>
                        )}
                        {season.episodes.map((ep) => {
                          const epNumLabel = `第 ${pad2(ep.episodeNumber)} 集`;
                          const rowLabel =
                            ep.title && ep.title !== ep.episodeId && ep.title !== epNumLabel
                              ? `${epNumLabel} · ${ep.title}`
                              : epNumLabel;
                          const isCurrent =
                            season.seasonId === seasonId && ep.episodeId === episodeId;
                          return (
                            <button
                              key={`${season.seasonId}-${ep.episodeId}`}
                              type="button"
                              onClick={() => handleSwitchEpisode(season.seasonId, ep.episodeId)}
                              className={cn(
                                'flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition',
                                isCurrent
                                  ? 'bg-[#e2b354]/15 text-[#edd08a]'
                                  : 'text-zinc-200 hover:bg-white/[0.06]'
                              )}
                            >
                              <span className="truncate">{rowLabel}</span>
                              <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-400">
                                {ep.completedSteps}/{ep.totalSteps}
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
                      className="flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-[#e2b354] transition hover:bg-[#e2b354]/10"
                    >
                      <Plus className="h-4 w-4" />
                      新建下一集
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
                            'flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition',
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
                            ? `新建第 ${pad2(nextUncreatedBlueprint.seasonNumber)} 季`
                            : '新建新一季'}
                        </button>
                      );
                    })()}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Center: 2 Core Main Views Switcher */}
        <nav className="flex shrink-0 items-center rounded-full border border-white/[0.1] bg-[#0a0b10]/90 p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <button
            type="button"
            onClick={() => setViewMode('canvas')}
            className={cn(
              'flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition active:scale-[0.97]',
              viewMode === 'canvas'
                ? 'bg-gradient-to-r from-[#e2b354] via-[#f2d388] to-[#d9a23e] text-[#090a0d] shadow-[0_6px_18px_-6px_rgba(226,179,84,0.7)]'
                : 'text-zinc-300 hover:text-white'
            )}
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>全链路画布</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('script-qa')}
            className={cn(
              'flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition active:scale-[0.97]',
              viewMode === 'script-qa'
                ? 'bg-gradient-to-r from-[#e2b354] via-[#f2d388] to-[#d9a23e] text-[#090a0d] shadow-[0_6px_18px_-6px_rgba(226,179,84,0.7)]'
                : 'text-zinc-300 hover:text-white'
            )}
          >
            <FileCheck2 className="h-3.5 w-3.5" />
            <span>剧本×质检融合</span>
            {qaIssueCount > 0 ? (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-mono text-xs leading-none',
                  viewMode === 'script-qa'
                    ? 'bg-black/20 text-[#090a0d]'
                    : 'border border-red-500/35 bg-red-500/20 text-red-300'
                )}
              >
                {qaIssueCount}
              </span>
            ) : qaVerdict === 'pass' ? (
              <Check className="h-3.5 w-3.5 text-[#34D399]" />
            ) : null}
          </button>
        </nav>

        {/* Right: AI Auto Config + Rule Library + Inspector Toggle */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAgentConfigOpen(true)}
            className="group inline-flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-[#e2b354]/45 hover:bg-white/[0.1] hover:text-white active:scale-[0.97]"
            title="AI 引擎自动配置"
          >
            <Sparkles className="h-3.5 w-3.5 text-[#edd08a] transition duration-300 group-hover:rotate-12" />
            <span className="hidden sm:inline">AI</span>
            <span className="h-1.5 w-1.5 rounded-full bg-[#34D399] shadow-[0_0_8px_rgba(52,211,153,0.85)]" />
          </button>

          <button
            type="button"
            onClick={() => setRulesOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-white/[0.26] hover:bg-white/[0.1] hover:text-white active:scale-[0.97]"
          >
            <BookOpen className="h-3.5 w-3.5 text-zinc-300" />
            <span className="hidden sm:inline">规则库</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (viewMode === 'script-qa') {
                setViewMode('canvas');
                setInspectorOpen(true);
              } else {
                setInspectorOpen((v) => !v);
              }
            }}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition active:scale-[0.97]',
              anyLiveStreaming
                ? 'border-[#e2b354]/60 bg-[#e2b354]/15 text-[#f6dfa2] shadow-[0_0_18px_-6px_rgba(226,179,84,0.55)]'
                : viewMode === 'canvas' && inspectorOpen
                ? 'border-[#e2b354]/45 bg-[#e2b354]/10 text-[#edd08a]'
                : 'border-white/[0.14] bg-white/[0.05] text-zinc-200 hover:bg-white/[0.1] hover:text-white'
            )}
          >
            <PanelRight className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">
              {anyLiveStreaming && runningElapsedLabel
                ? liveRuns.length > 1
                  ? `检视 · ${liveRuns.length}路 ${runningElapsedLabel}`
                  : `检视 · ${runningElapsedLabel}`
                : '检视面板'}
            </span>
            {anyLiveStreaming && (
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#e2b354]" />
            )}
          </button>
        </div>
      </header>

      {/* Main Content */}
      {loading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-xs text-zinc-300">
          <div className="h-6 w-6 animate-spin rounded-full border border-white/15 border-t-[#e2b354]" />
          正在加载剧集工作台…
        </div>
      ) : error || !episode ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-2xl border border-white/[0.1] bg-[#0d0e13] p-8 text-center">
            <AlertTriangle className="mx-auto h-7 w-7 text-[#EF4444]" />
            <p className="mt-3 text-sm text-zinc-100">{error ?? '未找到剧集数据'}</p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleNavigateBack}
                className="rounded-full border border-white/[0.16] bg-white/[0.04] px-4 py-2 text-xs text-zinc-200"
              >
                返回剧目主殿
              </button>
              <button
                type="button"
                onClick={() => void refreshAllData(false)}
                className="rounded-full bg-[#e2b354] px-4 py-2 text-xs font-semibold text-[#060608]"
              >
                重试
              </button>
            </div>
          </div>
        </div>
      ) : viewMode === 'canvas' ? (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <PipelineCanvasView
            episode={episode}
            beatSummaryText={beatSummaryText}
            scriptChars={scriptReport?.totalChars}
            scriptHardMax={scriptReport?.charLimit.hardMax}
            scriptDurationSec={scriptReport?.totalDurationSec}
            qaVerdict={qaVerdict}
            storyboardReport={storyboardReport}
            happywanReport={happywanReport}
            selectedNodeId={selectedNodeId}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              if (id) {
                setInspectorTab('node');
                setInspectorOpen(true);
              }
            }}
            onOpenScriptQaView={() => setViewMode('script-qa')}
            mappingPreview={mappingPreview}
            agentRunning={anyLiveStreaming}
            agentProgressText={
              liveRuns.length > 1
                ? `并行生成中（${liveRuns.length} 路）`
                : primaryLiveRun?.progress?.headline
                ? `${primaryLiveRun.progress.headline} · ${runningElapsedLabel}`
                : anyLiveStreaming && runningElapsedLabel
                ? `AI 正在生成中… · ${runningElapsedLabel}`
                : undefined
            }
            liveRuns={liveRuns}
            clockTick={clockTick}
            aiActiveRun={aiActiveRun}
            aiProgress={aiProgress}
            executingElapsedLabel={runningElapsedLabel}
            executingPromptTaskNo={executingPromptTaskNo}
            scriptQaChainStage={scriptQaChain?.stage ?? null}
            storyboardChainStage={storyboardChain?.stage ?? null}
            newlyGeneratedAssets={newlyGeneratedAssets?.assets ?? null}
            focusRequest={canvasFocusReq}
            onOpenAiTab={() => {
              setInspectorTab('ai');
              setInspectorOpen(true);
            }}
            onAckStale={handleAckStale}
            onStartLedgerSync={() => {
              setSelectedNodeId(ARCHIVE_NODE_ID);
              setInspectorTab('node');
              setInspectorOpen(true);
              void handleStartAiRun({ step: 6, taskKind: 'general', dryRun: dryRunPreview });
            }}
          />

          <NodeInspectorDrawer
            open={inspectorOpen}
            tab={inspectorTab}
            onTabChange={setInspectorTab}
            onClose={() => setInspectorOpen(false)}
            projectId={projectId}
            seasonId={seasonId}
            episode={episode}
            selectedNodeId={selectedNodeId}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              if (id) {
                setViewMode('canvas');
                setInspectorTab('node');
                setCanvasFocusReq((prev) => ({ nodeId: id, seq: (prev?.seq ?? 0) + 1 }));
              }
            }}
            storyboardReport={storyboardReport}
            happywanReport={happywanReport}
            projectAssets={projectAssets}
            filesMap={files}
            settingsSaving={settingsSaving}
            onUpdateSettings={handleUpdateSettings}
            onRefreshEpisode={refreshEpisodeOnly}
            onRefreshAssets={refreshAssets}
            onRefreshReports={async () => {
              await refreshReports();
            }}
            onValidateStoryboard={handleValidateStoryboardDraft}
            onValidateHappyWan={handleValidateHappyWanDraft}
            onReloadFile={(p) => loadFileIntoBuffer(p, true)}
            onOpenFileModal={handleOpenFileModal}
            onOpenScriptQaView={() => setViewMode('script-qa')}
            onOpenLightbox={setLightbox}
            onOpenHappyWanModal={(taskNo, resolution) =>
              setHwModal({ open: true, taskNo, resolution })
            }
            onOpenPickupModal={(params) =>
              setPickupModal({
                open: true,
                ...params,
              })
            }
            onCreateOrEnterNextEpisode={handleCreateOrEnterNextEpisode}
            mappingPreview={mappingPreview}
            onMappingPreviewChange={setMappingPreview}
            dryRunPreview={dryRunPreview}
            onDryRunPreviewChange={setDryRunPreview}
            aiStreaming={anyLiveStreaming}
            liveRuns={liveRuns}
            clockTick={clockTick}
            aiActiveRun={aiActiveRun}
            aiProgress={aiProgress}
            aiEvents={aiEvents}
            aiRuns={aiRuns}
            scriptQaChainStage={scriptQaChain?.stage ?? null}
            storyboardChainStage={storyboardChain?.stage ?? null}
            newlyGeneratedAssets={newlyGeneratedAssets?.assets ?? null}
            onDismissGeneratedAssets={() => setNewlyGeneratedAssets(null)}
            onStartAiRun={handleStartAiRun}
            onCancelAiRun={(id) => void handleCancelAiRun(id)}
            onLoadRuns={loadRuns}
            onSelectHistoryRun={handleSelectHistoryRun}
            mediaRefreshKey={mediaRefreshKey}
            onBumpMediaRefresh={() => setMediaRefreshKey((k) => k + 1)}
          />
        </div>
      ) : (
        <ScriptQaFusionView
          projectId={projectId}
          seasonId={seasonId}
          episode={episode}
          scriptFile={scriptRelPath ? files[scriptRelPath] : undefined}
          qaFile={qaRelPath ? files[qaRelPath] : undefined}
          scriptReport={scriptReport}
          qaVerdict={qaVerdict}
          validating={validatingScript}
          settingsSaving={settingsSaving}
          dryRunPreview={dryRunPreview}
          onDryRunPreviewChange={setDryRunPreview}
          onEditContent={handleEditContent}
          onSaveFile={handleSaveFile}
          onReloadFile={(p) => loadFileIntoBuffer(p, true)}
          onUpdateSettings={handleUpdateSettings}
          onValidateScript={handleValidateScriptDraft}
          onTriggerAiRewrite={(instruction) => {
            setInspectorTab('ai');
            setInspectorOpen(true);
            void handleStartAiRun({ step: 2, dryRun: dryRunPreview, userInstruction: instruction });
          }}
          onTriggerAiQa={() => {
            setInspectorTab('ai');
            setInspectorOpen(true);
            void handleStartAiRun({ step: 3, dryRun: dryRunPreview });
          }}
          onRefreshEpisode={refreshEpisodeOnly}
          onSyncToCanvas={() => {
            setViewMode('canvas');
            setInspectorOpen(true);
          }}
        />
      )}

      {/* Floating Mini Progress Capsule when drawer is collapsed and AI is running */}
      {anyLiveStreaming && (!inspectorOpen || viewMode === 'script-qa') && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
          <div className="pointer-events-auto flex w-full max-w-lg items-center justify-between gap-3 rounded-2xl border border-[#e2b354]/45 bg-[#13151c]/95 px-4 py-2.5 shadow-2xl backdrop-blur-xl">
            <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#e2b354]" />
              <span className="truncate font-medium text-white">
                {liveRuns.length > 1
                  ? `并行生成中（${liveRuns.length}/5 路）`
                  : primaryLiveRun?.progress?.headline || 'AI 正在生成中…'}
              </span>
              <span className="shrink-0 font-mono text-[#edd08a]">
                {Math.round(primaryLiveRun?.progress?.percent ?? 4)}% · {runningElapsedLabel}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setViewMode('canvas');
                  setInspectorTab('ai');
                  setInspectorOpen(true);
                }}
                className="rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-xs text-zinc-100 hover:bg-white/[0.12]"
              >
                展开
              </button>
              <button
                type="button"
                onClick={() => void handleCancelAiRun(primaryLiveRun?.run.runId)}
                className="rounded-full border border-[#EF4444]/40 bg-[#EF4444]/15 px-2.5 py-1 text-xs text-[#FCA5A5] hover:bg-[#EF4444]/25"
              >
                停止
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modals */}
      <AgentConfigModal
        open={agentConfigOpen}
        onClose={() => setAgentConfigOpen(false)}
      />
      <RuleLibraryModal
        open={rulesOpen}
        projectId={projectId}
        onClose={() => setRulesOpen(false)}
      />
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
              ? `已新建第 ${pad2(created.seasonNumber)} 季 · ${created.title}`
              : '已新建新一季',
          });
          if (newSeasonId && newFirstEpisodeId && confirmLeaveIfDirty('进入新季第 01 集')) {
            navigate(episodeRoute(projectId, newSeasonId, newFirstEpisodeId));
          }
        }}
      />
      <ForceEpisodeModal
        open={Boolean(forceBlock)}
        blockReason={forceBlock ?? ''}
        onClose={() => setForceBlock(null)}
        onConfirmForce={(reason) => handleCreateNextEpisode(true, reason)}
      />
      <HappyWanGenModal
        open={hwModal.open}
        projectId={projectId}
        seasonId={seasonId}
        episodeId={episodeId}
        taskNo={hwModal.taskNo}
        initialResolution={hwModal.resolution}
        onClose={() => setHwModal((prev) => ({ ...prev, open: false }))}
        onConfirm={handleConfirmHappyWan}
      />
      <PickupShotModal
        open={pickupModal.open}
        projectId={projectId}
        seasonId={seasonId}
        episodeId={episodeId}
        taskNo={pickupModal.taskNo}
        parentVideoUrl={pickupModal.parentVideoUrl}
        parentDurationSec={pickupModal.parentDurationSec}
        shotRanges={pickupModal.shotRanges}
        initialShotNo={pickupModal.initialShotNo}
        initialShotNos={pickupModal.initialShotNos}
        initialStartSec={pickupModal.initialStartSec}
        initialEndSec={pickupModal.initialEndSec}
        existingPickup={pickupModal.existingPickup}
        onClose={() => setPickupModal((prev) => ({ ...prev, open: false }))}
        onChanged={async () => {
          setMediaRefreshKey((k) => k + 1);
          await refreshEpisodeOnly();
        }}
      />
      <SourceEditorModal
        open={fileModal.open}
        title={fileModal.title}
        relPath={fileModal.relPath}
        fileState={fileModal.relPath ? files[fileModal.relPath] : undefined}
        initialMode={fileModal.initialMode}
        onClose={() => setFileModal((prev) => ({ ...prev, open: false }))}
        onEditContent={handleEditContent}
        onSaveFile={handleSaveFile}
        onReloadFile={(p) => loadFileIntoBuffer(p, true)}
      />
      <MediaLightbox media={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
};
