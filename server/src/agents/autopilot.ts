import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { MAX_QA_RETRIES, PIPELINE_STAGES, SSE_HEARTBEAT_MS, type AgentRunRecord, type AutopilotBatchConfig,
  type AutopilotBatchEpisodeSummary, type AutopilotBatchRecord, type AutopilotCapabilityCheck,
  type AutopilotEpisodeState, type AutopilotHistoryPage, type AutopilotSlotKey, type AutopilotState,
  type EpisodeDetail, type HappyWanValidationReport, type MissionControlSnapshot, type MissionControlTaskItem,
  type RecoverInterruptedRunResult, type StartAgentRunReq, type StartAutopilotReq,
  type StoryboardValidationReport } from '@manju/shared';
import { ApiError, found, requireInput } from '../errors.js';
import { projectRoot, resolveSafeProjectPath } from '../security/pathGuard.js';
import { getProfiles, readAutopilotBatches, readAutopilotState, saveAutopilotBatches, saveAutopilotState, saveRun } from '../domain/runtimeStore.js';
import { getEpisode, scanProject } from '../domain/projectScanner.js';
import { createEpisode } from '../domain/projectScaffolder.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { qaConclusion, recordStep, validateEpisode, type Episode } from '../domain/pipelineState.js';
import { parseVoiceSeedCharacter } from '../domain/voiceExtractor.js';
import { collectProjectAssets, keyConfigured, prepareAutoHappywanJob, recoverHappywanJob, taskAssets, voiceLabel } from './happywanRunner.js';
import { hasApimartImageFallback } from './apimartImageRunner.js';
import { maxConcurrency, Runner, type RunnerChange } from './runner.js';

type Task = Pick<StartAgentRunReq,'step'|'taskKind'|'targetAssetRef'|'happywanTaskNo'>;
type Work = AutopilotEpisodeState & {
  qaScriptHash?:string;
  unchangedCount?:number;
  postStartedAt?:string;
  retryAfter?:number;
  retryStep?:Task['step']; // 旧批次加载时迁入 pendingRetrySteps
};
type HistoryQuery = Partial<Record<'cursor'|'limit'|'days'|'seasonId'|'episodeKey'|'batchId'|'status'|'q',string|number>>;
const now = ()=>new Date().toISOString();

function mergeIntervalsMs(runs:AgentRunRecord[]) {
  const intervals = runs
    .map(r => {
      const s = Date.parse(r.startedAt);
      const e = r.endedAt ? Date.parse(r.endedAt) : r.durationMs ? s + r.durationMs : Date.now();
      return Number.isFinite(s) && Number.isFinite(e) && e > s ? [s, e] as [number, number] : null;
    })
    .filter((v): v is [number, number] => v !== null)
    .sort((a, b) => a[0] - b[0]);
  if (!intervals.length) return 0;
  let total = 0;
  let [curS, curE] = intervals[0];
  for (let i = 1; i < intervals.length; i++) {
    const [ns, ne] = intervals[i];
    if (ns <= curE) curE = Math.max(curE, ne);
    else { total += curE - curS; curS = ns; curE = ne; }
  }
  return total + (curE - curS);
}
const runnable = (w:Work)=>w.status==='running' || w.status==='queued';
const taskKey = (t:Task)=>t.targetAssetRef ?? (t.happywanTaskNo ? 'video:'+t.happywanTaskNo :
  t.taskKind==='post_edit' ? 'postEdit' : 'step:'+t.step);
const cents = (credits:number)=>Math.round(credits*100);
const busy = (e:unknown)=>e instanceof ApiError && e.code==='RUN_ALREADY_ACTIVE';
const errMsg = (e:unknown)=>(e instanceof Error ? e.message : String(e)).replace(/^Error:\s*/i,'').trim() || '未知错误';
const isConfirmedCloudFailed = (r?:AgentRunRecord)=>Boolean(r && (r.remoteTerminalStatus==='failed' || r.remoteTerminalStatus==='cancelled'));
const isPickupRun = (r?:Pick<AgentRunRecord,'taskKind'|'targetAssetRef'>)=>Boolean(r && r.taskKind==='video_gen' && r.targetAssetRef?.startsWith('补镜'));

function markPending(w:Work,step:number) {
  const pending=w.pendingRetrySteps ??= [];
  if (!pending.includes(step)) pending.push(step);
}

function work({episodeKey,seasonId,episodeId,episodeNumber,title}:EpisodeDetail):Work {
  return {episodeKey,seasonId,episodeId,episodeNumber,title,status:'queued',currentStageLabel:'等待调度',
    spentCreditsCents:0,ledgerDone:false,postEditDone:false,qaAttempts:0,retryMap:{},updatedAt:now()};
}

function describe(t:Task) {
  let taskCategory:AutopilotSlotKey = 'text';
  let taskLabel:string = PIPELINE_STAGES[t.step-1].shortTitle;
  let targetNodeId = t.step===1 ? 'beat' : t.step===4 ? 'shot:__empty__' :
    t.step===5 ? 'prompt:'+(t.happywanTaskNo ?? '__empty__') : 'script-qa';
  if (t.taskKind==='video_gen') {
    taskCategory='video';
    taskLabel=t.targetAssetRef?.startsWith('补镜') ? t.targetAssetRef : '生片 · 任务'+t.happywanTaskNo;
    targetNodeId='video:'+(t.happywanTaskNo ?? '01');
  } else if (t.taskKind==='image_gen') {
    taskCategory='image';
    taskLabel='补图 · '+(t.targetAssetRef ?? '视觉资产');
    targetNodeId='shot:__empty__';
  } else if (t.taskKind==='post_edit') {
    taskCategory='postEdit';
    taskLabel='剪映预装';
    targetNodeId='archive';
  } else if (t.step===6) {
    taskCategory='ledger';
    targetNodeId='archive';
  }
  return {taskCategory,taskLabel,targetNodeId};
}

export class AutopilotManager {
  private states = new Map<string,AutopilotState>();
  private queued = new Map<string,Map<string,MissionControlTaskItem>>();
  private preparing = new Map<string,symbol>();
  private ticks = new Set<string>();
  private clients = new Map<string,Set<Response>>();
  private broadcasts = new Set<string>();
  private capabilities = new Map<string,AutopilotCapabilityCheck>();

  constructor(private runner:Runner,projects:string[]=[]) {
    for (const id of projects) this.load(id);
    runner.onChange(event=>this.changed(event));
  }

  private load(id:string) {
    const cached=this.states.get(id);
    if (cached) return cached;
    const state:AutopilotState = readAutopilotState(id) ?? {projectId:id,batchId:null,seasonId:'',status:'idle',
      config:null,updatedAt:now(),batchSpentCreditsCents:0,episodes:[],reservations:{}};
    this.states.set(id,state);
    let changed=false;
    if (state.status==='running' || state.status==='paused') {
      // recoverRuns 在订阅前把运行中的任务标为 interrupted，只核对本批每步最后一次执行。
      for (const w of state.episodes as Work[]) {
        if (w.retryStep) {
          markPending(w,w.retryStep);
          delete w.retryStep;
          changed=true;
        }
        const latest=new Map<number,AgentRunRecord>();
        for (const r of this.runner.records.values()) {
          if (r.projectId!==id || r.batchId!==state.batchId || r.episodeKey!==w.episodeKey ||
              r.taskKind!=='general' || r.mode!=='cli' || r.source!=='autopilot') continue;
          const previous=latest.get(r.step);
          if (!previous || r.startedAt>previous.startedAt) latest.set(r.step,r);
        }
        for (const r of latest.values()) {
          if (r.status==='interrupted' || r.status==='failed' || r.status==='cancelled') {
            markPending(w,r.step);
            changed=true;
          }
        }
      }
    }
    if (state.status==='running') {
      state.status='paused';
      state.pauseReason='服务已重启，请核对中断任务后续跑';
      changed=true;
    }
    if (changed) this.save(state);
    return state;
  }

