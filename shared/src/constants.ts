import type { RhythmMode, ScriptSpec, StageCode, StepNumber, TrustedRunnerType } from './types.js';

export const API_BASE = '/api';
export const DEFAULT_SERVER_PORT = 3817;
export const DEFAULT_CLIENT_PORT = 3818;
export const STUDIO_VERSION = '1.0.0';

/**
 * 依据 AGENTS.md:55「打回修改累计超过 3 次仍未通过，自动触发熔断」
 * 当 qaRejectCount > MAX_QA_RETRIES（即第 4 次 FAIL）时触发熔断
 */
export const MAX_QA_RETRIES = 3;

export const SCRIPT_SPEC_OPTIONS: readonly ScriptSpec[] = [70, 90, 120] as const;

export const SCRIPT_SPEC_LABELS: Record<ScriptSpec, string> = {
  70: '65-70s',
  90: '90s',
  120: '120s',
};

/** 按剧本时长规格给出的单集积分安全阀默认值。 */
export const CREDITS_LIMIT_BY_SPEC: Record<ScriptSpec, number> = {
  70: 3000,
  90: 4000,
  120: 5000,
};

export function creditsLimitForSpec(spec?: ScriptSpec): number {
  return CREDITS_LIMIT_BY_SPEC[spec ?? 90] ?? CREDITS_LIMIT_BY_SPEC[90];
}

/** 未显式设置时，第 1–3 集按 90 秒、第 4 集起按 65–70 秒。 */
export function defaultScriptSpec(episodeNumber?: number): ScriptSpec {
  return episodeNumber !== undefined && episodeNumber >= 4 ? 70 : 90;
}

export const SCRIPT_SPECS = {
  70: {
    minSec: 65,
    maxSec: 70,
    recMinChars: 155,
    recMaxChars: 215,
    hardMaxChars: 230,
    beatLimits: null,
  },
  90: {
    minSec: 87,
    maxSec: 93,
    recMinChars: 195,
    recMaxChars: 280,
    hardMaxChars: 295,
    beatLimits: [40, 80, 80, 85] as const,
  },
  120: {
    minSec: 117,
    maxSec: 123,
    recMinChars: 310,
    recMaxChars: 375,
    hardMaxChars: 390,
    beatLimits: null,
  },
} as const;

export const RHYTHM_MODES: readonly RhythmMode[] = [
  'four_beat',
  'ensemble',
  'continuity',
] as const;

export interface RhythmModeConfig {
  id: RhythmMode;
  label: string;
  shortLabel: string;
  summary: string;
  enforceBeatLimitsOn90: boolean;
  maxConsecutiveDialogueWarn: number | null;
  specs: Record<ScriptSpec, { recMinChars: number; recMaxChars: number; hardMaxChars: number }>;
  ruleNotice?: string;
}

export const RHYTHM_MODE_CONFIG: Record<RhythmMode, RhythmModeConfig> = {
  four_beat: {
    id: 'four_beat',
    label: '经典 4 拍破功流',
    shortLabel: '4拍破功',
    summary: '适用于单元开篇与新老赖登场集（蓄势 → 破功 → 翻车 → 拉人下水），90s 规格启用四拍字数配额。',
    enforceBeatLimitsOn90: true,
    maxConsecutiveDialogueWarn: null,
    specs: {
      70: { recMinChars: 155, recMaxChars: 215, hardMaxChars: 230 },
      90: { recMinChars: 195, recMaxChars: 280, hardMaxChars: 295 },
      120: { recMinChars: 310, recMaxChars: 375, hardMaxChars: 390 },
    },
  },
  ensemble: {
    id: 'ensemble',
    label: '修罗场连贯流',
    shortLabel: '修罗场连贯',
    summary: '适用于多女拌嘴、绩效修罗场与办公室群像集（2–3 自然幕连贯推演），不因单拍超字判错，增设动作嵌套防站桩提醒。',
    enforceBeatLimitsOn90: false,
    maxConsecutiveDialogueWarn: 4,
    specs: {
      70: { recMinChars: 155, recMaxChars: 230, hardMaxChars: 250 },
      90: { recMinChars: 195, recMaxChars: 300, hardMaxChars: 320 },
      120: { recMinChars: 310, recMaxChars: 390, hardMaxChars: 410 },
    },
    ruleNotice: '当前启用平台弹性「修罗场连贯流」（90s 快口硬上限 320 字、免单拍字数判错）；若需严格对齐只读规则库 295 字标尺，请留意最终复核。',
  },
  continuity: {
    id: 'continuity',
    label: '高潮接力流',
    shortLabel: '高潮接力',
    summary: '适用于多集单元中后段无缝接戏与季末保卫战，按事件节点自由推进，仅校验全集总时长与总字数上限。',
    enforceBeatLimitsOn90: false,
    maxConsecutiveDialogueWarn: null,
    specs: {
      70: { recMinChars: 155, recMaxChars: 215, hardMaxChars: 230 },
      90: { recMinChars: 195, recMaxChars: 280, hardMaxChars: 295 },
      120: { recMinChars: 310, recMaxChars: 375, hardMaxChars: 390 },
    },
    ruleNotice: '当前启用平台弹性「高潮接力流」（免单拍字数判错，保留 295/390 全集硬上限与红线扫描）。',
  },
};

