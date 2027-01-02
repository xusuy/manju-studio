export type StepNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type StageCode = '1' | '2' | '3' | '4' | '4B' | '5' | '6';
export type RhythmMode = 'four_beat' | 'ensemble' | 'continuity';
export type ScriptSpec = 70 | 90 | 120;
export type StepStatus =
  | 'locked'
  | 'ready'
  | 'in_progress'
  | 'waiting_gate'
  | 'blocked_circuit'
  | 'completed';

export type TrustedRunnerType = 'codex' | 'claude' | 'agy' | 'dsh' | 'python' | 'node';

export type ErrorCode =
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'FORBIDDEN_ORIGIN'
  | 'PATH_FORBIDDEN'
  | 'RULE_LIBRARY_READONLY'
  | 'SENSITIVE_FILE_BLOCKED'
  | 'BEAT_APPROVAL_REQUIRED'
  | 'CIRCUIT_BREAKER_TRIPPED'
  | 'STEP_GATE_BLOCKED'
  | 'TARGET_EPISODES_REACHED'
  | 'RUN_ALREADY_ACTIVE'
  | 'FILE_CONFLICT'
  | 'UNSUPPORTED_RUNNER'
  | 'INTERNAL_ERROR';

export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: ErrorCode; message: string; details?: unknown } };

export type MediaAssetCategory =
  | 'character_front'
  | 'character_sheet'
  | 'prop'
  | 'ui_board'
  | 'scene_shared'
  | 'scene_season'
  | 'guest'
  | 'season_prop'
  | 'voice'
  | 'sfx'
  | 'video_clip'
  | 'evidence';

export type MediaVersionSource = 'original' | 'codex' | 'happywan' | 'upload';

export interface MediaVersionItem {
  versionId: string;
  versionNo: number;
  fileName: string;
  mainFileName: string;
  relPath: string;
  url: string;
  posterUrl?: string;
  size: number;
  sha256: string;
  createdAt: string;
  source: MediaVersionSource;
  isActive: boolean;
  resolution?: string;
  durationSec?: number;
  seed?: number;
  note?: string;
  meta?: Record<string, unknown>;
}
export interface MediaVersionManifest {
  mediaKind: 'image' | 'video';
  targetKey: string;
  targetRelPath: string;
  activeVersionId: string | null;
  versions: MediaVersionItem[];
}

export interface MediaAssetItem {
  versionCount?: number;
  activeVersionNo?: number;
  posterUrl?: string;
  id: string;
  name: string;
  category: MediaAssetCategory;
  relPath: string;
  url: string;
  size: number;
  ext: string;
  meta?: Record<string, unknown>;
}

export interface StepBadge {
  label: string;
  tone: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
}

export interface StepSummary {
  step: StepNumber;
  stageCode: StageCode;
  title: string;
  shortTitle: string;
  role: string;
  status: StepStatus;
  primaryFileRelPath?: string;
  fileExists: boolean;
  validationStatus: 'none' | 'pass' | 'warn' | 'fail';
  gateStatus: 'not_applicable' | 'pending' | 'approved' | 'legacy_inferred' | 'circuit_blocked';
  assetReadiness: 'not_applicable' | 'ready' | 'partial' | 'missing';
  stale?: {
    isStale: boolean;
    reason: string;
    upstreamFile: string;
  };
  unlockReason?: string;
  badges: StepBadge[];
  metrics?: Record<string, string | number | boolean>;
}

export interface EpisodeBrief {
  episodeId: string;
  episodeNumber: number;
  episodeKey: string;
  title: string;
  completedSteps: number;
  totalSteps: number;
  currentStep: StepNumber;
  stepStatuses: StepStatus[];
  hasVideoClip: boolean;
  videoReadyCount?: number;
  videoTotalCount?: number;
  postEditReady?: boolean;
  storyboardAssetReady?: boolean;
  totalCredits?: number;
  totalDurationSec?: number;
  rhythmMode: RhythmMode;
  scriptSpec: ScriptSpec;
}

export interface SeasonSummary {
  seasonId: string;
  seasonNumber: number;
  title: string;
  episodes: EpisodeBrief[];
  seasonAssetCount: number;
}

export type ScreenOrientation = 'landscape' | 'portrait';