  private buildBatchRecord(s:AutopilotState,statusOverride?:AutopilotBatchRecord['status']):AutopilotBatchRecord|null {
    if (!s.batchId) return null;
    const batchRuns=[...this.runner.records.values()].filter(r=>r.projectId===s.projectId && r.batchId===s.batchId);
    const startedAt=s.startedAt ?? batchRuns.map(r=>r.startedAt).sort()[0] ?? s.updatedAt;
    const status=statusOverride ?? s.status;
    const terminal=status==='completed' || status==='failed' || status==='stopped' || status==='idle';
    const endedAt=terminal ? (batchRuns.map(r=>r.endedAt).filter(Boolean).sort().at(-1) ?? s.updatedAt) : undefined;
    const episodes:AutopilotBatchEpisodeSummary[]=s.episodes.map(ep=>{
      const epRuns=batchRuns.filter(r=>r.episodeKey===ep.episodeKey);
      return {
        episodeKey:ep.episodeKey,seasonId:ep.seasonId,episodeId:ep.episodeId,
        episodeNumber:ep.episodeNumber,title:ep.title,status:ep.status,
        spentCreditsCents:ep.spentCreditsCents,ledgerDone:ep.ledgerDone,postEditDone:ep.postEditDone,
        lastError:ep.lastError,taskCount:epRuns.length,
        completedTaskCount:epRuns.filter(r=>r.status==='completed').length,
        failedTaskCount:epRuns.filter(r=>r.status==='failed').length,
        durationMs:mergeIntervalsMs(epRuns),
      };
    });
    const runDuration=mergeIntervalsMs(batchRuns);
    const wallDuration=startedAt ? Math.max(0,(endedAt ? Date.parse(endedAt) : Date.now())-Date.parse(startedAt)) : 0;
    return {
      batchId:s.batchId,projectId:s.projectId,seasonId:s.seasonId,status,
      pauseReason:s.pauseReason,config:s.config,startedAt,endedAt,updatedAt:s.updatedAt,
      durationMs:runDuration || wallDuration,
      batchSpentCreditsCents:s.batchSpentCreditsCents,
      totalTasks:batchRuns.length,
      completedTasks:batchRuns.filter(r=>r.status==='completed').length,
      failedTasks:batchRuns.filter(r=>r.status==='failed').length,
      episodes,
    };
  }

  private archiveBatch(s:AutopilotState,statusOverride?:AutopilotBatchRecord['status']) {
    const rec=this.buildBatchRecord(s,statusOverride);
    if (!rec) return;
    const list=readAutopilotBatches(s.projectId).filter(b=>b.batchId!==rec.batchId);
    list.unshift(rec);
    list.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
    saveAutopilotBatches(s.projectId,list);
  }

  private save(s:AutopilotState,statusOverride?:AutopilotBatchRecord['status']) {
    s.updatedAt=now();
    saveAutopilotState(s.projectId,s);
    if (s.batchId) this.archiveBatch(s,statusOverride);
    this.broadcast(s.projectId);
  }

  checkCapabilities(id:string):AutopilotCapabilityCheck {
    const root=projectRoot(id);
    const profiles=getProfiles().filter(p=>p.enabled && (!p.autoConfigured ||
      (p.resolvedPath && fs.statSync(p.resolvedPath,{throwIfNoEntry:false})?.isFile())));
    const script=(name:string)=>fs.lstatSync(resolveSafeProjectPath(root,'工具/'+name+'.py'),{throwIfNoEntry:false})?.isFile()===true;
    const hasTextRunner=profiles.some(p=>p.runnerType==='dsh' || p.runnerType==='agy');
    const hasQaRunner=profiles.some(p=>p.runnerType==='agy' || p.role==='qa');
    const hasImageRunner=profiles.some(p=>p.runnerType==='codex' && p.role!=='post_edit') || hasApimartImageFallback(root);
    const hasPostEditRunner=profiles.some(p=>p.runnerType==='dsh' || (p.runnerType==='codex' && p.role==='post_edit'));
    const hasHappywanScript=script('HappyWan视频生成客户端');
    const hasHappywanKey=keyConfigured(root);
    const hasJianyingBuilder=script('剪映草稿构建工具');
    const warnings:string[]=[];
    if (!hasTextRunner) warnings.push('未启用 DSH WorkBuddy 主创作执行器');
    if (!hasQaRunner) warnings.push('未启用 Gemini（agy）节拍与剧本质检执行器');
    if (!hasImageRunner) warnings.push('未启用 Codex 补图执行器');
    if (!hasPostEditRunner) warnings.push('未启用 DSH / Codex 后期剪辑执行器');
    if (!hasHappywanScript) warnings.push('缺少工具/HappyWan视频生成客户端.py');
    if (!hasHappywanKey) warnings.push('未配置 HappyWan 密钥');
    if (!hasJianyingBuilder) warnings.push('缺少工具/剪映草稿构建工具.py');
    const result={ready:!warnings.length,hasTextRunner,hasImageRunner,hasPostEditRunner,
      hasHappywanScript,hasHappywanKey,hasJianyingBuilder,warnings};
    this.capabilities.set(id,result);
    return result;
  }

  private syncLimits() {
    const limits={...maxConcurrency};
    for (const s of this.states.values()) {
      if (s.status!=='running' || !s.config) continue;
      for (const k of Object.keys(limits) as AutopilotSlotKey[]) limits[k]=Math.min(limits[k],s.config.concurrency[k]);
    }
    this.runner.setConcurrencyLimits(limits);
    for (const s of this.states.values()) if (s.status==='running') this.scheduleTick(s.projectId);
  }

