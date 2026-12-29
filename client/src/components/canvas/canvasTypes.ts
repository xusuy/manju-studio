import type {
  AgentProgressPayload,
  AgentRunRecord,
  EpisodeDetail,
  HappyWanTaskItem,
  MediaAssetItem,
  ProjectAssetsPayload,
  StoryboardShotItem,
} from '@manju/shared';

export interface LiveRunEntry {
  run: AgentRunRecord;
  progress: AgentProgressPayload | null;
}

export type MainViewMode = 'canvas' | 'script-qa';

export type InspectorTab = 'node' | 'assets' | 'ai';

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  color: string;
  kind: 'beat' | 'script' | 'shot' | 'prompt' | 'video';
}

export const BEAT_NODE_ID = 'beat';
export const SCRIPT_QA_NODE_ID = 'script-qa';
export const ARCHIVE_NODE_ID = 'archive';
export const EMPTY_SHOT_NODE_ID = 'shot:__empty__';
export const EMPTY_PROMPT_NODE_ID = 'prompt:__empty__';

export function shotNodeId(shotNo: string): string {
  return `shot:${normalizeShotNo(shotNo)}`;
}

export function promptNodeId(taskNo: string): string {
  return `prompt:${taskNo}`;
}

export function videoNodeId(taskNo: string): string {
  return `video:${taskNo}`;
}

export function normalizeShotNo(raw: string): string {
  const s = raw.trim().replace(/\s+/g, '');
  const m = s.match(/^(?:镜)?(\d+)$/);
  if (m) return `镜${m[1].padStart(2, '0')}`;
  return s.startsWith('镜') ? s : `镜${s}`;
}

export function getNodeDisplayLabel(nodeId: string): string {
  if (nodeId === BEAT_NODE_ID) return '01 节拍策划';
  if (nodeId === SCRIPT_QA_NODE_ID) return '02 剧本×质检';
  if (nodeId === ARCHIVE_NODE_ID) return '05 后期剪辑与成片';
  if (nodeId === EMPTY_SHOT_NODE_ID) return '03 待拆镜';
  if (nodeId === EMPTY_PROMPT_NODE_ID) return '04A 待编译';
  if (nodeId.startsWith('shot:')) return nodeId.slice(5);
  if (nodeId.startsWith('prompt:')) return `提示词·任务${nodeId.slice(7)}`;
  if (nodeId.startsWith('video:')) return `视频·任务${nodeId.slice(6)}`;
  return nodeId;
}

export function getNodeColIndex(nodeId: string): number {
  if (nodeId === BEAT_NODE_ID) return 0;
  if (nodeId === SCRIPT_QA_NODE_ID) return 1;
  if (nodeId.startsWith('shot:')) return 2;
  if (nodeId.startsWith('prompt:')) return 3;
  if (nodeId.startsWith('video:')) return 4;
  return 5;
}

/**
 * Given a taskNo and optional live preview override map, return the effective shotNos for each task.
 */
export function resolveTaskShots(
  tasks: HappyWanTaskItem[],
  previewTaskNo?: string | null,
  previewShotNos?: string[] | null
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const previewSet =
    previewTaskNo && previewShotNos ? new Set(previewShotNos.map(normalizeShotNo)) : null;

  for (const task of tasks) {
    const base = task.shotNos.map(normalizeShotNo);
    if (previewTaskNo && previewSet && !task.isSkip) {
      if (task.taskNo === previewTaskNo) {
        map.set(task.taskNo, [...previewSet]);
      } else {
        map.set(
          task.taskNo,
          base.filter((n) => !previewSet.has(n))
        );
      }
    } else {
      map.set(task.taskNo, base);
    }
  }
  return map;
}

