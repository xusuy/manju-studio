import fs from 'node:fs';
import path from 'node:path';
import type { AgentProfile, AgentRunRecord, AutopilotBatchRecord, AutopilotState, RhythmMode, ScriptSpec, StepNumber } from '@manju/shared';
import { DATA_ROOT } from '../config.js';
import { buildAutoProfiles } from '../agents/cliAdapter.js';
import { checkSegment, projectRoot } from '../security/pathGuard.js';

export interface EpisodeState {
  rhythmMode?: RhythmMode;
  scriptSpec?: ScriptSpec;
  step1Approved?: boolean;
  step6Committed?: boolean;
  ledgerScriptSha256?: string;
  step1AutoApprovedBatchId?: string;
  step7Archived?: boolean;
  qaRejectCount?: number;
  rejectedHashes?: string[];
  circuitBreakerOverridden?: boolean;
  baselines?: Partial<Record<StepNumber, Record<string, string>>>;
  history?: { at: string; action: string; batchId?: string; note?: string }[];
}

const projects = path.join(DATA_ROOT, 'projects');
const profiles = path.join(DATA_ROOT, 'agent-profiles.json');

function atomicWrite(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2), {flag: 'w'});
  fs.renameSync(file + '.tmp', file);
}

function stateFile(id: string) {
  projectRoot(id);
  checkSegment(id);
  return path.join(projects, id, 'state.json');
}

function autopilotFile(id:string) {
  projectRoot(id);
  checkSegment(id);
  return path.join(projects,id,'autopilot.json');
}

function autopilotBatchesFile(id:string) {
  projectRoot(id);
  checkSegment(id);
  return path.join(projects,id,'autopilot-batches.json');
}

export function readAutopilotState(id:string):AutopilotState | undefined {
  const file = autopilotFile(id);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file,'utf8'));
}

export function saveAutopilotState(id:string,state:AutopilotState) {
  atomicWrite(autopilotFile(id),state);
}

export function readAutopilotBatches(id:string):AutopilotBatchRecord[] {
  const file = autopilotBatchesFile(id);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file,'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveAutopilotBatches(id:string,batches:AutopilotBatchRecord[]) {
  atomicWrite(autopilotBatchesFile(id),batches.slice(0,100));
}

export function readState(id: string): Record<string, EpisodeState> {
  const file = stateFile(id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
}
export function saveState(id: string, key: string, state: EpisodeState) {
  atomicWrite(stateFile(id), { ...readState(id), [key]: state });
}
export function getProfiles(): AgentProfile[] {
  if (!fs.existsSync(profiles)) return buildAutoProfiles();
  const saved: AgentProfile[] = JSON.parse(fs.readFileSync(profiles, 'utf8'));
  const fresh = buildAutoProfiles();
  let result = saved;
  const needsAgyFix = result.some(p => p.id === 'ai-neon-high' && p.autoConfigured && p.runnerType === 'agy' &&
    (p.promptMode === 'file' || !p.argsTemplate.includes('--disable-slash-commands')));
  if (needsAgyFix) {
    const freshAgy = fresh.find(p => p.id === 'ai-neon-high');
    if (freshAgy) {
      result = result.map(p => (p.id === 'ai-neon-high' && p.autoConfigured && p.runnerType === 'agy' &&
        (p.promptMode === 'file' || !p.argsTemplate.includes('--disable-slash-commands')))
        ? { ...freshAgy, enabled: p.enabled && Boolean(freshAgy.resolvedPath) }
        : p);
    }
  }
  const hasAuto = result.some(p => p.autoConfigured);
  const hasPostEdit = result.some(p => p.role === 'post_edit' || p.id === 'ai-codex-post-edit');
  if (hasAuto && !hasPostEdit) {
    const freshPostEdit = fresh.find(p => p.id === 'ai-codex-post-edit');
    if (freshPostEdit) result = [...result, freshPostEdit];
  } else {
    result = result.map(p => (p.id === 'ai-codex-post-edit' && p.autoConfigured && (p.timeoutSec ?? 0) < 1800)
      ? { ...p, timeoutSec: 1800 }
      : p);
  }
  const hasDsh = result.some(p => p.runnerType === 'dsh' || p.id === 'ai-dsh-workbuddy');
  const freshDsh = fresh.find(p => p.id === 'ai-dsh-workbuddy');
  if (hasAuto && !hasDsh) {
    if (freshDsh) result = [...result, freshDsh];
  } else if (freshDsh?.resolvedPath) {
    result = result.map(p => (p.id === 'ai-dsh-workbuddy' && p.autoConfigured && p.resolvedPath !== freshDsh.resolvedPath)
      ? { ...p, resolvedPath: freshDsh.resolvedPath }
      : p);
  }
  return result;
}
export const saveProfiles = (data: AgentProfile[]) => atomicWrite(profiles, data);

export function saveRun(run: AgentRunRecord) {
  checkSegment(run.projectId);
  checkSegment(run.runId);
  atomicWrite(path.join(projects, run.projectId, 'runs', run.runId + '.json'), run);
}

export function recoverRuns() {
  const records = new Map<string, AgentRunRecord>();
  if (!fs.existsSync(projects)) return records;
  for (const dir of fs.readdirSync(projects, {withFileTypes: true})) {
    if (!dir.isDirectory()) continue;
    const folder = path.join(projects, dir.name, 'runs');
    if (!fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const entry of fs.readdirSync(folder, {withFileTypes: true})) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const file = path.join(folder, entry.name);
      const run: AgentRunRecord = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (run.status === 'running') {
        run.status = 'interrupted';
        run.endedAt = new Date().toISOString();
        atomicWrite(file, run);
      }
      records.set(run.runId, run);
    }
  }
  return records;
}