export interface ProjectSummary {
  projectId: string;
  name: string;
  visualStyle: string;
  orientation: ScreenOrientation;
  aspectRatio: '16:9' | '9:16';
  currentSeason: number;
  completedEpisodes: number;
  targetEpisodes: number;
  updatedAt: string;
  heroSceneUrl?: string;
  heroVideoUrl?: string;
  heroVideoName?: string;
  coverGallery: string[];
  nextEpisodeHook?: {
    location?: string;
    time?: string;
    situation?: string;
  };
  featuredCharacters: Array<{
    name: string;
    role: string;
    debt?: number;
    frontUrl?: string;
    sheetUrl?: string;
  }>;
  stats: {
    characterCount: number;
    propAndUiCount: number;
    sceneCount: number;
    voiceCount: number;
    videoClipCount: number;
    evidenceCount: number;
    ruleCount: number;
  };
  seasons: SeasonSummary[];
  progressDiscrepancies: string[];
}

export interface RuleFileItem {
  name: string;
  relPath: string;
  size: number;
  readOnly: true;
}

export interface SeasonBlueprint {
  seasonNumber: number;
  suggestedTitle: string;
  positioning: string;
  coreConflict: string;
  subPlot: string;
  cliffhanger: string;
  alreadyCreated: boolean;
}

export interface ProjectDetail extends ProjectSummary {
  ledgerSummary?: Record<string, unknown>;
  rules: RuleFileItem[];
  seasonBlueprints: SeasonBlueprint[];
  canCreateNextSeason: boolean;
  nextSeasonBlockReason?: string;
}

export interface ProjectAssetsPayload {
  characters: MediaAssetItem[];
  propsAndUi: MediaAssetItem[];
  scenes: MediaAssetItem[];
  voices: MediaAssetItem[];
  sfx: MediaAssetItem[];
  seasonAssets: MediaAssetItem[];
  evidences: MediaAssetItem[];
}

export interface PostEditRoughCutTip {
  taskNo: string;
  timeRange: string;
  tip: string;
}

export interface PostEditBgmArc {
  startSec: number;
  endSec: number;
  mode?: 'music' | 'silence';
  mood: string;
  title: string;
  entryExit?: string;
  volumeHint?: string;
  assetStem?: string;
  jianyingKeyword?: string;
  dialogueDuckRanges?: Array<[number, number]>;
  autoFilledFromLibrary?: string;
}

export interface PostEditNativeAudioAudit {
  taskNo: string;
  timeRange: string;
  heardNativeSfx: string[];
  heardDialogueSummary?: string;
  actionNote: string;
}

export interface PostEditCueMarker {
  startSec: number;
  durationSec?: number;
  category: 'sfx' | 'bgm' | 'reverb' | 'rough_cut' | 'ui';
  priority?: 'must' | 'optional';
  volumeHint?: string;
  assetStem?: string;
  title: string;
  jianyingKeyword?: string;
  autoFilledFromLibrary?: string;
}

export interface PostEditCueSheet {
  episodeId: string;
  generatedAt: string;
  mode: 'full' | 'rough_only';
  draftName: string;
  draftDir: string;
  srtPath?: string;
  totalDurationSec: number;
  stats: {
    videoSubclips: number;
    backupClips: number;
    uiOverlays: number;
    subtitles: number;
    fxTexts: number;
    ttsClips: number;
    broadcastTexts?: number;
    autoSfxFromLibrary: number;
    cueMarkers: number;
    pickupClips?: number;
    bgmArcs?: number;
    bgmAutoFilled?: number;
    nativeAudioAudited?: number;
  };
  roughCutTips: PostEditRoughCutTip[];
  bgmArcs?: PostEditBgmArc[];
  nativeAudioAudit?: PostEditNativeAudioAudit[];
  cueMarkers: PostEditCueMarker[];
}

export interface EpisodePostEditInfo {
  draftReady: boolean;
  cueSheet: PostEditCueSheet | null;
  finalFilm: MediaAssetItem | null;
  finalFilmRelPath: string;
  finalFilmVersionCount: number;
  outputDirRelPath: string;
  mainVideoReadyCount: number;
  mainVideoTotalCount: number;
}