  start(id:string,req:StartAutopilotReq) {
    const prior=this.load(id);
    if (prior.status==='running' || prior.status==='paused')
      throw new ApiError(409,'RUN_ALREADY_ACTIVE','已有批次，请先续跑或停止');
    requireInput(req && (req.mode==='single_episode' || req.mode==='until_episode'),'请选择生产模式');
    const {detail,episodes}=scanProject(id);
    const season=found(detail.seasons.find(v=>v.seasonId===req.seasonId));
    const list=episodes.filter(ep=>ep.detail.seasonId===season.seasonId);
    const createNext=req.startEpisodeId==='__next__';
    const baseEp=found(createNext || req.startEpisodeId===undefined
      ? list.at(-1)
      : list.find(ep=>ep.detail.episodeId===req.startEpisodeId));
    const start=createNext ? baseEp.detail.episodeNumber+1 : baseEp.detail.episodeNumber;
    const target=req.mode==='single_episode' ? start : req.targetEpisodeNumber ??
      (season.seasonNumber===detail.currentSeason ? Number(detail.ledgerSummary?.目标集数) : NaN);
    requireInput(Number.isSafeInteger(target) && target>=start,'请指定本季明确的结束集号');
    const {videoResolutionPolicy='from_prompt',postEditMode='full',maxEpisodeCredits=null,maxBatchCredits=null}=req;
    requireInput(['from_prompt','480p','720p'].includes(videoResolutionPolicy) && ['full','rough_only'].includes(postEditMode));
    for (const n of [maxEpisodeCredits,maxBatchCredits])
      requireInput(n===null || (typeof n==='number' && Number.isSafeInteger(cents(n)) && cents(n)>0),'积分上限必须为正数或不限');
    const concurrency={...maxConcurrency,...req.concurrency};
    for (const key of Object.keys(concurrency) as AutopilotSlotKey[])
      requireInput(Number.isInteger(concurrency[key]) && concurrency[key]>0 && concurrency[key]<=maxConcurrency[key],'并发数超出安全上限');
    const caps=this.checkCapabilities(id);
    requireInput(caps.ready,caps.warnings.join('，'));
    const firstDetail=createNext
      ? createEpisode(id,season.seasonId,false,undefined,true)
      : baseEp.detail;
    const config:AutopilotBatchConfig={seasonId:season.seasonId,mode:req.mode,startEpisodeNumber:start,
      targetEpisodeNumber:target,maxBatchCredits,maxEpisodeCredits,videoResolutionPolicy,postEditMode,concurrency};
    const firstWork=work(firstDetail);
    const prevPending=prior.episodes.find(e=>e.episodeKey===firstDetail.episodeKey)?.pendingRetrySteps;
    if (prevPending?.length) firstWork.pendingRetrySteps=[...prevPending];
    const s:AutopilotState={projectId:id,batchId:randomUUID(),seasonId:season.seasonId,status:'running',
      startedAt:now(),updatedAt:now(),config,episodes:[firstWork],batchSpentCreditsCents:0,reservations:{}};
    this.states.set(id,s);
    this.queued.delete(id);
    this.save(s);
    this.syncLimits();
    return s;
  }

  private invalidate(s:AutopilotState,w?:Work) {
    for (const key of this.preparing.keys())
      if (key.startsWith(s.batchId+':'+(w ? w.episodeKey+':' : ''))) this.preparing.delete(key);
  }

  pause(id:string) {
    const s=this.load(id);
    requireInput(s.status==='running','没有运行中的批次');
    s.status='paused';
    s.pauseReason='已手动暂停';
    this.invalidate(s);
    this.save(s);
    this.syncLimits();
    return s;
  }

  resume(id:string) {
    const s=this.load(id);
    requireInput(s.status==='paused' && s.config && s.batchId,'没有可续跑的批次');
    const caps=this.checkCapabilities(id);
    requireInput(caps.ready,caps.warnings.join('，'));
    s.status='running';
    s.pauseReason=undefined;
    this.save(s);
    this.syncLimits();
    return s;
  }

  async stop(id:string,cancelRunning=false) {
    const s=this.load(id);
    requireInput(s.status==='running' || s.status==='paused','没有可停止的批次');
    this.invalidate(s);
    s.status='idle';
    s.pauseReason=undefined;
    for (const w of s.episodes) if (w.status!=='completed' && w.status!=='skipped') w.status='cancelled';
    this.queued.delete(id);
    this.save(s,'stopped');
    this.syncLimits();
    if (cancelRunning) await Promise.all(this.runner.active().filter(r=>r.projectId===id && r.batchId===s.batchId)
      .map(r=>this.runner.cancel(r.runId)));
    return s;
  }

  retryEpisode(id:string,key:string) {
    const s=this.load(id);
    const w:Work=found(s.episodes.find(e=>e.episodeKey===key));
    requireInput(w.status==='paused_error' || w.status==='paused_budget','该集没有待处理的异常');
    this.invalidate(s,w);
    // 若先前被锁成 uncertain 的占款已由云端确认为终止失败（未出片、未计费），重试时自动释放占款
    for (const res of Object.values(s.reservations)) {
      if (res.episodeKey!==w.episodeKey || res.status!=='uncertain' || !res.runId) continue;
      const rec=this.runner.records.get(res.runId);
      if (isConfirmedCloudFailed(rec)) {
        res.status='released';
        res.updatedAt=now();
        s.batchSpentCreditsCents=Math.max(0,s.batchSpentCreditsCents-res.creditsCents);
        w.spentCreditsCents=Math.max(0,w.spentCreditsCents-res.creditsCents);
      }
    }
    w.status='queued';
    w.lastError=w.waitingReason=undefined;
    w.retryAfter=undefined;
    w.retryMap={};
    w.updatedAt=now();
    const shouldResume = s.status==='paused' && Boolean(s.config && s.batchId) && this.checkCapabilities(id).ready;
    if (shouldResume) {
      s.status='running';
      s.pauseReason=undefined;
    }
    this.save(s);
    if (shouldResume) this.syncLimits();
    else this.scheduleTick(id);
    return s;
  }

  skipEpisode(id:string,key:string) {
    const s=this.load(id);
    const w=found(s.episodes.find(e=>e.episodeKey===key));
    requireInput((s.status==='running' || s.status==='paused') && w.status!=='completed','无法跳过该集');
    this.invalidate(s,w);
    w.status='skipped';
    w.updatedAt=now();
    this.save(s);
    this.scheduleTick(id);
    return s;
  }

  private videoRecord(id:string,w:Work,taskNo:string) {
    return [...this.runner.records.values()].find(r=>r.projectId===id && r.episodeKey===w.episodeKey &&
      r.taskKind==='video_gen' && !isPickupRun(r) && r.mode==='cli' && r.happywanTaskNo===taskNo && !isConfirmedCloudFailed(r) &&
      (r.remoteTaskId || r.source==='autopilot' ||
        r.status==='running' || r.status==='interrupted' || r.status==='failed' || r.status==='cancelled'));
  }

  private live(s:AutopilotState,w:Work) {
    return this.states.get(s.projectId)===s && s.status==='running' && runnable(w) &&
      !this.runner.active().some(r=>r.projectId===s.projectId && r.episodeKey===w.episodeKey && r.batchId!==s.batchId);
  }

  private block(s:AutopilotState,w:Work,message:string,budget=false,stageLabel?:string) {
    this.invalidate(s,w);
    w.status=budget ? 'paused_budget' : 'paused_error';
    if (stageLabel) w.currentStageLabel=stageLabel;
    w.waitingReason=w.lastError=message;
    w.updatedAt=now();
  }

  private failure(s:AutopilotState,w:Work,key:string,message:string,stageLabel?:string) {
    if (w.retryMap[key]) return this.block(s,w,message,false,stageLabel);
    w.retryMap[key]=1;
    w.retryAfter=Date.now()+1500;
    w.waitingReason='等待重试：'+message;
    setTimeout(()=>{if (this.live(s,w)) this.scheduleTick(s.projectId);},1500).unref();
  }

