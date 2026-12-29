import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Coins,
  Copy,
  Database,
  FileCode2,
  Film,
  FolderOpen,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  Music,
  Play,
  RefreshCw,
  Scissors,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { SCRIPT_SPEC_LABELS, SCRIPT_SPEC_OPTIONS } from '@manju/shared';
import type {
  AgentProgressPayload,
  AgentProgressPhase,
  AgentRunRecord,
  AgentRunStatus,
  AgentStreamEvent,
  AgentTaskKind,
  EpisodeDetail,
  EpisodeSettingsReq,
  GeneratedAssetItem,
  HappyWanValidationReport,
  MediaAssetItem,
  MountPlan,
  ProjectAssetsPayload,
  StepNumber,
  StoryboardValidationReport,
  VideoPickupItem,
} from '@manju/shared';
import { api } from '../../api/client';
import {
  cn,
  formatBytes,
  formatClockTime,
  formatDurationMs,
  formatElapsedClock,
  formatTimeAgo,
} from '../../utils/format';
import {
  estimateTaskVideoCredits,
  formatCredits,
  getClipVideoCredits,
  getPickupVideoCredits,
  getTaskVideoCredits,
} from '../../utils/credits';
import type { LightboxMedia } from '../MediaLightbox';
import type { FileBufferState } from '../steps/types';
import { useToast } from '../Toast';
import {
  ARCHIVE_NODE_ID,
  BEAT_NODE_ID,
  EMPTY_PROMPT_NODE_ID,
  EMPTY_SHOT_NODE_ID,
  SCRIPT_QA_NODE_ID,
  extractAllImageAssets,
  findAssetByNameOrUrl,
  getShotPosterInfo,
  normalizeShotNo,
  promptNodeId,
  resolveExecutingCanvasTarget,
  shotNodeId,
  videoNodeId,
  type InspectorTab,
  type LiveRunEntry,
  type ScriptQaChainStage,
  type StoryboardChainStage,
} from './canvasTypes';
import { MediaVersionManager } from './MediaVersionManager';

const TIMELINE_STEPS = [
  { key: 'mounting', label: '装载上下文' },
  { key: 'prompting', label: '编排指令' },
  { key: 'generating', label: 'AI 深度生成' },
  { key: 'validating', label: '校验落盘' },
] as const;

function phaseToTimelineIndex(phase: AgentProgressPhase | null, completed: boolean): number {
  if (completed) return TIMELINE_STEPS.length;
  switch (phase) {
    case 'mounting':
      return 0;
    case 'prompting':
      return 1;
    case 'generating':
      return 2;
    case 'validating':
    case 'finalizing':
      return 3;
    default:
      return 0;
  }
}

function formatRunDisplayLabel(r: AgentRunRecord): string {
  if (r.taskKind === 'video_gen') {
    return r.happywanTaskNo ? `视频生成 · 任务 ${r.happywanTaskNo}` : 'AI 视频生成';
  }
  if (r.taskKind === 'post_edit') return '后期剪辑 · 剪映草稿';
  if (r.taskKind === 'image_gen') return '视觉资产补图';
  switch (r.step) {
    case 1:
      return '节拍策划';
    case 2:
      return '剧本创作';
    case 3:
      return '独立质检';
    case 4:
      return '分镜拆解';
    case 5:
      return r.happywanTaskNo ? `重编提示词 · 任务 ${r.happywanTaskNo}` : '编译视频提示词';
    case 6:
      return '定稿账本回写';
    case 7:
      return '归档确权';
    default:
      return 'AI 创作';
  }
}

function stepLabelZh(step: StepNumber): string {
  switch (step) {
    case 1:
      return '01 节拍策划';
    case 2:
      return '02 剧本创作';
    case 3:
      return '02 独立质检';
    case 4:
      return '03 分镜拆解';
    case 5:
      return '04A 视频提示词';
    case 6:
      return '05 账本回写';
    case 7:
      return '05 归档确权';
    default:
      return '当前阶段';
  }
}

function statusDisplay(status: AgentRunStatus): { label: string; className: string } {
  switch (status) {
    case 'completed':
      return {
        label: '已完成',
        className: 'border-[#34D399]/35 bg-[#34D399]/12 text-[#6EE7B7]',
      };
    case 'running':
      return {
        label: '生成中',
        className: 'border-[#E2B354]/40 bg-[#E2B354]/14 text-[#EDD08A]',
      };
    case 'cancelled':
      return {
        label: '已停止',
        className: 'border-white/15 bg-white/[0.06] text-zinc-300',
      };
    case 'interrupted':
      return {
        label: '已中断',
        className: 'border-[#E2B354]/35 bg-[#E2B354]/10 text-[#F5D08A]',
      };
    case 'failed':
    default:
      return {
        label: '未成功',
        className: 'border-[#EF4444]/35 bg-[#EF4444]/12 text-[#FCA5A5]',
      };
  }
}

interface NodeInspectorDrawerProps {
  open: boolean;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onClose: () => void;
  projectId: string;
  seasonId: string;
  episode: EpisodeDetail;
  selectedNodeId: string | null;
  onSelectNode: (id: string | null) => void;
  storyboardReport: StoryboardValidationReport | null;
  happywanReport: HappyWanValidationReport | null;
  projectAssets: ProjectAssetsPayload | null;
  filesMap: Record<string, FileBufferState>;
  settingsSaving: boolean;
  onUpdateSettings: (patch: EpisodeSettingsReq) => Promise<boolean>;
  onRefreshEpisode: () => Promise<void>;
  onRefreshAssets: () => Promise<void>;
  onRefreshReports: () => Promise<void>;
  onValidateStoryboard: () => Promise<void>;
  onValidateHappyWan: () => Promise<void>;
  onReloadFile: (relPath: string) => Promise<void>;
  onOpenFileModal: (title: string, relPath: string, initialMode?: 'visual' | 'source') => void;
  onOpenScriptQaView: () => void;
  onOpenLightbox: (media: LightboxMedia) => void;
  onOpenHappyWanModal: (taskNo: string, resolution?: string) => void;
  onOpenPickupModal: (params: {
    taskNo: string;
    parentVideoUrl: string;
    parentDurationSec: number;
    shotRanges: Array<{
      shotNo: string;
      startSec: number;
      endSec: number;
      durationSec: number;
      assetRefs?: string[];
      audioCue?: string;
      actionPrompt?: string;
    }>;
    parentAssets?: Array<{ slot: string; fileName: string; kind: 'image' | 'audio'; url?: string }>;
    initialShotNo?: string;
    initialShotNos?: string[];
    initialStartSec?: number;
    initialEndSec?: number;
    existingPickup?: VideoPickupItem | null;
  }) => void;
  onCreateOrEnterNextEpisode: () => void;
  // Mapping preview callback for live SVG wires
  mappingPreview: { taskNo: string; shotNos: string[] } | null;
  onMappingPreviewChange: (preview: { taskNo: string; shotNos: string[] } | null) => void;
  // Unified AI run controls
  dryRunPreview: boolean;
  onDryRunPreviewChange: (val: boolean) => void;
  aiStreaming: boolean;
  liveRuns?: LiveRunEntry[];
  clockTick?: number;
  aiActiveRun: AgentRunRecord | null;
  aiProgress: AgentProgressPayload | null;
  aiEvents: AgentStreamEvent[];
  aiRuns: AgentRunRecord[];
  scriptQaChainStage?: ScriptQaChainStage | null;
  storyboardChainStage?: StoryboardChainStage | null;
  newlyGeneratedAssets?: GeneratedAssetItem[] | null;
  onDismissGeneratedAssets?: () => void;
  onStartAiRun: (params: {
    step: StepNumber;
    taskKind?: AgentTaskKind;
    dryRun?: boolean;
    userInstruction?: string;
    targetAssetRelPath?: string;
    happywanTaskNo?: string;
    postEditMode?: 'full' | 'rough_only';
  }) => void;
  onCancelAiRun: (runId?: string) => void;
  onLoadRuns: () => void;
  onSelectHistoryRun: (run: AgentRunRecord) => void;
  mediaRefreshKey: number;
  onBumpMediaRefresh: () => void;
}