export interface PickupAssetBinding {
  slot: string;
  fileName: string;
  kind: 'image' | 'audio';
  relPath?: string;
}

export interface VideoPickupItem {
  billedCents?:number;
  remoteTerminalStatus?:"failed"|"cancelled";
  pickupId: string;
  taskNo: string;
  shotNo?: string;
  shotNos?: string[];
  startSec: number;
  endSec: number;
  durationSec: number;
  resolution: '480p' | '720p' | '1080p';
  instruction: string;
  usePrevFrame: boolean;
  prevFrameRelPath?: string;
  prevFrameUrl?: string;
  afterFrameRelPath?: string;
  afterFrameUrl?: string;
  promptMarkdown: string;
  assets: PickupAssetBinding[];
  parentAssetCount?: { images: number; audios: number };
  adopted: boolean;
  status: 'draft' | 'running' | 'ready' | 'failed';
  videoRelPath?: string;
  videoUrl?: string;
  videoPosterUrl?: string;
  actualDurationSec?: number;
  remoteTaskId?: string;
  seed?: number;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EpisodeDetail {
  projectId: string;
  projectName: string;
  seasonId: string;
  seasonNumber: number;
  seasonTitle: string;
  episodeId: string;
  episodeNumber: number;
  episodeKey: string;
  title: string;
  rhythmMode: RhythmMode;
  scriptSpec: ScriptSpec;
  steps: StepSummary[];
  qaRejectCount: number;
  maxQaRetries: number;
  circuitBreakerTripped: boolean;
  videoClips: MediaAssetItem[];
  pickups?: VideoPickupItem[];
  postEdit?: EpisodePostEditInfo;
  progressDiscrepancies: string[];
  projectSharedEvidences: MediaAssetItem[];
  episodeArchiveDone: boolean;
  activeRunId?: string;
  nextEpisodeId?: string;
  canCreateNextEpisode: boolean;
  nextEpisodeBlockReason?: string;
}

export interface EpisodeSettingsReq {
  rhythmMode?: RhythmMode;
  scriptSpec?: ScriptSpec;
}

export interface CreateSeasonReq {
  title: string;
  seasonNumber?: number;
}

export interface AutoBeatReq {
  overwrite?: boolean;
}

export interface AutoBeatResult {
  relPath: string;
  sha256: string;
  title: string;
  suggestedRhythmMode: RhythmMode;
  sourceSummary: string;
  episode: EpisodeDetail;
}

export interface CreateProjectReq {
  name: string;
  seasonTitle: string;
  targetEpisodes: number;
  visualStyle: string;
  orientation?: ScreenOrientation;
  template: 'standard' | 'blank';
}

export interface FileReadPayload {
  relPath: string;
  content: string;
  sha256: string;
  mtimeMs: number;
  readOnly: boolean;
  exists: boolean;
}

export interface FileWriteReq {
  relPath: string;
  content: string;
  expectedSha256?: string;
}

export interface FileWritePayload {
  relPath: string;
  sha256: string;
  mtimeMs: number;
}

export interface ScriptBeatResult {
  beat: number;
  label: string;
  timeRange: string;
  chars: number;
  limit: number | null;
  durationSec: number;
  passed: boolean;
}

export interface ScriptExtractedLine {
  beat: number;
  lineNo: number;
  speaker: string;
  text: string;
  chars: number;
}

export interface ValidationIssue {
  severity: 'error' | 'warn';
  rule: string;
  message: string;
  lineNo?: number;
  snippet?: string;
}

export interface ScriptActionDensity {
  maxConsecutiveDialogueLines: number;
  actionCount: number;
  passed: boolean;
}

export interface ScriptValidationReport {
  passed: boolean;
  spec: ScriptSpec;
  rhythmMode: RhythmMode;
  totalChars: number;
  charLimit: { min: number; max: number; hardMax: number };
  totalDurationSec: number;
  durationRange: { min: number; max: number };
  silenceRatio: number;
  actionDensity: ScriptActionDensity;
  ruleNotes?: string[];
  beats: ScriptBeatResult[];
  extractedLines: ScriptExtractedLine[];
  issues: ValidationIssue[];
}

export interface StoryboardShotItem {
  shotNo: string;
  timeRange: string;
  durationSec: number;
  framing: string;
  assetRefs: string[];
  resolvedAssets: Array<{ ref: string; name?: string; url?: string; registered: boolean; existsOnDisk: boolean }>;
  actionPrompt: string;
  uiOverlay: string;
  audioCue: string;
  tier: string;
}

export interface StoryboardValidationReport {
  passed: boolean;
  shotCount: number;
  recommendedRange: { min: number; max: number };
  tierSummary: { S: number; A: number; B: number; other: number };
  shots: StoryboardShotItem[];
  issues: ValidationIssue[];
}

export interface HappyWanGateItem {
  id: number;
  name: string;
  status: 'pass' | 'warn' | 'fail';
  summary: string;
  details: string[];
}

export interface HappyWanEstimateResult {
  taskNo: string;
  shotLabel: string;
  resolution: '480p' | '720p' | '1080p';
  durationSec: number;
  seed: number;
  estimatedCredits?: number;
  payloadSizeMb?: number;
  missingAssets: string[];
  ready: boolean;
  scriptExists: boolean;
  apiKeyConfigured: boolean;
  confirmToken?: string;
  expiresAt?: string;
  summary: string;
}

export interface HappyWanRecoverResult {
  runId: string;
  remoteTaskId: string;
  taskNo: string;
  remoteStatus: 'running' | 'queued' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  estimatedRemainingSec?: number;
  recovered: boolean;
  message: string;
  manifest?: MediaVersionManifest;
}

export interface HappyWanTaskItem {
  shotNos: string[];
  promptText: string;
  videoRelPath?: string;
  videoPosterUrl?: string;
  videoVersionCount: number;
  activeVersionNo?: number;
  videoDurationSec?: number;
  taskNo: string;
  shots: string;
  durationSec: number;
  resolution: string;
  audioOn: boolean;
  isSkip: boolean;
  assets: Array<{ slot: string; fileName: string; kind: 'image' | 'audio'; existsOnDisk: boolean; url?: string }>;
  videoUrl?: string;
  videoMeta?: Record<string, unknown>;
}

export interface HappyWanValidationReport {
  passed: boolean;
  taskCount: number;
  skipCount: number;
  totalDurationSec: number;
  resolutionSummary: {
    res1080Sec: number;
    res720Sec: number;
    skipSec: number;
    totalSec: number;
    declared1080Sec?: number;
    declared720Sec?: number;
    hasSummaryMismatch: boolean;
  };
  gates: HappyWanGateItem[];
  structureChecks: Array<{ taskNo: string; passed: boolean; missingSections: string[] }>;
  assetReadiness: {
    status: 'ready' | 'partial' | 'missing';
    missingImages: Array<{ fileName: string; affectedTasks: string[] }>;
    missingVoices: Array<{ fileName: string; affectedTasks: string[] }>;
  };
  tasks: HappyWanTaskItem[];
}

export interface MountFileItem {
  relPath: string;
  label: string;
  readOnly: boolean;
  exists: boolean;
  sizeBytes: number;
  estimatedTokens: number;
}

export interface MountPlan {
  step: StepNumber;
  stageCode: StageCode;
  title: string;
  role: string;
  requiresIsolatedSession: boolean;
  outputRelPath?: string;
  files: MountFileItem[];
  totalBytes: number;
  totalEstimatedTokens: number;
  extraNotes: string[];
}

export type AgentTaskKind = 'general' | 'image_gen' | 'video_gen' | 'post_edit';
export type AgentProfileRole = 'primary' | 'qa' | 'image_gen' | 'post_edit' | 'custom';
export type AgentProgressPhase =
  | 'mounting'
  | 'prompting'
  | 'generating'
  | 'validating'
  | 'finalizing';

export interface AgentProfile {
  id: string;
  name: string;
  runnerType: TrustedRunnerType;
  role?: AgentProfileRole;
  modelLabel?: string;
  autoConfigured?: boolean;
  resolvedPath?: string;
  argsTemplate: string[];
  promptMode: 'stdin' | 'file' | 'arg';
  timeoutSec: number;
  enabled: boolean;
}

export interface AgentProbeResult {
  profileId: string;
  runnerType: TrustedRunnerType;
  available: boolean;
  resolvedPath?: string;
  version?: string;
  error?: string;
}

export type AgentRunSource = 'manual' | 'autopilot';

export interface StartAgentRunReq {
  source?: AgentRunSource;
  batchId?: string;
  skipAutoImageGen?: boolean;
  targetAssetRef?: string;
  projectId: string;
  seasonId: string;
  episodeId: string;
  step: StepNumber;
  mode: 'dry-run' | 'cli';
  taskKind?: AgentTaskKind;
  profileId?: string;
  userInstruction?: string;
  targetAssetRelPath?: string;
  happywanTaskNo?: string;
  happywanResolution?: '480p' | '720p' | '1080p';
  happywanSeed?: number;
  confirmToken?: string;
  postEditMode?: 'full' | 'rough_only';
}

export type AgentRunStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export interface GeneratedAssetItem {
  relPath: string;
  name: string;
  url: string;
  category: MediaAssetCategory;
  size: number;
  ext: string;
  created: boolean;
  referencedShots?: string[];
}

export interface AgentRunRecord {
  billedCents?:number;
  source?: AgentRunSource;
  batchId?: string;
  skipAutoImageGen?: boolean;
  targetAssetRef?: string;
  estimatedCreditsCents?: number;
  targetAssetRelPath?: string;
  happywanTaskNo?: string;
  remoteTaskId?: string;
  remoteTerminalStatus?: 'failed' | 'cancelled';
  remoteErrorCode?: string;
  generatedAssets?: GeneratedAssetItem[];
  runId: string;
  projectId: string;
  seasonId: string;
  episodeId: string;
  episodeKey: string;
  step: StepNumber;
  stageCode: StageCode;
  mode: 'dry-run' | 'cli';
  taskKind?: AgentTaskKind;
  profileId?: string;
  engineLabel?: string;
  nonSandboxedCli: boolean;
  status: AgentRunStatus;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  exitCode?: number;
  readonlyAuditViolation?: string[];
  errorMessage?: string;
}

export type AutopilotMode = 'single_episode' | 'until_episode';
export type AutopilotStatus = 'idle' | 'running' | 'paused' | 'completed' | 'failed';
export type AutopilotEpisodeStatus =
  | 'queued'
  | 'running'
  | 'paused_error'
  | 'paused_budget'
  | 'completed'
  | 'skipped'
  | 'cancelled';
export type AutopilotSlotKey = 'text' | 'image' | 'video' | 'postEdit' | 'ledger';
export type AutopilotResolutionPolicy = 'from_prompt' | '480p' | '720p';

export interface AutopilotConcurrencyConfig {
  text: number;     // default 2 (agy)
  image: number;    // default 2 (codex image_gen)
  video: number;    // default 4 (HappyWan)
  postEdit: number; // default 1 (Jianying serial)
  ledger: number;   // default 1 (Step 6 serial)
}

export interface AutopilotBatchConfig {
  mode: AutopilotMode;
  seasonId: string;
  startEpisodeNumber: number;
  targetEpisodeNumber: number;
  /** 显式开启的视频审片：只看正片是否需要按分镜补拍；旧批次缺字段视为关闭。 */
  videoReviewEnabled?: boolean;
  videoResolutionPolicy: AutopilotResolutionPolicy;
  /** 单集积分上限（正数生效，null 表示用户显式选择不限） */
  maxEpisodeCredits: number | null;
  /** 整批积分上限（正数生效，null 表示用户显式选择不限） */
  maxBatchCredits: number | null;
  postEditMode: 'full' | 'rough_only';
  concurrency: AutopilotConcurrencyConfig;
}

export interface AutopilotBudgetReservation {
  /** 来自对应云端订单的明确扣费回执，缺失时禁止把估价显示为实扣。 */
  billedCents?: number;
  key: string; // `${episodeKey}:video:${taskNo}`
  episodeKey: string;
  taskNo: string;
  creditsCents: number;
  status: 'reserved' | 'committed' | 'uncertain' | 'released';
  runId?: string;
  remoteTaskId?: string;
  seed?: number;
  promptSha256?: string;
  updatedAt: string;
}

export interface ImageReviewItem {
  ref:string;
  label:string;
  rel:string;
  version:string;
  source:'Codex'|'API'|'已有';
}
export interface ImageReview {revision:string;items:ImageReviewItem[]}
/** 节拍审批卡只保存摘要；revision 绑定节拍表版本，不发送整份节拍表。 */
export interface BeatReview {revision:string;title:string;synopsis:string;design:string}

/** 视频审批的可播放资源描述；真实路径与文件键只留在服务端/投递进程。 */
export interface VideoPreviewSpec {
  id:string;
  projectId:string;
  relPath:string;
  version:string;
  durationMs:number;
  trimStartMs?:number;
  trimEndMs?:number;
  kind:'clip'|'range'|'pickup'|'episode';
}

/** 整集正片顺序联排的持久化结果；原片与剪映草稿不被改写。 */
export interface EpisodePreviewInfo {
  status:'ready'|'failed';
  /** 有序主片段清单与版本签名，用来发现上游换片。 */
  sourceVersion?:string;
  /** 联排预览文件版本；版本变化时飞书重新上传并更新卡片。 */
  version?:string;
  relPath?:string;
  durationMs?:number;
  bytes?:number;
  clipCount?:number;
  error?:string;
  updatedAt:string;
}

/** 整集联排完成后交给自动批次的元数据。 */
export interface EpisodePreviewBuild {
  sourceVersion:string;
  version:string;
  relPath:string;
  manifestRelPath:string;
  durationMs:number;
  bytes:number;
  clipCount:number;
}
export interface VideoReviewShot {
  shotNo:string;
  /** 从分镜等级说明中提取的短标题，例如“干净利落甩屑拨鹤退场”。 */
  title?:string;
  framing:string;
  action:string;
  audioCue?:string;
  startSec:number;
  endSec:number;
  /** true 表示按分镜时长累计的计划时间，需本人核对实际画面。 */
  planned:boolean;
  warning?:string;
}
export interface VideoReviewClip {
  taskNo:string;
  name:string;
  relPath:string;
  version:string;
  durationMs:number;
  resolution:string;
  audio:boolean;
  prompt:string;
  assets:string[];
  shots:VideoReviewShot[];
  mappingIssue?:string;
  plannedWarning?:string;
  existingPickupCount?:number;
  preview:VideoPreviewSpec;
}
export type VideoReviewGroupState = 'draft'|'submitted'|'ready'|'failed';
export interface VideoReviewGroup {
  needsRecovery?:boolean;
  needsCheck?:boolean;
  groupId:string;
  taskNo:string;
  shotNos:string[];
  startSec:number;
  endSec:number;
  instruction:string;
  state:VideoReviewGroupState;
  pickupId?:string;
  runId?:string;
  videoPreview?:VideoPreviewSpec;
  error?:string;
  createdAt:string;
  updatedAt:string;
}
export interface VideoReviewQuoteItem {
  inputDigest?:string;
  groupId:string;
  pickupId:string;
  taskNo:string;
  shotNos:string[];
  startSec:number;
  endSec:number;
  durationSec:number;
  resolution:'480p'|'720p'|'1080p';
  seed:number;
  estimatedCreditsCents:number;
  ready:boolean;
  summary:string;
  model:string;
  promptMarkdown:string;
  assets:PickupAssetBinding[];
  prevFrameRelPath?:string;
  afterFrameRelPath?:string;
}
export interface VideoReviewQuote {
  quoteId:string;
  fingerprint:string;
  createdAt:string;
  expiresAt:string;
  costCents:number;
  ready:boolean;
  items:VideoReviewQuoteItem[];
  message?:string;
}
export type VideoReviewPhase = 'collecting'|'quoted'|'generating'|'resolved'|'stale';
export interface VideoReviewState {
  tracksVerified?:boolean;
  editRevision?:string;
  id:string;
  manifestRevision:string;
  phase:VideoReviewPhase;
  clips:VideoReviewClip[];
  groups:VideoReviewGroup[];
  quote?:VideoReviewQuote;
  result?:'no_pickup'|'pickups_ready';
  message?:string;
  createdAt:string;
  updatedAt:string;
}
export interface VideoReviewResult {
  batch:string;
  episode:string;
  manifestRevision:string;
  decision:'no_pickup'|'pickups_ready';
  pickupIds:string[];
  at:string;
}
export interface AutopilotEpisodeState {
  milestone?: {
    done: string[];
    active: string[];
    images?: [number,number];
    clips?: [number,number];
  };
  /** 单集一次授权：本集 Codex 生图失败后允许切 APIMart，直至本集结束 / 新批次失效。 */
  apiImageConsent?: {at:string;batch:string;episode:string};
  trialImages?:string[];
  /** trial=true 表示沿用试审通过结论：后续补图不再要求整集复审，视频仍单独确认。 */
  imageApproval?:{revision:string;at:string;count:number;trial?:boolean};
  imageRepairs?:{items:ImageReviewItem[];note:string;total:number;board:string};
  incident?: {
    id:string;
    at:string;
    step?:StepNumber;
    kind?:AgentTaskKind;
    taskNo?:string;
    runId?:string;
    asset?:string;
    review?:ImageReview;
    beat?:BeatReview;
    videoReview?:VideoReviewState;
    imagePlan?:{refs:string[];count:number;board:string};
    fingerprint?:string;
    held?:boolean;
    budget?:{episode:number;batch:number};
  };
  /** 视频审片结果；没有新父片清单时不再重复提问。 */
  videoReviewResult?:VideoReviewResult;
  videoReview?:VideoReviewState;
  /** 本集完成后的整集顺序联排预览；仅飞书指挥中心批次自动生成并由本人单聊接收。 */
  episodePreview?:EpisodePreviewInfo;
  decision?:{id:string;at:string;label:string;outcome:'working'|'resolved'|'blocked';runId?:string};
  episodeKey: string;
  seasonId: string;
  episodeId: string;
  episodeNumber: number;
  title: string;
  status: AutopilotEpisodeStatus;
  currentStageLabel: string;
  waitingReason?: string;
  spentCreditsCents: number;
  ledgerDone: boolean;
  postEditDone: boolean;
  qaAttempts: number;
  retryMap: Record<string, number>;
  pendingRetrySteps?: number[];
  lastError?: string;
  updatedAt: string;
}

export interface AutopilotSlotSnapshot {
  used: number;
  max: number;
}

export type AutopilotSlotsState = Record<AutopilotSlotKey, AutopilotSlotSnapshot>;

export interface AutopilotState {
  commandRevision?:string;
  commandEnabled?:boolean;
  commandOwner?:string;
  stoppedAt?:string;
  historyCharges?:AutopilotBudgetReservation[];
  batchId: string | null;
  projectId: string;
  seasonId: string;
  status: AutopilotStatus;
  pauseReason?: string;
  config: AutopilotBatchConfig | null;
  startedAt?: string;
  updatedAt: string;
  batchSpentCreditsCents: number;
  episodes: AutopilotEpisodeState[];
  reservations: Record<string, AutopilotBudgetReservation>;
}

export interface AutopilotBatchEpisodeSummary {
  episodeKey: string;
  seasonId: string;
  episodeId: string;
  episodeNumber: number;
  title: string;
  status: AutopilotEpisodeStatus;
  spentCreditsCents: number;
  ledgerDone: boolean;
  postEditDone: boolean;
  lastError?: string;
  taskCount: number;
  completedTaskCount: number;
  failedTaskCount: number;
  durationMs: number;
}

export interface AutopilotBatchRecord {
  batchId: string;
  projectId: string;
  seasonId: string;
  status: AutopilotStatus | 'stopped';
  pauseReason?: string;
  config: AutopilotBatchConfig | null;
  startedAt: string;
  endedAt?: string;
  updatedAt: string;
  durationMs: number;
  batchSpentCreditsCents: number;
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  episodes: AutopilotBatchEpisodeSummary[];
  inferredFromRuns?: boolean;
}

export type MissionControlTaskStatus =
  | 'running'
  | 'queued'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled'
  | 'paused_error'
  | 'paused_budget';

export interface MissionControlTaskItem {
  id: string;
  runId?: string;
  batchId?: string;
  projectId: string;
  seasonId: string;
  episodeId: string;
  episodeKey: string;
  episodeNumber: number;
  episodeTitle: string;
  taskCategory: AutopilotSlotKey;
  taskLabel: string;
  status: MissionControlTaskStatus;
  source?: AgentRunSource;
  queuedAt?: string;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  percent?: number;
  detail?: string;
  waitingReason?: string;
  errorMessage?: string;
  targetNodeId: string;
  remoteTaskId?: string;
  canAutoRecover?: boolean;
}

export interface RecoverInterruptedRunResult {
  action: 'cloud_recovered' | 'cloud_pending' | 'restarted' | 'already_resolved' | 'manual_required';
  message: string;
  newRunId?: string;
  remoteStatus?: string;
}

export interface AutopilotCapabilityCheck {
  ready: boolean;
  hasTextRunner: boolean;
  hasImageRunner: boolean;
  hasPostEditRunner: boolean;
  hasHappywanScript: boolean;
  hasHappywanKey: boolean;
  hasJianyingBuilder: boolean;
  warnings: string[];
}

export interface FeishuTextDrill {
  phase:'blocked'|'connecting'|'writing'|'review'|'completed'|'failed'|'deferred';
  line?:string;
  subtitles?:string[];
  reason?:string;
}

export interface VideoTrialStatus {
  project:string;episode:string;task:string;code:string;state:'preparing'|'sending'|'waiting'|'editing'|'saved'|'failed'|'updateFailed';
  selected:string[];note?:string;at:string;expires:string;errorCode?:number;revision:number;
}
export interface MissionControlSnapshot {
  feishu?:{videoTrial?:VideoTrialStatus;state:'offline'|'connecting'|'online'|'degraded';pending:number;lastError?:string;updatedAt:string;
    test?:{state:'sending'|'waiting'|'received'|'failed'|'updateFailed';at:string;code:string;errorCode?:number;
      drill?:'blocked'|'checking'|'continuing'|'completed'|'deferred'|'failed';shots?:number;seconds?:number;text?:FeishuTextDrill}};
  projectId: string;
  serverTime: string;
  autopilot: AutopilotState;
  capabilities: AutopilotCapabilityCheck;
  slots: AutopilotSlotsState;
  activeTasks: MissionControlTaskItem[];
  queuedTasks: MissionControlTaskItem[];
  recentEvents: MissionControlTaskItem[];
  interruptedRuns: MissionControlTaskItem[];
  todayStats: {
    completed: number;
    failed: number;
    creditsUsedCents: number;
  };
}

export interface AutopilotHistoryPage {
  items: MissionControlTaskItem[];
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface StartAutopilotReq {
  seasonId: string;
  mode: AutopilotMode;
  startEpisodeId?: string;
  targetEpisodeNumber?: number;
  videoReviewEnabled?: boolean;
  videoResolutionPolicy?: AutopilotResolutionPolicy;
  maxEpisodeCredits?: number | null;
  maxBatchCredits?: number | null;
  postEditMode?: 'full' | 'rough_only';
  concurrency?: Partial<AutopilotConcurrencyConfig>;
}

export interface AgentProgressPayload {
  phase: AgentProgressPhase;
  percent: number;
  headline: string;
  detail?: string;
  engineLabel: string;
  ts: string;
}

export type AgentStreamEvent =
  | {
      id: number;
      type: 'meta';
      data: {
        runId: string;
        mode: 'dry-run' | 'cli';
        taskKind?: AgentTaskKind;
        engineLabel?: string;
        step: StepNumber;
        stageCode: StageCode;
        nonSandboxedCli: boolean;
        startedAt: string;
      };
    }
  | { id: number; type: 'progress'; data: AgentProgressPayload }
  | { id: number; type: 'mount'; data: MountPlan }
  | { id: number; type: 'prompt'; data: { content: string; truncated: boolean } }
  | { id: number; type: 'stdout' | 'stderr'; data: { chunk: string; ts: string } }
  | { id: number; type: 'validation'; data: { kind: 'script' | 'storyboard' | 'happywan'; report: unknown } }
  | { id: number; type: 'status'; data: { status: AgentRunStatus; message?: string } }
  | { id: number; type: 'error'; data: { code: string; message: string } }
    | {
        id: number;
        type: 'done';
        data: {
          status: 'completed' | 'failed' | 'cancelled';
          exitCode?: number;
          durationMs: number;
          readonlyAuditViolation?: string[];
          generatedAssets?: GeneratedAssetItem[];
        };
      };
