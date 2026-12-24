import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { PIPELINE_STAGES, SSE_HEARTBEAT_MS, SSE_MAX_BUFFER_EVENTS, type AgentRunRecord,
  type AgentStreamEvent, type StartAgentRunReq } from '@manju/shared';
import { ApiError, found, requireInput } from '../errors.js';
import { getEpisode } from '../domain/projectScanner.js';
import { assembleMount } from '../domain/mountAssembler.js';
import { getProfiles, recoverRuns, saveRun } from '../domain/runtimeStore.js';
import { recordStep } from '../domain/pipelineState.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { requireIsolatedSession, runCli, type CliResult } from './cliAdapter.js';
import { dryRun } from './dryRunAdapter.js';

type WithoutId<T> = T extends unknown ? Omit<T,'id'> : never;

class EventStream {
  private events:AgentStreamEvent[] = [];
  private clients = new Set<Response>();
  private seq = 0;
  private send(res:Response,event:AgentStreamEvent) {
    res.write('id: '+event.id+'\nevent: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
    if (event.type==='done') res.end();
  }
  emit(message:WithoutId<AgentStreamEvent>) {
    const event = {...message,id:++this.seq};
    this.events.push(event);
    if (this.events.length>SSE_MAX_BUFFER_EVENTS) this.events.shift();
    for (const client of this.clients) this.send(client,event);
  }
  subscribe(res:Response,last:number) {
    res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
    res.flushHeaders();
    for (const event of this.events) if (event.id>last) this.send(res,event);
    if (this.events.at(-1)?.type==='done') { if (!res.writableEnded) res.end(); return; }
    this.clients.add(res);
    const timer = setInterval(()=>res.write(': ping\n\n'),SSE_HEARTBEAT_MS);
    res.once('close',()=>{clearInterval(timer);this.clients.delete(res);});
  }
}

export class Runner {
  readonly records = recoverRuns();
  readonly streams = new Map<string,EventStream>();
  private running = new Map<string,{stop:()=>void;done:Promise<void>}>();
  active() { return [...this.running.keys()].map(id=>this.records.get(id)!); }

  async cancel(id:string) {
    const current = found(this.running.get(id));
    current.stop();
    await current.done;
    return {runId:id,status:this.records.get(id)!.status};
  }

  start(input:StartAgentRunReq) {
    const {projectId,seasonId,episodeId,mode,step,profileId,userInstruction} = input;
    const stage = PIPELINE_STAGES.find(s=>s.step===step);
    requireInput(stage && (mode==='dry-run' || mode==='cli') && (userInstruction===undefined || typeof userInstruction==='string'));
    const ep = getEpisode(projectId,seasonId,episodeId);
    const {episodeKey,steps,circuitBreakerTripped} = ep.detail;
    if (this.active().some(r=>r.projectId===projectId && r.episodeKey===episodeKey))
      throw new ApiError(409,'RUN_ALREADY_ACTIVE','本集已有任务运行中');
    if (step===2 && steps[0].status!=='completed') throw new ApiError(409,'BEAT_APPROVAL_REQUIRED','请先拍板节拍表');
    if ((step===2 || step===3) && circuitBreakerTripped) throw new ApiError(409,'CIRCUIT_BREAKER_TRIPPED','质检已熔断');
    if (steps[step-1].status==='locked') throw new ApiError(409,'STEP_GATE_BLOCKED','请先完成上一步');
    const profile = mode==='cli' ? found(getProfiles().find(p=>p.id===profileId && p.enabled)) : undefined;
    if (profile && stage.requiresIsolatedSession) requireIsolatedSession(profile);
    const plan = assembleMount(ep,step);
    const prompt = [stage.role,...(step <= 2 ? [] : [stage.description]),'仅使用以下挂载文件，禁止改写规则库与 AGENTS.md。',
      ...plan.files.map(f=>f.relPath+(f.readOnly?'（只读）':'')),...plan.extraNotes,'输出：'+plan.outputRelPath,userInstruction].join('\n');
    const runId = randomUUID();
    const startedAt = new Date().toISOString();
    const meta = {runId,mode,step,stageCode:stage.stageCode,nonSandboxedCli:mode==='cli',startedAt};
    const record:AgentRunRecord = {...meta,projectId,seasonId,episodeId,episodeKey,profileId,status:'running'};
    const stream = new EventStream();
    const abort = new AbortController();
    const output = (type:'stdout'|'stderr',chunk:string)=>stream.emit({type,data:{chunk,ts:new Date().toISOString()}});
    stream.emit({type:'meta',data:meta});
    stream.emit({type:'mount',data:plan});
    stream.emit({type:'prompt',data:{content:prompt,truncated:false}});
    if (profile) saveRun(record);
    const execute = async ():Promise<CliResult|void>=>{
      if (!profile) return dryRun(ep,step,abort.signal,chunk=>output('stdout',chunk),
        (kind,report)=>stream.emit({type:'validation',data:{kind,report}}));
      const cli = runCli(ep,step,runId,profile,prompt,output);
      stopChild = cli.stop;
      const result = await cli.done;
      record.exitCode = result.exitCode;
      record.readonlyAuditViolation = result.readonlyAuditViolation;
      if (result.readonlyAuditViolation.length) output('stderr','只读文件发生变更：'+result.readonlyAuditViolation.join('、'));
      if (!abort.signal.aborted && step>=2 && step<=5) {
        await withProjectLock(projectId,()=>{
          const current = getEpisode(projectId,seasonId,episodeId);
          if (current.files[step-1].sha256 !== ep.files[step-1].sha256) recordStep(current,step);
        });
      }
      return result;
    };
    let stopChild:(()=>void)|undefined;
    const finish = async () => {
      let status:'completed'|'failed'|'cancelled' = 'completed';
      try {
        const result = await execute();
        if (abort.signal.aborted) status='cancelled';
        else if (result && (result.error || result.exitCode!==0)) throw new Error(result.error ?? '退出码 '+result.exitCode);
      } catch (err) {
        status='failed';
        record.errorMessage = String(err);
        stream.emit({type:'error',data:{code:'INTERNAL_ERROR',message:record.errorMessage}});
      }
      record.status = status;
      record.endedAt = new Date().toISOString();
      const durationMs = record.durationMs = Date.now()-Date.parse(startedAt);
      this.running.delete(runId);
      if (profile) saveRun(record);
      stream.emit({type:'done',data:{status,durationMs,exitCode:record.exitCode,readonlyAuditViolation:record.readonlyAuditViolation}});
    };
    this.records.set(runId,record);
    this.streams.set(runId,stream);
    const done = finish();
    this.running.set(runId,{stop:()=>{stopChild?.();abort.abort();},done});
    return {runId,status:'running'};
  }
}
