import type {
  HappyWanTaskItem,
  MediaAssetItem,
  ProjectAssetsPayload,
  StoryboardShotItem,
} from '@manju/shared';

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
  if (nodeId === ARCHIVE_NODE_ID) return '05 账本&确权';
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
    const assigned = effectiveMap.get(task.taskNo) ?? [];
    if (shots.length === 0) {
      push(EMPTY_SHOT_NODE_ID, pId, '#38bdf8', 'shot');
    } else {
      for (const norm of assigned) {
        if (shotSet.has(norm)) {
          push(shotNodeId(norm), pId, '#38bdf8', 'shot');
        }
      }
    }

    if (task.isSkip) {
      push(pId, ARCHIVE_NODE_ID, '#71717a', 'prompt');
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