  private changed({kind,record:r}:RunnerChange) {
    if (kind==='progress') { this.broadcast(r.projectId); return; }
    for (const id of this.clients.keys()) this.broadcast(id);
    if (kind==='started') {
      if (r.source!=='autopilot') {
        const s=this.states.get(r.projectId);
        const w=s?.episodes.find(v=>v.episodeKey===r.episodeKey);
        if (s && w) this.invalidate(s,w);
      }
      return;
    }
    const s=this.states.get(r.projectId);
    if (s && r.batchId && s.batchId===r.batchId && r.source==='autopilot') {
      const w:Work|undefined=s.episodes.find(v=>v.episodeKey===r.episodeKey);
      if (w && (runnable(w) || w.status==='paused_error' || w.status==='paused_budget' || r.taskKind==='video_gen')) {
        if (r.taskKind==='general' && r.mode==='cli') {
          if (r.status==='completed') w.pendingRetrySteps=w.pendingRetrySteps?.filter(step=>step!==r.step);
          else markPending(w,r.step);
        }
        if (r.taskKind==='video_gen') this.reconcileVideo(s,w,r);
        else if (runnable(w) && r.status!=='completed') {
          const reason=r.errorMessage ?? '任务中断';
          if (r.readonlyAuditViolation?.length || r.status==='cancelled') this.block(s,w,reason);
          else this.failure(s,w,taskKey(r),reason);
        }
        this.save(s);
      }
    }
    for (const state of this.states.values()) if (state.status==='running') this.scheduleTick(state.projectId);
  }

  private reconcileVideo(s:AutopilotState,w:Work,r:AgentRunRecord) {
    const reservation=s.reservations[w.episodeKey+':video:'+r.happywanTaskNo];
    if (!reservation || (reservation.runId && reservation.runId!==r.runId)) return;
    const taskTag = '任务 ' + r.happywanTaskNo;
    const stageLabel = '生片 · 任务' + r.happywanTaskNo;
    reservation.remoteTaskId=r.remoteTaskId;
    reservation.updatedAt=now();
    if (r.status==='completed') {
      reservation.status='committed';
      return;
    }
    if (isConfirmedCloudFailed(r)) {
      if (reservation.status!=='released') {
        reservation.status='released';
        s.batchSpentCreditsCents=Math.max(0,s.batchSpentCreditsCents-reservation.creditsCents);
        w.spentCreditsCents=Math.max(0,w.spentCreditsCents-reservation.creditsCents);
      }
      if (runnable(w)) {
        const detail = errMsg(r.errorMessage || '云端任务已终止');
        const msg = detail.includes(taskTag) || detail.includes('任务'+r.happywanTaskNo) ? detail : `${taskTag} ${detail}`;
        this.block(s,w,msg,false,stageLabel);
      }
      return;
    }
    reservation.status='uncertain';
    if (runnable(w)) {
      const detail = r.errorMessage ? errMsg(r.errorMessage) : '';
      this.block(s,w,`${taskTag} 视频提交结果待核对，已保留占款，请勿重复提交。${detail}`,false,stageLabel);
    }
  }

  recovered(r:AgentRunRecord) {
    this.changed({kind:'finished',record:r});
  }


  scheduleTick(id:string) {
    if (this.ticks.has(id)) return;
    const s=this.states.get(id);
    if (!s || s.status!=='running') return;
    this.ticks.add(id);
    setTimeout(()=>{
      this.ticks.delete(id);
      if (this.states.get(id)!==s) return this.scheduleTick(id);
      void withProjectLock(id,()=>{
        if (this.states.get(id)===s && s.status==='running') this.tick(s);
      }).catch(error=>{
        if (this.states.get(id)!==s) return;
        s.status='failed';
        s.pauseReason=String(error);
        this.save(s);
        this.syncLimits();
      });
    },40).unref();
  }