export function buildGraphEdges(
  shots: StoryboardShotItem[],
  tasks: HappyWanTaskItem[],
  previewTaskNo?: string | null,
  previewShotNos?: string[] | null
): GraphEdge[] {
  const edges: GraphEdge[] = [];
  const push = (from: string, to: string, color: string, kind: GraphEdge['kind']) => {
    edges.push({ id: `${from}=>${to}`, from, to, color, kind });
  };

  push(BEAT_NODE_ID, SCRIPT_QA_NODE_ID, '#e2b354', 'beat');

  if (shots.length === 0) {
    push(SCRIPT_QA_NODE_ID, EMPTY_SHOT_NODE_ID, '#a855f7', 'script');
    if (tasks.length === 0) {
      push(EMPTY_SHOT_NODE_ID, EMPTY_PROMPT_NODE_ID, '#38bdf8', 'shot');
      push(EMPTY_PROMPT_NODE_ID, ARCHIVE_NODE_ID, '#f59e0b', 'prompt');
      return edges;
    }
  } else {
    for (const s of shots) {
      push(SCRIPT_QA_NODE_ID, shotNodeId(s.shotNo), '#a855f7', 'script');
    }
  }

  if (tasks.length === 0) {
    for (const s of shots) {
      push(shotNodeId(s.shotNo), EMPTY_PROMPT_NODE_ID, '#38bdf8', 'shot');
    }
    push(EMPTY_PROMPT_NODE_ID, ARCHIVE_NODE_ID, '#f59e0b', 'prompt');
    return edges;
  }

  const shotSet = new Set(shots.map((s) => normalizeShotNo(s.shotNo)));
  const effectiveMap = resolveTaskShots(tasks, previewTaskNo, previewShotNos);

  for (const task of tasks) {
    const pId = promptNodeId(task.taskNo);
    const isVoiceSeed = !task.isSkip && /音色定音|首次开声定音/.test(task.shots);
    const assigned = effectiveMap.get(task.taskNo) ?? [];
    if (!isVoiceSeed) {
      if (shots.length === 0) {
        push(EMPTY_SHOT_NODE_ID, pId, '#38bdf8', 'shot');
      } else {
        for (const norm of assigned) {
          if (shotSet.has(norm)) {
            push(shotNodeId(norm), pId, '#38bdf8', 'shot');
          }
        }
      }
    }

    if (task.isSkip) {
      push(pId, ARCHIVE_NODE_ID, '#71717a', 'prompt');
    } else if (isVoiceSeed) {
      const vId = videoNodeId(task.taskNo);
      push(pId, vId, '#d946ef', 'prompt');
    } else {
      const vId = videoNodeId(task.taskNo);
      push(pId, vId, '#f59e0b', 'prompt');
      push(vId, ARCHIVE_NODE_ID, '#34d399', 'video');
    }
  }

  return edges;
}

export interface LineageResult {
  relatedNodes: Set<string>;
  relatedEdges: Set<string>;
  orderedPath: string[];
}

export function computeLineage(selectedId: string | null, edges: GraphEdge[]): LineageResult {
  if (!selectedId) {
    return { relatedNodes: new Set(), relatedEdges: new Set(), orderedPath: [] };
  }

  const relatedNodes = new Set<string>([selectedId]);
  const relatedEdges = new Set<string>();

  // BFS upstream
  const upQueue = [selectedId];
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    for (const e of edges) {
      if (e.to === cur) {
        relatedEdges.add(e.id);
        if (!relatedNodes.has(e.from)) {
          relatedNodes.add(e.from);
          upQueue.push(e.from);
        }
      }
    }
  }

  // BFS downstream
  const downQueue = [selectedId];
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!;
    for (const e of edges) {
      if (e.from === cur) {
        relatedEdges.add(e.id);
        if (!relatedNodes.has(e.to)) {
          relatedNodes.add(e.to);
          downQueue.push(e.to);
        }
      }
    }
  }

  const orderedPath = [...relatedNodes].sort((a, b) => {
    const ca = getNodeColIndex(a);
    const cb = getNodeColIndex(b);
    if (ca !== cb) return ca - cb;
    return a.localeCompare(b);
  });

  return { relatedNodes, relatedEdges, orderedPath };
}

/**
 * Find the video poster URL for a specific storyboard shot according to spec:
 * - Lookup task in happywanReport.tasks containing normalized shotNo.
 * - If task has videoPosterUrl:
 *   - If task.videoDurationSec is within 1.5s of task.durationSec, append &offset=<sec>
 *     based on cumulative duration of preceding shots inside that task.
 *   - Otherwise use task.videoPosterUrl directly.
 * - If no video exists yet, return null so the UI renders the dark-gold film placeholder.
 */