export interface PipelineStageConfig {
  step: StepNumber;
  stageCode: StageCode;
  title: string;
  shortTitle: string;
  role: string;
  description: string;
  outputTemplate?: string;
  mountTemplates: Array<{
    pathTemplate: string;
    label: string;
    readOnly: boolean;
    optional?: boolean;
  }>;
  requiresHumanGate: boolean;
  requiresIsolatedSession: boolean;
}

export const PIPELINE_STAGES: readonly PipelineStageConfig[] = [
  {
    step: 1,
    stageCode: '1',
    title: '选单元与 4 拍节拍',
    shortTitle: '4拍节拍',
    role: '策划 / 编剧 Agent',
    description: '确定本集核心笑点与 4 拍反转结构，经主创人工拍板后解锁剧本创作。',
    outputTemplate: '{{episodeDir}}/{{episodeId}}_节拍表.md',
    mountTemplates: [
      { pathTemplate: '规则库/02_世界观与四季蓝图.md', label: '世界观与四季蓝图', readOnly: true },
      { pathTemplate: '规则库/04_喜剧语感与热梗路由.md', label: '喜剧语感与热梗路由', readOnly: true },
      { pathTemplate: '状态库/06_实时状态账本.json', label: '实时状态账本', readOnly: false },
      { pathTemplate: '{{seasonDir}}/07_本季单元点子池与暗线排期.md', label: '本季单元点子池与暗线排期', readOnly: false },
    ],
    requiresHumanGate: true,
    requiresIsolatedSession: false,
  },
  {
    step: 2,
    stageCode: '2',
    title: '单集卡秒剧本',
    shortTitle: '卡秒剧本',
    role: '编剧 Agent',
    description: '按 90±3 秒弹性卡秒规格编写完整对白、音效、花字与 3D 微表情动作剧本。',
    outputTemplate: '{{episodeDir}}/{{episodeId}}_剧本.md',
    mountTemplates: [
      { pathTemplate: '规则库/01_合规与审片红线.md', label: '合规与审片红线', readOnly: true },
      { pathTemplate: '规则库/03_弹性卡秒与剧作铁律.md', label: '弹性卡秒与剧作铁律', readOnly: true },
      { pathTemplate: '规则库/04_喜剧语感与热梗路由.md', label: '喜剧语感与热梗路由', readOnly: true },
      { pathTemplate: '状态库/05_主角团人设与视觉锚点.md', label: '主角团人设与视觉锚点', readOnly: false },
      { pathTemplate: '状态库/06_实时状态账本.json', label: '实时状态账本', readOnly: false },
      { pathTemplate: '{{episodeDir}}/{{episodeId}}_节拍表.md', label: '本集 4 拍节拍表', readOnly: false },
    ],
    requiresHumanGate: false,
    requiresIsolatedSession: false,
  },
  {
    step: 3,
    stageCode: '3',
    title: '独立终审质检',
    shortTitle: '独立质检',
    role: '独立质检 Agent（全新会话）',
    description: '强制编审分离，结合脚本精确数汉字与红线禁词扫描出具 PASS/FAIL 报告；超过 3 次打回自动熔断。',
    outputTemplate: '{{episodeDir}}/{{episodeId}}_质检报告.md',
    mountTemplates: [
      { pathTemplate: '规则库/01_合规与审片红线.md', label: '合规与审片红线', readOnly: true },
      { pathTemplate: '规则库/03_弹性卡秒与剧作铁律.md', label: '弹性卡秒与剧作铁律', readOnly: true },
      { pathTemplate: '规则库/04_喜剧语感与热梗路由.md', label: '喜剧语感与热梗路由', readOnly: true },
      { pathTemplate: '状态库/06_实时状态账本.json', label: '实时状态账本', readOnly: false },
      { pathTemplate: '规则库/08_独立终审质检规范.md', label: '独立终审质检规范', readOnly: true },
      { pathTemplate: '{{episodeDir}}/{{episodeId}}_剧本.md', label: '待审单集剧本', readOnly: false },
    ],
    requiresHumanGate: false,
    requiresIsolatedSession: true,
  },
  {
    step: 4,
    stageCode: '4',
    title: '分镜与视听拆解',
    shortTitle: '分镜拆解',
    role: '分镜 / 导演 Agent',
    description: '将定稿剧本拆解为 16–22 镜 3D 视听分镜，严格绑定角色/道具/场景/UI 资产与算力分级。',
    outputTemplate: '{{episodeDir}}/{{episodeId}}_分镜表.md',
    mountTemplates: [
      { pathTemplate: '{{episodeDir}}/{{episodeId}}_剧本.md', label: '定稿单集剧本', readOnly: false },
      { pathTemplate: '状态库/05_主角团人设与视觉锚点.md', label: '主角团人设与视觉锚点', readOnly: false },
      { pathTemplate: '状态库/11_场景母图提示词库.md', label: '场景母图提示词库', readOnly: false },
      { pathTemplate: '规则库/09_分镜与3D视觉规范.md', label: '分镜与3D视觉规范', readOnly: true },
      { pathTemplate: '规则库/10_音色混响与剪辑规范.md', label: '音色混响与剪辑规范', readOnly: true },
    ],
    requiresHumanGate: false,
    requiresIsolatedSession: false,
  },
  {
    step: 5,
    stageCode: '4B',
    title: 'HappyWan 提示词与底片',
    shortTitle: '视频提示词',
    role: '视频提示词 Agent',
    description: '编译 HappyWan 全能参考任务提示词，通过 8 项自动校验门禁并核对素材与底片实况。',
    outputTemplate: '{{episodeDir}}/{{episodeId}}_HappyWan提示词.md',
    mountTemplates: [
      { pathTemplate: '{{episodeDir}}/{{episodeId}}_分镜表.md', label: '本集分镜表', readOnly: false },
      { pathTemplate: '{{episodeDir}}/{{episodeId}}_剧本.md', label: '定稿单集剧本', readOnly: false },
      { pathTemplate: '规则库/11_视频提示词构建规范.md', label: '视频提示词构建规范', readOnly: true },
    ],
    requiresHumanGate: false,
    requiresIsolatedSession: false,
  },
  {
    step: 6,
    stageCode: '5',
    title: '账本与进度回写',
    shortTitle: '账本回写',
    role: '状态维护 Agent',
    description: '同步更新实时状态账本、本季单元点子池与全局 PROGRESS，确认回写后解锁下一集。',
    outputTemplate: '状态库/06_实时状态账本.json',
    mountTemplates: [
      { pathTemplate: '{{episodeDir}}/{{episodeId}}_剧本.md', label: '定稿单集剧本', readOnly: false },
      { pathTemplate: '状态库/06_实时状态账本.json', label: '实时状态账本', readOnly: false },
      { pathTemplate: '{{seasonDir}}/07_本季单元点子池与暗线排期.md', label: '本季单元点子池与暗线排期', readOnly: false },
      { pathTemplate: 'PROGRESS.md', label: '全局生产进度日志', readOnly: false },
    ],
    requiresHumanGate: true,
    requiresIsolatedSession: false,
  },
  {
    step: 7,
    stageCode: '6',
    title: '预检与确权归档',
    shortTitle: '预检确权',
    role: '人工 / 运营',
    description: '查验红果预检截图、时间戳与虚拟形象确权证物，完成本集归档闭环。',
    outputTemplate: '确权证物库/归档指南.md',
    mountTemplates: [
      { pathTemplate: '确权证物库/归档指南.md', label: '确权证物归档指南', readOnly: false, optional: true },
    ],
    requiresHumanGate: true,
    requiresIsolatedSession: false,
  },
] as const;

export const ALLOWED_MEDIA_EXTS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.mp4',
  '.wav',
  '.mp3',
  '.pdf',
] as const;

export const TRUSTED_RUNNER_TYPES: readonly TrustedRunnerType[] = [
  'codex',
  'claude',
  'agy',
  'dsh',
  'python',
  'node',
] as const;

export const ALLOWED_PROMPT_PLACEHOLDERS = [
  '{{projectDir}}',
  '{{episodeDir}}',
  '{{promptFile}}',
  '{{prompt}}',
  '{{step}}',
  '{{outputFile}}',
] as const;

export const SSE_MAX_BUFFER_EVENTS = 2000;
export const SSE_HEARTBEAT_MS = 15000;