  // 整轮同步决策持有项目锁。耗时估价离开锁，提交时重新进入。
  private tick(s:AutopilotState) {
    const {projectId:id}=s;
    const config=found(s.config ?? undefined,'缺少批次配置');
    const episodes=scanProject(id).episodes;
    const previous=this.queued.get(id);
    const queue=new Map<string,MissionControlTaskItem>();
    this.queued.set(id,queue);
    for (const w of s.episodes.slice() as Work[]) {
      const paused=w.status==='paused_budget' || w.status==='paused_error';
      if (!runnable(w) && !paused) continue;
      const ep=episodes.find(e=>e.detail.episodeKey===w.episodeKey);
      if (!ep) { this.block(s,w,'找不到本集目录'); continue; }
      const active=this.runner.active().filter(r=>r.projectId===id && r.episodeKey===w.episodeKey);
      const needsRetry=(step:number)=>w.pendingRetrySteps?.includes(step);
      const running=(t:Task)=>active.some(r=>taskKey(r)===taskKey(t));
      const checkLedger=()=>{
        w.ledgerDone=!!ep.state.step6Committed && !!ep.files[1].sha256 &&
          (!ep.state.ledgerScriptSha256 || ep.state.ledgerScriptSha256===ep.files[1].sha256) &&
          Number(ep.ledger.已完成集数)>=w.episodeNumber &&
          !running({step:6}) && !needsRetry(6) && !w.pendingRetrySteps?.some(step=>step<=3);
        if (!w.ledgerDone || config.mode!=='until_episode' || w.episodeNumber>=config.targetEpisodeNumber ||
            s.episodes.some(e=>e.episodeNumber===w.episodeNumber+1)) return;
        const next=episodes.find(e=>e.detail.seasonId===w.seasonId && e.detail.episodeNumber===w.episodeNumber+1);
        requireInput(next || !ep.detail.nextEpisodeId,'季内集号不连续，无法自动创建下一集');
        const created=next?.detail ?? createEpisode(id,w.seasonId,false,undefined,true);
        s.episodes.push(work(created));
        this.scheduleTick(id);
      };
      const wait=(t:Task,reason:string)=>{
        const key=w.episodeKey+':'+taskKey(t);
        queue.set(key,{id:key,projectId:id,seasonId:w.seasonId,episodeId:w.episodeId,episodeKey:w.episodeKey,
          episodeNumber:w.episodeNumber,episodeTitle:w.title,...describe(t),status:'queued',source:'autopilot',
          queuedAt:previous?.get(key)?.queuedAt ?? now(),waitingReason:reason});
        w.waitingReason=reason;
      };
      if (paused) {
        try { checkLedger(); }
        catch (error) { this.block(s,w,String(error)); }
        continue;
      }
      if (!this.live(s,w)) { w.waitingReason='等待手动任务完成'; continue; }
      if (w.retryAfter && w.retryAfter>Date.now()) {
        setTimeout(()=>{if (this.live(s,w)) this.scheduleTick(id);},w.retryAfter-Date.now()).unref();
        continue;
      }
      w.retryAfter=undefined;
      w.waitingReason=undefined;
      w.status='running';
      w.title=ep.detail.title;
      w.updatedAt=now();
      const retryFeedback=(step:number):string|undefined=>{
        if (!needsRetry(step)) return undefined;
        try {
          if (step===2 && ep.files[1].content.trim()) {
            const rep=validateEpisode(ep,'script') as {passed:boolean;issues:Array<{severity:string;rule:string;lineNo?:number;message:string;snippet?:string}>};
            const errs=rep.issues.filter(i=>i.severity==='error').slice(0,8);
            if (errs.length) return '【自动返修指示】上轮剧本校验未通过，请务必逐条修正以下问题后重新保存：\n'+
              errs.map(i=>`- [${i.rule}${i.lineNo ? ' L'+i.lineNo : ''}] ${i.message}${i.snippet ? '（原句：'+i.snippet.slice(0,60)+'）' : ''}`).join('\n');
          }
          if (step===4 && ep.files[3].content.trim()) {
            const rep=validateEpisode(ep,'storyboard') as StoryboardValidationReport;
            const errs=rep.issues.filter(i=>i.severity==='error').slice(0,8);
            if (errs.length) return '【自动返修指示】上轮分镜校验未通过，请务必逐条修正以下问题后重新保存：\n'+
              errs.map(i=>`- [${i.rule}${i.lineNo ? ' L'+i.lineNo : ''}] ${i.message}`).join('\n');
          }
          if (step===5 && ep.files[4].content.trim()) {
            const rep=validateEpisode(ep,'happywan') as HappyWanValidationReport;
            const lines:string[]=[];
            for (const g of rep.gates.filter(x=>x.status==='fail')) lines.push(`- 门禁${g.id} ${g.name}：${g.details.join('；') || g.summary}`);
            for (const m of rep.assetReadiness.missingImages.slice(0,6)) lines.push(`- 缺图/文件名不匹配：${m.fileName}（影响任务 ${m.affectedTasks.join(',')}，请严格核对磁盘真实文件名）`);
            if (lines.length) return '【自动返修指示】上轮视频提示词门禁未通过，请务必逐条修正以下问题并确保所有引用文件名与磁盘完全一致后重新保存：\n'+lines.join('\n');
          }
        } catch { /* ignore */ }
        return undefined;
      };
      const dispatch=(t:Task)=>{
        if (!this.live(s,w) || running(t)) return;
        w.currentStageLabel=describe(t).taskLabel;
        const userInstruction = !t.taskKind ? retryFeedback(t.step) : undefined;
        try {
          const run=this.runner.start({...t,mode:'cli',source:'autopilot',batchId:s.batchId!,projectId:id,
            seasonId:w.seasonId,episodeId:w.episodeId,userInstruction,skipAutoImageGen:t.step===4 && !t.taskKind,
            postEditMode:config.postEditMode},undefined,!t.taskKind && needsRetry(t.step));
          if (t.taskKind==='post_edit') w.postStartedAt=run.startedAt;
          active.push(run);
          return run;
        } catch (error) {
          if (busy(error)) return wait(t,'等待并发槽位或共享资源');
          if (!t.taskKind) markPending(w,t.step);
          this.failure(s,w,taskKey(t),String(error));
        }
      };
      try {
        const {files,state,detail}=ep;
        const steps=detail.steps;
        if (active.some(r=>r.taskKind==='general' && r.step<=3)) continue;
        if (needsRetry(1) || !files[0].content.trim()) { dispatch({step:1}); continue; }
        if (steps[0].status!=='completed' || steps[0].stale) {
          state.step1Approved=true;
          state.step1AutoApprovedBatchId=s.batchId!;
          (state.history ??= []).push({action:'autopilot-approve-beat',batchId:s.batchId!,at:now()});
          recordStep(ep,1);
        }
        if (detail.circuitBreakerTripped) { this.block(s,w,'质检返修已熔断'); continue; }
        if (needsRetry(2) || steps[1].status!=='completed' || steps[1].stale) { dispatch({step:2}); continue; }
        const verdict=qaConclusion(files[2].content);
        if (needsRetry(3) || !verdict || steps[2].stale || (verdict==='FAIL' && w.qaScriptHash && w.qaScriptHash!==files[1].sha256 &&
            !state.baselines?.[3])) {
          dispatch({step:3});
          continue;
        }
        if (verdict==='FAIL') {
          w.unchangedCount=w.qaScriptHash===files[1].sha256 ? (w.unchangedCount ?? 0)+1 : 0;
          if (w.unchangedCount || w.qaAttempts>=MAX_QA_RETRIES) {
            this.block(s,w,w.unchangedCount ? '质检返修后剧本未变化' : '质检达到返修上限');
          } else if (dispatch({step:2})) {
            w.qaScriptHash=files[1].sha256;
            w.qaAttempts++;
          }
          continue;
        }

        checkLedger();
        if (!w.ledgerDone) dispatch({step:6});
        if (!this.live(s,w) || running({step:4})) continue;
        if (needsRetry(4) || steps[3].status!=='completed' || steps[3].stale) { dispatch({step:4}); continue; }
        const board=validateEpisode(ep,'storyboard') as StoryboardValidationReport;
        const missing=new Set(board.shots.flatMap(shot=>shot.resolvedAssets.filter(a=>!a.existsOnDisk).map(a=>a.ref)));
        for (const targetAssetRef of missing) {
          const image:Task={step:4,taskKind:'image_gen',targetAssetRef};
          if (running(image)) continue;
          const slots=this.runner.getSlots().image;
          if (slots.used>=slots.max) wait(image,'等待补图槽位');
          else dispatch(image);
        }
        if (running({step:5})) continue;
        if (needsRetry(5) || !files[4].content.trim() || steps[4].stale) { dispatch({step:5}); continue; }

        const report=validateEpisode(ep,'happywan') as HappyWanValidationReport;
        const tasks=report.tasks.filter(t=>!t.isSkip);
        const failed=report.gates.find(g=>g.status==='fail');
        if (failed || !tasks.length || new Set(tasks.map(t=>t.taskNo)).size!==tasks.length) {
          this.block(s,w,failed ? failed.name+'：'+failed.details.join('，') : '视频任务为空或编号重复');
          continue;
        }
        const main=tasks.filter(t=>!voiceLabel(ep,t.taskNo));
        const index=collectProjectAssets(ep);
        let blocked:string|undefined;
        let pending=false;
        for (const t of [...tasks.filter(t=>!main.includes(t)),...main]) {
          const task:Task={step:5,taskKind:'video_gen',happywanTaskNo:t.taskNo};
          const label=voiceLabel(ep,t.taskNo);
          const character=label && parseVoiceSeedCharacter(label);
          const wav=character && '共享资产库/04_角色音色母带/音色_'+character+'.wav';
          if (running(task)) { pending=true; continue; }
          const key=w.episodeKey+':'+taskKey(task);
          const hold=s.reservations[key];
          const prior=hold?.runId && this.runner.records.get(hold.runId);
          if (prior && prior.status==='completed' && hold.status!=='committed') this.reconcileVideo(s,w,prior);
          if (label && !character) {
            this.block(s,w,'无法识别定音任务角色名');
            break;
          }
          if (label && wav && fs.existsSync(resolveSafeProjectPath(ep.root,wav))) continue;
          if (t.videoRelPath) {
            if (label) blocked='定音底片已存在但缺少音色 WAV，请核对抽音';
            continue;
          }
          if ((hold && hold.status!=='released') || this.videoRecord(id,w,t.taskNo)) {
            if (hold && hold.status==='reserved') hold.status='uncertain';
            this.block(s,w,'任务 '+t.taskNo+' 已提交或结果不明，请先恢复核对，禁止重复提交');
            break;
          }
          const problem=!report.structureChecks.find(c=>c.taskNo===t.taskNo)?.passed ? '提示词结构不完整' :
            taskAssets(ep,t,index).missing.join('、');
          if (problem) {
            blocked='任务 '+t.taskNo+' 等待素材或校验：'+problem;
            wait(task,blocked);
            continue;
          }
          pending=true;
          const token=s.batchId+':'+key;
          const slots=this.runner.getSlots().video;
          if (!this.preparing.has(token) && slots.used+this.preparing.size<slots.max) {
            const generation=Symbol();
            this.preparing.set(token,generation);
            void this.prepare(s,w,ep,t.taskNo,token,generation);
          }
          wait(task,this.preparing.has(token) ? '正在预检与估价' : '等待生片槽位');
        }
        if (!this.live(s,w) || pending || missing.size || active.some(r=>r.taskKind==='image_gen')) continue;
        if (blocked || !main.length || main.some(t=>!t.videoRelPath)) {
          this.block(s,w,blocked ?? '正片底片不齐');
          continue;
        }
        const post:Task={step:5,taskKind:'post_edit'};
        if (running(post)) continue;
        const cue=detail.postEdit?.cueSheet;
        w.postEditDone=!!(w.postStartedAt && cue?.draftName && Date.parse(cue.generatedAt)>Date.parse(w.postStartedAt) &&
          [...this.runner.records.values()].some(r=>r.batchId===s.batchId && r.episodeKey===w.episodeKey &&
            r.taskKind==='post_edit' && r.startedAt===w.postStartedAt && r.status==='completed'));
        if (!w.postEditDone) dispatch(post);
        else if (w.ledgerDone) {
          w.status='completed';
          w.currentStageLabel='已完成';
        }
      } catch (error) {
        this.block(s,w,errMsg(error));
      }
    }
    if (s.episodes.every(w=>w.status==='completed' || w.status==='skipped')) {
      s.status='completed';
      this.syncLimits();
    }
    this.save(s);
  }