export const NodeInspectorDrawer: React.FC<NodeInspectorDrawerProps> = ({
  open,
  tab,
  onTabChange,
  onClose,
  projectId,
  seasonId,
  episode,
  selectedNodeId,
  onSelectNode,
  storyboardReport,
  happywanReport,
  projectAssets,
  filesMap,
  settingsSaving,
  onUpdateSettings,
  onRefreshEpisode,
  onRefreshAssets,
  onRefreshReports,
  onValidateStoryboard: onValidateStoryboardProp,
  onValidateHappyWan: onValidateHappyWanProp,
  onReloadFile,
  onOpenFileModal,
  onOpenScriptQaView,
  onOpenLightbox,
  onOpenHappyWanModal,
  onOpenPickupModal,
  onCreateOrEnterNextEpisode,
  mappingPreview,
  onMappingPreviewChange,
  dryRunPreview,
  onDryRunPreviewChange,
  aiStreaming,
  liveRuns = [],
  clockTick = 0,
  aiActiveRun,
  aiProgress,
  aiEvents,
  aiRuns,
  scriptQaChainStage = null,
  storyboardChainStage = null,
  newlyGeneratedAssets = null,
  onDismissGeneratedAssets,
  onStartAiRun,
  onCancelAiRun,
  onLoadRuns,
  onSelectHistoryRun,
  mediaRefreshKey,
  onBumpMediaRefresh,
}) => {
  const { pushToast } = useToast();

  // Shared local state
  const [beatNote, setBeatNote] = useState('');
  const [beatSubmitting, setBeatSubmitting] = useState(false);
  const [selectedAssetRel, setSelectedAssetRel] = useState<string | null>(null);
  const [assetQuery, setAssetQuery] = useState('');
  const [validatingHw, setValidatingHw] = useState(false);
  const [validatingSb, setValidatingSb] = useState(false);
  const [markingStep, setMarkingStep] = useState<StepNumber | null>(null);
  const [recoveringRunId, setRecoveringRunId] = useState<string | null>(null);

  // AI tab state
  const [aiStep, setAiStep] = useState<StepNumber>(1);
  const [aiInstruction, setAiInstruction] = useState('');
  const [rawLogsOpen, setRawLogsOpen] = useState(false);
  const [mountPlan, setMountPlan] = useState<MountPlan | null>(null);
  const [mountLoading, setMountLoading] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [openGateId, setOpenGateId] = useState<number | null>(null);
  const [videoMetaOpen, setVideoMetaOpen] = useState(false);
  const [fullPromptOpen, setFullPromptOpen] = useState(false);
  const [fullPromptCopied, setFullPromptCopied] = useState(false);
  const [dismissedRunId, setDismissedRunId] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [focusedPickupShot, setFocusedPickupShot] = useState<string | null>(null);
  const [pickupBusyId, setPickupBusyId] = useState<string | null>(null);
  const [expandedPickupId, setExpandedPickupId] = useState<string | null>(null);

  const handleTogglePickupAdopt = async (item: VideoPickupItem) => {
    setPickupBusyId(item.pickupId);
    try {
      const updated = await api.updatePickup(projectId, seasonId, episode.episodeId, item.pickupId, {
        adopted: !item.adopted,
      });
      pushToast({
        tone: 'success',
        title: updated.adopted ? '已采纳进剪映 01B_补镜覆轨' : '已暂停挂载（保留补镜素材）',
      });
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '切换补镜挂载失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setPickupBusyId(null);
    }
  };

  const handleDeletePickup = async (item: VideoPickupItem) => {
    if (!window.confirm(`确定删除 ${item.shotNo ?? `任务${item.taskNo}`}（${item.startSec.toFixed(1)}s–${item.endSec.toFixed(1)}s）的这条补镜记录与视频文件吗？`)) {
      return;
    }
    setPickupBusyId(item.pickupId);
    try {
      await api.deletePickup(projectId, seasonId, episode.episodeId, item.pickupId);
      pushToast({ tone: 'success', title: '已删除局部补镜记录' });
      onBumpMediaRefresh();
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '删除补镜失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setPickupBusyId(null);
    }
  };

  // Step 05 Post-edit state (JianyingPro draft mode, checklist persistence, wrap-up collapse)
  const [postEditMode, setPostEditMode] = useState<'full' | 'rough_only'>('full');
  const [postEditInstruction, setPostEditInstruction] = useState('');
  const [regenNotes, setRegenNotes] = useState<Record<string, string>>({});
  const getRegenNote = (key: string) => regenNotes[key] ?? '';
  const setRegenNote = (key: string, val: string) =>
    setRegenNotes((prev) => ({ ...prev, [key]: val }));
  const [openingFolder, setOpeningFolder] = useState<'draft' | 'output' | null>(null);
  const [wrapUpOpen, setWrapUpOpen] = useState(false);
  const [nativeAuditOpen, setNativeAuditOpen] = useState(false);
  const [copiedCueKey, setCopiedCueKey] = useState<string | null>(null);
  const cueStorageKey = `manju:cue-checks:${projectId}:${episode.episodeKey}`;
  const [checkedCues, setCheckedCues] = useState<Record<string, boolean>>({});

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(cueStorageKey);
      setCheckedCues(raw ? (JSON.parse(raw) as Record<string, boolean>) : {});
    } catch {
      setCheckedCues({});
    }
  }, [cueStorageKey]);

  const toggleCueCheck = (key: string) => {
    setCheckedCues((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(cueStorageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const handleCopyKeyword = async (key: string, keyword: string) => {
    try {
      await navigator.clipboard.writeText(keyword);
      setCopiedCueKey(key);
      pushToast({ tone: 'success', title: `已复制剪映搜索词：${keyword}` });
      window.setTimeout(() => {
        setCopiedCueKey((cur) => (cur === key ? null : cur));
      }, 1800);
    } catch {
      pushToast({ tone: 'error', title: '复制失败，请手动输入关键词' });
    }
  };

  const handleOpenPostEditFolder = async (target: 'draft' | 'output') => {
    if (openingFolder) return;
    setOpeningFolder(target);
    try {
      const res = await api.openPostEditFolder(projectId, seasonId, episode.episodeId, target);
      pushToast({
        tone: 'success',
        title: target === 'draft' ? '已打开剪映草稿目录' : '已打开本集成片输出目录',
        description: res.path,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '打开目录失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setOpeningFolder(null);
    }
  };

  const activeLiveRuns = useMemo(
    () => liveRuns.filter((x) => x.run.status === 'running'),
    [liveRuns]
  );
  const effectiveStreaming = activeLiveRuns.length > 0;

  useEffect(() => {
    if (!effectiveStreaming) return;
    setNowTs(Date.now());
    const id = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [effectiveStreaming]);

  useEffect(() => {
    if (selectedNodeId === BEAT_NODE_ID) setAiStep(1);
    else if (selectedNodeId === SCRIPT_QA_NODE_ID) setAiStep(2);
    else if (selectedNodeId?.startsWith('shot:')) setAiStep(4);
    else if (selectedNodeId?.startsWith('prompt:') || selectedNodeId?.startsWith('video:')) setAiStep(5);
    else if (selectedNodeId === ARCHIVE_NODE_ID) setAiStep(6);
  }, [selectedNodeId]);

  // Reset inline asset manager when switching shot node
  useEffect(() => {
    setSelectedAssetRel(null);
  }, [selectedNodeId]);

  const loadMount = useCallback(async () => {
    setMountLoading(true);
    try {
      const plan = await api.getStepMount(projectId, seasonId, episode.episodeId, aiStep);
      setMountPlan(plan);
    } catch {
      // ignore
    } finally {
      setMountLoading(false);
    }
  }, [projectId, seasonId, episode.episodeId, aiStep]);

  useEffect(() => {
    if (open && tab === 'ai') {
      void loadMount();
      onLoadRuns();
    }
  }, [open, tab, aiStep, loadMount, onLoadRuns]);

  const allImages = useMemo(() => extractAllImageAssets(projectAssets), [projectAssets]);

  const filteredAssets = useMemo(() => {
    const q = assetQuery.trim().toLowerCase();
    if (!q) return allImages;
    return allImages.filter(
      (a) => a.name.toLowerCase().includes(q) || a.relPath.toLowerCase().includes(q)
    );
  }, [allImages, assetQuery]);

  const shots = storyboardReport?.shots ?? [];
  const tasks = happywanReport?.tasks ?? [];

  const step1 = episode.steps.find((s) => s.step === 1);
  const step2 = episode.steps.find((s) => s.step === 2);
  const step3 = episode.steps.find((s) => s.step === 3);
  const step4 = episode.steps.find((s) => s.step === 4);
  const step5 = episode.steps.find((s) => s.step === 5);
  const step6 = episode.steps.find((s) => s.step === 6);
  const step7 = episode.steps.find((s) => s.step === 7);

  const beatRelPath = step1?.primaryFileRelPath ?? '';
  const sbRelPath = step4?.primaryFileRelPath ?? '';
  const hwRelPath = step5?.primaryFileRelPath ?? '';
  const archiveRelPath = step7?.primaryFileRelPath ?? '';

  const triFiles = useMemo(
    () => [
      { id: 'ledger', label: '06_实时状态账本.json', relPath: '状态库/06_实时状态账本.json' },
      {
        id: 'pool',
        label: '07_本季单元点子池与暗线排期.md',
        relPath: `分季生产/${episode.seasonId}/07_本季单元点子池与暗线排期.md`,
      },
      { id: 'progress', label: 'PROGRESS.md', relPath: 'PROGRESS.md' },
    ],
    [episode.seasonId]
  );

  const anyTriDirty = triFiles.some((f) => {
    const b = filesMap[f.relPath];
    return Boolean(b && b.content !== b.savedContent);
  });

  // Unlinked loose video clips (present in episode.videoClips but not referenced by any task)
  const looseVideoClips = useMemo(() => {
    const linked = new Set(tasks.map((t) => t.videoRelPath).filter(Boolean));
    return episode.videoClips.filter((c) => !linked.has(c.relPath));
  }, [episode.videoClips, tasks]);

  // Unique missing storyboard assets across the whole episode (for soft warning & 1-click Codex fill)
  const missingAssetsSummary = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const s of shots) {
      const norm = normalizeShotNo(s.shotNo);
      for (const a of s.resolvedAssets) {
        if (a.existsOnDisk) continue;
        const list = map.get(a.ref) ?? [];
        if (!list.includes(norm)) list.push(norm);
        map.set(a.ref, list);
      }
    }
    return [...map.entries()].map(([ref, refShots]) => ({ ref, shots: refShots }));
  }, [shots]);

  const renderMissingAssetsAlert = (inPromptStep = false) => {
    if (missingAssetsSummary.length === 0) return null;
    const isFilling =
      aiStreaming && aiActiveRun?.step === 4 && aiActiveRun?.taskKind === 'image_gen';
    return (
      <div className="space-y-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
        <div className="flex items-start gap-2 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div className="min-w-0 space-y-1">
            <div className="font-semibold">
              当前仍缺 {missingAssetsSummary.length} 项分镜资产图
            </div>
            <p className="leading-relaxed text-amber-100/85">
              本集还缺少以下图片资产：
            </p>
            <div className="flex flex-wrap gap-1 pt-0.5">
              {missingAssetsSummary.map((item) => (
                <span
                  key={item.ref}
                  className="rounded border border-amber-400/35 bg-black/30 px-1.5 py-0.5 font-mono text-xs text-amber-200"
                  title={`引用分镜：${item.shots.join('、')}`}
                >
                  {item.ref} ({item.shots.slice(0, 2).join('/')}
                  {item.shots.length > 2 ? '…' : ''})
                </span>
              ))}
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={aiStreaming}
          onClick={() => onStartAiRun({ step: 4, taskKind: 'image_gen', dryRun: dryRunPreview })}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
        >
          {isFilling ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          {isFilling
            ? 'AI 正在补齐缺失资产…'
            : `一键用 AI 补齐这 ${missingAssetsSummary.length} 项缺图`}
        </button>
      </div>
    );
  };

  const renderNewlyGeneratedGallery = () => {
    if (!newlyGeneratedAssets || newlyGeneratedAssets.length === 0) return null;
    return (
      <div className="space-y-3 rounded-xl border border-[#34D399]/40 bg-[#111618] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6EE7B7]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            本次 AI 新增 / 更新资产验收（{newlyGeneratedAssets.length} 张）
          </span>
          {onDismissGeneratedAssets && (
            <button
              type="button"
              onClick={onDismissGeneratedAssets}
              className="text-xs text-zinc-400 hover:text-zinc-200"
            >
              收起
            </button>
          )}
        </div>

        <div className="space-y-2.5">
          {newlyGeneratedAssets.map((item) => {
            const imgUrl = `${item.url}${item.url.includes('?') ? '&' : '?'}v=${mediaRefreshKey}`;
            const isExpanded = selectedAssetRel === item.relPath;
            return (
              <div
                key={item.relPath}
                className="space-y-2 rounded-lg border border-white/[0.1] bg-[#0b0c10] p-2.5"
              >
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      onOpenLightbox({
                        kind: 'image',
                        url: imgUrl,
                        title: item.name,
                        relPath: item.relPath,
                      })
                    }
                    className="h-14 w-24 shrink-0 overflow-hidden rounded-md border border-white/[0.1] bg-black/50 transition hover:border-[#e2b354]/60"
                    title="点击放大目检"
                  >
                    <img src={imgUrl} alt={item.name} className="h-full w-full object-cover" />
                  </button>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          'shrink-0 rounded px-1.5 py-0.5 text-xs font-medium',
                          item.created
                            ? 'bg-[#34D399]/15 text-[#6EE7B7]'
                            : 'bg-[#38BDF8]/15 text-[#7DD3FC]'
                        )}
                      >
                        {item.created ? '新增' : '已重绘'}
                      </span>
                      <span className="truncate text-xs font-medium text-zinc-100">
                        {item.name}
                      </span>
                    </div>
                    {item.referencedShots && item.referencedShots.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-xs text-zinc-400">关联：</span>
                        {item.referencedShots.map((sn) => {
                          const normSn = normalizeShotNo(sn);
                          return (
                            <button
                              key={normSn}
                              type="button"
                              onClick={() => onSelectNode(shotNodeId(normSn))}
                              className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-xs text-sky-300 hover:bg-sky-500/20"
                            >
                              {normSn}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenLightbox({
                            kind: 'image',
                            url: imgUrl,
                            title: item.name,
                            relPath: item.relPath,
                          })
                        }
                        className="rounded border border-white/[0.14] bg-white/[0.04] px-2 py-0.5 text-xs text-zinc-200 hover:bg-white/[0.1]"
                      >
                        放大目检
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedAssetRel(isExpanded ? null : item.relPath)}
                        className="rounded border border-[#e2b354]/40 bg-[#e2b354]/15 px-2 py-0.5 text-xs font-medium text-[#edd08a] hover:bg-[#e2b354]/25"
                      >
                        {isExpanded ? '收起重绘' : '不满意 · 重绘'}
                      </button>
                    </div>
                  </div>
                </div>

                {isExpanded && (
                  <MediaVersionManager
                    projectId={projectId}
                    mediaKind="image"
                    title={item.name}
                    relPath={item.relPath}
                    refreshKey={mediaRefreshKey}
                    isGenerating={
                      aiStreaming &&
                      aiActiveRun?.taskKind === 'image_gen' &&
                      aiActiveRun?.targetAssetRelPath === item.relPath
                    }
                    generationHeadline={aiProgress?.headline}
                    onChanged={() => {
                      onBumpMediaRefresh();
                      void onRefreshAssets();
                      void onRefreshReports();
                    }}
                    onOpenLightbox={onOpenLightbox}
                    onStartCodexRegen={(promptNote) =>
                      onStartAiRun({
                        step: 4,
                        taskKind: 'image_gen',
                        dryRun: dryRunPreview,
                        targetAssetRelPath: item.relPath,
                        userInstruction: promptNote || undefined,
                      })
                    }
                  />
                )}
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            onDismissGeneratedAssets?.();
            onSelectNode(tasks.length > 0 ? promptNodeId(tasks[0].taskNo) : EMPTY_PROMPT_NODE_ID);
          }}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#34D399] py-2 text-xs font-semibold text-[#060608] transition hover:brightness-110"
        >
          <span>验收无误，前往 04A 编译提示词</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  };

  // Handlers
  const handleApproveBeat = async (approved: boolean) => {
    const beatBuf = beatRelPath ? filesMap[beatRelPath] : undefined;
    if (approved && beatBuf && beatBuf.content !== beatBuf.savedContent) {
      pushToast({ tone: 'warn', title: '节拍表存在未保存修改，请先保存后再拍板' });
      return;
    }
    setBeatSubmitting(true);
    try {
      await api.approveBeat(projectId, seasonId, episode.episodeId, {
        approved,
        note: beatNote.trim() || undefined,
        expectedSha256: approved ? beatBuf?.sha256 || undefined : undefined,
      });
      setBeatNote('');
      pushToast({ tone: 'success', title: approved ? '已拍板解锁剧本创作' : '已撤回拍板' });
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '拍板操作失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setBeatSubmitting(false);
    }
  };

  const handleMarkStep = async (step: 6 | 7, completed: boolean) => {
    if (step === 6 && completed && anyTriDirty) {
      pushToast({ tone: 'warn', title: '请先保存三文件后再确认账本回写' });
      return;
    }
    setMarkingStep(step);
    try {
      await api.markStep(projectId, seasonId, episode.episodeId, { step, completed });
      pushToast({
        tone: 'success',
        title:
          step === 6
            ? completed
              ? '已确认三文件账本回写'
              : '已撤销回写确认'
            : completed
            ? '已确认本集归档确权完成'
            : '已撤销归档确认',
      });
      await onRefreshEpisode();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '操作失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setMarkingStep(null);
    }
  };

  const handleRecoverRemote = async (run: AgentRunRecord) => {
    if (recoveringRunId) return;
    setRecoveringRunId(run.runId);
    try {
      const res = await api.recoverHappyWan(projectId, seasonId, episode.episodeId, {
        runId: run.runId,
      });
      pushToast({
        tone: res.recovered ? 'success' : res.remoteStatus === 'failed' || res.remoteStatus === 'cancelled' ? 'error' : 'info',
        title: res.recovered ? `任务 ${res.taskNo} 成片已拉取归档` : `云端状态：${res.remoteStatus}`,
        description: res.message,
      });
      if (res.recovered) {
        onBumpMediaRefresh();
        onLoadRuns();
        await onRefreshEpisode();
      }
    } catch (err) {
      pushToast({
        tone: 'error',
        title: '查询云端任务失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    } finally {
      setRecoveringRunId(null);
    }
  };

  const handleValidateStoryboard = async () => {
    setValidatingSb(true);
    try {
      await onValidateStoryboardProp();
    } finally {
      setValidatingSb(false);
    }
  };

  const handleValidateHappyWan = async () => {
    setValidatingHw(true);
    try {
      await onValidateHappyWanProp();
    } finally {
      setValidatingHw(false);
    }
  };

  if (!open) return null;

  const isCompleted = aiActiveRun?.status === 'completed';
  const timelineIdx = phaseToTimelineIndex(aiProgress?.phase ?? null, isCompleted);

  const selectedShot =
    selectedNodeId === EMPTY_SHOT_NODE_ID && shots.length > 0
      ? shots[0]
      : selectedNodeId?.startsWith('shot:') && selectedNodeId !== EMPTY_SHOT_NODE_ID
      ? shots.find((s) => normalizeShotNo(s.shotNo) === normalizeShotNo(selectedNodeId.slice(5)))
      : undefined;

  const selectedPromptTask =
    selectedNodeId === EMPTY_PROMPT_NODE_ID && tasks.length > 0
      ? tasks[0]
      : selectedNodeId?.startsWith('prompt:') && selectedNodeId !== EMPTY_PROMPT_NODE_ID
      ? tasks.find((t) => t.taskNo === selectedNodeId.slice(7))
      : undefined;

  const selectedVideoTask = selectedNodeId?.startsWith('video:')
    ? tasks.find((t) => t.taskNo === selectedNodeId.slice(6))
    : undefined;

  const selectedGalleryAsset: MediaAssetItem | undefined =
    selectedAssetRel ? allImages.find((a) => a.relPath === selectedAssetRel) : undefined;

  const renderNodeInspector = () => {
    if (!selectedNodeId) {
      return (
        <div className="space-y-4 py-8 text-center">
          <Sparkles className="mx-auto h-8 w-8 text-[#e2b354]/60" />
          <div className="text-sm font-semibold text-zinc-100">选择一个画布节点</div>
          <p className="px-4 text-xs leading-relaxed text-zinc-400">
            点击左侧任意节点（节拍、剧本×质检、分镜、提示词、AI 视频或账本确权），在此检视属性、管理多版本媒体与触发 AI 生成。
          </p>
        </div>
      );
    }

    // 1. Beat Node
    if (selectedNodeId === BEAT_NODE_ID) {
      const approved =
        step1?.gateStatus === 'approved' || step1?.gateStatus === 'legacy_inferred';
      const beatBuf = beatRelPath ? filesMap[beatRelPath] : undefined;
      const hasBeatContent = Boolean(step1?.fileExists || beatBuf?.content.trim());
      return (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="rounded border border-[#e2b354]/35 bg-[#e2b354]/15 px-2 py-0.5 text-xs font-semibold text-[#edd08a]">
              01 · 节拍策划
            </span>
            <span className="text-xs text-zinc-400">
              {approved ? '已拍板' : '待人工拍板'}
            </span>
          </div>

          {/* Target Duration Selector (65-70s / 90s / 120s) */}
          <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-100">单集目标时长</span>
              {settingsSaving ? (
                <span className="font-mono text-xs text-[#e2b354]">同步中…</span>
              ) : (
                <span className="font-mono text-xs text-zinc-400">
                  {SCRIPT_SPEC_LABELS[episode.scriptSpec]}
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {SCRIPT_SPEC_OPTIONS.map((spec) => {
                const active = episode.scriptSpec === spec;
                return (
                  <button
                    key={spec}
                    type="button"
                    disabled={settingsSaving}
                    onClick={() => void onUpdateSettings({ scriptSpec: spec })}
                    className={cn(
                      'rounded-lg border py-2 font-mono text-xs font-medium tabular-nums transition disabled:opacity-60',
                      active
                        ? 'border-[#e2b354] bg-[#e2b354]/15 text-[#edd08a]'
                        : 'border-white/[0.1] bg-[#0b0c10] text-zinc-300 hover:border-white/[0.22] hover:text-white'
                    )}
                  >
                    {SCRIPT_SPEC_LABELS[spec]}
                  </button>
                );
              })}
            </div>
            <p className="text-xs leading-relaxed text-zinc-400">
              规则默认：第 1–3 集 90s，第 4 集起默认 65–70s；切换时长会自动同步节拍表规格。
            </p>
          </div>

          <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">① 节拍表草案</span>
              {hasBeatContent ? (
                <span className="text-[#6EE7B7]">已生成</span>
              ) : (
                <span className="text-[#edd08a]">待生成</span>
              )}
            </div>
            <div className="h-px bg-white/[0.06]" />
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">② 主创拍板解锁</span>
              {approved ? (
                <span className="text-[#6EE7B7]">已拍板 · 剧本已解锁</span>
              ) : hasBeatContent ? (
                <span className="text-[#edd08a]">待确认拍板</span>
              ) : (
                <span className="text-zinc-500">生成后解锁</span>
              )}
            </div>
          </div>

          {!hasBeatContent ? (
            <div className="space-y-2">
              <button
                type="button"
                disabled={aiStreaming}
                onClick={() => onStartAiRun({ step: 1, dryRun: dryRunPreview })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
              >
                {aiStreaming && aiActiveRun?.step === 1 ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {aiStreaming && aiActiveRun?.step === 1 ? 'AI 正在生成节拍表…' : '① AI 生成节拍表'}
              </button>

              <button
                type="button"
                disabled
                className="flex w-full cursor-not-allowed items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.02] py-2 text-xs text-zinc-500"
              >
                <Lock className="h-3.5 w-3.5" />
                ② 确认拍板（生成节拍表后解锁）
              </button>

              {beatRelPath && (
                <button
                  type="button"
                  onClick={() => onOpenFileModal('节拍表源码编辑', beatRelPath, 'visual')}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.09] hover:text-white"
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  打开全屏编辑器手动撰写
                </button>
              )}
            </div>
          ) : approved ? (
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => onSelectNode(SCRIPT_QA_NODE_ID)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#34D399] py-2.5 text-xs font-semibold text-[#060608] transition hover:brightness-110"
              >
                <span>前往 02 · 剧本 × 独立质检</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>

              {beatRelPath && (
                <button
                  type="button"
                  onClick={() => onOpenFileModal('节拍表源码编辑', beatRelPath, 'visual')}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09]"
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  查看 / 编辑节拍表全文
                  {beatBuf && beatBuf.content !== beatBuf.savedContent && (
                    <span className="h-2 w-2 rounded-full bg-[#e2b354]" />
                  )}
                </button>
              )}

              <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
                <div className="text-xs font-semibold text-zinc-200">AI 重新生成节拍</div>
                <input
                  type="text"
                  value={getRegenNote('beat')}
                  onChange={(e) => setRegenNote('beat', e.target.value)}
                  placeholder="可选修改意见（如：加强开场钩子、把反转提前）"
                  className="w-full rounded-lg border border-white/[0.1] bg-[#0b0c10] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-[#e2b354]/60"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={aiStreaming}
                    onClick={() =>
                      onStartAiRun({
                        step: 1,
                        dryRun: dryRunPreview,
                        userInstruction: getRegenNote('beat').trim() || undefined,
                      })
                    }
                    className="flex items-center justify-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 py-1.5 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
                  >
                    {aiStreaming && aiActiveRun?.step === 1 ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    {aiStreaming && aiActiveRun?.step === 1 ? '生成中…' : 'AI 重新生成'}
                  </button>
                  <button
                    type="button"
                    disabled={beatSubmitting}
                    onClick={() => void handleApproveBeat(false)}
                    className="flex items-center justify-center gap-1 rounded-lg border border-white/[0.1] bg-[#0b0c10] py-1.5 text-xs text-zinc-300 transition hover:border-white/[0.22] hover:text-white disabled:opacity-50"
                  >
                    <Undo2 className="h-3 w-3" />
                    撤回拍板
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Approval gate primary card */}
              <div className="space-y-2.5 rounded-xl border border-[#34D399]/30 bg-[#11131a] p-3.5">
                <div className="text-xs font-semibold text-zinc-100">② 主创拍板闸门</div>
                <textarea
                  value={beatNote}
                  onChange={(e) => setBeatNote(e.target.value)}
                  rows={2}
                  placeholder="拍板备注（可选）…"
                  className="w-full resize-none rounded-lg border border-white/[0.12] bg-[#0b0c10] px-2.5 py-2 text-xs text-zinc-100 outline-none focus:border-[#e2b354]/60"
                />
                <button
                  type="button"
                  disabled={beatSubmitting}
                  onClick={() => void handleApproveBeat(true)}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  ② 确认拍板，解锁剧本创作
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {beatRelPath && (
                  <button
                    type="button"
                    onClick={() => onOpenFileModal('节拍表源码编辑', beatRelPath, 'visual')}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09]"
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                    审阅 / 编辑节拍表全文
                    {beatBuf && beatBuf.content !== beatBuf.savedContent && (
                      <span className="h-2 w-2 rounded-full bg-[#e2b354]" />
                    )}
                  </button>
                )}

                <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
                  <input
                    type="text"
                    value={getRegenNote('beat')}
                    onChange={(e) => setRegenNote('beat', e.target.value)}
                    placeholder="可选修改意见（留空则按大纲直接重生成）"
                    className="w-full rounded-lg border border-white/[0.1] bg-[#0b0c10] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-[#e2b354]/60"
                  />
                  <button
                    type="button"
                    disabled={aiStreaming}
                    onClick={() =>
                      onStartAiRun({
                        step: 1,
                        dryRun: dryRunPreview,
                        userInstruction: getRegenNote('beat').trim() || undefined,
                      })
                    }
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/15 py-2 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
                  >
                    {aiStreaming && aiActiveRun?.step === 1 ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {aiStreaming && aiActiveRun?.step === 1 ? 'AI 正在生成节拍表…' : 'AI 重新生成节拍表'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      );
    }

    // 2. Script x QA Node
    if (selectedNodeId === SCRIPT_QA_NODE_ID) {
      const beatApproved =
        step1?.gateStatus === 'approved' || step1?.gateStatus === 'legacy_inferred';
      const hasScript = Boolean(step2?.fileExists);
      const scriptPassed = step2?.validationStatus === 'pass' || step2?.validationStatus === 'warn';
      const scriptFailed = hasScript && step2?.validationStatus === 'fail';
      const qaPassed = step3?.validationStatus === 'pass';
      const qaFailed = step3?.validationStatus === 'fail';
      const qaLocked = !hasScript || step3?.status === 'locked';
      const circuitTripped = episode.circuitBreakerTripped;
      const chars =
        typeof step2?.metrics?.totalChars === 'number' ? step2.metrics.totalChars : null;
      const dur =
        typeof step2?.metrics?.totalDurationSec === 'number'
          ? step2.metrics.totalDurationSec
          : null;

      return (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="rounded border border-purple-500/35 bg-purple-500/15 px-2 py-0.5 text-xs font-semibold text-purple-200">
              02 · 剧本 × 独立质检
            </span>
            <span className="font-mono text-xs text-zinc-300">
              打回 {episode.qaRejectCount}/{episode.maxQaRetries || 3}
            </span>
          </div>

          {/* 2-Step Auto Pipeline Checklist */}
          <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-zinc-200">① 单集剧本</span>
              {aiStreaming && aiActiveRun?.step === 2 ? (
                <span className="inline-flex items-center gap-1 font-medium text-[#edd08a]">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {scriptQaChainStage === 'repairing' ? '自动修正规则中…' : 'AI 撰稿中…'}
                </span>
              ) : !beatApproved ? (
                <span className="text-zinc-400">待节拍拍板</span>
              ) : !hasScript ? (
                <span className="text-[#edd08a]">待生成</span>
              ) : scriptFailed ? (
                <span className="text-[#FCA5A5]">
                  规则未通过{chars !== null ? ` · ${chars}字/${dur}s` : ''}
                </span>
              ) : (
                <span className="text-[#6EE7B7]">
                  已就绪{chars !== null ? ` · ${chars}字/${dur}s` : ''}
                </span>
              )}
            </div>
            <div className="h-px bg-white/[0.06]" />
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-zinc-200">② 独立终审质检</span>
              {aiStreaming && aiActiveRun?.step === 3 ? (
                <span className="inline-flex items-center gap-1 font-medium text-[#edd08a]">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  新会话质检中…
                </span>
              ) : aiStreaming && aiActiveRun?.step === 2 && scriptQaChainStage ? (
                <span className="text-zinc-400">成稿后自动接力</span>
              ) : circuitTripped ? (
                <span className="text-[#FCA5A5]">已熔断，需人工修订</span>
              ) : qaPassed ? (
                <span className="text-[#6EE7B7]">PASS · 已解锁分镜</span>
              ) : qaFailed ? (
                <span className="text-[#FCA5A5]">FAIL · 请修订后重检</span>
              ) : qaLocked ? (
                <span className="text-zinc-500">自动跟随剧本执行</span>
              ) : (
                <span className="text-[#edd08a]">待质检</span>
              )}
            </div>
          </div>

          {/* Contextual Single Primary Action + Secondary Controls */}
          {!beatApproved ? (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-200">
                请先在「01 · 节拍策划」完成节拍表并点击「确认拍板」，即可解锁剧本生成与自动质检。
              </div>
              <button
                type="button"
                onClick={() => onSelectNode(BEAT_NODE_ID)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110"
              >
                前往 01 · 节拍策划拍板
              </button>
            </div>
          ) : !hasScript ? (
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={aiStreaming}
                onClick={() => onStartAiRun({ step: 2, dryRun: dryRunPreview })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
              >
                {aiStreaming && (aiActiveRun?.step === 2 || aiActiveRun?.step === 3) ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {aiStreaming && aiActiveRun?.step === 3
                  ? '②/2 AI 正在独立质检…'
                  : aiStreaming && aiActiveRun?.step === 2
                  ? '①/2 AI 正在撰写剧本…'
                  : 'AI 生成剧本并自动质检'}
              </button>
              <p className="text-center text-xs leading-relaxed text-zinc-400">
                自动分两步完成：先撰写卡秒剧本，再开独立新会话终审质检，全程无需手动点质检。
              </p>

              <button
                type="button"
                onClick={onOpenScriptQaView}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
              >
                <Layers className="h-3.5 w-3.5" />
                打开剧本×质检双栏精编
              </button>
            </div>
          ) : circuitTripped ? (
            <div className="space-y-2">
              <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/15 px-3 py-2.5 text-xs leading-relaxed text-[#FCA5A5]">
                质检打回超过 3 次已触发熔断，请进入双栏人工修订剧本并解除熔断。
              </div>
              <button
                type="button"
                onClick={onOpenScriptQaView}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110"
              >
                <Layers className="h-3.5 w-3.5" />
                进入双栏精编并解除熔断
              </button>
            </div>
          ) : qaPassed ? (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() =>
                  onSelectNode(shots.length > 0 ? shotNodeId(shots[0].shotNo) : EMPTY_SHOT_NODE_ID)
                }
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#34D399] py-2.5 text-xs font-semibold text-[#060608] transition hover:brightness-110"
              >
                <span>前往 03 · 分镜拆解</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={onOpenScriptQaView}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09]"
              >
                <Layers className="h-3.5 w-3.5" />
                查看剧本×质检双栏
              </button>

              <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
                <div className="text-xs font-semibold text-zinc-200">AI 重写剧本 / 重跑质检</div>
                <input
                  type="text"
                  value={getRegenNote('script')}
                  onChange={(e) => setRegenNote('script', e.target.value)}
                  placeholder="可选修改意见（如：加强拌嘴密度、收紧结尾钩子）"
                  className="w-full rounded-lg border border-white/[0.1] bg-[#0b0c10] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-purple-400/60"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={aiStreaming}
                    onClick={() =>
                      onStartAiRun({
                        step: 2,
                        dryRun: dryRunPreview,
                        userInstruction: getRegenNote('script').trim() || undefined,
                      })
                    }
                    className="flex items-center justify-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 py-1.5 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
                  >
                    {aiStreaming && aiActiveRun?.step === 2 ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    {aiStreaming && aiActiveRun?.step === 2 ? '重写中…' : '重写并重检'}
                  </button>
                  <button
                    type="button"
                    disabled={aiStreaming}
                    onClick={() => onStartAiRun({ step: 3, dryRun: dryRunPreview })}
                    className="flex items-center justify-center gap-1 rounded-lg border border-white/[0.1] bg-[#0b0c10] py-1.5 text-xs text-zinc-300 transition hover:border-white/[0.22] hover:text-white disabled:opacity-50"
                  >
                    {aiStreaming && aiActiveRun?.step === 3 ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-3 w-3" />
                    )}
                    {aiStreaming && aiActiveRun?.step === 3 ? '质检中…' : '仅重检'}
                  </button>
                </div>
              </div>
            </div>
          ) : scriptFailed || qaLocked ? (
            <div className="space-y-2">
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
                剧本未通过基础规则校验（字数 / 时长 / 红线禁词），可让 AI 自动修复并顺流质检，或进双栏手动修改。
              </div>
              <button
                type="button"
                disabled={aiStreaming}
                onClick={() => onStartAiRun({ step: 2, dryRun: dryRunPreview })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
              >
                {aiStreaming && (aiActiveRun?.step === 2 || aiActiveRun?.step === 3) ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                AI 修复剧本并自动质检
              </button>
              <button
                type="button"
                onClick={onOpenScriptQaView}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09]"
              >
                <Layers className="h-3.5 w-3.5" />
                进入双栏查看报错并修改
              </button>
            </div>
          ) : qaFailed ? (
            <div className="space-y-2">
              <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/15 px-3 py-2 text-xs leading-relaxed text-[#FCA5A5]">
                独立质检未通过（FAIL），点击下方按钮将自动按质检意见修订剧本并开新会话重检。
              </div>
              <button
                type="button"
                disabled={aiStreaming}
                onClick={() =>
                  onStartAiRun({
                    step: 2,
                    dryRun: dryRunPreview,
                    userInstruction:
                      '请先读取已挂载的上轮独立质检报告，逐项修复其中的全部 FAIL/问题项并覆写目标剧本文件。',
                  })
                }
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
              >
                {aiStreaming && (aiActiveRun?.step === 2 || aiActiveRun?.step === 3) ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {aiStreaming && aiActiveRun?.step === 3
                  ? '②/2 AI 正在重新质检…'
                  : aiStreaming && aiActiveRun?.step === 2
                  ? '①/2 AI 正在按意见修订…'
                  : 'AI 按质检意见修订并自动重检'}
              </button>
              <button
                type="button"
                onClick={onOpenScriptQaView}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09]"
              >
                <Layers className="h-3.5 w-3.5" />
                进入双栏查看质检意见
              </button>
              <button
                type="button"
                disabled={aiStreaming}
                onClick={() => onStartAiRun({ step: 3, dryRun: dryRunPreview })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#0b0c10] py-1.5 text-xs text-zinc-400 transition hover:border-white/[0.2] hover:text-zinc-200 disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                手动改完仅重跑质检
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                disabled={aiStreaming || !scriptPassed}
                onClick={() => onStartAiRun({ step: 3, dryRun: dryRunPreview })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
              >
                {aiStreaming && aiActiveRun?.step === 3 ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                {aiStreaming && aiActiveRun?.step === 3 ? '②/2 AI 正在独立质检…' : '启动独立会话质检'}
              </button>

              <button
                type="button"
                onClick={onOpenScriptQaView}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09]"
              >
                <Layers className="h-3.5 w-3.5" />
                查看 / 精编剧本全文
              </button>

              <button
                type="button"
                disabled={aiStreaming}
                onClick={() => onStartAiRun({ step: 2, dryRun: dryRunPreview })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#0b0c10] py-2 text-xs text-zinc-300 transition hover:border-white/[0.22] hover:text-white disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                AI 重写剧本并自动质检
              </button>
            </div>
          )}
        </div>
      );
    }

    // 3. Empty Shot Node
    if (selectedNodeId === EMPTY_SHOT_NODE_ID) {
      const sbLocked = step4?.status === 'locked';
      return (
        <div className="space-y-4">
          <div className="rounded-xl border border-dashed border-sky-500/35 bg-sky-500/[0.06] p-4 text-center">
            <Clapperboard className="mx-auto h-7 w-7 text-sky-300" />
            <div className="mt-2 text-sm font-semibold text-white">尚未拆解分镜表</div>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              {sbLocked
                ? '需先完成「02 · 剧本 × 独立质检」PASS 后解锁分镜拆解。'
                : '自动分两步完成：先拆解 3D 视听分镜，若发现缺图自动调用 AI 补齐并当面展示验收。'}
            </p>
          </div>
          {sbLocked ? (
            <button
              type="button"
              onClick={() => onSelectNode(SCRIPT_QA_NODE_ID)}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110"
            >
              前往 02 · 剧本 × 独立质检
            </button>
          ) : (
            <button
              type="button"
              disabled={aiStreaming}
              onClick={() => onStartAiRun({ step: 4, dryRun: dryRunPreview })}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
            >
              {aiStreaming && aiActiveRun?.step === 4 ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {aiStreaming && aiActiveRun?.step === 4
                ? storyboardChainStage === 'generating_images'
                  ? '②/2 AI 正在自动补齐缺图…'
                  : '①/2 AI 正在拆解分镜…'
                : 'AI 拆解分镜并自动补图'}
            </button>
          )}
          {sbRelPath && !sbLocked && (
            <button
              type="button"
              onClick={() => onOpenFileModal('分镜表源码编辑', sbRelPath, 'source')}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs text-zinc-200 hover:bg-white/[0.09]"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              打开分镜表源码编辑器
            </button>
          )}
        </div>
      );
    }

    // 4. Real Shot Node
    if (selectedShot) {
      const norm = normalizeShotNo(selectedShot.shotNo);
      const { posterUrl, taskNo } = getShotPosterInfo(selectedShot.shotNo, shots, tasks);

      return (
        <div className="space-y-4">
          {renderNewlyGeneratedGallery()}
          {renderMissingAssetsAlert(false)}

          <div className="flex items-center justify-between">
            <span className="rounded border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-sky-300">
              {norm} · {selectedShot.tier || 'B'}级
            </span>
            <span className="font-mono text-xs text-zinc-300">
              {selectedShot.timeRange} · {selectedShot.durationSec}s
            </span>
          </div>

          <div className="overflow-hidden rounded-xl border border-white/[0.1] bg-[#0a0b0f] aspect-[16/9]">
            {posterUrl ? (
              <img src={posterUrl} alt={norm} className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center text-center">
                <Film className="h-6 w-6 text-[#e2b354]/65" />
                <div className="mt-1 font-mono text-xs text-[#edd08a]">
                  {norm} · 待生成视频帧
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3 text-xs">
            <div>
              <span className="text-zinc-400">景别：</span>
              <span className="text-zinc-100">{selectedShot.framing || '—'}</span>
            </div>
            <div>
              <span className="text-zinc-400">动作：</span>
              <span className="leading-relaxed text-zinc-200">{selectedShot.actionPrompt || '—'}</span>
            </div>
            {selectedShot.uiOverlay && (
              <div>
                <span className="text-zinc-400">花字/UI：</span>
                <span className="text-zinc-200">{selectedShot.uiOverlay}</span>
              </div>
            )}
            {selectedShot.audioCue && (
              <div>
                <span className="text-zinc-400">音效：</span>
                <span className="text-zinc-200">{selectedShot.audioCue}</span>
              </div>
            )}
          </div>

          {taskNo ? (
            <button
              type="button"
              onClick={() => onSelectNode(promptNodeId(taskNo))}
              className="flex w-full items-center justify-between rounded-lg border border-amber-500/35 bg-amber-500/15 px-3 py-2 text-xs font-medium text-amber-300 transition hover:bg-amber-500/20"
            >
              <span>跳转归属提示词：任务 {taskNo}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          ) : tasks.length === 0 ? (
            <button
              type="button"
              onClick={() => onSelectNode(EMPTY_PROMPT_NODE_ID)}
              className="flex w-full items-center justify-between rounded-lg bg-[#e2b354] px-3 py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110"
            >
              <span>前往 04A · 编译视频提示词</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          ) : null}

          {/* Bound Assets List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">
                已绑定资产母图（{selectedShot.resolvedAssets.length}）
              </span>
              {(() => {
                const missingCount = shots.reduce(
                  (acc, s) => acc + s.resolvedAssets.filter((a) => !a.existsOnDisk).length,
                  0
                );
                return (
                  <button
                    type="button"
                    disabled={aiStreaming}
                    onClick={() =>
                      onStartAiRun({ step: 4, taskKind: 'image_gen', dryRun: dryRunPreview })
                    }
                    className={cn(
                      'text-xs hover:underline disabled:opacity-50',
                      missingCount > 0 ? 'font-semibold text-[#edd08a]' : 'text-[#7DD3FC]'
                    )}
                  >
                    {missingCount > 0 ? `AI 补齐缺图（${missingCount}处）` : '批量检查/补图'}
                  </button>
                );
              })()}
            </div>

            {selectedShot.resolvedAssets.length === 0 ? (
              <div className="rounded-lg border border-white/[0.08] bg-[#11131a] p-3 text-xs text-zinc-400">
                本镜未声明资产引用。
              </div>
            ) : (
              <div className="space-y-2">
                {selectedShot.resolvedAssets.map((ra) => {
                  const matched = findAssetByNameOrUrl(projectAssets, ra.name, ra.url);
                  const isSelected = Boolean(matched && selectedAssetRel === matched.relPath);
                  return (
                    <div key={ra.ref} className="space-y-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (!matched) {
                            pushToast({ tone: 'info', title: `资产库中未匹配到 ${ra.name ?? ra.ref}` });
                            return;
                          }
                          setSelectedAssetRel(isSelected ? null : matched.relPath);
                        }}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg border p-2 text-left transition',
                          isSelected
                            ? 'border-[#e2b354]/60 bg-[#e2b354]/[0.08]'
                            : 'border-white/[0.08] bg-[#11131a] hover:border-white/[0.2]'
                        )}
                      >
                        <div className="h-10 w-10 shrink-0 overflow-hidden rounded-md bg-black/50">
                          {ra.url ? (
                            <img src={ra.url} alt={ra.name ?? ra.ref} className="h-full w-full object-cover" />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-zinc-500">
                              <ImageIcon className="h-4 w-4" />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-zinc-100">
                            {ra.name ?? ra.ref}
                          </div>
                          <div className="flex items-center gap-2 font-mono text-xs text-zinc-400">
                            <span>{ra.ref}</span>
                            {matched?.versionCount && matched.versionCount > 0 && (
                              <span className="text-[#edd08a]">{matched.versionCount} 版</span>
                            )}
                          </div>
                        </div>
                      </button>

                      {isSelected && matched && (
                        <MediaVersionManager
                          projectId={projectId}
                          mediaKind="image"
                          title={matched.name}
                          relPath={matched.relPath}
                          refreshKey={mediaRefreshKey}
                          isGenerating={
                            aiStreaming &&
                            aiActiveRun?.taskKind === 'image_gen' &&
                            aiActiveRun?.targetAssetRelPath === matched.relPath
                          }
                          generationHeadline={aiProgress?.headline}
                          onChanged={() => {
                            onBumpMediaRefresh();
                            void onRefreshAssets();
                            void onRefreshReports();
                          }}
                          onOpenLightbox={onOpenLightbox}
                          onStartCodexRegen={(promptNote) =>
                            onStartAiRun({
                              step: 4,
                              taskKind: 'image_gen',
                              dryRun: dryRunPreview,
                              targetAssetRelPath: matched.relPath,
                              userInstruction: promptNote || undefined,
                            })
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* AI Regenerate Storyboard (Single Shot or Full Episode) */}
          <div className="space-y-2 rounded-xl border border-sky-500/25 bg-[#11131a] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-sky-200">AI 重新生成分镜</span>
              <span className="text-xs text-zinc-400">重拆后自动检测补图</span>
            </div>
            <input
              type="text"
              value={getRegenNote('storyboard')}
              onChange={(e) => setRegenNote('storyboard', e.target.value)}
              placeholder={`可选改镜说明（如：${norm} 换俯拍特写、加快动作衔接）`}
              className="w-full rounded-lg border border-white/[0.1] bg-[#0b0c10] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-sky-400/60"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={aiStreaming}
                onClick={() => {
                  const note = getRegenNote('storyboard').trim();
                  onStartAiRun({
                    step: 4,
                    dryRun: dryRunPreview,
                    userInstruction: `请重点重新设计与改写 ${norm} 的分镜（保持与前后镜动作、道具和人物位置连贯），其余分镜尽量保持稳定并输出完整更新后的分镜表。${
                      note ? `额外要求：${note}` : ''
                    }`,
                  });
                }}
                className="flex items-center justify-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 py-2 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
              >
                {aiStreaming && aiActiveRun?.step === 4 && aiActiveRun?.taskKind !== 'image_gen' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                重拆 {norm}
              </button>
              <button
                type="button"
                disabled={aiStreaming}
                onClick={() => {
                  const note = getRegenNote('storyboard').trim();
                  onStartAiRun({
                    step: 4,
                    dryRun: dryRunPreview,
                    userInstruction: note
                      ? `请按最新定稿剧本重新拆解整集分镜表。额外要求：${note}`
                      : '请按最新定稿剧本重新拆解整集分镜表，确保景别节奏、资产编号与前后动作连贯。',
                  });
                }}
                className="flex items-center justify-center gap-1 rounded-lg border border-[#e2b354]/40 bg-[#e2b354]/15 py-2 text-xs font-medium text-[#f6dfa2] transition hover:bg-[#e2b354]/25 disabled:opacity-50"
              >
                {aiStreaming && aiActiveRun?.step === 4 ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {aiStreaming && aiActiveRun?.step === 4
                  ? storyboardChainStage === 'generating_images'
                    ? '自动补图中…'
                    : '重拆中…'
                  : '重拆整集分镜'}
              </button>
            </div>
          </div>

          <div className="flex gap-2">
            {sbRelPath && (
              <button
                type="button"
                onClick={() => onOpenFileModal('完整分镜表编辑', sbRelPath, 'source')}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs text-zinc-200 hover:bg-white/[0.09]"
              >
                <FileCode2 className="h-3.5 w-3.5" />
                编辑分镜表
              </button>
            )}
            <button
              type="button"
              disabled={validatingSb}
              onClick={() => void handleValidateStoryboard()}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/15 px-3 py-2 text-xs text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', validatingSb && 'animate-spin')} />
              校验
            </button>
          </div>

          {storyboardReport && storyboardReport.issues.length > 0 && (
            <div className="space-y-1.5 rounded-xl border border-[#e2b354]/35 bg-[#e2b354]/[0.08] p-3 text-xs text-[#f2d898]">
              <div className="font-semibold">分镜校验问题（{storyboardReport.issues.length}）</div>
              <ul className="space-y-1 leading-relaxed">
                {storyboardReport.issues.map((iss, idx) => (
                  <li key={`${iss.rule}-${idx}`}>
                    <span className="font-mono">[{iss.rule}]</span> {iss.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      );
    }

    // 5. Empty Prompt Node
    if (selectedNodeId === EMPTY_PROMPT_NODE_ID) {
      const hwLocked = step5?.status === 'locked';
      return (
        <div className="space-y-4">
          {!hwLocked && renderMissingAssetsAlert(true)}
          <div className="rounded-xl border border-dashed border-amber-500/35 bg-amber-500/[0.06] p-4 text-center">
            <Sparkles className="mx-auto h-7 w-7 text-amber-300" />
            <div className="mt-2 text-sm font-semibold text-white">尚未编译视频提示词</div>
            <p className="mt-1 text-xs text-zinc-400">
              {hwLocked
                ? '需先完成「03 · 分镜拆解」后解锁视频提示词编译。'
                : '分镜表已就绪，点击下方按钮触发 AI 编译 HappyWan 任务并自动过 8 项门禁。'}
            </p>
          </div>
          {hwLocked ? (
            <button
              type="button"
              onClick={() =>
                onSelectNode(shots.length > 0 ? shotNodeId(shots[0].shotNo) : EMPTY_SHOT_NODE_ID)
              }
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110"
            >
              前往 03 · 分镜拆解
            </button>
          ) : (
            <button
              type="button"
              disabled={aiStreaming}
              onClick={() => onStartAiRun({ step: 5, dryRun: dryRunPreview })}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
            >
              {aiStreaming && aiActiveRun?.step === 5 ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {aiStreaming && aiActiveRun?.step === 5 ? 'AI 正在编译提示词…' : 'AI 编译视频提示词'}
            </button>
          )}
          {hwRelPath && !hwLocked && (
            <button
              type="button"
              onClick={() => onOpenFileModal('HappyWan 提示词源码', hwRelPath, 'source')}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs text-zinc-200 hover:bg-white/[0.09]"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              打开提示词源码编辑
            </button>
          )}
        </div>
      );
    }

    // 6. Real Prompt Node
    if (selectedPromptTask) {
      const boundShots = selectedPromptTask.shotNos.map(normalizeShotNo);
      const imageAssets = selectedPromptTask.assets.filter((a) => a.kind === 'image');
      const audioAssets = selectedPromptTask.assets.filter((a) => a.kind === 'audio');

      return (
        <div className="space-y-4">
          {renderMissingAssetsAlert(true)}
          <div className="flex items-center justify-between">
            <span className="rounded border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-amber-300">
              提示词 · 任务 {selectedPromptTask.taskNo}
            </span>
            <span className="font-mono text-xs text-zinc-300">
              {selectedPromptTask.durationSec}s · {selectedPromptTask.resolution}
            </span>
          </div>

          {!selectedPromptTask.isSkip && (
            <button
              type="button"
              onClick={() => onSelectNode(videoNodeId(selectedPromptTask.taskNo))}
              className={cn(
                'flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-xs font-semibold transition',
                selectedPromptTask.videoUrl
                  ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/20'
                  : 'bg-[#e2b354] text-[#090a0d] hover:brightness-110'
              )}
            >
              <span>
                {selectedPromptTask.videoUrl
                  ? '查看对应已生成视频成片'
                  : '前往 04B · 生成视频成片'}
              </span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}

          {/* Read-only AI-linked Shots */}
          {boundShots.length > 0 && (
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">关联分镜（AI 自动连线）</span>
                <span className="font-mono text-xs text-zinc-400">
                  {boundShots.length > 1 ? `${boundShots.length} 镜合并` : '单镜直出'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {boundShots.map((norm) => (
                  <button
                    key={norm}
                    type="button"
                    onClick={() => onSelectNode(shotNodeId(norm))}
                    className="rounded-md border border-sky-400/40 bg-sky-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25"
                  >
                    {norm}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Referenced Assets (Images & Audio) */}
          <div className="space-y-3 rounded-xl border border-white/[0.1] bg-[#11131a] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-100">当前引用资产（图片与音频）</span>
              <span className="font-mono text-xs text-zinc-400">
                图 {imageAssets.length} · 音 {audioAssets.length}
              </span>
            </div>

            {selectedPromptTask.assets.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#0b0c10] px-3 py-3 text-center text-xs text-zinc-400">
                当前任务未声明参考图片或音色素材
              </div>
            ) : (
              <div className="space-y-2.5">
                {/* Image Assets */}
                {imageAssets.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-sky-300">
                      <ImageIcon className="h-3.5 w-3.5" />
                      <span>参考图片（{imageAssets.length}）</span>
                    </div>
                    {imageAssets.map((a) => {
                      const matched = findAssetByNameOrUrl(projectAssets, a.fileName, a.url);
                      const isExpanded = Boolean(matched && selectedAssetRel === matched.relPath);
                      return (
                        <div
                          key={`${a.slot}-${a.fileName}`}
                          className="space-y-2 rounded-lg border border-white/[0.08] bg-[#0b0c10] p-2.5"
                        >
                          <div className="flex items-center gap-2.5">
                            <button
                              type="button"
                              disabled={!a.existsOnDisk || !a.url}
                              onClick={() =>
                                a.url &&
                                onOpenLightbox({
                                  kind: 'image',
                                  url: a.url,
                                  title: `${a.slot} · ${a.fileName}`,
                                  relPath: matched?.relPath,
                                })
                              }
                              className="h-12 w-12 shrink-0 overflow-hidden rounded-md border border-white/[0.1] bg-black/50 disabled:cursor-default"
                            >
                              {a.existsOnDisk && a.url ? (
                                <img
                                  src={a.url}
                                  alt={a.fileName}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-[#FCA5A5]">
                                  <ImageIcon className="h-4 w-4 opacity-60" />
                                </div>
                              )}
                            </button>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="shrink-0 rounded border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 font-mono text-xs font-semibold text-sky-200">
                                  {a.slot}
                                </span>
                                {a.existsOnDisk ? (
                                  <span className="text-xs text-[#6EE7B7]">已就绪</span>
                                ) : (
                                  <span className="text-xs text-[#FCA5A5]">磁盘缺失</span>
                                )}
                                {matched?.versionCount && matched.versionCount > 1 && (
                                  <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-xs text-zinc-300">
                                    v{matched.activeVersionNo ?? matched.versionCount} · {matched.versionCount}版
                                  </span>
                                )}
                              </div>
                              <div
                                className="mt-1 truncate font-mono text-xs text-zinc-200"
                                title={a.fileName}
                              >
                                {a.fileName}
                              </div>
                            </div>
                            {matched && (
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedAssetRel(isExpanded ? null : matched.relPath)
                                }
                                className={cn(
                                  'shrink-0 rounded border px-2 py-1 text-xs font-medium transition',
                                  isExpanded
                                    ? 'border-[#e2b354]/60 bg-[#e2b354]/15 text-[#edd08a]'
                                    : 'border-white/[0.12] bg-white/[0.04] text-zinc-300 hover:text-white'
                                )}
                              >
                                {isExpanded ? '收起' : '版本/重绘'}
                              </button>
                            )}
                          </div>

                          {isExpanded && matched && (
                            <MediaVersionManager
                              projectId={projectId}
                              mediaKind="image"
                              title={matched.name}
                              relPath={matched.relPath}
                              refreshKey={mediaRefreshKey}
                              isGenerating={
                                aiStreaming && aiActiveRun?.targetAssetRelPath === matched.relPath
                              }
                              generationHeadline={aiProgress?.headline}
                              onOpenLightbox={onOpenLightbox}
                              onChanged={() => {
                                onBumpMediaRefresh();
                                void onRefreshAssets();
                                void onRefreshReports();
                              }}
                              onStartCodexRegen={(promptNote) => {
                                onStartAiRun({
                                  step: 4,
                                  taskKind: 'image_gen',
                                  dryRun: dryRunPreview,
                                  targetAssetRelPath: matched.relPath,
                                  userInstruction: promptNote || undefined,
                                });
                              }}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Audio / Voice Assets */}
                {audioAssets.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-purple-300">
                      <Volume2 className="h-3.5 w-3.5" />
                      <span>参考音色 / 音频（{audioAssets.length}）</span>
                    </div>
                    {audioAssets.map((a) => (
                      <div
                        key={`${a.slot}-${a.fileName}`}
                        className="space-y-2 rounded-lg border border-white/[0.08] bg-[#0b0c10] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="shrink-0 rounded border border-purple-500/35 bg-purple-500/15 px-1.5 py-0.5 font-mono text-xs font-semibold text-purple-200">
                              {a.slot}
                            </span>
                            <span
                              className="truncate font-mono text-xs text-zinc-200"
                              title={a.fileName}
                            >
                              {a.fileName}
                            </span>
                          </div>
                          {a.existsOnDisk ? (
                            <span className="shrink-0 text-xs text-[#6EE7B7]">已就绪</span>
                          ) : (
                            <span className="shrink-0 text-xs text-[#FCA5A5]">待录制/缺失</span>
                          )}
                        </div>
                        {a.existsOnDisk && a.url && (
                          <audio
                            controls
                            preload="none"
                            src={a.url}
                            className="h-8 w-full"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Prompt text preview */}
          <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-200">提示词正文预览</span>
              {selectedPromptTask.promptText && (
                <button
                  type="button"
                  onClick={() => {
                    setFullPromptCopied(false);
                    setFullPromptOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-[#e2b354]/40 bg-[#e2b354]/10 px-2 py-0.5 text-xs font-medium text-[#f6dfa2] transition hover:border-[#e2b354]/65 hover:bg-[#e2b354]/20"
                >
                  <Maximize2 className="h-3 w-3" />
                  <span>查看完整提示词</span>
                </button>
              )}
            </div>
            <div className="max-h-40 overflow-y-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-zinc-300 scrollbar-thin">
              {selectedPromptTask.promptText || '暂无提示词内容'}
            </div>
          </div>

          {/* 8-Gate summary */}
          {happywanReport && (
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">8 项自动校验门禁</span>
                <button
                  type="button"
                  disabled={validatingHw}
                  onClick={() => void handleValidateHappyWan()}
                  className="inline-flex items-center gap-1 text-xs text-[#edd08a] hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={cn('h-3 w-3', validatingHw && 'animate-spin')} />
                  重新校验
                </button>
              </div>
              <div className="space-y-1">
                {happywanReport.gates.map((g) => {
                  const isOpen = openGateId === g.id;
                  const hasDetails = g.details.length > 0;
                  return (
                    <div key={g.id} className="rounded bg-[#0b0c10]">
                      <button
                        type="button"
                        onClick={() => hasDetails && setOpenGateId(isOpen ? null : g.id)}
                        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs"
                      >
                        <span className="truncate text-zinc-200">
                          G{g.id} {g.name}
                        </span>
                        <span
                          className={cn(
                            'shrink-0 font-mono font-semibold',
                            g.status === 'pass'
                              ? 'text-[#6EE7B7]'
                              : g.status === 'warn'
                              ? 'text-[#edd08a]'
                              : 'text-[#FCA5A5]'
                          )}
                        >
                          {g.status === 'pass' ? 'PASS' : g.status === 'warn' ? 'WARN' : 'FAIL'}
                        </span>
                      </button>
                      {(isOpen || (g.status !== 'pass' && hasDetails)) && (
                        <ul className="space-y-0.5 border-t border-white/[0.06] px-2.5 py-1.5 font-mono text-xs leading-relaxed text-zinc-300">
                          {g.details.map((d, i) => (
                            <li key={i}>• {d}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            {(() => {
              const runningVideoTaskNos = new Set(
                liveRuns
                  .filter((x) => x.run.taskKind === 'video_gen' && x.run.happywanTaskNo)
                  .map((x) => x.run.happywanTaskNo!)
              );
              const isThisTaskVideoRunning = runningVideoTaskNos.has(selectedPromptTask.taskNo);
              const isPromptCompiling = liveRuns.some(
                (x) => x.run.taskKind === 'general' && x.run.step === 5
              );
              const isOtherNonVideoBusy = liveRuns.some(
                (x) =>
                  x.run.taskKind !== 'video_gen' &&
                  !(x.run.taskKind === 'general' && x.run.step === 6)
              );
              const disableSingleTask = isOtherNonVideoBusy || isThisTaskVideoRunning;
              const disableWholeEpisode = isOtherNonVideoBusy || runningVideoTaskNos.size > 0;
              return (
                <div className="space-y-2 rounded-xl border border-amber-500/25 bg-[#11131a] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-200">AI 重新编译视频提示词</span>
                    <span className="text-xs text-zinc-400">
                      {runningVideoTaskNos.size > 0 ? '生片中可并行重编其他任务' : '自动过 8 项门禁'}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={getRegenNote('prompt')}
                    onChange={(e) => setRegenNote('prompt', e.target.value)}
                    placeholder="可选重编要求（如：强化动作衔接、调整镜头合并）"
                    className="w-full rounded-lg border border-white/[0.1] bg-[#0b0c10] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-amber-400/60"
                  />
                  {!selectedPromptTask.isSkip ? (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={disableSingleTask}
                        title={
                          isThisTaskVideoRunning
                            ? `任务 ${selectedPromptTask.taskNo} 正在生成视频，请等待出片后再重编`
                            : undefined
                        }
                        onClick={() => {
                          const note = getRegenNote('prompt').trim();
                          onStartAiRun({
                            step: 5,
                            happywanTaskNo: selectedPromptTask.taskNo,
                            dryRun: dryRunPreview,
                            userInstruction: `请重新编译任务 ${selectedPromptTask.taskNo}（关联分镜：${boundShots.join('、')}）的视频提示词并确保通过全部 8 项校验门禁。${
                              note ? `额外要求：${note}` : ''
                            }`,
                          });
                        }}
                        className="flex items-center justify-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 py-2 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
                      >
                        {isPromptCompiling ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        {isThisTaskVideoRunning
                          ? `任务 ${selectedPromptTask.taskNo} 生片中`
                          : `重编任务 ${selectedPromptTask.taskNo}`}
                      </button>
                      <button
                        type="button"
                        disabled={disableWholeEpisode}
                        title={
                          runningVideoTaskNos.size > 0
                            ? '当前有视频生成中，请改用左侧按钮单任务重编其他未生片任务'
                            : undefined
                        }
                        onClick={() => {
                          const note = getRegenNote('prompt').trim();
                          onStartAiRun({
                            step: 5,
                            dryRun: dryRunPreview,
                            userInstruction: note
                              ? `请按最新分镜表整集重新编译全部 HappyWan 视频提示词，并确保通过全部 8 项门禁。额外要求：${note}`
                              : '请按最新分镜表整集重新编译全部 HappyWan 视频提示词，默认按连续戏段合并为 10-30 秒任务并确保通过全部 8 项门禁。',
                          });
                        }}
                        className="flex items-center justify-center gap-1 rounded-lg border border-[#e2b354]/40 bg-[#e2b354]/15 py-2 text-xs font-medium text-[#f6dfa2] transition hover:bg-[#e2b354]/25 disabled:opacity-50"
                      >
                        {isPromptCompiling ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        重编整集提示词
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={disableWholeEpisode}
                      onClick={() => {
                        const note = getRegenNote('prompt').trim();
                        onStartAiRun({
                          step: 5,
                          dryRun: dryRunPreview,
                          userInstruction: note
                            ? `请按最新分镜表整集重新编译全部 HappyWan 视频提示词，并确保通过全部 8 项门禁。额外要求：${note}`
                            : '请按最新分镜表整集重新编译全部 HappyWan 视频提示词并确保通过全部 8 项门禁。',
                        });
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#e2b354]/40 bg-[#e2b354]/15 py-2 text-xs font-medium text-[#f6dfa2] transition hover:bg-[#e2b354]/25 disabled:opacity-50"
                    >
                      {isPromptCompiling ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      AI 重编整集视频提示词
                    </button>
                  )}
                </div>
              );
            })()}

            {hwRelPath && (
              <button
                type="button"
                onClick={() => onOpenFileModal('HappyWan 提示词完整编辑', hwRelPath, 'source')}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] py-2 text-xs text-zinc-200 hover:bg-white/[0.09]"
              >
                <FileCode2 className="h-3.5 w-3.5" />
                打开完整提示词源码编辑器
              </button>
            )}
          </div>
        </div>
      );
    }

    // 7. Real Video Node
    if (selectedVideoTask) {
      const assignedShots = selectedVideoTask.shotNos.map(normalizeShotNo);
      const voiceSeedChar =
        selectedVideoTask.shots.match(
          /(?:音色定音|首次开声定音)[·・_\-\s：:]+([^\s_./\\()（）[\]【】]+)/
        )?.[1]?.trim() ?? null;
      const isVoiceSeed = Boolean(voiceSeedChar);
      const archivedVoiceAsset = voiceSeedChar
        ? (projectAssets?.voices ?? []).find((v) => v.name === `音色_${voiceSeedChar}.wav`)
        : undefined;
      const runningVideos = liveRuns.filter((x) => x.run.taskKind === 'video_gen');
      const thisVideoLive = runningVideos.find(
        (x) => x.run.happywanTaskNo === selectedVideoTask.taskNo
      );
      const isGeneratingThis = Boolean(thisVideoLive);
      const runningVideoSet = new Set(
        runningVideos.map((x) => x.run.happywanTaskNo).filter(Boolean)
      );
      const promptCompileRuns = liveRuns.filter(
        (x) => x.run.taskKind === 'general' && x.run.step === 5
      );
      const isTaskPromptCompiling = (tNo: string) =>
        promptCompileRuns.some((x) => !x.run.happywanTaskNo || x.run.happywanTaskNo === tNo);
      const isThisTaskPromptCompiling = isTaskPromptCompiling(selectedVideoTask.taskNo);
      const isUpstreamBlockingVideo = liveRuns.some((x) => {
        if (x.run.taskKind === 'video_gen') return false;
        if (x.run.taskKind === 'general' && x.run.step === 6) return false;
        if (
          x.run.taskKind === 'general' &&
          x.run.step === 5 &&
          x.run.happywanTaskNo &&
          x.run.happywanTaskNo !== selectedVideoTask.taskNo
        ) {
          return false;
        }
        return true;
      });
      const hasPromptBody =
        Boolean(selectedVideoTask.promptText?.trim()) && !selectedVideoTask.isSkip;
      const missingTaskAssets = selectedVideoTask.assets.filter((a) => !a.existsOnDisk);
      const videoQuotaFull = !isGeneratingThis && runningVideos.length >= 5;
      const videoGenerateDisabledReason = isGeneratingThis
        ? undefined
        : isThisTaskPromptCompiling
        ? `任务 ${selectedVideoTask.taskNo} 的视频提示词正在重编中，请等待编译完成后再生成视频`
        : !hasPromptBody
        ? `任务 ${selectedVideoTask.taskNo} 的视频提示词尚未生成好，请先在 04A 完成编译`
        : isUpstreamBlockingVideo
        ? '本集上游流程任务运行中，请等待完成后再生成视频'
        : missingTaskAssets.length > 0
        ? `尚缺少 ${missingTaskAssets.length} 份参考素材（${missingTaskAssets[0].fileName}${
            missingTaskAssets.length > 1 ? ' 等' : ''
          }），请先补齐后再生成`
        : videoQuotaFull
        ? '当前已有 5 路视频并行生成中，请等待任一路完成后再提交'
        : undefined;
      const nextParallelTask = tasks.find(
        (t) =>
          !t.isSkip &&
          t.taskNo !== selectedVideoTask.taskNo &&
          !t.videoUrl &&
          !runningVideoSet.has(t.taskNo) &&
          !isTaskPromptCompiling(t.taskNo) &&
          Boolean(t.promptText?.trim()) &&
          t.assets.every((a) => a.existsOnDisk)
      );

      return (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span
              className={cn(
                'rounded border px-2 py-0.5 font-mono text-xs font-semibold',
                isVoiceSeed
                  ? 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200'
                  : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
              )}
            >
              {isVoiceSeed
                ? `音色定音 · 任务 ${selectedVideoTask.taskNo}（${voiceSeedChar}）`
                : `AI 视频 · 任务 ${selectedVideoTask.taskNo}`}
            </span>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {(() => {
                const spent = getTaskVideoCredits(selectedVideoTask);
                if (spent !== undefined) {
                  return (
                    <span
                      title="当前生效视频的 HappyWan 积分消耗"
                      className="inline-flex items-center gap-1 rounded border border-[#e2b354]/40 bg-[#e2b354]/15 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-[#f6dfa2]"
                    >
                      <Coins className="h-3 w-3 text-[#e2b354]" />
                      消耗 {formatCredits(spent)} 积分
                    </span>
                  );
                }
                const est = estimateTaskVideoCredits(selectedVideoTask);
                if (est !== undefined) {
                  return (
                    <span
                      title="按当前分辨率与时长估算的 HappyWan 积分"
                      className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/[0.05] px-2 py-0.5 font-mono text-xs tabular-nums text-zinc-300"
                    >
                      <Coins className="h-3 w-3 text-zinc-400" />
                      预估 {formatCredits(est)} 积分
                    </span>
                  );
                }
                return null;
              })()}
              <span className="font-mono text-xs text-zinc-300">
                {selectedVideoTask.resolution} ·{' '}
                {(selectedVideoTask.videoDurationSec ?? selectedVideoTask.durationSec).toFixed(1)}s
              </span>
            </div>
          </div>

          {isVoiceSeed && (
            <div className="space-y-2 rounded-xl border border-fuchsia-500/30 bg-fuchsia-500/[0.08] p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-fuchsia-200">
                  <Volume2 className="h-3.5 w-3.5 text-fuchsia-300" />
                  自动抽音归档：音色_{voiceSeedChar}.wav
                </span>
                {archivedVoiceAsset ? (
                  <span className="rounded border border-[#34D399]/35 bg-[#34D399]/15 px-1.5 py-0.5 text-xs font-medium text-[#6EE7B7]">
                    已归档就绪
                  </span>
                ) : (
                  <span className="rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 text-xs text-zinc-300">
                    出片后自动抽取
                  </span>
                )}
              </div>
              {archivedVoiceAsset ? (
                <audio
                  controls
                  preload="none"
                  src={`${archivedVoiceAsset.url}${archivedVoiceAsset.url.includes('?') ? '&' : '?'}v=${mediaRefreshKey}`}
                  className="h-8 w-full"
                />
              ) : (
                <p className="text-xs leading-relaxed text-zinc-300">
                  本条为 480P 无背景音纯干声定音视频（不进正片时长）；生成或切换生效版本后，系统将自动抽取 48kHz 单声道 WAV 归档至共享音色库。
                </p>
              )}
            </div>
          )}

          {/* Real video player */}
          {selectedVideoTask.videoUrl ? (
            <div className="space-y-2.5">
              <video
                ref={videoRef}
                key={selectedVideoTask.videoUrl}
                controls
                poster={selectedVideoTask.videoPosterUrl}
                src={selectedVideoTask.videoUrl}
                className="aspect-[16/9] w-full rounded-xl border border-white/[0.12] bg-black"
              />
              {/* Clickable shot duration segment bar (seeks videoRef) + Local Pickup Shot CTA */}
              {(() => {
                const segs: Array<{
                  sn: string;
                  startSec: number;
                  endSec: number;
                  dur: number;
                  assetRefs?: string[];
                  audioCue?: string;
                  actionPrompt?: string;
                }> = [];
                let acc = 0;
                for (const sn of assignedShots) {
                  const matched = shots.find((s) => normalizeShotNo(s.shotNo) === normalizeShotNo(sn));
                  const dur = matched?.durationSec || 1;
                  const startSec = Math.round(acc * 10) / 10;
                  acc += dur;
                  const endSec = Math.round(acc * 10) / 10;
                  segs.push({
                    sn,
                    startSec,
                    endSec,
                    dur: Math.round(dur * 10) / 10,
                    assetRefs: matched?.assetRefs,
                    audioCue: matched?.audioCue,
                    actionPrompt: matched?.actionPrompt,
                  });
                }
                const fmtSec = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
                const barPalette = [
                  'border-sky-400/45 bg-sky-500/20 text-sky-100 hover:bg-sky-500/35',
                  'border-[#e2b354]/45 bg-[#e2b354]/20 text-[#fff2cc] hover:bg-[#e2b354]/35',
                  'border-emerald-400/45 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/35',
                  'border-violet-400/45 bg-violet-500/20 text-violet-100 hover:bg-violet-500/35',
                ];
                const shotRangeOptions = segs.map((s) => ({
                  shotNo: s.sn,
                  startSec: s.startSec,
                  endSec: s.endSec,
                  durationSec: s.dur,
                  assetRefs: s.assetRefs,
                  audioCue: s.audioCue,
                  actionPrompt: s.actionPrompt,
                }));
                const focusedSeg =
                  segs.find((s) => s.sn === focusedPickupShot) ?? segs[0] ?? null;
                const parentDur = selectedVideoTask.videoDurationSec ?? selectedVideoTask.durationSec;
                const taskPickups = (episode.pickups ?? []).filter(
                  (p) => p.taskNo === selectedVideoTask.taskNo
                );

                return (
                  <>
                    {segs.length > 0 && (
                      <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-zinc-300">
                            来源分镜（点击色块跳播）
                          </span>
                          <button
                            type="button"
                            onClick={() => onSelectNode(promptNodeId(selectedVideoTask.taskNo))}
                            className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-200 transition hover:border-amber-400/55 hover:bg-amber-500/20"
                          >
                            <span>提示词任务{selectedVideoTask.taskNo}</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        </div>

                        <div className="flex w-full gap-1.5 overflow-x-auto pb-0.5 scrollbar-thin">
                          {segs.map((seg, idx) => {
                            const isPicked = focusedSeg?.sn === seg.sn;
                            return (
                              <button
                                key={seg.sn}
                                type="button"
                                title={`点击跳播至 ${seg.sn}（${fmtSec(seg.startSec)}-${fmtSec(seg.endSec)}s，共 ${fmtSec(seg.dur)}s）`}
                                onClick={() => {
                                  setFocusedPickupShot(seg.sn);
                                  if (videoRef.current) {
                                    videoRef.current.currentTime = seg.startSec;
                                    void videoRef.current.play().catch(() => {});
                                  }
                                }}
                                className={cn(
                                  'flex min-w-[60px] flex-col items-center justify-center rounded-lg border px-1.5 py-1.5 leading-tight transition',
                                  barPalette[idx % barPalette.length],
                                  isPicked && 'ring-1 ring-white/60'
                                )}
                                style={{ flexGrow: seg.dur, flexBasis: 0 }}
                              >
                                <span className="text-xs font-semibold">{seg.sn}</span>
                                <span className="mt-0.5 font-mono text-xs tabular-nums opacity-80">
                                  {fmtSec(seg.startSec)}-{fmtSec(seg.endSec)}s
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        {!isVoiceSeed && (() => {
                          const focusedIdx = focusedSeg
                            ? segs.findIndex((s) => s.sn === focusedSeg.sn)
                            : -1;
                          const nextSeg =
                            focusedIdx >= 0 && focusedIdx + 1 < segs.length
                              ? segs[focusedIdx + 1]
                              : null;
                          return (
                            <div className="flex flex-col gap-1.5 sm:flex-row">
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenPickupModal({
                                    taskNo: selectedVideoTask.taskNo,
                                    parentVideoUrl: selectedVideoTask.videoUrl!,
                                    parentDurationSec: parentDur,
                                    shotRanges: shotRangeOptions,
                                    parentAssets: selectedVideoTask.assets.map((a) => ({
                                      slot: a.slot,
                                      fileName: a.fileName,
                                      kind: a.kind,
                                      url: a.url,
                                    })),
                                    initialShotNo: focusedSeg?.sn,
                                    initialShotNos: focusedSeg ? [focusedSeg.sn] : undefined,
                                    initialStartSec: focusedSeg?.startSec,
                                    initialEndSec: focusedSeg?.endSec,
                                    existingPickup: null,
                                  })
                                }
                                className="flex flex-1 items-center justify-between gap-2 rounded-lg border border-teal-400/40 bg-teal-500/15 px-3 py-2 text-xs font-medium text-teal-200 transition hover:border-teal-300/65 hover:bg-teal-500/25"
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <Scissors className="h-3.5 w-3.5 shrink-0 text-teal-300" />
                                  <span>
                                    补拍
                                    {focusedSeg
                                      ? ` ${focusedSeg.sn}（${fmtSec(focusedSeg.startSec)}-${fmtSec(focusedSeg.endSec)}s）`
                                      : '问题区间'}
                                  </span>
                                </span>
                                <span className="shrink-0 font-mono text-xs text-teal-300/90">
                                  单镜
                                </span>
                              </button>

                              {focusedSeg && nextSeg && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenPickupModal({
                                      taskNo: selectedVideoTask.taskNo,
                                      parentVideoUrl: selectedVideoTask.videoUrl!,
                                      parentDurationSec: parentDur,
                                      shotRanges: shotRangeOptions,
                                      parentAssets: selectedVideoTask.assets.map((a) => ({
                                        slot: a.slot,
                                        fileName: a.fileName,
                                        kind: a.kind,
                                        url: a.url,
                                      })),
                                      initialShotNos: [focusedSeg.sn, nextSeg.sn],
                                      initialStartSec: focusedSeg.startSec,
                                      initialEndSec: nextSeg.endSec,
                                      existingPickup: null,
                                    })
                                  }
                                  className="flex items-center justify-center gap-1 rounded-lg border border-[#e2b354]/45 bg-[#e2b354]/15 px-3 py-2 text-xs font-medium text-[#f6dfa2] transition hover:border-[#e2b354]/70 hover:bg-[#e2b354]/25"
                                  title={`连续补拍 ${focusedSeg.sn} + ${nextSeg.sn}（${fmtSec(focusedSeg.startSec)}-${fmtSec(nextSeg.endSec)}s），进入弹窗后还可继续连选更多镜`}
                                >
                                  <span>
                                    连拍 {focusedSeg.sn}+{nextSeg.sn}（{fmtSec(focusedSeg.startSec)}-{fmtSec(nextSeg.endSec)}s）
                                  </span>
                                </button>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    )}

                    {/* Pickup Shot Overlay Track List for this Task */}
                    {!isVoiceSeed && taskPickups.length > 0 && (
                      <div className="space-y-2 rounded-xl border border-teal-500/25 bg-[#0f1618] p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-200">
                            <Scissors className="h-3.5 w-3.5 text-teal-300" />
                            本任务补镜覆轨（{taskPickups.length}）
                          </span>
                          <span className="text-xs text-zinc-400">
                            已采纳 {taskPickups.filter((p) => p.adopted && p.status === 'ready').length} 条
                          </span>
                        </div>

                        <div className="space-y-2">
                          {taskPickups.map((pk) => {
                            const busy = pickupBusyId === pk.pickupId;
                            const isExpanded = expandedPickupId === pk.pickupId;
                            const pkImages = pk.assets.filter((a) => a.kind === 'image');
                            const pkAudios = pk.assets.filter((a) => a.kind === 'audio');
                            return (
                              <div
                                key={pk.pickupId}
                                className="space-y-2 rounded-lg border border-white/[0.08] bg-[#0b0d13] p-2.5 text-xs"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                    {pk.shotNo && (
                                      <span className="rounded border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 font-mono text-xs font-semibold text-sky-200">
                                        {pk.shotNo}
                                      </span>
                                    )}
                                    <span className="font-mono text-zinc-200">
                                      {pk.startSec.toFixed(1)}s–{pk.endSec.toFixed(1)}s
                                    </span>
                                    <span className="font-mono text-zinc-400">
                                      ({(pk.actualDurationSec ?? pk.durationSec).toFixed(1)}s · {pk.resolution.toUpperCase()})
                                    </span>
                                    {(() => {
                                      const pkSpent = getPickupVideoCredits(pk);
                                      if (pkSpent !== undefined) {
                                        return (
                                          <span
                                            title="本条补镜消耗的 HappyWan 积分"
                                            className="inline-flex items-center gap-0.5 rounded border border-[#e2b354]/40 bg-[#e2b354]/15 px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-[#f6dfa2]"
                                          >
                                            <Coins className="h-3 w-3 text-[#e2b354]" />
                                            {formatCredits(pkSpent)} 积分
                                          </span>
                                        );
                                      }
                                      const pkEst = getPickupVideoCredits(pk, { includeEstimate: true });
                                      if (pkEst !== undefined) {
                                        return (
                                          <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-xs tabular-nums text-zinc-400">
                                            预估 {formatCredits(pkEst)} 积分
                                          </span>
                                        );
                                      }
                                      return null;
                                    })()}
                                  </div>
                                  <span
                                    className={cn(
                                      'shrink-0 rounded px-1.5 py-0.5 text-xs font-medium',
                                      pk.status === 'ready'
                                        ? 'bg-emerald-500/15 text-[#6EE7B7]'
                                        : pk.status === 'running'
                                        ? 'bg-[#e2b354]/20 text-[#f6dfa2]'
                                        : pk.status === 'failed'
                                        ? 'bg-red-500/15 text-[#FCA5A5]'
                                        : 'bg-white/[0.08] text-zinc-300'
                                    )}
                                  >
                                    {pk.status === 'ready'
                                      ? '已出片'
                                      : pk.status === 'running'
                                      ? '生成中…'
                                      : pk.status === 'failed'
                                      ? '未成功'
                                      : '草案'}
                                  </span>
                                </div>

                                {/* Compact Reference Asset Summary */}
                                <div className="flex flex-wrap items-center gap-1 text-[11px] text-zinc-400">
                                  <span className="text-zinc-500">
                                    参考：{pkImages.length} 图 · {pkAudios.length} 音
                                  </span>
                                  {pk.usePrevFrame && (
                                    <span className="rounded border border-[#e2b354]/35 bg-[#e2b354]/10 px-1.5 py-0.5 text-[#f6dfa2]">
                                      含前接帧
                                    </span>
                                  )}
                                  {pkImages.slice(0, isExpanded ? pkImages.length : 3).map((a) => (
                                    <span
                                      key={`${a.slot}-${a.fileName}`}
                                      title={a.fileName}
                                      className="max-w-[140px] truncate rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-zinc-300"
                                    >
                                      {a.fileName.endsWith('_prev.png') ? '入点前接帧' : a.fileName.replace(/\.[^.]+$/, '')}
                                    </span>
                                  ))}
                                  {!isExpanded && pkImages.length > 3 && (
                                    <span className="text-zinc-500">+{pkImages.length - 3} 图</span>
                                  )}
                                  {pkAudios.map((a) => (
                                    <span
                                      key={`${a.slot}-${a.fileName}`}
                                      title={a.fileName}
                                      className="max-w-[140px] truncate rounded border border-purple-400/35 bg-purple-500/10 px-1.5 py-0.5 font-mono text-purple-200"
                                    >
                                      {a.fileName}
                                    </span>
                                  ))}
                                </div>

                                {pk.instruction && (
                                  <p
                                    className={cn(
                                      'whitespace-pre-wrap text-xs leading-relaxed text-zinc-300',
                                      !isExpanded && 'line-clamp-2'
                                    )}
                                  >
                                    {pk.instruction}
                                  </p>
                                )}

                                {pk.errorMessage && (
                                  <div className="rounded border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-red-200">
                                    {pk.errorMessage}
                                  </div>
                                )}

                                {isExpanded && (
                                  <div className="space-y-2 rounded-lg border border-white/[0.08] bg-[#07080d] p-2.5">
                                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] text-zinc-400">
                                      <span>补镜 ID：{pk.pickupId}</span>
                                      <span>挂载前接帧：{pk.usePrevFrame ? '是' : '否'}</span>
                                      {pk.remoteTaskId && (
                                        <span className="col-span-2 truncate" title={pk.remoteTaskId}>
                                          云端任务号：{pk.remoteTaskId}
                                        </span>
                                      )}
                                      {pk.videoRelPath && (
                                        <span className="col-span-2 truncate" title={pk.videoRelPath}>
                                          视频文件：{pk.videoRelPath}
                                        </span>
                                      )}
                                    </div>
                                    {pk.status === 'ready' && pk.videoUrl && (
                                      <video
                                        controls
                                        src={pk.videoUrl}
                                        poster={pk.videoPosterUrl}
                                        className="aspect-[16/9] w-full rounded border border-white/10 bg-black"
                                      />
                                    )}
                                    {pk.promptMarkdown && (
                                      <div className="space-y-1">
                                        <div className="flex items-center justify-between text-[11px] text-zinc-400">
                                          <span>完整补镜提示词</span>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              void navigator.clipboard
                                                ?.writeText(pk.promptMarkdown)
                                                .then(() => pushToast({ tone: 'success', title: '已复制完整补镜提示词' }))
                                                .catch(() => {});
                                            }}
                                            className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-zinc-300 hover:bg-white/[0.1] hover:text-white"
                                          >
                                            复制提示词
                                          </button>
                                        </div>
                                        <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded border border-white/[0.08] bg-[#05060a] p-2 font-mono text-[11px] leading-relaxed text-zinc-200 scrollbar-thin">
                                          {pk.promptMarkdown}
                                        </pre>
                                      </div>
                                    )}
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedPickupId((prev) => (prev === pk.pickupId ? null : pk.pickupId))
                                    }
                                    className="inline-flex items-center gap-1 rounded border border-sky-400/35 bg-sky-500/10 px-2 py-1 text-xs text-sky-200 hover:bg-sky-500/20"
                                  >
                                    {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                                    {isExpanded ? '收起详情' : '完整信息'}
                                  </button>
                                  {pk.status === 'ready' && pk.videoUrl && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenLightbox({
                                            kind: 'video',
                                            url: pk.videoUrl!,
                                            title: `局部补镜 · 任务${pk.taskNo} ${pk.shotNo ?? ''} (${pk.startSec.toFixed(1)}s–${pk.endSec.toFixed(1)}s)`,
                                            relPath: pk.videoRelPath,
                                          })
                                        }
                                        className="inline-flex items-center gap-1 rounded border border-white/[0.14] bg-white/[0.05] px-2 py-1 text-xs text-zinc-100 hover:bg-white/[0.1]"
                                      >
                                        <Play className="h-3 w-3" />
                                        预览
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleTogglePickupAdopt(pk)}
                                        className={cn(
                                          'inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium transition disabled:opacity-50',
                                          pk.adopted
                                            ? 'border-[#34D399]/50 bg-[#34D399]/15 text-[#6EE7B7]'
                                            : 'border-white/[0.14] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.1]'
                                        )}
                                      >
                                        <Check className="h-3 w-3" />
                                        {pk.adopted ? '已挂剪映 01B' : '采纳挂轨'}
                                      </button>
                                    </>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onOpenPickupModal({
                                        taskNo: selectedVideoTask.taskNo,
                                        parentVideoUrl: selectedVideoTask.videoUrl!,
                                        parentDurationSec: parentDur,
                                        shotRanges: shotRangeOptions,
                                        parentAssets: selectedVideoTask.assets.map((a) => ({
                                          slot: a.slot,
                                          fileName: a.fileName,
                                          kind: a.kind,
                                          url: a.url,
                                        })),
                                        existingPickup: pk,
                                      })
                                    }
                                    className="rounded border border-[#e2b354]/40 bg-[#e2b354]/10 px-2 py-1 text-xs text-[#f6dfa2] hover:bg-[#e2b354]/20"
                                  >
                                    {pk.status === 'ready' ? '微调/重拍' : '继续编辑'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleDeletePickup(pk)}
                                    className="ml-auto inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-xs text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                                    title="删除此补镜"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {/* Collapsible raw videoMeta */}
              {selectedVideoTask.videoMeta && Object.keys(selectedVideoTask.videoMeta).length > 0 && (
                <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-[#11131a]">
                  <button
                    type="button"
                    onClick={() => setVideoMetaOpen((v) => !v)}
                    className="flex w-full items-center justify-between px-3 py-2 text-xs text-zinc-300 hover:bg-white/[0.03]"
                  >
                    <span>原始视频元数据（videoMeta）</span>
                    {videoMetaOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                  {videoMetaOpen && (
                    <pre className="max-h-40 overflow-auto border-t border-white/[0.08] bg-[#07080b] p-2.5 font-mono text-xs text-zinc-300 scrollbar-thin">
                      {JSON.stringify(selectedVideoTask.videoMeta, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex aspect-[16/9] flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.15] bg-[#0a0b0f] text-center">
              <Film className="h-7 w-7 text-zinc-500" />
              <div className="mt-2 text-xs text-zinc-300">尚未生成视频成片</div>
            </div>
          )}

          {/* Video Multi-Version Manager */}
          <MediaVersionManager
            projectId={projectId}
            mediaKind="video"
            title={`任务${selectedVideoTask.taskNo} 视频版本`}
            seasonId={seasonId}
            episodeId={episode.episodeId}
            taskNo={selectedVideoTask.taskNo}
            refreshKey={mediaRefreshKey}
            isGenerating={isGeneratingThis}
            generationHeadline={thisVideoLive?.progress?.headline ?? aiProgress?.headline}
            generateDisabledReason={videoGenerateDisabledReason}
            onChanged={() => {
              onBumpMediaRefresh();
              void onRefreshEpisode();
              void onRefreshReports();
            }}
            onOpenLightbox={onOpenLightbox}
            onOpenHappyWanModal={() =>
              onOpenHappyWanModal(selectedVideoTask.taskNo, selectedVideoTask.resolution)
            }
          />

          {/* Parallel Video Generation Quick Helper */}
          {nextParallelTask && (
            <button
              type="button"
              onClick={() => onSelectNode(videoNodeId(nextParallelTask.taskNo))}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#e2b354]/30 bg-[#e2b354]/[0.07] px-3.5 py-2.5 text-left text-xs transition hover:border-[#e2b354]/55 hover:bg-[#e2b354]/15"
            >
              <div className="min-w-0">
                <div className="font-semibold text-[#f6dfa2]">
                  {runningVideos.length > 0
                    ? `正在并行生片（${runningVideos.length}/5 路）· 继续提交任务 ${nextParallelTask.taskNo}`
                    : `支持多任务并行生片 · 下一待生任务：任务 ${nextParallelTask.taskNo}`}
                </div>
                <div className="mt-0.5 text-xs text-zinc-400">
                  无需等待当前出片，点击即可切换并并行提交其他任务
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-[#e2b354]" />
            </button>
          )}

          {/* Loose unlinked video clips */}
          {looseVideoClips.length > 0 && (
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
              <div className="text-xs font-semibold text-zinc-200">
                本集未关联任务的散落底片（{looseVideoClips.length}）
              </div>
              <div className="space-y-1.5">
                {looseVideoClips.map((clip) => {
                  const clipCredits = getClipVideoCredits(clip);
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() =>
                        onOpenLightbox({
                          kind: 'video',
                          url: clip.url,
                          title: clip.name,
                          relPath: clip.relPath,
                        })
                      }
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2 text-left text-xs text-zinc-200 hover:border-[#e2b354]/45"
                    >
                      <span className="truncate">{clip.name}</span>
                      <span className="flex shrink-0 items-center gap-2 font-mono text-zinc-400">
                        {clipCredits !== undefined && (
                          <span className="inline-flex items-center gap-0.5 tabular-nums text-[#f6dfa2]">
                            <Coins className="h-3 w-3 text-[#e2b354]" />
                            {formatCredits(clipCredits)} 积分
                          </span>
                        )}
                        <span>{formatBytes(clip.size)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      );
    }

    // 8. Step 05: Post-Edit, JianyingPro Multi-Track Draft & Wrap-Up Node
    if (selectedNodeId === ARCHIVE_NODE_ID) {
      const step6Done = step6?.status === 'completed';
      const step6Locked = step6?.status === 'locked';
      const step7Done = episode.episodeArchiveDone;
      const step7Locked = step7?.status === 'locked' || !step6Done;
      const pe = episode.postEdit;
      const cue = pe?.cueSheet ?? null;
      const film = pe?.finalFilm ?? null;
      const finalFilmRelPath =
        pe?.finalFilmRelPath ??
        `分季生产/${seasonId}/分集产出/${episode.episodeId}/剪映成片/${episode.episodeId}_成片_1080p.mp4`;
      const isPostEditRunning = Boolean(
        activeLiveRuns.some((x) => x.run.taskKind === 'post_edit')
      );
      const hasAnyVideoClips = episode.videoClips.length > 0;

      const formatSec = (sec: number) => {
        const s = Math.max(0, Math.round(sec));
        const mm = String(Math.floor(s / 60)).padStart(2, '0');
        const ss = String(s % 60).padStart(2, '0');
        return `${mm}:${ss}`;
      };

      const bgmArcs = cue?.bgmArcs ?? [];
      const nativeAudioAudit = cue?.nativeAudioAudit ?? [];
      const soundCues = (cue?.cueMarkers ?? []).filter(
        (m) => m.category === 'sfx' || m.category === 'ui' || (bgmArcs.length === 0 && m.category === 'bgm')
      );
      const rhythmCues = (cue?.cueMarkers ?? []).filter(
        (m) => m.category === 'reverb' || m.category === 'rough_cut'
      );
      const totalCheckItems =
        bgmArcs.length + (cue?.roughCutTips.length ?? 0) + soundCues.length + rhythmCues.length;
      const checkedCount = cue
        ? [
            ...bgmArcs.map((a, i) => `bgm:${i}:${a.startSec}`),
            ...cue.roughCutTips.map((_, i) => `tip:${i}`),
            ...soundCues.map((m) => `cue:${cue.cueMarkers.indexOf(m)}:${m.startSec}`),
            ...rhythmCues.map((m) => `cue:${cue.cueMarkers.indexOf(m)}:${m.startSec}`),
          ].filter((k) => checkedCues[k]).length
        : 0;

      const nextUpstreamNode =
        step1?.status !== 'completed'
          ? { id: BEAT_NODE_ID, label: '前往 01 · 节拍策划' }
          : step2?.status !== 'completed' || step3?.status !== 'completed'
          ? { id: SCRIPT_QA_NODE_ID, label: '前往 02 · 剧本 × 独立质检' }
          : step4?.status !== 'completed'
          ? {
              id: shots.length > 0 ? shotNodeId(shots[0].shotNo) : EMPTY_SHOT_NODE_ID,
              label: '前往 03 · 分镜拆解',
            }
          : {
              id: tasks.length > 0 ? promptNodeId(tasks[0].taskNo) : EMPTY_PROMPT_NODE_ID,
              label: '前往 04A · 视频提示词',
            };

      const ledgerRunningTop =
        liveRuns.some((r) => r.run.step === 6 && r.run.taskKind === 'general') ||
        (aiStreaming && aiActiveRun?.step === 6 && aiActiveRun?.taskKind !== 'post_edit');
      const ledgerBlockedByBusy = liveRuns.some(
        (r) =>
          r.run.taskKind === 'post_edit' ||
          (r.run.taskKind === 'general' && (r.run.step <= 3 || r.run.step === 6))
      );

      return (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="w-fit rounded border border-teal-500/35 bg-teal-500/15 px-2.5 py-1 text-xs font-semibold text-teal-200">
              05 · 后期剪辑与成片
            </div>
            <div className="flex items-center gap-2">
              {step6Done && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#34D399]/40 bg-[#34D399]/15 px-2 py-0.5 text-xs font-medium text-[#6EE7B7]">
                  <CheckCircle2 className="h-3 w-3" />
                  账本已完结
                </span>
              )}
              <span className="font-mono text-xs text-zinc-400">
                底片 {pe?.mainVideoReadyCount ?? 0}/{pe?.mainVideoTotalCount ?? 0}
              </span>
            </div>
          </div>

          {/* Direct top-level CTA for pending ledger write-back (zero scrolling/expanding) */}
          {!step6Locked && !step6Done && (
            <div className="space-y-2.5 rounded-xl border border-[#e2b354]/40 bg-[#e2b354]/[0.08] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#f6dfa2]">
                  <Archive className="h-4 w-4 shrink-0 text-[#e2b354]" />
                  <span>本集定稿账本待回写</span>
                </div>
                <span className="font-mono text-xs text-[#e2b354]/90">解锁下一集</span>
              </div>
              <p className="text-xs leading-relaxed text-zinc-300">
                剧本过检即可提前回写三文件账本并解锁下一集，不阻塞分镜、提示词与 04B 视频生成。
              </p>
              <button
                type="button"
                disabled={ledgerRunningTop || ledgerBlockedByBusy}
                onClick={() => onStartAiRun({ step: 6, dryRun: dryRunPreview })}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] shadow-[0_8px_22px_-8px_rgba(226,179,84,0.75)] transition hover:brightness-110 disabled:opacity-50"
              >
                {ledgerRunningTop ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {ledgerRunningTop ? 'AI 正在自动回写定稿账本…' : 'AI 一键自动回写并完成定稿账本'}
              </button>
            </div>
          )}

          {/* Stage ①: AI Pre-Assembly JianyingPro Multi-Track Draft */}
          <div className="space-y-3 rounded-xl border border-teal-500/25 bg-gradient-to-b from-[#101c1c] to-[#11131a] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-200">
                <Scissors className="h-3.5 w-3.5 text-teal-300" />
                ① AI 一键预装剪映多轨草稿
              </div>
              {pe?.draftReady ? (
                <span className="rounded border border-[#34D399]/35 bg-[#34D399]/15 px-1.5 py-0.5 text-xs font-medium text-[#6EE7B7]">
                  草稿已入箱
                </span>
              ) : (
                <span className="text-xs text-zinc-400">80% 机械铺轨自动完成</span>
              )}
            </div>

            <p className="text-xs leading-relaxed text-zinc-300">
              AI 亲眼看画面、亲耳听原片音轨：主视频轨保持完整不切并保留原片自带声效；自动合成精修透明全息 UI 弹窗，并拆出全时长「BGM 配乐规划轨」与精简「必补音效规划轨」（均默认隐藏 0 遮挡）。字幕交由剪映自带「识别字幕」一键完成。
            </p>

            {(() => {
              const adoptedPickups = (episode.pickups ?? []).filter(
                (p) => p.adopted && p.status === 'ready'
              );
              if (adoptedPickups.length === 0) return null;
              return (
                <div className="rounded-lg border border-teal-400/35 bg-teal-500/10 px-3 py-2 text-xs leading-relaxed text-teal-100">
                  <span className="font-semibold text-teal-200">
                    ✂ 已采纳 {adoptedPickups.length} 条局部补镜：
                  </span>
                  预装草稿时将自动新建「01B_补镜覆轨」并精准对位（
                  {adoptedPickups
                    .map((p) => `任务${p.taskNo}${p.shotNo ? `·${p.shotNo}` : ''} ${p.startSec.toFixed(1)}s`)
                    .join('、')}
                  ），同时在主轨对应区间自动静音，主视频一刀不切。
                </div>
              );
            })()}

            {/* Mode Switch */}
            <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-white/[0.08] bg-[#0b0c10] p-1">
              <button
                type="button"
                onClick={() => setPostEditMode('full')}
                className={cn(
                  'rounded-md px-2.5 py-1.5 text-xs font-medium transition',
                  postEditMode === 'full'
                    ? 'bg-teal-500/20 text-teal-200 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                )}
              >
                主轨 + 精修 UI + 隐藏路标
              </button>
              <button
                type="button"
                onClick={() => setPostEditMode('rough_only')}
                className={cn(
                  'rounded-md px-2.5 py-1.5 text-xs font-medium transition',
                  postEditMode === 'rough_only'
                    ? 'bg-teal-500/20 text-teal-200 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                )}
              >
                仅纯净主轨 + 隐藏路标
              </button>
            </div>

            <input
              type="text"
              value={postEditInstruction}
              onChange={(e) => setPostEditInstruction(e.target.value)}
              placeholder="可选导剪偏好（如：镜05停顿多留0.5s、字幕略偏上）"
              className="w-full rounded-lg border border-white/[0.1] bg-[#0b0c10] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-teal-400/60 focus:outline-none"
            />

            <button
              type="button"
              disabled={aiStreaming || !hasAnyVideoClips}
              onClick={() =>
                onStartAiRun({
                  step: 6,
                  taskKind: 'post_edit',
                  postEditMode,
                  dryRun: dryRunPreview,
                  userInstruction: postEditInstruction.trim() || undefined,
                })
              }
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-45"
            >
              {isPostEditRunning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {isPostEditRunning
                ? 'AI 正在体检底片并预装剪映草稿…'
                : !hasAnyVideoClips
                ? '请先在 04B 生成视频底片'
                : pe?.draftReady
                ? '重新预装剪映草稿（直接覆盖最新版）'
                : 'AI 生成剪映专业版多轨草稿'}
            </button>

            {/* Quick Open Folder Actions + Draft Summary */}
            {cue && (
              <div className="space-y-2.5 border-t border-white/[0.08] pt-3">
                <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono font-semibold text-teal-200" title={cue.draftName}>
                      {cue.draftName}
                    </span>
                    <span className="shrink-0 font-mono text-zinc-400">
                      {cue.totalDurationSec.toFixed(1)}s
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs text-zinc-300">
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5">
                      主视频 {cue.stats.videoSubclips} 段（未切）
                    </span>
                    {(cue.stats.pickupClips ?? 0) > 0 && (
                      <span className="rounded bg-teal-500/20 px-1.5 py-0.5 text-teal-200">
                        补镜覆轨 {cue.stats.pickupClips} 条
                      </span>
                    )}
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5">
                      精修 UI {cue.stats.uiOverlays} 帧
                    </span>
                    {(cue.stats.bgmArcs ?? bgmArcs.length) > 0 && (
                      <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-200">
                        BGM 长条 {cue.stats.bgmArcs ?? bgmArcs.length} 段
                      </span>
                    )}
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-200">
                      必补音效 {cue.stats.cueMarkers} 处
                    </span>
                    {nativeAudioAudit.length > 0 && (
                      <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-zinc-300">
                        原声核验 {nativeAudioAudit.length} 段
                      </span>
                    )}
                    {cue.stats.autoSfxFromLibrary > 0 && (
                      <span className="rounded bg-[#34D399]/15 px-1.5 py-0.5 text-[#6EE7B7]">
                        已铺库音 {cue.stats.autoSfxFromLibrary}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={openingFolder === 'draft'}
                    onClick={() => void handleOpenPostEditFolder('draft')}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-teal-500/35 bg-teal-500/15 py-2 text-xs font-medium text-teal-200 transition hover:bg-teal-500/25 disabled:opacity-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    打开剪映草稿目录
                  </button>
                  <button
                    type="button"
                    disabled={openingFolder === 'output'}
                    onClick={() => void handleOpenPostEditFolder('output')}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.05] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.1] disabled:opacity-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    打开成片输出目录
                  </button>
                </div>

                <div className="rounded-lg border border-teal-500/25 bg-teal-500/[0.08] px-2.5 py-2 text-xs leading-relaxed text-teal-200">
                  「03_BGM配乐规划轨」按完整起止拉满蓝色长条（灰条为留白），拖歌到「05_BGM音频轨」吸附对齐即可；「04_必补音效规划轨」仅留原片缺失点，双轨均默认隐藏不遮画面。字幕请在剪映「识别字幕」一键生成。
                </div>
              </div>
            )}
          </div>

          {/* Interactive Cue Sheet for the Human Editor in JianyingPro */}
          {cue && totalCheckItems > 0 && (
            <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#11131a] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-100">
                  《剪辑师极速操作单》
                </span>
                <span className="rounded-full border border-teal-500/30 bg-teal-500/15 px-2 py-0.5 font-mono text-xs text-teal-200">
                  已勾 {checkedCount} / {totalCheckItems}
                </span>
              </div>

              {/* 0. Full-Span BGM Emotion Arcs (aligned to 03_BGM配乐规划轨) */}
              {bgmArcs.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-sky-300">
                    <Music className="h-3.5 w-3.5" />
                    🎵 BGM 情绪段落（对照轨 03 整段长条对齐）
                  </div>
                  {bgmArcs.map((arc, idx) => {
                    const key = `bgm:${idx}:${arc.startSec}`;
                    const done = Boolean(checkedCues[key]);
                    const isSilence = arc.mode === 'silence';
                    return (
                      <div
                        key={key}
                        className={cn(
                          'rounded-lg border px-2.5 py-2 text-xs transition',
                          done
                            ? 'border-[#34D399]/30 bg-[#34D399]/[0.06] text-zinc-400'
                            : isSilence
                            ? 'border-white/[0.08] bg-white/[0.02] text-zinc-300'
                            : 'border-sky-500/25 bg-[#0b0f18] text-zinc-200'
                        )}
                      >
                        <div className="flex items-start gap-2">
                          <button
                            type="button"
                            onClick={() => toggleCueCheck(key)}
                            className={cn(
                              'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                              done
                                ? 'border-[#34D399] bg-[#34D399]/25 text-[#6EE7B7]'
                                : 'border-white/25 hover:border-white/50'
                            )}
                            aria-label="标记已完成"
                          >
                            {done && <Check className="h-3 w-3" />}
                          </button>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-xs tabular-nums text-zinc-200">
                                {formatSec(arc.startSec)}—{formatSec(arc.endSec)}
                              </span>
                              <span
                                className={cn(
                                  'rounded px-1.5 py-0.5 text-xs font-medium',
                                  isSilence
                                    ? 'bg-zinc-600/30 text-zinc-300'
                                    : 'bg-sky-500/20 text-sky-200'
                                )}
                              >
                                {isSilence ? `🔇 ${arc.mood}` : `🎵 ${arc.mood}`}
                              </span>
                              {arc.autoFilledFromLibrary && (
                                <span className="rounded border border-[#34D399]/35 bg-[#34D399]/15 px-1.5 py-0.5 text-xs text-[#6EE7B7]">
                                  已铺库乐
                                </span>
                              )}
                            </div>
                            <div
                              className={cn(
                                'mt-1 leading-relaxed',
                                done && 'line-through opacity-75'
                              )}
                            >
                              {arc.title}
                            </div>
                            {(arc.entryExit || arc.volumeHint) && (
                              <div className="mt-1 flex flex-wrap gap-1.5 text-xs text-zinc-400">
                                {arc.entryExit && <span>切法：{arc.entryExit}</span>}
                                {arc.volumeHint && <span>音量：{arc.volumeHint}</span>}
                              </div>
                            )}
                            {!isSilence && arc.jianyingKeyword && (
                              <button
                                type="button"
                                onClick={() => void handleCopyKeyword(key, arc.jianyingKeyword!)}
                                className="mt-1.5 inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-xs font-medium text-sky-200 transition hover:bg-sky-500/20"
                              >
                                {copiedCueKey === key ? (
                                  <Check className="h-3 w-3 text-[#6EE7B7]" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                                <span>
                                  {copiedCueKey === key
                                    ? '已复制搜索词'
                                    : `剪映音乐搜：${arc.jianyingKeyword}`}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* B. Gap-Fill SFX & UI Sound Cues (native AI SFX already filtered out!) */}
              {soundCues.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-amber-300">
                    <Music className="h-3.5 w-3.5" />
                    🔊 必补音效清单（已过滤原片自带声，点击复制搜词）
                  </div>
                  {soundCues.map((m) => {
                    const globalIdx = cue.cueMarkers.indexOf(m);
                    const key = `cue:${globalIdx}:${m.startSec}`;
                    const done = Boolean(checkedCues[key]);
                    const isOptional = m.priority === 'optional';
                    return (
                      <div
                        key={key}
                        className={cn(
                          'rounded-lg border px-2.5 py-2 text-xs transition',
                          done
                            ? 'border-[#34D399]/30 bg-[#34D399]/[0.06] text-zinc-400'
                            : 'border-white/[0.08] bg-[#0b0c10] text-zinc-200'
                        )}
                      >
                        <div className="flex items-start gap-2">
                          <button
                            type="button"
                            onClick={() => toggleCueCheck(key)}
                            className={cn(
                              'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                              done
                                ? 'border-[#34D399] bg-[#34D399]/25 text-[#6EE7B7]'
                                : 'border-white/25 hover:border-white/50'
                            )}
                            aria-label="标记已完成"
                          >
                            {done && <Check className="h-3 w-3" />}
                          </button>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-xs text-zinc-200">
                                {formatSec(m.startSec)}
                              </span>
                              <span
                                className={cn(
                                  'rounded px-1.5 py-0.5 text-xs font-medium',
                                  m.category === 'bgm'
                                    ? 'bg-sky-500/20 text-sky-200'
                                    : m.category === 'ui'
                                    ? 'bg-teal-500/20 text-teal-200'
                                    : isOptional
                                    ? 'bg-zinc-600/30 text-zinc-200'
                                    : 'bg-amber-500/20 text-amber-200'
                                )}
                              >
                                {m.category === 'bgm'
                                  ? 'BGM'
                                  : m.category === 'ui'
                                  ? 'UI 音'
                                  : isOptional
                                  ? '可选补强'
                                  : '必补音效'}
                              </span>
                              {m.volumeHint && (
                                <span className="font-mono text-xs text-zinc-400">
                                  {m.volumeHint}
                                </span>
                              )}
                              {m.autoFilledFromLibrary && (
                                <span className="rounded border border-[#34D399]/35 bg-[#34D399]/15 px-1.5 py-0.5 text-xs text-[#6EE7B7]">
                                  已铺库音
                                </span>
                              )}
                            </div>
                            <div
                              className={cn(
                                'mt-1 leading-relaxed',
                                done && 'line-through opacity-75'
                              )}
                            >
                              {m.title}
                            </div>
                            {m.jianyingKeyword && (
                              <button
                                type="button"
                                onClick={() => void handleCopyKeyword(key, m.jianyingKeyword!)}
                                className="mt-1.5 inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
                              >
                                {copiedCueKey === key ? (
                                  <Check className="h-3 w-3 text-[#6EE7B7]" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                                <span>
                                  {copiedCueKey === key
                                    ? '已复制搜索词'
                                    : `剪映音效搜：${m.jianyingKeyword}`}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* A. Rough-cut tips */}
              {cue.roughCutTips.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-[#edd08a]">
                    ✂ 粗剪气口微调建议（{cue.roughCutTips.length}）
                  </div>
                  {cue.roughCutTips.map((tip, idx) => {
                    const key = `tip:${idx}`;
                    const done = Boolean(checkedCues[key]);
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => toggleCueCheck(key)}
                        className={cn(
                          'flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition',
                          done
                            ? 'border-[#34D399]/30 bg-[#34D399]/[0.06] text-zinc-400'
                            : 'border-white/[0.08] bg-[#0b0c10] text-zinc-200 hover:border-white/[0.2]'
                        )}
                      >
                        <span
                          className={cn(
                            'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                            done
                              ? 'border-[#34D399] bg-[#34D399]/25 text-[#6EE7B7]'
                              : 'border-white/25'
                          )}
                        >
                          {done && <Check className="h-3 w-3" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="font-mono text-xs font-semibold text-[#edd08a]">
                            任务{tip.taskNo} · {tip.timeRange}
                          </div>
                          <div className={cn('mt-0.5 leading-relaxed', done && 'line-through')}>
                            {tip.tip}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* C. Reverb & Vacuum Silence Cut Points */}
              {rhythmCues.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-purple-300">
                    🎛 混响切换与死寂切点（{rhythmCues.length}）
                  </div>
                  {rhythmCues.map((m) => {
                    const globalIdx = cue.cueMarkers.indexOf(m);
                    const key = `cue:${globalIdx}:${m.startSec}`;
                    const done = Boolean(checkedCues[key]);
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => toggleCueCheck(key)}
                        className={cn(
                          'flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition',
                          done
                            ? 'border-[#34D399]/30 bg-[#34D399]/[0.06] text-zinc-400'
                            : 'border-white/[0.08] bg-[#0b0c10] text-zinc-200 hover:border-white/[0.2]'
                        )}
                      >
                        <span
                          className={cn(
                            'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                            done
                              ? 'border-[#34D399] bg-[#34D399]/25 text-[#6EE7B7]'
                              : 'border-white/25'
                          )}
                        >
                          {done && <Check className="h-3 w-3" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <span className="mr-1.5 rounded bg-purple-500/20 px-1.5 py-0.5 font-mono text-xs text-purple-200">
                            {formatSec(m.startSec)}
                          </span>
                          <span className={cn('leading-relaxed', done && 'line-through')}>
                            {m.title}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* D. Collapsible Native Audio Audit Proof (heard directly by AI) */}
              {nativeAudioAudit.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-[#0b0c10]">
                  <button
                    type="button"
                    onClick={() => setNativeAuditOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-xs text-zinc-300 transition hover:bg-white/[0.04]"
                  >
                    <span className="font-medium text-[#6EE7B7]">
                      ✓ 原片自带音效核验（AI 亲耳听出 {nativeAudioAudit.length} 段 · 勿重复叠音）
                    </span>
                    {nativeAuditOpen ? (
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    )}
                  </button>
                  {nativeAuditOpen && (
                    <div className="space-y-2 border-t border-white/[0.08] p-2.5 text-xs">
                      {nativeAudioAudit.map((row, idx) => (
                        <div
                          key={`${row.taskNo}-${idx}`}
                          className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2"
                        >
                          <div className="font-mono font-semibold text-zinc-200">
                            任务{row.taskNo} · {row.timeRange}
                          </div>
                          {row.heardNativeSfx.length > 0 && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {row.heardNativeSfx.map((sfx, sIdx) => (
                                <span
                                  key={sIdx}
                                  className="rounded bg-[#34D399]/10 px-1.5 py-0.5 text-xs text-[#6EE7B7]"
                                >
                                  已自带：{sfx}
                                </span>
                              ))}
                            </div>
                          )}
                          {row.heardDialogueSummary && (
                            <div className="mt-1 text-zinc-400">
                              台词：{row.heardDialogueSummary}
                            </div>
                          )}
                          <div className="mt-1 text-zinc-300">{row.actionNote}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Stage ②: 1080P Final Export Film Preview & Versioning */}
          <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#11131a] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-100">
                ② 剪映 1080P 成片回流验收
              </span>
              {film ? (
                <span className="rounded border border-[#34D399]/35 bg-[#34D399]/15 px-1.5 py-0.5 text-xs font-medium text-[#6EE7B7]">
                  已回流 · {formatBytes(film.size)}
                </span>
              ) : (
                <span className="text-xs text-zinc-400">剪映导出后上传</span>
              )}
            </div>

            {film && (
              <video
                key={film.url}
                controls
                poster={film.posterUrl}
                src={film.url}
                className="aspect-[16/9] w-full rounded-xl border border-white/[0.12] bg-black"
              />
            )}

            <MediaVersionManager
              projectId={projectId}
              mediaKind="video"
              title={`${episode.episodeId} 1080P 成片版本`}
              relPath={finalFilmRelPath}
              defaultResolution="1080p"
              refreshKey={mediaRefreshKey}
              onChanged={() => {
                onBumpMediaRefresh();
                void onRefreshEpisode();
              }}
              onOpenLightbox={onOpenLightbox}
            />
          </div>

          {/* Stage ③: Collapsible Final Wrap-Up (Tri-File Ledger & Rights Archive) */}
          <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#11131a]">
            <button
              type="button"
              onClick={() => setWrapUpOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left transition hover:bg-white/[0.03]"
            >
              <div className="flex items-center gap-2">
                <Archive className="h-4 w-4 text-teal-300" />
                <span className="text-xs font-semibold text-zinc-100">
                  ③ 定稿账本自动回写与归档
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'text-xs font-medium',
                    liveRuns.some((r) => r.run.step === 6 && r.run.taskKind === 'general')
                      ? 'text-sky-300'
                      : step6Done
                      ? 'text-[#6EE7B7]'
                      : 'text-zinc-400'
                  )}
                >
                  {liveRuns.some((r) => r.run.step === 6 && r.run.taskKind === 'general')
                    ? 'AI 回写中…'
                    : step6Done
                    ? '已完结'
                    : '待回写'}
                </span>
                {wrapUpOpen ? (
                  <ChevronUp className="h-4 w-4 text-zinc-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-zinc-400" />
                )}
              </div>
            </button>

            {wrapUpOpen && (
              <div className="space-y-3 border-t border-white/[0.08] p-3.5">
                {step6Locked ? (
                  <div className="space-y-2.5">
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-200">
                      请先完成「02 · 剧本 × 独立质检（PASS）」，即可提前解锁定稿账本回写与下一集创建（无需等待生视频）。
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectNode(nextUpstreamNode.id)}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2.5 text-xs font-semibold text-[#090a0d] transition hover:brightness-110"
                    >
                      <span>{nextUpstreamNode.label}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <>
                    {/* Tri-file ledger sync */}
                    <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0b0c10] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-zinc-100">三文件定稿账本</span>
                        {step6Done ? (
                          <button
                            type="button"
                            disabled={markingStep === 6}
                            onClick={() => void handleMarkStep(6, false)}
                            className="text-xs text-zinc-400 hover:text-zinc-200"
                          >
                            撤销完成
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={markingStep === 6 || anyTriDirty}
                            onClick={() => void handleMarkStep(6, true)}
                            className="text-xs text-zinc-400 hover:text-zinc-200 disabled:opacity-45"
                          >
                            手动标记完成
                          </button>
                        )}
                      </div>

                      <p className="text-xs leading-relaxed text-zinc-400">
                        AI 将自动更新实时账本、单元排期表与进度日志，并在校验 JSON 合法后自动标记本集完结（5/5），无需再次手工确认。
                      </p>

                      {(() => {
                        const ledgerRunning =
                          liveRuns.some((r) => r.run.step === 6 && r.run.taskKind === 'general') ||
                          (aiStreaming && aiActiveRun?.step === 6 && aiActiveRun?.taskKind !== 'post_edit');
                        const ledgerBlocked = liveRuns.some(
                          (r) =>
                            r.run.taskKind === 'post_edit' ||
                            (r.run.taskKind === 'general' && (r.run.step <= 3 || r.run.step === 6))
                        );
                        return (
                          <button
                            type="button"
                            disabled={ledgerRunning || ledgerBlocked}
                            onClick={() => onStartAiRun({ step: 6, dryRun: dryRunPreview })}
                            className={cn(
                              'flex w-full items-center justify-center gap-1.5 rounded-lg py-2.5 text-xs font-semibold transition disabled:opacity-50',
                              step6Done
                                ? 'border border-white/[0.12] bg-white/[0.04] text-zinc-200 hover:border-sky-500/40 hover:bg-sky-500/10 hover:text-sky-200'
                                : 'bg-[#e2b354] text-[#090a0d] hover:brightness-110'
                            )}
                          >
                            {ledgerRunning ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="h-3.5 w-3.5" />
                            )}
                            {ledgerRunning
                              ? 'AI 正在自动回写定稿账本…'
                              : step6Done
                              ? 'AI 重新自动回写三文件账本'
                              : 'AI 一键自动回写并完成定稿账本'}
                          </button>
                        );
                      })()}

                      {triFiles.map((tf) => {
                        const buf = filesMap[tf.relPath];
                        const isDirty = Boolean(buf && buf.content !== buf.savedContent);
                        return (
                          <button
                            key={tf.id}
                            type="button"
                            onClick={() => onOpenFileModal(tf.label, tf.relPath, 'source')}
                            className="flex w-full items-center justify-between rounded-lg border border-white/[0.1] bg-[#11131a] px-3 py-2 text-left text-xs text-zinc-200 transition hover:border-[#e2b354]/50"
                          >
                            <span className="flex items-center gap-2 truncate font-mono">
                              {tf.label}
                              {isDirty && <span className="h-2 w-2 rounded-full bg-[#e2b354]" />}
                            </span>
                            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          </button>
                        );
                      })}

                      {anyTriDirty && (
                        <div className="text-xs text-[#edd08a]">有未保存修改，请先保存后再标记完成。</div>
                      )}
                    </div>

                    {/* Optional Rights Archive & Evidences */}
                    <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0b0c10] p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-zinc-100">
                          红果预检与确权证物（可选 · {episode.projectSharedEvidences.length}）
                        </span>
                        {archiveRelPath && (
                          <button
                            type="button"
                            onClick={() => onOpenFileModal('归档指南编辑', archiveRelPath, 'visual')}
                            className="text-xs text-[#7DD3FC] hover:underline"
                          >
                            编辑归档指南
                          </button>
                        )}
                      </div>

                      {episode.projectSharedEvidences.length > 0 && (
                        <div className="grid grid-cols-2 gap-2">
                          {episode.projectSharedEvidences.map((ev) => (
                            <button
                              key={ev.id}
                              type="button"
                              onClick={() =>
                                onOpenLightbox({
                                  kind: ev.ext.toLowerCase() === '.pdf' ? 'pdf' : 'image',
                                  url: ev.url,
                                  title: ev.name,
                                  relPath: ev.relPath,
                                })
                              }
                              className="overflow-hidden rounded-lg border border-white/[0.1] bg-[#11131a] text-left transition hover:border-[#e2b354]/50"
                            >
                              <div className="aspect-video bg-black/40">
                                {ev.ext.toLowerCase() === '.pdf' ? (
                                  <div className="flex h-full items-center justify-center text-xs text-zinc-300">
                                    PDF 证物
                                  </div>
                                ) : (
                                  <img src={ev.url} alt={ev.name} className="h-full w-full object-cover" />
                                )}
                              </div>
                              <div className="truncate px-2 py-1 text-xs text-zinc-200">{ev.name}</div>
                            </button>
                          ))}
                        </div>
                      )}

                      {step7Locked ? (
                        <button
                          type="button"
                          disabled
                          className="flex w-full cursor-not-allowed items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.02] py-2 text-xs text-zinc-500"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          确认归档确权（账本回写后解锁）
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={markingStep === 7}
                          onClick={() => void handleMarkStep(7, !step7Done)}
                          className={cn(
                            'flex w-full items-center justify-center gap-1.5 rounded-lg py-2.5 text-xs font-semibold transition disabled:opacity-45',
                            step7Done
                              ? 'border border-[#34D399]/35 bg-[#34D399]/15 text-[#6EE7B7]'
                              : 'bg-[#e2b354] text-[#090a0d] hover:brightness-110'
                          )}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          {step7Done ? '已归档完成（点击撤销）' : '确认本集归档确权完成'}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onCreateOrEnterNextEpisode}
            className={cn(
              'flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold transition',
              step6Done
                ? 'bg-[#34D399] text-[#060608] hover:brightness-110'
                : 'border border-white/[0.1] bg-white/[0.03] text-zinc-300 hover:border-white/[0.2] hover:text-white'
            )}
          >
            <span>{episode.nextEpisodeId ? '进入下一集' : '开启下一集生产'}</span>
            <ArrowRight className="h-4 w-4" />
          </button>

          {looseVideoClips.length > 0 && (
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3">
              <div className="text-xs font-semibold text-zinc-200">
                本集未关联任务的散落底片（{looseVideoClips.length}）
              </div>
              <div className="space-y-1.5">
                {looseVideoClips.map((clip) => {
                  const clipCredits = getClipVideoCredits(clip);
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() =>
                        onOpenLightbox({
                          kind: 'video',
                          url: clip.url,
                          title: clip.name,
                          relPath: clip.relPath,
                        })
                      }
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2 text-left text-xs text-zinc-200 hover:border-[#e2b354]/45"
                    >
                      <span className="truncate">{clip.name}</span>
                      <span className="flex shrink-0 items-center gap-2 font-mono text-zinc-400">
                        {clipCredits !== undefined && (
                          <span className="inline-flex items-center gap-0.5 tabular-nums text-[#f6dfa2]">
                            <Coins className="h-3 w-3 text-[#e2b354]" />
                            {formatCredits(clipCredits)} 积分
                          </span>
                        )}
                        <span>{formatBytes(clip.size)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      );
    }

    return null;
  };

  const drawerAccentHex =
    selectedNodeId === BEAT_NODE_ID
      ? '#E2B354'
      : selectedNodeId === SCRIPT_QA_NODE_ID
      ? '#A855F7'
      : selectedNodeId?.startsWith('shot:')
      ? '#38BDF8'
      : selectedNodeId?.startsWith('prompt:')
      ? '#F59E0B'
      : selectedNodeId?.startsWith('video:')
      ? '#34D399'
      : selectedNodeId === ARCHIVE_NODE_ID
      ? '#2DD4BF'
      : '#E2B354';

  return (
    <aside className="studio-drawer-shell absolute bottom-0 right-0 top-0 z-30 flex w-full shrink-0 flex-col border-l border-white/[0.09] sm:relative sm:w-[410px] xl:w-[432px]">
      {/* Subtle stage-colored ambient top accent glow */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] opacity-85 transition-all duration-300"
        style={{
          background: `linear-gradient(90deg, transparent 0%, ${drawerAccentHex} 50%, transparent 100%)`,
        }}
      />

      {/* Drawer Header Tabs */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0a0b10]/70 px-3 backdrop-blur-xl">
        <div className="flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#07080c]/85 p-0.5">
          {(
            [
              { id: 'node', label: '当前节点', Icon: Layers },
              { id: 'assets', label: '资产库', Icon: Database },
              { id: 'ai', label: 'AI 进度与挂载', Icon: Sparkles },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onTabChange(id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition active:scale-[0.97]',
                tab === id
                  ? 'bg-gradient-to-r from-[#e2b354]/25 to-[#e2b354]/15 text-[#fff0c2] ring-1 ring-[#e2b354]/45'
                  : 'text-zinc-300 hover:bg-white/[0.05] hover:text-white'
              )}
            >
              <Icon className={cn('h-3.5 w-3.5', tab === id ? 'text-[#e2b354]' : 'text-zinc-400')} />
              <span>{label}</span>
              {id === 'ai' && effectiveStreaming && (
                <span className="h-2 w-2 animate-pulse rounded-full bg-[#e2b354]" />
              )}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded-full border border-white/[0.1] bg-white/[0.04] p-1.5 text-zinc-400 transition hover:border-white/[0.22] hover:bg-white/[0.1] hover:text-white active:scale-95"
          title="收起检视面板"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Pinned Compact Live Progress Card (supports single run OR multi-video parallel queue) */}
      {activeLiveRuns.length > 1 ? (
        <div className="shrink-0 space-y-2 border-b border-[#e2b354]/30 bg-[#e2b354]/[0.07] px-4 py-3">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#f6dfa2]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e2b354]" />
              并行生成中（{activeLiveRuns.length}/5 路）
            </span>
            <span className="text-xs text-zinc-400">点击跳转对应画布</span>
          </div>
          <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5 scrollbar-thin">
            {activeLiveRuns.map((entry) => {
              const r = entry.run;
              const pct = Math.max(4, Math.min(99, Math.round(entry.progress?.percent ?? 8)));
              const started = Date.parse(r.startedAt);
              const clock = Number.isNaN(started)
                ? ''
                : formatElapsedClock(Math.max(0, (clockTick || nowTs) - started));
              const title = formatRunDisplayLabel(r);
              const targetNodeId =
                r.taskKind === 'video_gen' && r.happywanTaskNo
                  ? videoNodeId(r.happywanTaskNo)
                  : r.step === 5 && r.happywanTaskNo
                  ? promptNodeId(r.happywanTaskNo)
                  : resolveExecutingCanvasTarget(r, shots, tasks)?.primaryScrollNodeId ?? null;
              const isCurrent = Boolean(targetNodeId && selectedNodeId === targetNodeId);
              return (
                <div
                  key={r.runId}
                  className={cn(
                    'overflow-hidden rounded-lg border transition',
                    isCurrent
                      ? 'border-[#e2b354]/60 bg-[#e2b354]/10'
                      : 'border-white/[0.1] bg-[#0b0c10] hover:border-[#e2b354]/35'
                  )}
                >
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        if (targetNodeId) {
                          onSelectNode(targetNodeId);
                        }
                      }}
                      title="点击跳转并居中定位到左侧画布对应卡片"
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left hover:text-white"
                    >
                      <span className="truncate font-medium text-zinc-100">{title}</span>
                      <span className="shrink-0 font-mono tabular-nums text-[#edd08a]">
                        {pct}%{clock ? ` · ${clock}` : ''}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onCancelAiRun(r.runId)}
                      className="shrink-0 rounded border border-[#EF4444]/40 bg-[#EF4444]/15 px-1.5 py-0.5 text-xs text-[#FCA5A5] hover:bg-[#EF4444]/25"
                      title="仅停止该任务"
                    >
                      停止
                    </button>
                  </div>
                  <div className="h-[2px] w-full bg-white/[0.08]">
                    <div
                      className="executing-bar-shimmer h-full transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : activeLiveRuns.length === 1 ? (
        (() => {
          const single = activeLiveRuns[0];
          const singleRun = single.run;
          const singlePct = Math.max(4, Math.min(99, Math.round(single.progress?.percent ?? 8)));
          const singleStarted = Date.parse(singleRun.startedAt);
          const singleClock = Number.isNaN(singleStarted)
            ? ''
            : formatElapsedClock(Math.max(0, (clockTick || nowTs) - singleStarted));
          return (
            <div className="shrink-0 space-y-2 border-b border-[#e2b354]/30 bg-[#e2b354]/[0.08] px-4 py-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    const targetId =
                      singleRun.taskKind === 'video_gen' && singleRun.happywanTaskNo
                        ? videoNodeId(singleRun.happywanTaskNo)
                        : resolveExecutingCanvasTarget(singleRun, shots, tasks)?.primaryScrollNodeId ??
                          null;
                    if (targetId) onSelectNode(targetId);
                  }}
                  title="点击跳转并居中定位到左侧画布对应卡片"
                  className="flex min-w-0 items-center gap-1.5 text-left font-semibold text-[#edd08a] hover:text-[#f6dfa2]"
                >
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  <span className="truncate">
                    {single.progress?.headline ||
                      (singleRun.taskKind === 'video_gen' && singleRun.happywanTaskNo
                        ? `视频 · 任务 ${singleRun.happywanTaskNo} 生成中…`
                        : 'AI 正在生成中…')}
                  </span>
                </button>
                <span className="shrink-0 font-mono tabular-nums text-zinc-200">
                  {singlePct}%{singleClock ? ` · ${singleClock}` : ''}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.1]">
                <div
                  className="executing-bar-shimmer h-full rounded-full transition-all duration-300"
                  style={{ width: `${singlePct}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs text-zinc-300">
                  {singleRun.taskKind === 'image_gen'
                    ? 'AI 视觉生图'
                    : singleRun.taskKind === 'video_gen'
                    ? singleRun.happywanTaskNo
                      ? `AI 视频生成 · 任务 ${singleRun.happywanTaskNo}`
                      : 'AI 视频生成'
                    : 'AI 创作引擎'}
                </span>
                <button
                  type="button"
                  onClick={() => onCancelAiRun(singleRun.runId)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[#EF4444]/40 bg-[#EF4444]/15 px-2 py-0.5 text-xs font-medium text-[#FCA5A5] hover:bg-[#EF4444]/25"
                >
                  <Square className="h-3 w-3" />
                  停止
                </button>
              </div>
            </div>
          );
        })()
      ) : null}

      {/* Pinned Result / Error Banner when latest AI run finished while viewing Node/Assets tab */}
      {!effectiveStreaming &&
        aiActiveRun &&
        tab !== 'ai' &&
        dismissedRunId !== aiActiveRun.runId &&
        (aiActiveRun.status === 'failed' ||
          aiActiveRun.status === 'completed' ||
          aiActiveRun.status === 'cancelled') && (
          <div
            className={cn(
              'shrink-0 space-y-1.5 border-b px-4 py-2.5 text-xs',
              aiActiveRun.status === 'failed'
                ? 'border-[#EF4444]/35 bg-[#EF4444]/15 text-[#FCA5A5]'
                : aiActiveRun.status === 'completed'
                ? 'border-[#34D399]/30 bg-[#34D399]/10 text-[#6EE7B7]'
                : 'border-white/15 bg-white/[0.04] text-zinc-300'
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 font-semibold">
                {aiActiveRun.status === 'failed' ? (
                  <XCircle className="h-3.5 w-3.5 shrink-0" />
                ) : aiActiveRun.status === 'completed' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="truncate">
                  Step {aiActiveRun.step} ·{' '}
                  {aiActiveRun.status === 'failed'
                    ? 'AI 执行失败'
                    : aiActiveRun.status === 'completed'
                    ? 'AI 生成已完成'
                    : 'AI 已手动停止'}
                </span>
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setRawLogsOpen(aiActiveRun.status === 'failed');
                    onTabChange('ai');
                  }}
                  className="rounded border border-current/30 px-2 py-0.5 text-xs hover:bg-white/10"
                >
                  查看详情
                </button>
                <button
                  type="button"
                  onClick={() => setDismissedRunId(aiActiveRun.runId)}
                  className="rounded p-0.5 opacity-80 hover:bg-white/10 hover:opacity-100"
                  title="关闭提示"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            {(aiActiveRun.errorMessage || aiProgress?.detail) && (
              <p className="line-clamp-3 break-words text-xs leading-relaxed opacity-90">
                {aiActiveRun.errorMessage || aiProgress?.detail}
              </p>
            )}
          </div>
        )}

      {/* Drawer Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-thin">
        {/* TAB 1: Current Node */}
        {tab === 'node' && renderNodeInspector()}

        {/* TAB 2: Asset Library */}
        {tab === 'assets' && (
          <div className="space-y-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-400" />
              <input
                type="text"
                value={assetQuery}
                onChange={(e) => setAssetQuery(e.target.value)}
                placeholder="搜索角色 / 道具 / UI / 场景母图…"
                className="w-full rounded-lg border border-white/[0.12] bg-[#0b0c10] py-2 pl-9 pr-3 text-xs text-zinc-100 outline-none focus:border-[#e2b354]/60"
              />
            </div>

            {selectedGalleryAsset && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#edd08a]">当前检视资产</span>
                  <button
                    type="button"
                    onClick={() => setSelectedAssetRel(null)}
                    className="text-xs text-zinc-400 hover:text-white"
                  >
                    收起
                  </button>
                </div>
                <MediaVersionManager
                  projectId={projectId}
                  mediaKind="image"
                  title={selectedGalleryAsset.name}
                  relPath={selectedGalleryAsset.relPath}
                  refreshKey={mediaRefreshKey}
                  isGenerating={
                    aiStreaming &&
                    aiActiveRun?.taskKind === 'image_gen' &&
                    aiActiveRun?.targetAssetRelPath === selectedGalleryAsset.relPath
                  }
                  generationHeadline={aiProgress?.headline}
                  onChanged={() => {
                    onBumpMediaRefresh();
                    void onRefreshAssets();
                    void onRefreshReports();
                  }}
                  onOpenLightbox={onOpenLightbox}
                  onStartCodexRegen={(promptNote) =>
                    onStartAiRun({
                      step: 4,
                      taskKind: 'image_gen',
                      dryRun: dryRunPreview,
                      targetAssetRelPath: selectedGalleryAsset.relPath,
                      userInstruction: promptNote || undefined,
                    })
                  }
                />
              </div>
            )}

            <div className="grid grid-cols-3 gap-2">
              {filteredAssets.map((item) => {
                const active = selectedAssetRel === item.relPath;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedAssetRel(active ? null : item.relPath)}
                    className={cn(
                      'overflow-hidden rounded-lg border text-left transition',
                      active
                        ? 'border-[#e2b354] bg-[#e2b354]/10'
                        : 'border-white/[0.1] bg-[#11131a] hover:border-[#e2b354]/50'
                    )}
                  >
                    <div className="relative aspect-square bg-black/40">
                      <img
                        src={item.url}
                        alt={item.name}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                      {item.versionCount && item.versionCount > 1 && (
                        <span className="absolute right-1 top-1 rounded bg-black/75 px-1 py-0.5 font-mono text-xs text-[#edd08a]">
                          {item.versionCount}版
                        </span>
                      )}
                    </div>
                    <div className="truncate px-1.5 py-1 text-xs text-zinc-200">{item.name}</div>
                  </button>
                );
              })}
            </div>
            {filteredAssets.length === 0 && (
              <div className="py-8 text-center text-xs text-zinc-400">未找到匹配的资产母图。</div>
            )}
          </div>
        )}

        {/* TAB 3: AI Progress & Minimal Mount */}
        {tab === 'ai' && (
          <div className="space-y-4">
            <div className="space-y-2.5 rounded-xl border border-white/[0.1] bg-[#11131a] p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-100">目标步骤</span>
                <select
                  value={aiStep}
                  onChange={(e) => setAiStep(Number(e.target.value) as StepNumber)}
                  className="rounded border border-white/[0.15] bg-[#0b0c10] px-2 py-1 text-xs text-zinc-100 outline-none"
                >
                  <option value={1}>01 节拍策划</option>
                  <option value={2}>02 卡秒剧本</option>
                  <option value={3}>02 独立质检</option>
                  <option value={4}>03 分镜拆解</option>
                  <option value={5}>04A 视频提示词</option>
                  <option value={6}>05 定稿账本回写</option>
                </select>
              </div>

              <textarea
                value={aiInstruction}
                onChange={(e) => setAiInstruction(e.target.value)}
                rows={2}
                placeholder="补充指令（可选）…"
                className="w-full resize-none rounded-lg border border-white/[0.12] bg-[#0b0c10] px-2.5 py-2 text-xs text-zinc-100 outline-none focus:border-[#e2b354]/60"
              />

              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={dryRunPreview}
                  onChange={(e) => onDryRunPreviewChange(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#e2b354]"
                />
                演练预览（不实际改动文件）
              </label>

              <button
                type="button"
                disabled={aiStreaming}
                onClick={() => {
                  onStartAiRun({
                    step: aiStep,
                    dryRun: dryRunPreview,
                    userInstruction: aiInstruction.trim() || undefined,
                  });
                  setAiInstruction('');
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2b354] py-2 text-xs font-semibold text-[#090a0d] transition hover:brightness-110 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {aiStreaming ? 'AI 执行中…' : dryRunPreview ? '开始演练预览' : '启动 AI 生成'}
              </button>
            </div>

            {/* Phase Timeline */}
            {aiActiveRun && (
              <div className="space-y-2.5 rounded-xl border border-white/[0.1] bg-[#11131a] p-3.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-100">本次执行阶段</span>
                  <span
                    className={cn(
                      'rounded border px-1.5 py-0.5 text-xs',
                      statusDisplay(aiActiveRun.status).className
                    )}
                  >
                    {statusDisplay(aiActiveRun.status).label}
                  </span>
                </div>
                {(() => {
                  const activeDurMs =
                    aiActiveRun.durationMs !== undefined
                      ? aiActiveRun.durationMs
                      : aiActiveRun.startedAt && aiActiveRun.endedAt
                      ? Math.max(0, Date.parse(aiActiveRun.endedAt) - Date.parse(aiActiveRun.startedAt))
                      : undefined;
                  return (
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-zinc-400">
                      <span>
                        开始 {formatClockTime(aiActiveRun.startedAt)}
                        {aiActiveRun.endedAt
                          ? ` · ${aiActiveRun.status === 'completed' ? '完成' : '结束'} ${formatClockTime(aiActiveRun.endedAt)}`
                          : aiStreaming
                          ? ' · 运行中…'
                          : ''}
                      </span>
                      {activeDurMs !== undefined && (
                        <span className="text-[#edd08a]">用时 {formatDurationMs(activeDurMs)}</span>
                      )}
                    </div>
                  );
                })()}
                <div className="grid grid-cols-4 gap-1.5">
                  {TIMELINE_STEPS.map((st, idx) => {
                    const done = idx < timelineIdx || isCompleted;
                    const active = idx === timelineIdx && aiStreaming;
                    return (
                      <div key={st.key} className="space-y-1 text-center">
                        <div
                          className={cn(
                            'h-1.5 rounded-full',
                            done ? 'bg-[#34D399]' : active ? 'bg-[#e2b354]' : 'bg-white/[0.08]'
                          )}
                        />
                        <div className={cn('text-xs', done ? 'text-[#6EE7B7]' : active ? 'text-[#edd08a]' : 'text-zinc-500')}>
                          {st.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {aiProgress?.detail && (
                  <div className="text-xs leading-relaxed text-zinc-300">{aiProgress.detail}</div>
                )}

                {/* Collapsible raw logs */}
                <button
                  type="button"
                  onClick={() => setRawLogsOpen((v) => !v)}
                  className="flex w-full items-center justify-between rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-1.5 text-xs text-zinc-300"
                >
                  <span>详细日志（{aiEvents.length} 条）</span>
                  {rawLogsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                {rawLogsOpen && (
                  <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-white/[0.08] bg-[#07080b] p-2.5 font-mono text-xs text-zinc-300 scrollbar-thin">
                    {aiEvents.map((ev, idx) => {
                      if (ev.type === 'stdout') return <div key={idx} className="whitespace-pre-wrap">{ev.data.chunk}</div>;
                      if (ev.type === 'stderr') return <div key={idx} className="whitespace-pre-wrap text-[#f2d898]">{ev.data.chunk}</div>;
                      if (ev.type === 'error') return <div key={idx} className="text-[#FCA5A5]">{ev.data.message}</div>;
                      if (ev.type === 'progress') return <div key={idx} className="text-[#edd08a]">[{Math.round(ev.data.percent)}%] {ev.data.headline}</div>;
                      return null;
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Minimal Context Mount */}
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-100">
                  最小上下文挂载（{stepLabelZh(aiStep)}）
                </span>
                <button
                  type="button"
                  onClick={() => void loadMount()}
                  className="text-zinc-400 hover:text-white"
                  title="刷新挂载"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', mountLoading && 'animate-spin')} />
                </button>
              </div>
              {mountPlan && (
                <>
                  <div className="flex items-center justify-between font-mono text-xs text-zinc-300">
                    <span>{formatBytes(mountPlan.totalBytes)}</span>
                    <span className="text-[#edd08a]">~{mountPlan.totalEstimatedTokens.toLocaleString()} tok</span>
                  </div>
                  <div className="max-h-40 space-y-1.5 overflow-y-auto scrollbar-thin">
                    {mountPlan.files.map((f) => (
                      <div
                        key={f.relPath}
                        className="flex items-center justify-between gap-2 rounded bg-[#0b0c10] px-2.5 py-1.5 text-xs"
                      >
                        <span className="flex min-w-0 items-center gap-1.5 text-zinc-200">
                          {f.readOnly && <Lock className="h-3 w-3 shrink-0 text-[#EF4444]/80" />}
                          <span className="truncate">{f.label}</span>
                        </span>
                        {f.exists ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#34D399]" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 shrink-0 text-[#EF4444]" />
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* History Runs */}
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#11131a] p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                <History className="h-3.5 w-3.5 text-zinc-400" />
                <span>历史运行记录（{aiRuns.length}）</span>
              </div>
              {aiRuns.length === 0 ? (
                <div className="text-xs text-zinc-400">暂无运行记录。</div>
              ) : (
                <div className="max-h-56 space-y-1.5 overflow-y-auto scrollbar-thin">
                  {aiRuns.slice(0, 12).map((r) => {
                    const durMs =
                      r.durationMs !== undefined
                        ? r.durationMs
                        : r.startedAt && r.endedAt
                        ? Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt))
                        : undefined;
                    return (
                      <div
                        key={r.runId}
                        className={cn(
                          'rounded border px-2.5 py-2 text-xs transition',
                          aiActiveRun?.runId === r.runId
                            ? 'border-[#e2b354]/55 bg-[#e2b354]/10'
                            : 'border-transparent bg-[#0b0c10] hover:border-white/[0.14]'
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setRawLogsOpen(true);
                            onSelectHistoryRun(r);
                          }}
                          className="flex w-full flex-col gap-1 text-left"
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <div className="min-w-0 truncate font-medium text-zinc-200">
                              {formatRunDisplayLabel(r)}
                            </div>
                            <span
                              className={cn(
                                'shrink-0 rounded border px-1.5 py-0.5 text-xs',
                                statusDisplay(r.status).className
                              )}
                            >
                              {statusDisplay(r.status).label}
                            </span>
                          </div>
                          <div className="flex w-full items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-zinc-400">
                            <span className="truncate">
                              开始 {formatClockTime(r.startedAt)}
                              {r.endedAt
                                ? ` · ${r.status === 'completed' ? '完成' : '结束'} ${formatClockTime(r.endedAt)}`
                                : r.status === 'running'
                                ? ' · 运行中…'
                                : ` · ${formatTimeAgo(r.startedAt)}`}
                            </span>
                            <span className="shrink-0 text-[#edd08a]">
                              用时 {durMs !== undefined ? formatDurationMs(durMs) : '—'}
                            </span>
                          </div>
                          {r.remoteTaskId && (
                            <div className="truncate font-mono text-[11px] text-zinc-500">
                              云端任务:{r.remoteTaskId}
                            </div>
                          )}
                        </button>
                        {r.remoteTaskId && r.status !== 'completed' && (
                          <div className="mt-1.5 flex justify-end border-t border-white/[0.06] pt-1.5">
                            <button
                              type="button"
                              disabled={recoveringRunId === r.runId}
                              onClick={() => void handleRecoverRemote(r)}
                              className="inline-flex items-center gap-1 rounded border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-2 py-0.5 text-xs font-medium text-[#7DD3FC] transition hover:bg-[#38BDF8]/22 disabled:opacity-50"
                            >
                              <RefreshCw className={cn('h-3 w-3', recoveringRunId === r.runId && 'animate-spin')} />
                              {recoveringRunId === r.runId ? '查询云端中…' : '查云端进度 / 拉取成片'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Warning banner if any conflict exists globally */}
      {Object.values(filesMap).some((f) => f.conflictMessage) && (
        <div className="flex items-center gap-2 border-t border-[#EF4444]/35 bg-[#EF4444]/12 px-4 py-2 text-xs text-[#FCA5A5]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>检测到文件版本冲突，请在对应编辑器中刷新最新内容。</span>
        </div>
      )}

      {/* Full Prompt Viewer Modal */}
      {fullPromptOpen && selectedPromptTask && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setFullPromptOpen(false)}
        >
          <div
            className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#101219] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0b0d13] px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-white">
                  任务 {selectedPromptTask.taskNo} · 完整视频提示词
                </span>
                <span className="rounded border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-mono text-xs text-amber-200">
                  {selectedPromptTask.resolution || '720P'} · {selectedPromptTask.durationSec}s
                </span>
                {selectedPromptTask.shots && (
                  <span className="max-w-[260px] truncate rounded border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 font-mono text-xs text-zinc-300">
                    {selectedPromptTask.shots}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(selectedPromptTask.promptText || '')
                      .then(() => {
                        setFullPromptCopied(true);
                        pushToast({ tone: 'success', title: `已复制任务 ${selectedPromptTask.taskNo} 完整提示词` });
                      });
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e2b354]/45 bg-[#e2b354]/15 px-2.5 py-1 text-xs font-medium text-[#f6dfa2] transition hover:bg-[#e2b354]/25"
                >
                  {fullPromptCopied ? <Check className="h-3.5 w-3.5 text-[#6EE7B7]" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{fullPromptCopied ? '已复制' : '复制全文'}</span>
                </button>
                {hwRelPath && (
                  <button
                    type="button"
                    onClick={() => {
                      setFullPromptOpen(false);
                      onOpenFileModal('HappyWan 提示词完整编辑', hwRelPath, 'source');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.14] bg-white/[0.05] px-2.5 py-1 text-xs text-zinc-200 transition hover:bg-white/[0.1]"
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                    <span>去编辑</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFullPromptOpen(false)}
                  className="rounded-lg border border-white/[0.1] bg-white/[0.04] p-1.5 text-zinc-300 hover:bg-white/[0.1] hover:text-white"
                  aria-label="关闭弹窗"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {selectedPromptTask.assets.length > 0 && (
              <div className="flex flex-wrap gap-1.5 border-b border-white/[0.06] bg-[#0c0e14] px-5 py-2.5">
                {selectedPromptTask.assets.map((a) => (
                  <span
                    key={`${a.slot}-${a.fileName}`}
                    className={cn(
                      'inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-xs',
                      a.kind === 'audio'
                        ? 'border-purple-500/35 bg-purple-500/15 text-purple-200'
                        : 'border-white/[0.1] bg-white/[0.04] text-zinc-300'
                    )}
                    title={a.fileName}
                  >
                    <span className="font-semibold">{a.slot}</span>
                    <span className="max-w-[200px] truncate opacity-85">{a.fileName}</span>
                  </span>
                ))}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 scrollbar-thin">
              <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-7 text-zinc-100 select-text">
                {selectedPromptTask.promptText || '暂无提示词内容'}
              </pre>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