export function getShotPosterInfo(
  shotNo: string,
  shots: StoryboardShotItem[],
  tasks: HappyWanTaskItem[]
): { posterUrl: string | null; taskNo: string | null; offsetSec: number } {
  const norm = normalizeShotNo(shotNo);
  const task = tasks.find((t) => t.shotNos.map(normalizeShotNo).includes(norm));
  if (!task) return { posterUrl: null, taskNo: null, offsetSec: 0 };
  if (!task.videoPosterUrl) return { posterUrl: null, taskNo: task.taskNo, offsetSec: 0 };

  let offsetSec = 0;
  const canSlice =
    typeof task.videoDurationSec === 'number' &&
    Number.isFinite(task.videoDurationSec) &&
    Math.abs(task.videoDurationSec - task.durationSec) <= 1.5;

  if (canSlice) {
    const shotDurMap = new Map<string, number>();
    for (const s of shots) {
      shotDurMap.set(normalizeShotNo(s.shotNo), s.durationSec || 0);
    }
    let acc = 0;
    for (const tShot of task.shotNos.map(normalizeShotNo)) {
      if (tShot === norm) break;
      acc += shotDurMap.get(tShot) ?? 0;
    }
    offsetSec = Math.max(0, Math.round(acc * 10) / 10);
  }

  const sep = task.videoPosterUrl.includes('?') ? '&' : '?';
  const posterUrl =
    canSlice && offsetSec > 0 ? `${task.videoPosterUrl}${sep}offset=${offsetSec}` : task.videoPosterUrl;
  return { posterUrl, taskNo: task.taskNo, offsetSec };
}

export function extractAllImageAssets(assets: ProjectAssetsPayload | null): MediaAssetItem[] {
  if (!assets) return [];
  const all = [
    ...assets.characters,
    ...assets.propsAndUi,
    ...assets.scenes,
    ...assets.seasonAssets,
  ];
  return all.filter((a) => ['.png', '.jpg', '.jpeg', '.webp'].includes(a.ext.toLowerCase()));
}

export function findAssetByNameOrUrl(
  assets: ProjectAssetsPayload | null,
  name?: string,
  url?: string
): MediaAssetItem | undefined {
  const images = extractAllImageAssets(assets);
  if (name) {
    const exact = images.find((a) => a.name === name);
    if (exact) return exact;
    const base = name.replace(/\.[^.]+$/, '');
    const fuzzy = images.find((a) => a.name.replace(/\.[^.]+$/, '') === base || a.name.includes(base));
    if (fuzzy) return fuzzy;
  }
  if (url) {
    const clean = url.split('?')[0];
    const match = images.find((a) => a.url.split('?')[0] === clean);
    if (match) return match;
  }
  return undefined;
}

export interface ExecutingCanvasTarget {
  nodeIds: Set<string>;
  columnIndex: number;
  columnBannerOnly: boolean;
  primaryScrollNodeId: string | null;
  actionLabel: string;
  columnBadgeText: string;
}

export type ScriptQaChainStage = 'writing' | 'repairing' | 'qa';
export type StoryboardChainStage = 'splitting' | 'generating_images';