  private async prepare(s:AutopilotState,w:Work,ep:Episode,taskNo:string,token:string,generation:symbol) {
    const {projectId:id}=s;
    const key=w.episodeKey+':video:'+taskNo;
    const current=()=>this.preparing.get(token)===generation && this.live(s,w);
    const policy=s.config!.videoResolutionPolicy;
    const resolution=voiceLabel(ep,taskNo) ? '480p' : policy==='from_prompt' ? undefined : policy;
    try {
      const quote=await prepareAutoHappywanJob(ep,taskNo,resolution,s.reservations[key]?.seed);
      if (!current()) return;
      requireInput(quote.ready && quote.confirmToken && typeof quote.estimatedCredits==='number',quote.summary);
      const cost=cents(quote.estimatedCredits);
      requireInput(Number.isSafeInteger(cost) && cost>=0,'估价积分无效');
      await withProjectLock(id,()=>{
        if (!current()) return;
        const disk=readAutopilotState(id);
        if (!disk || disk.batchId!==s.batchId || disk.status!=='running' || !disk.config) return;
        const row=disk.episodes.find(v=>v.episodeKey===w.episodeKey);
        if (!row || !runnable(row) || (disk.reservations[key] && disk.reservations[key].status!=='released')) return;
        const latest=getEpisode(id,w.seasonId,w.episodeId);
        const report=validateEpisode(latest,'happywan') as HappyWanValidationReport;
        const task=found(report.tasks.find(t=>t.taskNo===taskNo && !t.isSkip));
        const voice=parseVoiceSeedCharacter(voiceLabel(latest,taskNo) ?? '');
        if (task.videoRelPath || this.videoRecord(id,w,taskNo) ||
            (voice && fs.existsSync(resolveSafeProjectPath(latest.root,'共享资产库/04_角色音色母带/音色_'+voice+'.wav')))) {
          this.scheduleTick(id);
          return;
        }
        requireInput(latest.files[4].sha256===quote.promptSha256 &&
          latest.files[1].sha256===ep.files[1].sha256 && latest.files[3].sha256===ep.files[3].sha256 &&
          latest.detail.steps.slice(0,4).every(step=>step.status==='completed' && !step.stale) &&
          !latest.detail.steps[4].stale && qaConclusion(latest.files[2].content)==='PASS' && !report.gates.some(g=>g.status==='fail') &&
          report.structureChecks.some(c=>c.taskNo===taskNo && c.passed) &&
          !taskAssets(latest,task,collectProjectAssets(latest)).missing.length,'估价后内容或素材已变化');
        const {maxEpisodeCredits,maxBatchCredits}=disk.config;
        const total=disk.batchSpentCreditsCents+cost;
        const subtotal=row.spentCreditsCents+cost;
        requireInput(Number.isSafeInteger(total) && Number.isSafeInteger(subtotal),'积分累计超出安全范围');
        if ((maxBatchCredits!==null && total>cents(maxBatchCredits)) ||
            (maxEpisodeCredits!==null && subtotal>cents(maxEpisodeCredits))) {
          this.block(s,w,'任务 '+taskNo+' 超出'+(maxBatchCredits!==null && total>cents(maxBatchCredits) ? '整批' : '单集')+'积分上限',true,'生片 · 任务'+taskNo);
          this.save(s);
          return;
        }
        s.batchSpentCreditsCents=total;
        w.spentCreditsCents=subtotal;
        s.reservations[key]={key,episodeKey:w.episodeKey,taskNo,creditsCents:cost,status:'reserved',
          seed:quote.seed,promptSha256:quote.promptSha256,updatedAt:now()};
        this.save(s);
        // start 同步拒绝时尚未交给云端。返回 runId 后只允许恢复，不再释放。
        let run:AgentRunRecord;
        try {
          run=this.runner.start({projectId:id,seasonId:w.seasonId,episodeId:w.episodeId,step:5,
            mode:'cli',taskKind:'video_gen',source:'autopilot',batchId:s.batchId!,happywanTaskNo:taskNo,
            happywanResolution:quote.resolution,happywanSeed:quote.seed,confirmToken:quote.confirmToken},cost);
        } catch (error) {
          s.reservations[key].status='released';
          s.batchSpentCreditsCents-=cost;
          w.spentCreditsCents-=cost;
          this.save(s);
          throw error;
        }
        s.reservations[key].runId=run.runId;
        w.currentStageLabel='生片 · 任务'+taskNo;
        this.queued.get(id)?.delete(key);
        this.save(s);
      });
    } catch (error) {
      if (!current()) return;
      const reason = errMsg(error);
      const tagged = reason.includes('任务 '+taskNo) || reason.includes('任务'+taskNo) ? reason : '任务 '+taskNo+'：'+reason;
      const stageLabel = '生片 · 任务'+taskNo;
      if (s.reservations[key]?.status==='reserved') this.block(s,w,'任务 '+taskNo+' 视频提交待核对：'+reason,false,stageLabel);
      else if (busy(error)) w.waitingReason='等待生片槽位或音色锁';
      else this.failure(s,w,'video:'+taskNo,tagged,stageLabel);
      this.save(s);
    } finally {
      if (this.preparing.get(token)===generation) this.preparing.delete(token);
      // 估价失败、超支或取消也会释放名额，此时没有 finished 事件。
      if ((!runnable(w) || w.retryAfter) && this.states.get(id)===s) {
        for (const state of this.states.values()) if (state.status==='running') this.scheduleTick(state.projectId);
      }
    }
  }

  isSupersededInterrupt(r:AgentRunRecord,all?:AgentRunRecord[]) {
    if (r.status!=='interrupted') return false;
    const key=taskKey(r);
    const list=all ?? [...this.runner.records.values()];
    return list.some(o=>o.runId!==r.runId && o.projectId===r.projectId && o.episodeKey===r.episodeKey &&
      taskKey(o)===key && o.startedAt>r.startedAt && (o.status==='completed' || o.status==='running'));
  }

  dismissInterruptedRun(id:string,runId:string) {
    const rec=found(this.runner.records.get(runId),'未找到该运行记录');
    requireInput(rec.projectId===id,'运行记录不属于当前剧目');
    requireInput(rec.status==='interrupted','仅中断状态的任务可忽略');
    rec.status='cancelled';
    rec.endedAt=now();
    rec.errorMessage='已手动忽略中断记录';
    saveRun(rec);
    this.broadcast(id);
    return this.getSnapshot(id,false);
  }

