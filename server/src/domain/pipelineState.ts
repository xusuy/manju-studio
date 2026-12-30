import { MAX_QA_RETRIES, PIPELINE_STAGES, type EpisodeDetail, type FileReadPayload,
  type MediaAssetItem, type RhythmMode, type ScriptSpec, type StepNumber, type StepSummary } from '@manju/shared';
import { readFile } from './files.js';
import { saveState, type EpisodeState } from './runtimeStore.js';
import { validateScript } from '../validators/scriptValidator.js';
import { validateStoryboard } from '../validators/storyboardValidator.js';
import { validateHappywan } from '../validators/happywanValidator.js';

export interface Episode {
  root:string;
  seasonDir:string;
  episodeDir:string;
  ledger:Record<string,unknown>;
  assets:MediaAssetItem[];
  state:EpisodeState;
  files:FileReadPayload[];
  detail:EpisodeDetail;
}

export function expand(template:string, ep:Pick<Episode,'seasonDir'|'episodeDir'>) {
  return template.replaceAll('{{seasonDir}}',()=>ep.seasonDir).replaceAll('{{episodeDir}}',()=>ep.episodeDir)
    .replaceAll('{{episodeId}}',()=>ep.episodeDir.split('/').at(-1)!);
}

export function qaConclusion(content:string) {
  const matches = [...content.matchAll(/^[-*]\s*\*\*审核结论\*\*\s*[：:]\s*(.+)$/gm)];
  if (matches.length !== 1) return;
  const verdicts = matches[0][1].match(/\b(?:PASS|FAIL)\b/g);
  if (verdicts?.length === 1) return verdicts[0];
}

export const defaultScriptSpec = (episodeNumber?:number):ScriptSpec =>
  episodeNumber !== undefined && episodeNumber >= 4 ? 70 : 90;

export function episodeScriptConfig(state:EpisodeState, episodeNumber?:number) {
  const spec = state.scriptSpec ?? defaultScriptSpec(episodeNumber);
  const rhythmMode = state.rhythmMode ?? 'four_beat';
  return {spec,rhythmMode,configFingerprint:`${spec}:${rhythmMode}`};
}

const SHARED_SERIES_PREFIXES = ['PROGRESS.md', '状态库/', '07_本季单元点子池与暗线排期.md', '规则库/'];

function isSharedSeriesFile(relPath:string) {
  const norm = relPath.replace(/\\/g,'/');
  return SHARED_SERIES_PREFIXES.some(prefix => norm === prefix || norm.startsWith(prefix));
}

export function isHistoricalCompletedEpisode(ep:Episode) {
  const {state,detail,ledger} = ep;
  if (state.step7Archived || detail.postEdit?.finalFilm) return true;
  const ledgerDone = Boolean(state.step6Committed) ||
    (state.step6Committed === undefined &&
      (Number(ledger.当前季数) > detail.seasonNumber ||
        (ledger.当前季数 === detail.seasonNumber && Number(ledger.已完成集数) >= detail.episodeNumber)));
  return Boolean(ledgerDone && detail.postEdit?.draftReady);
}