export function resolveExecutingCanvasTarget(
  run: AgentRunRecord | null,
  shots: StoryboardShotItem[],
  tasks: HappyWanTaskItem[],
  executingPromptTaskNo?: string | null,
  scriptQaChainStage?: ScriptQaChainStage | null,
  storyboardChainStage?: StoryboardChainStage | null
): ExecutingCanvasTarget | null {
  if (!run) return null;

  if (run.taskKind === 'post_edit') {
    return {
      nodeIds: new Set([ARCHIVE_NODE_ID]),
      columnIndex: 5,
      columnBannerOnly: false,
      primaryScrollNodeId: ARCHIVE_NODE_ID,
      actionLabel: 'AI 预装剪映多轨草稿中',
      columnBadgeText: '剪映预装',
    };
  }

  if (run.step === 1) {
    return {
      nodeIds: new Set([BEAT_NODE_ID]),
      columnIndex: 0,
      columnBannerOnly: false,
      primaryScrollNodeId: BEAT_NODE_ID,
      actionLabel: 'AI 策划节拍中',
      columnBadgeText: '策划中',
    };
  }

  if (run.step === 2) {
    const isRepair = scriptQaChainStage === 'repairing';
    const isChained = scriptQaChainStage === 'writing' || isRepair;
    return {
      nodeIds: new Set([SCRIPT_QA_NODE_ID]),
      columnIndex: 1,
      columnBannerOnly: false,
      primaryScrollNodeId: SCRIPT_QA_NODE_ID,
      actionLabel: isRepair
        ? '①/2 AI 自动修正规则中'
        : isChained
        ? '①/2 AI 撰写剧本中'
        : 'AI 撰写剧本中',
      columnBadgeText: isRepair ? '1/2 修正' : isChained ? '1/2 撰稿' : '撰稿中',
    };
  }

  if (run.step === 3) {
    const isChained = scriptQaChainStage === 'qa';
    return {
      nodeIds: new Set([SCRIPT_QA_NODE_ID]),
      columnIndex: 1,
      columnBannerOnly: false,
      primaryScrollNodeId: SCRIPT_QA_NODE_ID,
      actionLabel: isChained ? '②/2 AI 独立质检中' : 'AI 独立质检中',
      columnBadgeText: isChained ? '2/2 质检' : '质检中',
    };
  }

  if (run.step === 4) {
    if (run.taskKind === 'image_gen') {
      const targetBase = run.targetAssetRelPath
        ? run.targetAssetRelPath.split('/').at(-1)?.replace(/\.[^.]+$/, '') ?? ''
        : '';
      const targetRef = run.targetAssetRef?.trim() ?? '';
      const matchedShotIds = new Set<string>();
      for (const s of shots) {
        const hit = targetBase
          ? s.resolvedAssets.some((a) => {
              const nameBase = (a.name ?? '').replace(/\.[^.]+$/, '');
              return (
                (nameBase && (nameBase === targetBase || nameBase.includes(targetBase))) ||
                (a.url && decodeURIComponent(a.url).includes(targetBase))
              );
            })
          : targetRef
          ? s.resolvedAssets.some((a) => a.ref === targetRef || a.ref.includes(targetRef))
          : s.resolvedAssets.some((a) => !a.existsOnDisk);
        if (hit) matchedShotIds.add(shotNodeId(s.shotNo));
      }
      const isAutoImg = storyboardChainStage === 'generating_images' && !targetBase && !targetRef;
      const firstId = matchedShotIds.values().next().value ?? (shots.length === 0 ? EMPTY_SHOT_NODE_ID : null);
      const displayLabel = targetBase || targetRef;
      return {
        nodeIds: matchedShotIds,
        columnIndex: 2,
        columnBannerOnly: matchedShotIds.size === 0,
        primaryScrollNodeId: firstId,
        actionLabel: displayLabel
          ? `AI 重绘 ${displayLabel}`
          : isAutoImg
          ? '②/2 AI 自动补齐缺图中'
          : 'AI 补齐缺失资产中',
        columnBadgeText: displayLabel ? '重绘资产' : isAutoImg ? '2/2 补图' : '补齐缺图',
      };
    }

    const isAutoSplit = storyboardChainStage === 'splitting';
    if (shots.length === 0) {
      return {
        nodeIds: new Set([EMPTY_SHOT_NODE_ID]),
        columnIndex: 2,
        columnBannerOnly: false,
        primaryScrollNodeId: EMPTY_SHOT_NODE_ID,
        actionLabel: isAutoSplit ? '①/2 AI 拆解分镜中' : 'AI 拆解分镜中',
        columnBadgeText: isAutoSplit ? '1/2 拆镜' : '拆镜中',
      };
    }

    return {
      nodeIds: new Set<string>(),
      columnIndex: 2,
      columnBannerOnly: true,
      primaryScrollNodeId: shotNodeId(shots[0].shotNo),
      actionLabel: isAutoSplit ? '①/2 AI 重新拆解分镜中' : 'AI 重新拆解分镜中',
      columnBadgeText: isAutoSplit ? '1/2 拆镜' : '重拆中',
    };
  }

  if (run.step === 5) {
    if (run.taskKind === 'video_gen' && run.happywanTaskNo) {
      const vId = videoNodeId(run.happywanTaskNo);
      return {
        nodeIds: new Set([vId]),
        columnIndex: 4,
        columnBannerOnly: false,
        primaryScrollNodeId: vId,
        actionLabel: `HappyWan 渲染任务 ${run.happywanTaskNo}`,
        columnBadgeText: `任务${run.happywanTaskNo}`,
      };
    }

    const promptTaskNo = run.happywanTaskNo || executingPromptTaskNo || null;
    if (promptTaskNo && tasks.some((t) => t.taskNo === promptTaskNo)) {
      const pId = promptNodeId(promptTaskNo);
      return {
        nodeIds: new Set([pId]),
        columnIndex: 3,
        columnBannerOnly: false,
        primaryScrollNodeId: pId,
        actionLabel: `AI 重编译任务 ${promptTaskNo}`,
        columnBadgeText: `任务${promptTaskNo}`,
      };
    }

    if (tasks.length === 0) {
      return {
        nodeIds: new Set([EMPTY_PROMPT_NODE_ID]),
        columnIndex: 3,
        columnBannerOnly: false,
        primaryScrollNodeId: EMPTY_PROMPT_NODE_ID,
        actionLabel: 'AI 编译视频提示词中',
        columnBadgeText: '编译中',
      };
    }

    return {
      nodeIds: new Set<string>(),
      columnIndex: 3,
      columnBannerOnly: true,
      primaryScrollNodeId: promptNodeId(tasks[0].taskNo),
      actionLabel: 'AI 重新编译视频提示词中',
      columnBadgeText: '重编译中',
    };
  }

  return {
    nodeIds: new Set([ARCHIVE_NODE_ID]),
    columnIndex: 5,
    columnBannerOnly: false,
    primaryScrollNodeId: ARCHIVE_NODE_ID,
    actionLabel: run.step === 6 ? 'AI 回写三文件账本中' : 'AI 核验确权归档中',
    columnBadgeText: run.step === 6 ? '回写中' : '归档中',
  };
}