  async recoverInterruptedRun(id:string,runId:string):Promise<RecoverInterruptedRunResult> {
    const rec=found(this.runner.records.get(runId),'未找到该运行记录');
    requireInput(rec.projectId===id,'运行记录不属于当前剧目');
    requireInput(rec.status==='interrupted','仅中断状态的任务可恢复');
    if (this.isSupersededInterrupt(rec)) {
      rec.status='cancelled';
      rec.endedAt=now();
      rec.errorMessage='已有后续完成记录，已自动归档';
      saveRun(rec);
      this.broadcast(id);
      return {action:'already_resolved',message:'该任务后续已重新完成，已自动消警'};
    }
    if (rec.taskKind==='video_gen') {
      if (isPickupRun(rec)) {
        return {
          action:'manual_required',
          message:'该局部补镜任务在服务重启前中断，请进入工作台对应视频任务的「局部补镜」面板核对或点击「查云端/恢复」',
        };
      }
      if (!rec.remoteTaskId) {
        return {
          action:'manual_required',
          message:'该视频任务中断时尚未拿到云端任务号，为防止重复扣费请进入工作台核对后再决定重提或点击忽略',
        };
      }
      const ep=getEpisode(rec.projectId,rec.seasonId,rec.episodeId);
      const res=await recoverHappywanJob(ep,rec.runId,this.runner.records);
      const latest=this.runner.records.get(rec.runId)!;
      if (res.recovered) {
        this.recovered(latest);
        return {action:'cloud_recovered',message:res.message || '已从云端拉回成片并安全归档',remoteStatus:res.remoteStatus};
      }
      if (res.remoteStatus==='running' || res.remoteStatus==='queued') {
        this.broadcast(id);
        return {action:'cloud_pending',message:'云端仍在渲染中，后台将继续自动跟踪并拉回成片',remoteStatus:res.remoteStatus};
      }
      this.broadcast(id);
      return {action:'cloud_recovered',message:res.message || `云端任务已结束（${res.remoteStatus}）`,remoteStatus:res.remoteStatus};
    }
    const next=this.runner.start({
      projectId:rec.projectId,
      seasonId:rec.seasonId,
      episodeId:rec.episodeId,
      step:rec.step,
      mode:'cli',
      taskKind:rec.taskKind,
      targetAssetRef:rec.targetAssetRef,
      targetAssetRelPath:rec.targetAssetRelPath,
      happywanTaskNo:rec.happywanTaskNo,
      source:rec.source ?? 'manual',
      batchId:rec.batchId,
    });
    rec.status='cancelled';
    rec.endedAt=now();
    rec.errorMessage='已自动恢复为新任务 '+next.runId;
    saveRun(rec);
    this.broadcast(id);
    return {action:'restarted',message:'已自动重新启动该中断任务',newRunId:next.runId};
  }

  autoRecoverRecentInterrupts(maxAgeMs=2*60*60*1000) {
    let round=0;
    const sweep=async ()=>{
      const all=[...this.runner.records.values()];
      const candidates=all.filter(r=>
        r.status==='interrupted' &&
        r.mode==='cli' &&
        r.taskKind!=='video_gen' &&
        r.source!=='autopilot' &&
        Date.now()-Date.parse(r.startedAt)<maxAgeMs &&
        !this.isSupersededInterrupt(r,all)
      );
      if (!candidates.length) return;
      let retryLater=false;
      for (const rec of candidates) {
        try {
          await this.recoverInterruptedRun(rec.projectId,rec.runId);
        } catch (err) {
          if (busy(err)) retryLater=true;
          else console.warn('自动恢复非付费中断任务跳过',rec.runId,err instanceof Error ? err.message : String(err));
        }
      }
      if (retryLater && ++round<5) setTimeout(()=>void sweep(),15000).unref();
    };
    setTimeout(()=>void sweep(),5000).unref();
  }

  private items(s:AutopilotState) {
    return [...this.runner.records.values()].filter(r=>r.projectId===s.projectId).map((r):MissionControlTaskItem=>{
      const progress=this.runner.latestProgress.get(r.runId);
      const w=s.episodes.find(e=>e.episodeKey===r.episodeKey);
      return {id:r.runId,runId:r.runId,batchId:r.batchId,projectId:r.projectId,seasonId:r.seasonId,episodeId:r.episodeId,
        episodeKey:r.episodeKey,episodeNumber:w?.episodeNumber ?? Number(r.episodeKey.split('E')[1]),
        episodeTitle:w?.title ?? r.episodeId,...describe(r),status:r.status,source:r.source ?? 'manual',
        startedAt:r.startedAt,endedAt:r.endedAt,durationMs:r.durationMs ?? Date.now()-Date.parse(r.startedAt),
        percent:progress?.percent,detail:progress?.detail,errorMessage:r.errorMessage,
        remoteTaskId:r.remoteTaskId,
        canAutoRecover:r.status==='interrupted' ? (isPickupRun(r) ? false : (r.taskKind!=='video_gen' || Boolean(r.remoteTaskId))) : undefined};
    }).sort((a,b)=>b.startedAt!.localeCompare(a.startedAt!) || b.id.localeCompare(a.id));
  }