export function validateEpisode(
  ep:Episode,
  kind:'script'|'storyboard'|'happywan',
  content?:string,
  spec?:ScriptSpec,
  rhythmMode?:RhythmMode,
  options?:{allowHistoricalExempt?:boolean}
) {
  const cfg = episodeScriptConfig(ep.state, ep.detail.episodeNumber);
  const exemptHistorical = Boolean(options?.allowHistoricalExempt) && content === undefined && isHistoricalCompletedEpisode(ep);
  const script = validateScript(kind === 'script' && content !== undefined ? content : ep.files[1].content,
    spec ?? cfg.spec,rhythmMode ?? cfg.rhythmMode);
  if (kind === 'script') {
    if (exemptHistorical && (!script.passed || script.issues.length > 0)) {
      return {
        ...script,
        passed:true,
        issues:[],
        ruleNotes:[
          ...(script.ruleNotes ?? []),
          `已完结历史集自动豁免 ${script.issues.length} 条新规追溯提示（新规仅对未完结新集强校验；如需按新规重修，编辑保存后将自动全量校验）`,
        ],
      };
    }
    return script;
  }
  const board = validateStoryboard(kind === 'storyboard' && content !== undefined ? content : ep.files[3].content,ep.assets,ep.ledger);
  if (kind === 'storyboard') {
    if (exemptHistorical && (!board.passed || board.issues.length > 0)) {
      return {...board,passed:true,issues:[]};
    }
    return board;
  }
  const wan = validateHappywan(content ?? ep.files[4].content,ep.assets,script.extractedLines,board.shots,ep.detail.videoClips);
  if (exemptHistorical && (!wan.passed || wan.gates.some(g => g.status !== 'pass'))) {
    return {
      ...wan,
      passed:true,
      gates:wan.gates.map(g => g.status === 'pass' ? g : {
        ...g,
        status:'pass' as const,
        summary:`已完结历史集豁免追溯校验（原状态：${g.summary}）`,
        details:[],
      }),
    };
  }
  return wan;
}

export function buildSteps(ep:Episode, activeStep?:StepNumber) {
  const {state,files,detail,ledger} = ep;
  const historicalCompleted = isHistoricalCompletedEpisode(ep);
  const cfg = episodeScriptConfig(state, detail.episodeNumber);
  const script = validateScript(files[1].content,cfg.spec,cfg.rhythmMode);
  const board = validateStoryboard(files[3].content,ep.assets,ledger);
  const wan = files[4].exists && validateHappywan(files[4].content,ep.assets,script.extractedLines,board.shots,detail.videoClips);
  const steps:StepSummary[] = [];
  for (const stage of PIPELINE_STAGES) {
    const {step,stageCode,title,shortTitle,role} = stage;
    const file = files[step-1];
    const prevDone = step === 6
      ? (steps[2]?.status === 'completed' || steps[4]?.status === 'completed')
      : (!steps.length || steps.at(-1)?.status === 'completed');
    const item:StepSummary = {step,stageCode,title,shortTitle,role,primaryFileRelPath:file.relPath,fileExists:file.exists,
      validationStatus:'none',gateStatus:'not_applicable',assetReadiness:'not_applicable',badges:[],
      status:prevDone ? 'ready' : 'locked'};
    if (step === 1 || step === 6 || step === 7) {
      const approved = step === 1 ? state.step1Approved && file.exists : step === 6 ? state.step6Committed : state.step7Archived;
      const legacy = step === 1 ? state.step1Approved === undefined && file.exists && files[1].exists
        : step === 6 && state.step6Committed === undefined &&
        (Number(ledger.当前季数) > detail.seasonNumber ||
        (ledger.当前季数 === detail.seasonNumber && Number(ledger.已完成集数) >= detail.episodeNumber));
      item.gateStatus = approved ? 'approved' : legacy ? 'legacy_inferred' : 'pending';
      if (approved || legacy) item.status = 'completed';
      else if (step === 1 ? file.exists : item.status === 'ready') item.status = 'waiting_gate';
      if (step === 7) item.metrics = {evidenceCount:detail.projectSharedEvidences.length,archived:!!state.step7Archived};
    } else if (file.exists) {
      if (step === 3) {
        const result = qaConclusion(file.content);
        item.validationStatus = result === 'PASS' ? 'pass' : result === 'FAIL' ? 'fail' : 'none';
        item.metrics = {qaRejectCount:detail.qaRejectCount};
      } else if (step === 5 && wan) {
        item.assetReadiness = wan.assetReadiness.status;
        item.validationStatus = !wan.passed ? 'fail' : wan.gates.some(g => g.status === 'warn') || item.assetReadiness === 'partial' ? 'warn' : 'pass';
        item.metrics = {taskCount:wan.taskCount,videoClipCount:detail.videoClips.length,...wan.resolutionSummary};
      } else {
        const report = step === 2 ? script : board;
        item.validationStatus = !report.passed ? 'fail' : report.issues.length ? 'warn' : 'pass';
        item.metrics = step === 2 ? {totalChars:script.totalChars,totalDurationSec:script.totalDurationSec} : {shotCount:board.shotCount};
        if (step === 4) item.assetReadiness = board.shots.some(s => s.resolvedAssets.some(a => !a.existsOnDisk)) ? 'missing' : 'ready';
      }
      if (historicalCompleted && step !== 3 && (item.validationStatus === 'fail' || item.validationStatus === 'warn')) {
        item.validationStatus = 'pass';
        item.status = 'completed';
        item.badges.push({tone:'neutral',label:'历史完结豁免'});
      } else {
        item.status = ['pass','warn'].includes(item.validationStatus) ? 'completed' : 'in_progress';
      }
    }
    if (step === 3 && detail.circuitBreakerTripped) {
      item.status = 'blocked_circuit';
      item.gateStatus = 'circuit_blocked';
    }
    if (activeStep === step) item.status = 'in_progress';
    if (item.status === 'locked') item.unlockReason = step === 6 ? '请先完成剧本与独立质检（PASS）' : '请先完成上一步';
    const baseline = state.baselines?.[step] ?? {};
    // 第 6 步的账本全剧共享，只有本集已回写时才算本集产物。
    const hasOutput = file.exists && (step !== 6 || item.status === 'completed');
    const defaultFp = `${defaultScriptSpec(detail.episodeNumber)}:four_beat`;
    if (step >= 2 && step <= 6 && baseline.__settings__ === undefined &&
        (Object.keys(baseline).length || hasOutput) && cfg.configFingerprint !== defaultFp) {
      item.stale = {isStale:true,reason:'剧作规格或节奏模式已变更，请复核',upstreamFile:'剧作规格配置'};
    }
    for (const [rel,hash] of Object.entries(baseline)) {
      if (item.stale) break;
      const settings = rel === '__settings__';
      if (!settings && step === 6 && item.status === 'completed' && isSharedSeriesFile(rel)) continue;
      if (!settings && historicalCompleted && item.status === 'completed' && activeStep !== step) continue;
      if (settings ? step >= 2 && step <= 6 && cfg.configFingerprint !== hash : readFile(ep.root,rel).sha256 !== hash) {
        item.stale = {isStale:true,reason:settings ? '剧作规格已变化，请复核' : '上游文件已变化，请复核',upstreamFile:rel};
        break;
      }
    }
    if (item.stale) item.badges.push({tone:'warn',label:'待复核'});
    steps.push(item);
  }
  return steps;
}

