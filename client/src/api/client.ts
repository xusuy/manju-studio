import { API_BASE } from '@manju/shared';
import type {
  AgentProbeResult,
  AgentProfile,
  AgentRunRecord,
  AgentStreamEvent,
  ApiResponse,
  AutoBeatReq,
  AutoBeatResult,
  AutopilotBatchRecord,
  AutopilotHistoryPage,
  AutopilotState,
  CreateProjectReq,
  CreateSeasonReq,
  EpisodeDetail,
  EpisodeSettingsReq,
  ErrorCode,
  FileReadPayload,
  FileWritePayload,
  FileWriteReq,
  HappyWanEstimateResult,
  HappyWanRecoverResult,
  HappyWanValidationReport,
  MediaVersionManifest,
  MissionControlSnapshot,
  MountPlan,
  ProjectAssetsPayload,
  ProjectDetail,
  ProjectSummary,
  RecoverInterruptedRunResult,
  RhythmMode,
  RuleFileItem,
  ScriptSpec,
  ScriptValidationReport,
  StartAgentRunReq,
  StartAutopilotReq,
  StepNumber,
  StoryboardValidationReport,
  VideoPickupItem,
} from '@manju/shared';

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${API_BASE}${path}`;
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch (err) {
    throw new ApiError(
      'INTERNAL_ERROR',
      err instanceof Error ? `网络请求失败：${err.message}` : '网络请求失败，请检查后端服务是否启动',
      0
    );
  }

  let json: ApiResponse<T> | null = null;
  try {
    json = (await res.json()) as ApiResponse<T>;
  } catch {
    if (!res.ok) {
      throw new ApiError('INTERNAL_ERROR', `服务返回异常 (${res.status})`, res.status);
    }
    throw new ApiError('INTERNAL_ERROR', '服务响应不是合法 JSON', res.status);
  }

  if (!json.ok) {
    throw new ApiError(
      json.error.code,
      json.error.message,
      res.status,
      json.error.details
    );
  }

  return json.data;
}

const enc = (val: string) => encodeURIComponent(val);

export const api = {
  // Projects
  listProjects: () => apiFetch<ProjectSummary[]>('/projects'),

  createProject: (req: CreateProjectReq) =>
    apiFetch<ProjectDetail>('/projects', {
      method: 'POST',
      body: JSON.stringify(req),
    }),

  getProject: (projectId: string) =>
    apiFetch<ProjectDetail>(`/projects/${enc(projectId)}`),

  getProjectAssets: (projectId: string, seasonId?: string) => {
    const query = seasonId ? `?seasonId=${enc(seasonId)}` : '';
    return apiFetch<ProjectAssetsPayload>(`/projects/${enc(projectId)}/assets${query}`);
  },

  getProjectLedger: (projectId: string) =>
    apiFetch<{ parsed: Record<string, unknown>; raw: string; sha256: string }>(
      `/projects/${enc(projectId)}/ledger`
    ),

  getProjectRules: (projectId: string) =>
    apiFetch<RuleFileItem[]>(`/projects/${enc(projectId)}/rules`),

  createSeason: (projectId: string, body: CreateSeasonReq) =>
    apiFetch<ProjectDetail>(`/projects/${enc(projectId)}/seasons`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Episodes
  getEpisode: (projectId: string, seasonId: string, episodeId: string) =>
    apiFetch<EpisodeDetail>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}`
    ),

  createNextEpisode: (
    projectId: string,
    seasonId: string,
    body?: { force?: boolean; reason?: string; title?: string; skipAutoBeat?: boolean }
  ) =>
    apiFetch<EpisodeDetail>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }
    ),

  updateEpisodeSettings: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: EpisodeSettingsReq
  ) =>
    apiFetch<EpisodeDetail>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/settings`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    ),

  autoPlanBeat: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body?: AutoBeatReq
  ) =>
    apiFetch<AutoBeatResult>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/auto-beat`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }
    ),

  // Files
  readFile: (projectId: string, relPath: string) =>
    apiFetch<FileReadPayload>(`/projects/${enc(projectId)}/file?path=${enc(relPath)}`),

  writeFile: (projectId: string, req: FileWriteReq) =>
    apiFetch<FileWritePayload>(`/projects/${enc(projectId)}/file`, {
      method: 'PUT',
      body: JSON.stringify(req),
    }),

  // Gates
  approveBeat: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: { approved: boolean; note?: string; expectedSha256?: string }
  ) =>
    apiFetch<EpisodeDetail>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/gates/approve-beat`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  overrideCircuit: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: { reason: string }
  ) =>
    apiFetch<EpisodeDetail>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/gates/override-circuit`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  markStep: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: { step: StepNumber; completed: boolean; note?: string }
  ) =>
    apiFetch<EpisodeDetail>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/gates/mark-step`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  ackStale: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: { steps: StepNumber[]; note?: string }
  ) =>
    apiFetch<EpisodeDetail>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/gates/ack-stale`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  // Validators
  validateScript: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: { content?: string; spec?: ScriptSpec; rhythmMode?: RhythmMode }
  ) =>
    apiFetch<ScriptValidationReport>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/validate/script`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  validateStoryboard: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body?: { content?: string }
  ) =>
    apiFetch<StoryboardValidationReport>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/validate/storyboard`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }
    ),

  validateHappyWan: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body?: { content?: string }
  ) =>
    apiFetch<HappyWanValidationReport>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/validate/happywan`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }
    ),

  // Step mount plan
  getStepMount: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    step: StepNumber
  ) =>
    apiFetch<MountPlan>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/steps/${step}/mount`
    ),

  openPostEditFolder: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    target: 'draft' | 'output'
  ) =>
    apiFetch<{ path: string }>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/post-edit/open-folder`,
      {
        method: 'POST',
        body: JSON.stringify({ target }),
      }
    ),

  // Media Versions & HappyWan Estimate/Mapping
  getMediaVersions: (
    projectId: string,
    params: { relPath?: string; seasonId?: string; episodeId?: string; taskNo?: string }
  ) => {
    const search = new URLSearchParams();
    if (params.relPath) search.set('relPath', params.relPath);
    if (params.seasonId) search.set('seasonId', params.seasonId);
    if (params.episodeId) search.set('episodeId', params.episodeId);
    if (params.taskNo) search.set('taskNo', params.taskNo);
    const qs = search.toString();
    return apiFetch<MediaVersionManifest>(`/projects/${enc(projectId)}/versions${qs ? `?${qs}` : ''}`);
  },

  activateMediaVersion: (
    projectId: string,
    body: { relPath?: string; seasonId?: string; episodeId?: string; taskNo?: string; versionId: string }
  ) =>
    apiFetch<MediaVersionManifest>(`/projects/${enc(projectId)}/versions/activate`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  uploadMediaVersion: (
    projectId: string,
    params: {
      relPath?: string;
      seasonId?: string;
      episodeId?: string;
      taskNo?: string;
      fileName?: string;
      resolution?: string;
      note?: string;
    },
    file: File
  ) => {
    const search = new URLSearchParams();
    if (params.relPath) search.set('relPath', params.relPath);
    if (params.seasonId) search.set('seasonId', params.seasonId);
    if (params.episodeId) search.set('episodeId', params.episodeId);
    if (params.taskNo) search.set('taskNo', params.taskNo);
    if (params.fileName) search.set('fileName', params.fileName);
    if (params.resolution) search.set('resolution', params.resolution);
    if (params.note) search.set('note', params.note);
    const qs = search.toString();
    return apiFetch<MediaVersionManifest>(
      `/projects/${enc(projectId)}/versions/upload${qs ? `?${qs}` : ''}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      }
    );
  },

  deleteMediaVersion: (
    projectId: string,
    body: { relPath?: string; seasonId?: string; episodeId?: string; taskNo?: string; versionId: string }
  ) =>
    apiFetch<MediaVersionManifest>(`/projects/${enc(projectId)}/versions`, {
      method: 'DELETE',
      body: JSON.stringify(body),
    }),

  estimateHappyWan: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: {
      taskNo: string;
      resolution?: '480p' | '720p' | '1080p';
      seed?: number;
      dryRunOnly?: boolean;
    }
  ) =>
    apiFetch<HappyWanEstimateResult>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/happywan/estimate`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  recoverHappyWan: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: { runId: string }
  ) =>
    apiFetch<HappyWanRecoverResult>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/happywan/recover`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  updateHappyWanMapping: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: { taskNo: string; shotNos: string[]; expectedSha256: string }
  ) =>
    apiFetch<{ report: HappyWanValidationReport; sha256: string }>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/happywan/mapping`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    ),

  // Agents
  listAgentProfiles: () => apiFetch<AgentProfile[]>('/agents/profiles'),

  saveAgentProfiles: (profiles: AgentProfile[]) =>
    apiFetch<AgentProfile[]>('/agents/profiles', {
      method: 'PUT',
      body: JSON.stringify(profiles),
    }),

  probeAgentProfiles: () => apiFetch<AgentProbeResult[]>('/agents/profiles/probe'),

  autoConfigureAi: () =>
    apiFetch<AgentProfile[]>('/agents/profiles/auto-configure', {
      method: 'POST',
    }),

  startAgentRun: (req: StartAgentRunReq) =>
    apiFetch<AgentRunRecord>('/agents/runs', {
      method: 'POST',
      body: JSON.stringify(req),
    }),

  listAgentRuns: (params?: { projectId?: string; episodeKey?: string }) => {
    const search = new URLSearchParams();
    if (params?.projectId) search.set('projectId', params.projectId);
    if (params?.episodeKey) search.set('episodeKey', params.episodeKey);
    const qs = search.toString();
    return apiFetch<AgentRunRecord[]>(`/agents/runs${qs ? `?${qs}` : ''}`);
  },

  getAgentRun: (runId: string) =>
    apiFetch<AgentRunRecord>(`/agents/runs/${enc(runId)}`),

  cancelAgentRun: (runId: string) =>
    apiFetch<AgentRunRecord>(`/agents/runs/${enc(runId)}/cancel`, {
      method: 'POST',
    }),

  // Pickup Shots (局部补镜 -> 剪映 01B_补镜覆轨)
  listPickups: (projectId: string, seasonId: string, episodeId: string) =>
    apiFetch<VideoPickupItem[]>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/pickups`
    ),

  createPickupDraft: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    body: {
      taskNo: string;
      shotNo?: string;
      shotNos?: string[];
      startSec: number;
      endSec: number;
      durationSec?: number;
      resolution?: '480p' | '720p' | '1080p';
      instruction?: string;
      usePrevFrame?: boolean;
      selectedAssetFileNames?: string[];
    }
  ) =>
    apiFetch<VideoPickupItem>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/pickups/draft`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  updatePickup: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    pickupId: string,
    body: {
      shotNo?: string;
      shotNos?: string[];
      startSec?: number;
      endSec?: number;
      durationSec?: number;
      resolution?: '480p' | '720p' | '1080p';
      instruction?: string;
      usePrevFrame?: boolean;
      promptMarkdown?: string;
      adopted?: boolean;
      rebuildPrompt?: boolean;
      selectedAssetFileNames?: string[];
    }
  ) =>
    apiFetch<VideoPickupItem>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/pickups/${enc(pickupId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    ),

  aiPolishPickup: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    pickupId: string,
    instruction?: string
  ) =>
    apiFetch<VideoPickupItem>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/pickups/${enc(pickupId)}/ai-polish`,
      {
        method: 'POST',
        body: JSON.stringify({ instruction }),
      }
    ),

  estimatePickup: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    pickupId: string,
    body?: { resolution?: '480p' | '720p' | '1080p'; seed?: number }
  ) =>
    apiFetch<HappyWanEstimateResult>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/pickups/${enc(pickupId)}/estimate`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }
    ),

  generatePickup: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    pickupId: string,
    body?: { resolution?: '480p' | '720p' | '1080p'; seed?: number; dryRunOnly?: boolean }
  ) =>
    apiFetch<VideoPickupItem>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/pickups/${enc(pickupId)}/generate`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }
    ),

  recoverPickup: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    pickupId: string
  ) =>
    apiFetch<VideoPickupItem>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/pickups/${enc(pickupId)}/recover`,
      {
        method: 'POST',
      }
    ),

  deletePickup: (
    projectId: string,
    seasonId: string,
    episodeId: string,
    pickupId: string
  ) =>
    apiFetch<{ deleted: true; pickupId: string }>(
      `/projects/${enc(projectId)}/seasons/${enc(seasonId)}/episodes/${enc(episodeId)}/pickups/${enc(pickupId)}`,
      {
        method: 'DELETE',
      }
    ),

  // Autopilot & Mission Control
  getAutopilotSnapshot: (projectId: string) =>
    apiFetch<MissionControlSnapshot>(`/projects/${enc(projectId)}/autopilot`),

  listAutopilotBatches: (projectId: string) =>
    apiFetch<AutopilotBatchRecord[]>(`/projects/${enc(projectId)}/autopilot/batches`),

  listAutopilotHistory: (
    projectId: string,
    params?: {
      seasonId?: string;
      episodeKey?: string;
      batchId?: string;
      status?: string;
      q?: string;
      days?: number;
      limit?: number;
      cursor?: string;
    }
  ) => {
    const search = new URLSearchParams();
    if (params?.seasonId) search.set('seasonId', params.seasonId);
    if (params?.episodeKey) search.set('episodeKey', params.episodeKey);
    if (params?.batchId) search.set('batchId', params.batchId);
    if (params?.status) search.set('status', params.status);
    if (params?.q) search.set('q', params.q);
    if (typeof params?.days === 'number') search.set('days', String(params.days));
    if (typeof params?.limit === 'number') search.set('limit', String(params.limit));
    if (params?.cursor) search.set('cursor', params.cursor);
    const qs = search.toString();
    return apiFetch<AutopilotHistoryPage>(
      `/projects/${enc(projectId)}/autopilot/history${qs ? `?${qs}` : ''}`
    );
  },

  startAutopilot: (projectId: string, req: StartAutopilotReq) =>
    apiFetch<AutopilotState>(`/projects/${enc(projectId)}/autopilot/start`, {
      method: 'POST',
      body: JSON.stringify(req),
    }),

  pauseAutopilot: (projectId: string) =>
    apiFetch<AutopilotState>(`/projects/${enc(projectId)}/autopilot/pause`, {
      method: 'POST',
    }),

  resumeAutopilot: (projectId: string) =>
    apiFetch<AutopilotState>(`/projects/${enc(projectId)}/autopilot/resume`, {
      method: 'POST',
    }),

  stopAutopilot: (projectId: string, cancelRunning = false) =>
    apiFetch<AutopilotState>(`/projects/${enc(projectId)}/autopilot/stop`, {
      method: 'POST',
      body: JSON.stringify({ cancelRunning }),
    }),

  retryAutopilotEpisode: (projectId: string, episodeKey: string) =>
    apiFetch<AutopilotState>(
      `/projects/${enc(projectId)}/autopilot/episodes/${enc(episodeKey)}/retry`,
      { method: 'POST' }
    ),

  skipAutopilotEpisode: (projectId: string, episodeKey: string) =>
    apiFetch<AutopilotState>(
      `/projects/${enc(projectId)}/autopilot/episodes/${enc(episodeKey)}/skip`,
      { method: 'POST' }
    ),

  recoverInterruptedRun: (projectId: string, runId: string) =>
    apiFetch<RecoverInterruptedRunResult>(
      `/projects/${enc(projectId)}/autopilot/runs/${enc(runId)}/recover`,
      { method: 'POST' }
    ),

  dismissInterruptedRun: (projectId: string, runId: string) =>
    apiFetch<MissionControlSnapshot>(
      `/projects/${enc(projectId)}/autopilot/runs/${enc(runId)}/dismiss`,
      { method: 'POST' }
    ),
};

const STREAM_EVENT_TYPES: ReadonlyArray<AgentStreamEvent['type']> = [
  'meta',
  'progress',
  'mount',
  'prompt',
  'stdout',
  'stderr',
  'validation',
  'status',
  'error',
  'done',
];

export interface StreamHandlers {
  onEvent: (event: AgentStreamEvent) => void;
  onOpen?: () => void;
  onError?: (err: Event) => void;
}

/**
 * Subscribe to an agent run SSE stream.
 * Automatically closes the EventSource upon receiving the `done` event to prevent infinite reconnect loops.
 */
export function subscribeAgentRunStream(
  runId: string,
  handlers: StreamHandlers
): () => void {
  const url = `${API_BASE}/agents/runs/${enc(runId)}/stream`;
  const es = new EventSource(url);
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    es.close();
  };

  if (handlers.onOpen) {
    es.onopen = () => handlers.onOpen?.();
  }

  for (const eventType of STREAM_EVENT_TYPES) {
    es.addEventListener(eventType, (rawEvent) => {
      if (closed) return;
      const msg = rawEvent as MessageEvent<string>;
      let parsed: unknown;
      try {
        parsed = JSON.parse(msg.data);
      } catch {
        return;
      }

      // Support either full AgentStreamEvent envelope or raw event data
      let streamEvent: AgentStreamEvent;
      if (
        parsed &&
        typeof parsed === 'object' &&
        'type' in parsed &&
        'data' in parsed &&
        typeof (parsed as { type: unknown }).type === 'string'
      ) {
        streamEvent = parsed as AgentStreamEvent;
      } else {
        streamEvent = {
          id: Number(msg.lastEventId) || Date.now(),
          type: eventType,
          data: parsed,
        } as AgentStreamEvent;
      }

      handlers.onEvent(streamEvent);

      if (streamEvent.type === 'done' || eventType === 'done') {
        close();
      }
    });
  }

  es.onerror = (err) => {
    if (closed) return;
    handlers.onError?.(err);
    if (es.readyState === EventSource.CLOSED) {
      close();
    }
  };

  return close;
}

export interface AutopilotStreamHandlers {
  onSnapshot: (snapshot: MissionControlSnapshot) => void;
  onError?: (err: Event) => void;
}

/**
 * Subscribe to the project Autopilot Mission Control SSE stream.
 */
export function subscribeAutopilotStream(
  projectId: string,
  handlers: AutopilotStreamHandlers
): () => void {
  const url = `${API_BASE}/projects/${enc(projectId)}/autopilot/stream`;
  const es = new EventSource(url);
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    es.close();
  };

  es.addEventListener('snapshot', (rawEvent) => {
    if (closed) return;
    const msg = rawEvent as MessageEvent<string>;
    try {
      const parsed = JSON.parse(msg.data) as MissionControlSnapshot;
      if (parsed && typeof parsed === 'object' && 'autopilot' in parsed) {
        handlers.onSnapshot(parsed);
      }
    } catch {
      // ignore malformed frames
    }
  });

  es.onerror = (err) => {
    if (closed) return;
    handlers.onError?.(err);
  };

  return close;
}