/**
 * Determine the active / in-progress canvas node to focus automatically when entering an episode.
 */
export function resolveDefaultFocusNodeId(
  episode: EpisodeDetail,
  shots: StoryboardShotItem[],
  tasks: HappyWanTaskItem[],
  activeRun?: AgentRunRecord | null
): string {
  // 1. If an AI run is actively running, focus its executing node
  if (activeRun && activeRun.status === 'running') {
    const execTarget = resolveExecutingCanvasTarget(activeRun, shots, tasks);
    if (execTarget?.primaryScrollNodeId) return execTarget.primaryScrollNodeId;
  }

  const s1 = episode.steps.find((s) => s.step === 1);
  const s2 = episode.steps.find((s) => s.step === 2);
  const s3 = episode.steps.find((s) => s.step === 3);
  const s4 = episode.steps.find((s) => s.step === 4);
  const s5 = episode.steps.find((s) => s.step === 5);

  // 2. Step 1 Beat planning / approval
  if (s1?.status !== 'completed') return BEAT_NODE_ID;

  // 3. Step 2 Script & Step 3 Isolated QA
  if (s2?.status !== 'completed' || s3?.status !== 'completed') return SCRIPT_QA_NODE_ID;

  // 4. Step 4 Storyboard & missing image assets
  if (s4?.status !== 'completed') {
    if (shots.length === 0) return EMPTY_SHOT_NODE_ID;
    const missingShot = shots.find((sh) => sh.resolvedAssets.some((a) => !a.existsOnDisk));
    return shotNodeId((missingShot ?? shots[0]).shotNo);
  }

  // 5. Step 5 HappyWan Prompt compilation
  if (s5?.status !== 'completed') {
    if (tasks.length === 0) return EMPTY_PROMPT_NODE_ID;
    return promptNodeId(tasks[0].taskNo);
  }

  // 6. Video rendering (first unrendered non-skip video task)
  const nextVideoTask = tasks.find((t) => !t.isSkip && !t.videoUrl);
  if (nextVideoTask) return videoNodeId(nextVideoTask.taskNo);

  // 7. Ledger sync & archive
  return ARCHIVE_NODE_ID;
}