  getBatches(id:string):AutopilotBatchRecord[] {
    const current=this.load(id);
    const map=new Map<string,AutopilotBatchRecord>();
    for (const rec of readAutopilotBatches(id)) map.set(rec.batchId,rec);
    if (current.batchId) {
      const liveRec=this.buildBatchRecord(current,current.status==='idle' ? 'stopped' : current.status);
      if (liveRec) map.set(liveRec.batchId,liveRec);
    }
    // 从历史 runs/*.json 自动回填尚未归档进 autopilot-batches.json 的旧批次
    const byBatch=new Map<string,AgentRunRecord[]>();
    for (const r of this.runner.records.values()) {
      if (r.projectId!==id || !r.batchId) continue;
      const arr=byBatch.get(r.batchId) ?? [];
      arr.push(r);
      byBatch.set(r.batchId,arr);
    }
    let episodeTitleMap:Map<string,string>|null=null;
    const resolveTitle=(epKey:string,fallback:string)=>{
      if (!episodeTitleMap) {
        episodeTitleMap=new Map();
        try {
          const {detail}=scanProject(id);
          for (const se of detail.seasons) for (const ep of se.episodes) episodeTitleMap.set(ep.episodeKey,ep.title);
        } catch { /* ignore */ }
      }
      return episodeTitleMap.get(epKey) ?? fallback;
    };
    for (const [batchId,runs] of byBatch.entries()) {
      const existing=map.get(batchId);
      if (existing) {
        // 用最新运行记录刷新任务计数与实际耗时
        existing.totalTasks=Math.max(existing.totalTasks,runs.length);
        existing.completedTasks=runs.filter(r=>r.status==='completed').length;
        existing.failedTasks=runs.filter(r=>r.status==='failed').length;
        const mergedMs=mergeIntervalsMs(runs);
        if (mergedMs>0) existing.durationMs=mergedMs;
        continue;
      }
      const sorted=[...runs].sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
      const startedAt=sorted[0].startedAt;
      const endedAt=sorted.map(r=>r.endedAt ?? r.startedAt).sort().at(-1);
      const epMap=new Map<string,AgentRunRecord[]>();
      for (const r of sorted) {
        const list=epMap.get(r.episodeKey) ?? [];
        list.push(r);
        epMap.set(r.episodeKey,list);
      }
      const episodes:AutopilotBatchEpisodeSummary[]=[...epMap.entries()].map(([epKey,epRuns])=>{
        const sample=epRuns[0];
        const epNum=Number(epKey.split('E')[1]) || Number(sample.episodeId.replace(/\D/g,'')) || 1;
        const spent=epRuns.filter(r=>r.status==='completed').reduce((n,r)=>n+(r.estimatedCreditsCents ?? 0),0);
        const hasFail=epRuns.some(r=>r.status==='failed');
        const hasRunning=epRuns.some(r=>r.status==='running');
        const ledgerDone=epRuns.some(r=>r.step===6 && r.status==='completed');
        const postEditDone=epRuns.some(r=>r.taskKind==='post_edit' && r.status==='completed');
        const epStatus:AutopilotBatchEpisodeSummary['status'] = hasRunning ? 'running' : (postEditDone || ledgerDone) ? 'completed' : hasFail ? 'paused_error' : 'completed';
        return {
          episodeKey:epKey,seasonId:sample.seasonId,episodeId:sample.episodeId,episodeNumber:epNum,
          title:resolveTitle(epKey,sample.episodeId),
          status:epStatus,
          spentCreditsCents:spent,ledgerDone,postEditDone,
          lastError:epRuns.filter(r=>r.errorMessage).at(-1)?.errorMessage,
          taskCount:epRuns.length,
          completedTaskCount:epRuns.filter(r=>r.status==='completed').length,
          failedTaskCount:epRuns.filter(r=>r.status==='failed').length,
          durationMs:mergeIntervalsMs(epRuns),
        };
      }).sort((a,b)=>a.episodeNumber-b.episodeNumber);
      const totalSpent=episodes.reduce((n,e)=>n+e.spentCreditsCents,0);
      const allCompleted=episodes.every(e=>e.status==='completed');
      map.set(batchId,{
        batchId,projectId:id,seasonId:sorted[0].seasonId,
        status:allCompleted ? 'completed' : 'stopped',
        config:null,startedAt,endedAt,updatedAt:endedAt ?? startedAt,
        durationMs:mergeIntervalsMs(sorted),
        batchSpentCreditsCents:totalSpent,
        totalTasks:sorted.length,
        completedTasks:sorted.filter(r=>r.status==='completed').length,
        failedTasks:sorted.filter(r=>r.status==='failed').length,
        episodes,
        inferredFromRuns:true,
      });
    }
    return [...map.values()].sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
  }

  getHistory(id:string,query:HistoryQuery={}):AutopilotHistoryPage {
    const {seasonId,episodeKey,batchId,status}=query;
    const limit=Number(query.limit ?? 30), days=Number(query.days ?? 0);
    requireInput(Number.isSafeInteger(limit) && limit>0 && Number.isSafeInteger(days) && days>=0);
    const q=String(query.q ?? '').trim().toLowerCase();
    const matches=this.items(this.load(id)).filter(t=>
      (!seasonId || t.seasonId===seasonId) && (!episodeKey || t.episodeKey===episodeKey) &&
      (!batchId || t.batchId===batchId) &&
      (!status || status==='all' || t.status===status) && (!days || Date.parse(t.startedAt!)>=Date.now()-days*86400000) &&
      (!q || [t.taskLabel,t.episodeTitle,t.episodeKey,t.episodeId,t.runId,t.errorMessage].join(' ').toLowerCase().includes(q)));
    const start=query.cursor ? matches.findIndex(t=>t.id===query.cursor)+1 : 0;
    requireInput(!query.cursor || start>0,'分页游标无效');
    const items=matches.slice(start,start+limit);
    const hasMore=start+items.length<matches.length;
    return {items,total:matches.length,hasMore,nextCursor:hasMore ? items.at(-1)!.id : null};
  }

  getSnapshot(id:string,refreshCapabilities=true):MissionControlSnapshot {
    const s=this.load(id);
    const capabilities=refreshCapabilities
      ? this.checkCapabilities(id)
      : (this.capabilities.get(id) ?? this.checkCapabilities(id));
    const tasks=this.items(s);
    const activeTasks=tasks.filter(t=>t.status==='running');
    const queuedTasks=[...this.queued.get(id)?.values() ?? []].filter(t=>
      s.episodes.some(w=>w.episodeKey===t.episodeKey && runnable(w)));
    for (const w of s.episodes) {
      const paused=w.status==='paused_error' || w.status==='paused_budget';
      if (!paused && (!runnable(w) || [...activeTasks,...queuedTasks].some(t=>t.episodeKey===w.episodeKey))) continue;
      const last=tasks.find(t=>t.episodeKey===w.episodeKey);
      queuedTasks.push({id:w.episodeKey,projectId:id,seasonId:w.seasonId,episodeId:w.episodeId,
        episodeKey:w.episodeKey,episodeNumber:w.episodeNumber,episodeTitle:w.title,taskLabel:w.currentStageLabel,
        taskCategory:last?.taskCategory ?? 'text',targetNodeId:last?.targetNodeId ?? 'beat',source:'autopilot',
        status:paused ? w.status as 'paused_error'|'paused_budget' : 'queued',queuedAt:w.updatedAt,
        waitingReason:w.waitingReason ?? s.pauseReason,errorMessage:w.lastError});
    }
    const projectRecords=[...this.runner.records.values()].filter(r=>r.projectId===id);
    const unresolvedInterruptIds=new Set(
      projectRecords
        .filter(r=>r.status==='interrupted' && !this.isSupersededInterrupt(r,projectRecords))
        .map(r=>r.runId)
    );
    const midnight=new Date().setHours(0,0,0,0);
    const today=tasks.filter(t=>t.endedAt && Date.parse(t.endedAt)>=midnight);
    const done=today.filter(t=>t.status==='completed');
    return {projectId:id,serverTime:now(),autopilot:s,capabilities,slots:this.runner.getSlots(),activeTasks,queuedTasks,
      recentEvents:tasks.filter(t=>t.endedAt && Date.parse(t.endedAt)>=Date.now()-600000),
      interruptedRuns:tasks.filter(t=>unresolvedInterruptIds.has(t.id)),todayStats:{completed:done.length,
        failed:today.filter(t=>t.status==='failed').length,
        creditsUsedCents:done.reduce((n,t)=>n+(this.runner.records.get(t.id)?.estimatedCreditsCents ?? 0),0)}};
  }

  private broadcast(id:string) {
    if (!this.clients.get(id)?.size || this.broadcasts.has(id)) return;
    this.broadcasts.add(id);
    setTimeout(()=>{
      this.broadcasts.delete(id);
      const data='event: snapshot\ndata: '+JSON.stringify(this.getSnapshot(id,false))+'\n\n';
      for (const res of this.clients.get(id) ?? []) res.write(data);
    },120).unref();
  }

  subscribe(id:string,res:Response) {
    const snapshot=this.getSnapshot(id);
    res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
    res.flushHeaders();
    res.write('event: snapshot\ndata: '+JSON.stringify(snapshot)+'\n\n');
    const clients=this.clients.get(id) ?? new Set<Response>();
    this.clients.set(id,clients);
    clients.add(res);
    const ping=setInterval(()=>res.write(': ping\n\n'),SSE_HEARTBEAT_MS);
    res.once('close',()=>{ clearInterval(ping); clients.delete(res); });
  }
}