export function stepBaseline(ep:Episode, step:StepNumber) {
  const {state, files, detail} = ep;
  const upstream = step === 6 ? PIPELINE_STAGES[5].mountTemplates.slice(1).map(m => expand(m.pathTemplate,ep))
    : step === 1 ? [files[0].relPath]
    : step === 4 || step === 5 ? [files[1].relPath,files[step-2].relPath] : [files[step-2].relPath];
  const baseline = Object.fromEntries(upstream.map(rel => [rel,readFile(ep.root,rel).sha256]));
  if (step >= 2 && step <= 6) baseline.__settings__ = episodeScriptConfig(state, detail.episodeNumber).configFingerprint;
  return baseline;
}

export function recordStep(ep:Episode, step:StepNumber, baseline=stepBaseline(ep,step)) {
  const {state,files,detail}=ep;
  (state.baselines ??= {})[step] = baseline;
  if (step === 3) {
    const report = readFile(ep.root,files[2].relPath);
    const hashes = state.rejectedHashes ??= [];
    if (qaConclusion(report.content) === 'FAIL' && !hashes.includes(report.sha256)) {
      hashes.push(report.sha256);
      state.qaRejectCount = (state.qaRejectCount ?? 0)+1;
      state.circuitBreakerOverridden = false;
    }
  }
  saveState(detail.projectId,detail.episodeKey,state);
}

export const circuitBlocked = (state:EpisodeState) => (state.qaRejectCount ?? 0) > MAX_QA_RETRIES && !state.circuitBreakerOverridden;
