import fs from 'node:fs';
import { outstandingReviews } from '../domain/referenceBudget.js';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { imageVersion } from '../domain/feishuImages.js';
import { mediaTarget, commitGeneratedVersion } from '../domain/mediaVersions.js';
import { parseVoiceSeedCharacter } from '../domain/voiceExtractor.js';
import { resolveSafeProjectPath } from '../security/pathGuard.js';
import { confirmHappywanTask, runHappywanTask, saveHappywanJob, voiceLabel } from './happywanRunner.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import type { Response } from 'express';
import { PIPELINE_STAGES, RHYTHM_MODE_CONFIG, SSE_HEARTBEAT_MS, SSE_MAX_BUFFER_EVENTS, type AgentRunRecord,
  type AgentProgressPayload, type AutopilotConcurrencyConfig, type AutopilotSlotKey, type AutopilotSlotsState,
  type HappyWanValidationReport, type AgentProgressPhase, type AgentStreamEvent, type AgentTaskKind, type GeneratedAssetItem,
  type StartAgentRunReq, type StepNumber, type StoryboardValidationReport } from '@manju/shared';
import { ApiError, found, requireInput } from '../errors.js';
import { getEpisode, seasonDirs, sharedDirs } from '../domain/projectScanner.js';
import { assembleMount } from '../domain/mountAssembler.js';
import { getProfiles, recoverRuns, saveRun } from '../domain/runtimeStore.js';
import { episodeScriptConfig, qaConclusion, recordStep, stepBaseline, validateEpisode } from '../domain/pipelineState.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { requireIsolatedSession, runCli, type CliResult } from './cliAdapter.js';
import { hasApimartImageFallback, runApimartImageFallback } from './apimartImageRunner.js';
import { dryRun } from './dryRunAdapter.js';

type WithoutId<T> = T extends unknown ? Omit<T,'id'> : never;

const stepActions = ['规划本集笑点与节拍','撰写单集卡秒剧本','独立新会话终审质检','拆解 3D 视听分镜',
  '编译 HappyWan 视频提示词','同步状态账本与进度','核验确权证物归档'];

function selectProfile(taskKind:AgentTaskKind,step:StepNumber,profileId?:string) {
  const enabled = getProfiles().filter(profile=>profile.enabled===true);
  const image = taskKind==='image_gen';
  const postEdit = taskKind==='post_edit';
  const geminiBeatOrQa = taskKind==='general' && (step===1 || step===3);
  if (profileId!==undefined) {
    const picked = enabled.find(profile=>profile.id===profileId);
    if (!picked) throw new ApiError(400,'UNSUPPORTED_RUNNER','指定的执行器不存在或未启用');
    return picked;
  }
  let selected;
  if (image) {
    selected =
      enabled.find(profile=>profile.role==='image_gen' && profile.runnerType==='codex') ??
      enabled.find(profile=>profile.role==='image_gen') ??
      enabled.find(profile=>profile.runnerType==='codex');
  } else if (geminiBeatOrQa) {
    // 节拍规划（Step 1）与剧本质检（Step 3）专用 Gemini Neon (High)
    selected =
      enabled.find(profile=>profile.role==='qa' && profile.runnerType==='agy') ??
      enabled.find(profile=>profile.role==='qa') ??
      enabled.find(profile=>profile.runnerType==='agy') ??
      enabled.find(profile=>profile.role==='primary');
  } else if (postEdit) {
    // 剪映后期预装优先走 DSH WorkBuddy 池子；若未启用 DSH 再回落 Codex 后期执行器
    selected =
      enabled.find(profile=>profile.id==='ai-dsh-workbuddy') ??
      enabled.find(profile=>profile.runnerType==='dsh') ??
      enabled.find(profile=>profile.role==='post_edit' && profile.runnerType==='codex') ??
      enabled.find(profile=>profile.role==='post_edit') ??
      enabled.find(profile=>profile.runnerType==='codex');
  } else {
    // 写剧本、质检后剧本优化、3D分镜、视频提示词、账本回写等其余全流程均走 DSH WorkBuddy 池子
    selected =
      enabled.find(profile=>profile.role==='primary' && profile.runnerType==='dsh') ??
      enabled.find(profile=>profile.runnerType==='dsh') ??
      enabled.find(profile=>profile.role==='primary') ??
      enabled.find(profile=>profile.runnerType==='agy');
  }
  if (!selected) throw new ApiError(400,'UNSUPPORTED_RUNNER',
    `未检测到本机 ${image ? 'Codex 生图引擎' : geminiBeatOrQa ? 'Gemini Neon (High) 节拍与质检引擎' : 'DSH WorkBuddy 执行器'}，请检查安装后点击重新自动检测`);
  return selected;
}

function selectCodexFallbackProfile() {
  const enabled = getProfiles().filter(profile=>profile.enabled===true);
  return enabled.find(profile=>profile.id==='ai-dsh-workbuddy') ??
    enabled.find(profile=>profile.runnerType==='dsh');
}

function formatCliError(engineName:string,exitCode:number|undefined,stderrTail:string,existingError?:string):string {
  if (existingError && existingError.trim()) return existingError.trim();
  const cleanLines = stderrTail
    .split(/\r?\n/)
    .map(l=>l.trim())
    .filter(l=>l && !/^hook:\s|^warning:\s|^OpenAI Codex\b|^-{4,}$|^(?:workdir|model|provider|approval|sandbox|reasoning|session id):/i.test(l));
  const joined = cleanLines.join(' ');
  if (/usage limit|rate.?limit|quota|too many requests|\b429\b/i.test(joined)) {
    const reset = joined.match(/try again at\s+([0-9:]+\s*(?:AM|PM)?)/i)?.[1];
    return `${engineName} 额度已达上限${reset ? `（预计 ${reset} 恢复）` : ''}`;
  }
  if (/not logged in|unauthorized|invalid api key|authentication|sign.?in/i.test(joined)) {
    return `${engineName} 未登录或鉴权已失效，请重新登录`;
  }
  if (/no output produced|auto-denied|permission denied/i.test(joined)) {
    const tail = cleanLines.slice(-2).join(' ').slice(0,180);
    return `${engineName} 权限受限未产出内容：${tail}`;
  }
  const errorLine = [...cleanLines].reverse().find(l=>/\bERROR\b|失败|异常|denied|timeout|ETIMEDOUT|ECONNREFUSED/i.test(l))
    ?? cleanLines.at(-1);
  if (errorLine) {
    const compact = errorLine.replace(/^ERROR:\s*/i,'').slice(0,220);
    return `${engineName} 执行失败（退出码 ${exitCode ?? '未知'}）：${compact}`;
  }
  return `${engineName} 执行失败（退出码 ${exitCode ?? '未知'}）`;
}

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

export const maxConcurrency:AutopilotConcurrencyConfig = {text:2,image:2,video:4,postEdit:1,ledger:1};
export type RunnerChange = {kind:'started'|'progress'|'finished';record:AgentRunRecord;progress?:AgentProgressPayload};

export class Runner {
  readonly latestProgress = new Map<string,AgentProgressPayload>();
  private listeners = new Set<(event:RunnerChange)=>void>();
  private limits = {...maxConcurrency};
  private slots = new Map<string,AutopilotSlotKey[]>();

  onChange(listener:(event:RunnerChange)=>void) {
    this.listeners.add(listener);
    return ()=>this.listeners.delete(listener);
  }
  private notify(event:RunnerChange) {
    for (const listener of this.listeners) listener(event);
  }
  setConcurrencyLimits(limits:Partial<AutopilotConcurrencyConfig>) {
    for (const key of Object.keys(maxConcurrency) as AutopilotSlotKey[]) {
      const n = limits[key];
      if (n===undefined) continue;
      requireInput(Number.isInteger(n) && n>0 && n<=maxConcurrency[key],'并发数超出安全上限');
      this.limits[key]=n;
    }
  }
  getSlots() {
    const slots = {} as AutopilotSlotsState;
    for (const key of Object.keys(this.limits) as AutopilotSlotKey[]) {
      slots[key]={max:this.limits[key],used:[...this.slots.values()].filter(keys=>keys.includes(key)).length};
    }
    return slots;
  }
  private checkCapacity(keys:AutopilotSlotKey[],targets:string[]) {
    const slots = this.getSlots();
    if (keys.some(k=>slots[k].used>=slots[k].max) || targets.some(k=>this.activeTargets.has(k)))
      throw new ApiError(409,'RUN_ALREADY_ACTIVE','并发槽位或目标资源占用中');
  }

  readonly records = recoverRuns();
  readonly streams = new Map<string,EventStream>();
  private activeTargets = new Set<string>();
  private running = new Map<string,{stop:()=>void;done:Promise<void>}>();
  active() { return [...this.running.keys()].map(id=>this.records.get(id)!); }

  async cancel(id:string) {
    const current = found(this.running.get(id));
    current.stop();
    await current.done;
    return {runId:id,status:this.records.get(id)!.status};
  }

  start(input:StartAgentRunReq,estimatedCreditsCents?:number,retryingStep=false,requireImageApproval=input.source==='autopilot') {
    const {projectId,seasonId,episodeId,mode,step,profileId,userInstruction,taskKind='general',postEditMode='full'} = input;
    const stage = PIPELINE_STAGES.find(s=>s.step===step);
    const {targetAssetRelPath,happywanTaskNo,targetAssetRef,source='manual',batchId,skipAutoImageGen} = input;
    const image = taskKind==='image_gen';
    requireInput(source==='manual' || source==='autopilot');
    requireInput(batchId===undefined || typeof batchId==='string');
    requireInput(skipAutoImageGen===undefined || typeof skipAutoImageGen==='boolean');
    requireInput(targetAssetRef===undefined || (image && !targetAssetRelPath && typeof targetAssetRef==='string' &&
      /^(?:场景|角色|客串|道具UI_|道具)\d+[A-Z]?$/.test(targetAssetRef)),'资产编号不合法');
    const video = taskKind==='video_gen';
    const postEdit = taskKind==='post_edit';
    const ledgerSync = !video && !postEdit && taskKind==='general' && step===6;
    const promptCompile = !video && !postEdit && taskKind==='general' && step===5;
    const promptTargetTaskNo = promptCompile
      ? (happywanTaskNo || userInstruction?.match(/任务\s*(\d{2})/)?.[1])
      : undefined;
    requireInput(targetAssetRelPath===undefined || (taskKind==='image_gen' && typeof targetAssetRelPath==='string' && targetAssetRelPath));
    requireInput(taskKind==='general' || taskKind==='image_gen' || video || postEdit,'任务类型不合法');
    requireInput(postEditMode==='full' || postEditMode==='rough_only','后期剪辑模式不合法');
    requireInput(stage && (mode==='dry-run' || mode==='cli') && (userInstruction===undefined || typeof userInstruction==='string'));
    const ep = getEpisode(projectId,seasonId,episodeId);
    const upstream = mode==='cli' && taskKind==='general' && step>=2 && step<=5 ? stepBaseline(ep,step) : undefined;
    const {episodeKey,steps,circuitBreakerTripped} = ep.detail;
    const epActive = this.active().filter(r=>r.projectId===projectId && r.episodeKey===episodeKey);
    const activeVideoTasks = epActive.filter(r=>r.taskKind==='video_gen').map(r=>r.happywanTaskNo!);
    const blocked = epActive.some(r=>{
      const general = r.taskKind==='general';
      if (ledgerSync) return general && r.step!==4 && r.step!==5;
      if (general && r.step===6) return !(image || video || postEdit || step===4 || promptCompile);
      if (video) return !(r.taskKind==='video_gen' || r.taskKind==='image_gen' ||
        (general && r.step===5 && r.happywanTaskNo && r.happywanTaskNo!==happywanTaskNo));
      if (promptCompile) return !(r.taskKind==='image_gen' ||
        (r.taskKind==='video_gen' && promptTargetTaskNo && r.happywanTaskNo!==promptTargetTaskNo));
      if (image) return !(r.taskKind==='video_gen' || (general && r.step===5) ||
        (r.taskKind==='image_gen' && targetAssetRef && r.targetAssetRef && targetAssetRef!==r.targetAssetRef));
      return true;
    });
    if (blocked) throw new ApiError(409,'RUN_ALREADY_ACTIVE','本集已有互斥任务运行中');
    if (!postEdit && step===2 && steps[0].status!=='completed') throw new ApiError(409,'BEAT_APPROVAL_REQUIRED','请先拍板节拍表');
    if (!postEdit && (step===2 || step===3) && circuitBreakerTripped) throw new ApiError(409,'CIRCUIT_BREAKER_TRIPPED','质检已熔断');
    if (postEdit) {
      if (!ep.detail.videoClips.length) throw new ApiError(409,'STEP_GATE_BLOCKED','请先在 04B 生成至少一条视频底片后再预装剪映草稿');
      if (source==='autopilot') {
        const report = validateEpisode(ep,'happywan') as HappyWanValidationReport;
        const main = report.tasks.filter(t=>!t.isSkip && !voiceLabel(ep,t.taskNo));
        requireInput(main.length && main.every(t=>t.videoRelPath),'正片底片尚未齐备');
      }
    } else if (steps[step-1].status==='locked') {
      throw new ApiError(409,'STEP_GATE_BLOCKED','请先完成上一步');
    }
    const asset = targetAssetRelPath ? mediaTarget(projectId,targetAssetRelPath) : undefined;
    requireInput(!asset || asset.image,'重绘只支持图片资产');
    const targets:string[] = [];
    const assetKey = (ref:string)=>{
      const local=asset?.rel.startsWith('分季生产/') || ep.assets.some(a=>a.relPath.startsWith(ep.seasonDir+'/') &&
        a.name.replace(/^S\d+_/,'').startsWith(ref+'_'));
      const scope = local || ref.startsWith('客串') ? seasonId : 'shared';
      return 'assetRef:'+projectId+':'+scope+':'+ref.toLowerCase();
    };
    if (asset) {
      targets.push('asset:'+projectId+':'+asset.rel.toLowerCase());
      const ref = /^(?:S\d+_)?((?:场景|角色|客串|道具UI_|道具)\d+[A-Z]?)_/.exec(asset.name)?.[1];
      if (ref) targets.push(assetKey(ref));
    }
    if (ledgerSync) targets.push('ledger:'+projectId);
    if (postEdit) targets.push('post_edit:global');
    if (video && happywanTaskNo) {
      targets.push('video:'+projectId+':'+episodeKey+':'+happywanTaskNo);
      const label = voiceLabel(ep,happywanTaskNo);
      if (label) {
        const character = parseVoiceSeedCharacter(label);
        requireInput(character,'定音任务缺少角色名');
        targets.push('voice:'+projectId+':'+character);
      }
    }
    const noCodex=mode==='cli'&&source==='autopilot'&&image&&!profileId&&
      !getProfiles().some(p=>p.enabled&&p.runnerType==='codex'&&p.role!=='post_edit'&&
        (!p.autoConfigured||!!p.resolvedPath&&fs.statSync(p.resolvedPath,{throwIfNoEntry:false})?.isFile()));
    const apiOnly=noCodex&&!requireImageApproval&&!asset&&!!targetAssetRef&&hasApimartImageFallback(ep.root);
    requireInput(!noCodex||apiOnly,'Codex 生图执行器不可用，未调用 API');
    const profile = mode==='cli' && !video && !apiOnly ? selectProfile(taskKind,step,profileId) : undefined;
    if(image&&profile&&source==='autopilot')requireInput(profile.runnerType==='codex','补图只允许使用 Codex 或本集已授权的 API');
    if (asset && profile) requireInput(profile.runnerType==='codex' && !profile.argsTemplate.some(a=>a.includes('{{outputFile}}')),
      '单资产重绘需要不含步骤输出文件的 Codex 执行器');
    const keys:AutopilotSlotKey[] = [video ? 'video' : image || (profile?.runnerType==='codex' && postEdit) ? 'image' : 'text'];
    if (ledgerSync) keys.push('ledger');
    if (postEdit) keys.push('postEdit');
    this.checkCapacity(keys,targets);
    const job = video ? confirmHappywanTask(ep,input) : undefined;
    if (profile && !postEdit && stage.requiresIsolatedSession) requireIsolatedSession(profile);
    const engineLabel = apiOnly?'APIMart 生图平台（本集已授权）':video ? 'HappyWan' : postEdit
      ? (profile ? (profile.modelLabel || profile.name) : 'DSH · WorkBuddy 池子（演练预览）')
      : profile ? (profile.modelLabel || profile.name)+(image ? '（视觉生图）' : '')
      : image ? '本机 Codex（演练预览）'
      : (step===1 || step===3) ? 'Gemini Neon (High)（演练预览）'
      : 'DSH · WorkBuddy 池子（演练预览）';
    const plan = assembleMount(ep,step,taskKind);
    const runId = randomUUID();
    const originalVersion=asset&&source==='autopilot'?imageVersion(ep.root,asset.rel):undefined;
    const staging = asset && asset.folder+'/.staging_'+runId+path.extname(asset.name);
    if (asset) {
      const stat = fs.statSync(resolveSafeProjectPath(ep.root,asset.rel),{throwIfNoEntry:false});
      plan.files.push({relPath:asset.rel,label:'重绘原图',readOnly:true,exists:!!stat,sizeBytes:stat?.size ?? 0,estimatedTokens:0});
      plan.totalBytes+=stat?.size ?? 0;
    }
    const projectAbs = ep.root.replace(/\\/g, '/');
    const absPath = (rel:string) => path.join(ep.root,rel).replace(/\\/g, '/');
    const files = plan.files.map(file=>`${file.relPath}（绝对路径：${absPath(file.relPath)}）${file.readOnly?'（只读）':''}`);
    const {spec,rhythmMode} = episodeScriptConfig(ep.state, ep.detail.episodeNumber);
    const step2FormatNote = step === 2 && !image ? (
      rhythmMode === 'four_beat'
        ? '剧本格式要求：头部显式声明「本集主喜剧引擎（引擎 A–E）」，正文放在 `## 二、` 之后，按 `### 【第1拍 · …】` 至 `### 【第4拍 · …】` 组织，段落以连续时间轴（如 `0:00-0:09`、`0:09-0:33`… 从 `0:00` 连续衔接至总时长）开头，对白用 `**角色名**（动作/语气）：“台词”`，动作行以 `△ ` 开头。'
        : '剧本格式要求：头部显式声明「本集主喜剧引擎（引擎 A–E）」，正文放在 `## 二、` 之后，段落以连续时间轴（如 `0:00-0:17`、`0:17-0:44`… 从 `0:00` 连续衔接至总时长）开头，对白用 `**角色名**（动作/语气）：“台词”`，动作行以 `△ ` 开头。'
    ) : undefined;
    const step6LedgerNote = ledgerSync
      ? `定稿账本自动回写要求（当前完成集：${seasonId} ${episodeId}，第 ${ep.detail.episodeNumber} 集）：请阅读本集定稿剧本，直接调用文件写入工具（如 write_file / Write）原地更新以下三份文件，并在完成后立即结束：① 状态库/06_实时状态账本.json（必须为合法 UTF-8 JSON，保留原有完整结构与「角色状态账本」数组，同步本集角色欠款、身份/岗位、衣着与道具变更、更新「下集开场无缝衔接」「当前单元进度」「最近更新日期」，并将「已完成集数」更新为至少 ${ep.detail.episodeNumber}）；② ${ep.seasonDir}/07_本季单元点子池与暗线排期.md（更新本集所属弧线与单元状态）；③ PROGRESS.md（更新第 ${ep.detail.episodeNumber} 集进度行与最近更新时间）。严禁修改 规则库/ 与 AGENTS.md。`
      : undefined;
    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp']);
    const snapshotImageAssets = (targetEp: ReturnType<typeof getEpisode>) => {
      const snap = new Map<string, { size: number; mtimeMs: number }>();
      for (const item of targetEp.assets) {
        if (!imageExts.has(item.ext.toLowerCase())) continue;
        const st = fs.statSync(resolveSafeProjectPath(targetEp.root, item.relPath), { throwIfNoEntry: false });
        if (st?.isFile()) snap.set(item.relPath, { size: st.size, mtimeMs: st.mtimeMs });
      }
      return snap;
    };
    const collectMissingStoryboardAssets = (board: StoryboardValidationReport) => {
      const missingMap = new Map<string, string[]>();
      for (const s of board.shots) {
        for (const a of s.resolvedAssets) {
          if (a.existsOnDisk) continue;
          const list = missingMap.get(a.ref) ?? [];
          if (!list.includes(s.shotNo)) list.push(s.shotNo);
          missingMap.set(a.ref, list);
        }
      }
      return missingMap;
    };
    const buildMissingAssetNote = (
      targetEp: ReturnType<typeof getEpisode>,
      missingMap: Map<string, string[]>
    ) => {
      if (!missingMap.size) return '当前分镜引用的资产（含主要角色三视图与特写）均已存在于磁盘，请核对无需重复生成。';
      const items = [...missingMap.entries()].map(([ref, sList]) => {
        if (/^角色\d+[A-Z]?$/.test(ref)) {
          const matches = targetEp.assets.filter(a => a.name.startsWith(ref + '_') || new RegExp(`^S\\d+_${ref}_`, 'i').test(a.name));
          const hasFront = matches.some(a => a.category === 'character_front' || a.name.includes('正面定妆'));
          const hasSheet = matches.some(a => a.category === 'character_sheet' || a.name.includes('三视图'));
          if (hasFront && !hasSheet) {
            const frontName = matches.find(a => a.category === 'character_front' || a.name.includes('正面定妆'))?.name ?? '';
            return `${ref}（${sList.join('、')}）——已有正面定妆图「${frontName}」，缺少配套 16:9「三视图与特写.png」，请直接以该正面定妆图为垫图补齐三视图与特写`;
          }
          if (!hasFront && hasSheet) return ref+'（'+sList.join('、')+'）已有三视图，仅补齐正面定妆图';
          if (!hasFront && !hasSheet) {
            return `${ref}（${sList.join('、')}）——主要角色缺全套，必须两步连出：① 先生成纯白底全身「正面定妆.png」，② 紧接着以刚生成的正面定妆图为垫图立刻生成 16:9「三视图与特写.png」`;
          }
        }
        return `${ref}（${sList.join('、')}）`;
      });
      return '本次检测到的缺失资产编号（仅需补绘以下缺失项，已存在的资产严禁重复生成或覆盖）：' + items.join('；');
    };
    const buildImageGenPrompt = (
      targetEp: ReturnType<typeof getEpisode>,
      imgPlan: ReturnType<typeof assembleMount>,
      missingMap: Map<string, string[]>,
      extraInstruction?: string
    ) => {
      const imgFiles = imgPlan.files.map(file=>`${file.relPath}（绝对路径：${absPath(file.relPath)}）${file.readOnly?'（只读）':''}`);
      return [
        imgPlan.role,
        `工作目录：${projectAbs}`,
        `${seasonId} ${episodeId}：调用本机 Codex 生图，依据分镜逐项核对已有图片，只生成缺失的角色定妆、三视图、客串角色、道具和场景母图。`,
        buildMissingAssetNote(targetEp, missingMap),
        '主要角色两步连出铁律：凡缺失项为主要/常驻角色（编号以「角色」开头，如 角色04、角色04B、角色05），生成纯白底全身「正面定妆.png」后必须紧接着以该正面定妆图为参考垫图，在同一轮内立刻生成配套 16:9 横版「三视图与特写.png」（纯白底、正面+侧面+背面等高全身空手站立+右侧头部特写），两张图缺一不可！单集客串（客串XX）仅需 1 张「正面定妆.png」（免三视图）。',
        '防热门 IP 视觉撞型与版权过审铁律：所有角色造型、发型、头饰与服饰必须坚持原创东方仙侠剪裁与克制配色，严禁撞脸或堆叠热门 3D 国漫/手游（如哪吒、王者荣耀、原神、主流仙侠 3D 番）的标志性高危元素组合（例如高饱和橘红大卷双马尾 + 大号分叉珊瑚红龙角 + 胸口大金龙刺绣立领旗袍等），防止视频平台触发版权拒审。',
        '仅使用以下挂载文件，严禁修改规则库/ 与 AGENTS.md，不改写分镜、人设或提示词库。',
        ...imgFiles,
        '归档铁律：沿用分镜资产编号，文件名必须严格直接以「编号_中文名称_视图.png」开头（如 角色04B_苏清影_财务常态_正面定妆.png、角色04B_苏清影_财务常态_三视图与特写.png、客串02_无尘佛子_正面定妆.png、场景04_玄光禅宗大殿_全景.png），严禁在编号前加 S01_ 等季号前缀，分类归档，禁止覆盖已有素材。',
        ...sharedDirs.slice(0,3).map(dir=>'共享资产库/'+dir+'/'),
        ...seasonDirs.map(dir=>targetEp.seasonDir+'/本季专属资产/'+dir+'/'),
        extraInstruction,
      ].filter(Boolean).join('\n');
    };
    const collectDiffGeneratedAssets = (
      afterEp: ReturnType<typeof getEpisode>,
      beforeSnap: Map<string, { size: number; mtimeMs: number }>,
      singleTargetRel?: string
    ) => {
      const afterBoard = afterEp.files[3].exists
        ? (validateEpisode(afterEp,'storyboard') as StoryboardValidationReport)
        : null;
      const generated: GeneratedAssetItem[] = [];
      for (const item of afterEp.assets) {
        if (!imageExts.has(item.ext.toLowerCase())) continue;
        if (targetAssetRef && !item.name.replace(/^S\d+_/,'').startsWith(targetAssetRef+'_')) continue;
        const st = fs.statSync(resolveSafeProjectPath(afterEp.root, item.relPath), { throwIfNoEntry: false });
        if (!st?.isFile()) continue;
        const prev = beforeSnap.get(item.relPath);
        const isSingleTarget = Boolean(singleTargetRel && item.relPath === singleTargetRel);
        if (!prev || prev.size !== st.size || prev.mtimeMs !== st.mtimeMs || isSingleTarget) {
          const referencedShots = afterBoard
            ? afterBoard.shots
                .filter((s) =>
                  s.resolvedAssets.some(
                    (ra) =>
                      ra.name === item.name ||
                      (ra.url && ra.url.split('?')[0] === item.url.split('?')[0])
                  )
                )
                .map((s) => s.shotNo)
            : [];
          generated.push({
            relPath: item.relPath,
            name: item.name,
            url: item.url,
            category: item.category,
            size: item.size,
            ext: item.ext,
            created: !prev,
            referencedShots,
          });
        }
      }
      return { generated, afterBoard };
    };
    const missingMapInitial = image && !asset
      ? collectMissingStoryboardAssets(validateEpisode(ep, 'storyboard') as StoryboardValidationReport)
      : new Map<string, string[]>();
    if (targetAssetRef) {
      requireInput(missingMapInitial.has(targetAssetRef),'该编号不属于本集缺失资产');
      for (const ref of missingMapInitial.keys()) if (ref!==targetAssetRef) missingMapInitial.delete(ref);
    }
    targets.push(...[...missingMapInitial.keys()].map(assetKey));
    this.checkCapacity(keys,targets);
    const parallelVideoGuardNote = promptCompile && promptTargetTaskNo && activeVideoTasks.length
      ? `并行生片保护铁律：当前任务 ${activeVideoTasks.join('、')} 正在云端生成视频，本次只允许原地修订「任务 ${promptTargetTaskNo}」区块正文，严禁删改、合并或重排其他任何任务的编号与内容。`
      : undefined;
    const outputNote = plan.outputRelPath ? `输出：${plan.outputRelPath}（绝对路径：${absPath(plan.outputRelPath)}）` : undefined;
    const beatReviewNote = !image && !postEdit && !job && step === 1
      ? '【主创拍板摘要 · 必写】在本集节拍表主标题之后、正文之前加入「## 主创审批摘要」，只写两项：'
        + '「本集概要：」不超过 160 字，交代本集主角目标、主要冲突、反转和结尾钩子；'
        + '「设计思路：」不超过 120 字，交代主喜剧机制、四拍为何这样安排以及如何收尾。'
        + '这是给主创拍板的简明摘要，不复制时间轴、字数配额、镜头清单或完整节拍表；节拍表正文仍须完整保留。'
      : undefined;
    const postEditPlanRel = `${ep.episodeDir}/剪映成片/${episodeId}_剪映编排单.json`;
    const postEditCueRel = `${ep.episodeDir}/剪映成片/${episodeId}_导剪操作单.json`;
    const postEditAuditStep = profile?.runnerType === 'dsh'
      ? '2) 极速声画对齐（DSH 纯文本高速通道，严禁循环折腾与生成拼图）：当前引擎为纯文本模型，**禁止生成关键帧拼图，也禁止尝试调用 view_image 或反复写检测脚本**。请直接读取已挂载的定稿剧本、分镜表、HappyWan 视频提示词与第 1 步生成的底片体检报告（其中已给出每条主视频实测精确时长、画面左右构图、安全区坐标与路线 A 全息停留窗口）；最多允许执行 **1 次** 轻量 Python/FFmpeg 音频响度检测脚本（耗时 ≤ 15 秒，只输出每条主视频每 0.5 秒的 RMS dB / 静音与瞬态冲击点摘要，若 `_声画快检/快检数据.json` 已存在可直接读取复用），然后立即进入第 3 步写盘（全流程控制在 5 轮工具调用内完成）。'
      : '2) 声画核对（极速零卡死方案，严禁阻塞与大包）：**本机网络对 OpenAI 云端文件上传（oaiusercontent.com）会触发 300 秒死等超时，因此禁止调用 video_understanding，也禁止在工具输出里一次性塞入 input_audio 音频二进制或超过 4 张大图（单轮图片总 base64 超过 500KB 会卡死 WebSocket 连接）**。请直接用 1 次本机 Python + FFmpeg 脚本同时完成两件事：① 为每条当前生效主视频生成轻量化 1fps 关键帧缩略拼图（单张 JPEG 严格压缩至 ≤ 80KB，例如单帧宽 240px、4 列、quality=75，逐张或每 2 张分批调用 view_image 亲眼核对动作落点、构图与避脸空域）；② 对每条主视频提取每 0.5 秒的音频响度（RMS dB、峰值 dB、静音区间与高频瞬态冲击点），结合已挂载的定稿剧本/分镜表/提示词，精确判定每句台词真实起止秒数、原片已自带哪些环境/动作音效、以及哪些关键卡点缺失必须人工补音。整个声画核对须在 60 秒内完成，随后立即进入第 3 步写盘。';
    const prompt = (job ? ['HappyWan 任务 '+happywanTaskNo,job.result.resolution,mode==='dry-run'?'仅本地预检':'已确认估价'] :
      asset ? [plan.role,'仅重绘单张资产：'+asset.rel,...files,userInstruction,
        '防热门 IP 视觉撞型铁律：坚持原创东方仙侠剪裁与克制配色，严禁模仿或撞型热门动漫/游戏 IP 角色特征，确保通过视频平台版权审核。',
        '必须保持原图文件格式，禁止改写原图或其他任何文件。唯一允许的输出路径：'+staging] :
      postEdit ? [
        '你是漫剧后期导剪与剪映草稿预装引擎。目标：结合底片实测时长、音频响度包络与定稿剧本/分镜/提示词，帮后期剪辑师在剪映专业版中生成「纯净未切主轨 + 精修透明全息 UI 合成卡 + 全时长 BGM 配乐规划轨 + 精简必补音效规划轨（彻底过滤原片自带音效）」，绝不越权乱切视频、绝不混入旧版本废片、绝不生成粗糙字幕。',
        `工作目录：${projectAbs}`,
        `当前集：${seasonId} ${episodeId}（${episodeKey}），构建模式：${postEditMode === 'rough_only' ? 'rough_only（仅纯净未切主轨+隐藏规划轨）' : 'full（纯净主轨+精修全息UI卡+全时长BGM规划轨+必补音效规划轨+库音自动铺轨）'}`,
        '请按以下 3 步顺序执行：',
        `1) 在项目根目录运行：python 工具/剪映草稿构建工具.py probe "${ep.episodeDir}" --skip-asr，读取生成的「${ep.episodeDir}/剪映成片/${episodeId}_底片体检报告.json」，获取每条当前生效主视频底片的实测时长、路线A 全息UI/绿幕图以及「共享资产库/05_音效与配乐库/」清单。`,
        postEditAuditStep,
        `3) 结合亲耳听音看画的结果、已挂载定稿剧本/分镜表/提示词与《10_音色混响与剪辑规范.md》，编写/更新编排单 JSON：${postEditPlanRel}（写完即可结束，片场宿主机后端会自动执行 剪映草稿构建工具.py build 将草稿注册到剪映专业版草稿箱，无需在沙箱内跨盘写入剪映目录）。硬规范：① mainClips 只列当前生效实拍主视频，一刀不切、严禁挂载 .versions 备选轨、严禁在集末追加 SKIP 纯黑屏镜（若本集已有已采纳的局部补镜，宿主机脚本会自动铺设「01B_补镜覆轨」并在对应区间静音主轨，无需改动 mainClips）；② 严禁生成字幕轨（字幕交剪映自带识别字幕）；③ uiOverlays 只放剧情需要的全息 UI 与花字卡片（统一走「天道征信终端 · 新中式玄玉全息玻璃风」预设：scroll_debt 玉金契约/估价、warning_modal 朱砂限高/定损、pink_bill 绯霞玫金曝光账单、ad_popup 暖金普法插播、hologram_notice 通用公告并可指定 accent: gold|crimson|rose|amber），每张 UI 文案必须遵守「大字报 3 锚点、正文核心汉字 ≤ 22 字」瘦身铁律，且同一时间画面最多只允许出现 1 张简洁 UI（严禁左右并排或同时叠放多张 UI 卡，如需合并信息请浓缩为单卡），全剧风格严格统一、严禁混用花哨割裂画风，由工具向量合成透明 RGBA 卡并避开画面实测人脸空域、配剪映进出场动画，严禁生成「本内容由AI辅助生成」水印标识；④ nativeAudioAudit 逐任务记录你亲耳听出的原片自带音效与台词区间，标明哪些原声保留不动；⑤ bgmArcs 按真实完整起止时长（startSec→endSec）输出全集配乐情绪段落（mode:"music" 含 mood/title/entryExit/volumeHint/assetStem/jianyingKeyword/dialogueDuckRanges；喜剧冷场或真空死寂段显式用 mode:"silence" 标明禁铺BGM）；⑥ cueMarkers 严控数量，只放亲耳听完确认缺失或偏弱的 🔴 必补招牌音效/UI音/混响切断/死寂切点（标明 priority:"must"|"optional" 与 volumeHint），严禁把原片已自带的风雷/环境/普通动作声塞进轨道；⑦ broadcastTexts（按需输出，无则省略或空数组）：若本集剧本包含需要剪映后期「文本朗读」的系统广播/天道广播/玉质POS机播报/普法广告语音，必须逐条写入 broadcastTexts（字段：startSec、endSec、speaker、voiceHint、text），其中 text 必须是 100% 纯净可直接点朗读的播报原文（严禁掺入 [系统广播] 或任何括号备注，防止剪映朗读出备注），宿主机工具会自动创建默认闭眼的「07_系统播报待朗读_点朗读即可」轨供剪辑师一键点朗读并挂大喇叭音效！`,
        '硬铁律：严禁修改 规则库/ 与 AGENTS.md；剪映草稿由宿主机脚本按单一同名最新版直接覆盖并清理历史 _vN 副本；禁止修改剧本/分镜/提示词文档。',
        ...files,
        ...plan.extraNotes,
        userInstruction
      ] :
      image ? [buildImageGenPrompt(ep, plan, missingMapInitial, userInstruction)] : [stage.role,...(step <= 2 ? [] : [stage.description]),
      `工作目录：${projectAbs}`,
      '你正在当前项目工作目录内执行无交互任务：请直接调用文件读取工具（如 read_file / Read）读取下方挂载文件的绝对路径，再直接调用文件写入工具（如 write_file / Write）将完整 Markdown 成果写入目标输出绝对路径（不要只在对话里输出文本而不写盘）。',
      '工具铁律：严禁调用任何终端/Shell/命令执行工具（如 run_command、bash、powershell、ls、python 等）；严禁读取当前工作目录之外的任何外部文件（严禁读取用户目录下的 .agents/skills、SKILL.md、happywan-pe 等全局技能文件，读取工作目录外路径会被无交互模式直接拦截导致失败）；本项目所有编写与编译规范均已挂载在上方工作目录内，严禁改写规则库与 AGENTS.md。',
      ...files,...plan.extraNotes,beatReviewNote,step2FormatNote,step6LedgerNote,parallelVideoGuardNote,outputNote,userInstruction]).filter(Boolean).join('\n');
    const startedAt = new Date().toISOString();
    const meta = {runId,mode,step,taskKind,engineLabel,stageCode:stage.stageCode,nonSandboxedCli:mode==='cli',startedAt};
    const record:AgentRunRecord = {...meta,source,batchId,skipAutoImageGen,targetAssetRef,estimatedCreditsCents,projectId,seasonId,episodeId,episodeKey,targetAssetRelPath,happywanTaskNo:video ? happywanTaskNo : promptTargetTaskNo,profileId:video ? undefined : profile?.id ?? profileId,status:'running'};
    const stream = new EventStream();
    const abort = new AbortController();
    const emitProgress = (data:AgentProgressPayload)=>{
      this.latestProgress.set(runId,data);
      stream.emit({type:'progress',data});
      this.notify({kind:'progress',record,progress:data});
    };
    const progress = (phase:AgentProgressPhase,percent:number,headline:string,detail:string)=>
      emitProgress({phase,percent,headline,detail,engineLabel,ts:new Date().toISOString()});
    const specText = spec === 70 ? '65–70 秒' : `${spec} 秒`;
    const target = job ? '视频任务 '+happywanTaskNo : postEdit ? (postEditMode === 'rough_only' ? '预装剪映粗剪骨架草稿' : '预装剪映完整多轨草稿与导剪操作单') : asset ? asset.rel : image ? '补齐角色定妆、三视图、道具和场景母图' : step === 1 ? `${specText} · 节拍策划` : `${specText} · ${RHYTHM_MODE_CONFIG[rhythmMode].label}`;
    const headline = `AI 正在${video ? '生成视频' : postEdit ? '预装剪映专业版多轨草稿' : image ? '绘制视觉资产母图' : stepActions[step-1]}…`;
    let percent = 32;
    let pendingLine = '';
    let latestLine = '';
    let stderrTail = '';
    const validating = ()=>{
      if (pendingLine.trim() && !abort.signal.aborted) progress('generating',percent,headline,pendingLine.trim());
      progress('validating',92,'正在执行确定性校验与安全审计',
        image ? '核验分镜资产、归档路径与只读文件完整性' : '核验字数、步骤门禁与只读文件完整性');
    };
    const output = (type:'stdout'|'stderr',chunk:string)=>{
      stream.emit({type,data:{chunk,ts:new Date().toISOString()}});
      if (type==='stderr') stderrTail = (stderrTail+stripVTControlCharacters(chunk)).slice(-1500);
      if (!profile || type!=='stdout' || abort.signal.aborted) return;
      const lines = (pendingLine+stripVTControlCharacters(chunk)).split(/[\r\n]/);
      pendingLine = lines.pop()!.slice(0,160);
      const summary = lines.reverse().find(line=>line.trim());
      if (summary) {
        latestLine = summary.trim().slice(0,160);
        progress('generating',percent,headline,latestLine);
      }
    };
    if (mode==='cli') saveRun(record);
    const execute = async ():Promise<CliResult|void>=>{
      stream.emit({type:'meta',data:meta});
      stream.emit({type:'mount',data:plan});
      progress('mounting',12,'正在装载最小上下文',`已读取 ${plan.files.length} 份核心文件（约 ${plan.totalEstimatedTokens} tokens），规则库只读锁已生效`);
      progress('prompting',24,'正在编排 AI 创作指令',`${seasonId} ${episodeId} · 第 ${step} 步 ${plan.title} · ${target}`);
      stream.emit({type:'prompt',data:{content:prompt,truncated:false}});
      progress('generating',percent,headline,target);
      if (job) {
        await runHappywanTask(ep,job,record,abort.signal,message=>{
          output('stdout',message+'\n');
          progress('generating',percent,headline,message);
        },message=>output('stderr',message));
        validating();
        return;
      }
      if(apiOnly&&targetAssetRef){
        const before=snapshotImageAssets(ep);
        await runApimartImageFallback({ep,missingRefs:[targetAssetRef],userInstruction,signal:abort.signal,
          onLog:msg=>output('stdout',msg),onProgress:(pct,detail)=>progress('generating',pct,'APIMart 生图',detail)});
        const {generated,afterBoard}=collectDiffGeneratedAssets(getEpisode(projectId,seasonId,episodeId),before);
        record.generatedAssets=generated;
        requireInput(generated.length&&afterBoard&&!collectMissingStoryboardAssets(afterBoard).has(targetAssetRef),'未补齐指定资产：'+targetAssetRef);
        validating();
        return;
      }
      if (!profile) return dryRun(ep,step,abort.signal,chunk=>output('stdout',chunk),validating,
        (kind,report)=>stream.emit({type:'validation',data:{kind,report}}));
      const beforeImages = image ? snapshotImageAssets(ep) : undefined;
      if (staging) fs.mkdirSync(path.dirname(resolveSafeProjectPath(ep.root,staging,{forWrite:true})),{recursive:true});
      const cli = runCli(ep,step,runId,profile,prompt,output,validating,{reasoningEffort:ledgerSync ? 'low' : undefined});
      const details = postEdit
        ? ['正在对本集视频底片做帧率/切镜/语音时间轴体检…','正在对齐剧本零错字字幕与路线 A 全息/绿幕叠加…','正在写入剪映专业版多轨草稿与导剪路标操作单…']
        : image
        ? ['正在核对分镜与已有资产…','正在绘制缺失的视觉母图…','正在按中文规范归档图片…']
        : ['正在深度推理与核对剧情连贯性…','正在按规格雕琢分镜与细节…','正在整理结构化产出写入文件…'];
      let tick = 0;
      const timer = setInterval(()=>{
        percent += Math.ceil((86-percent)/10);
        progress('generating',percent,headline,latestLine || details[tick++ % details.length]);
        latestLine = '';
      },4000);
      stopChild = ()=>{clearInterval(timer);cli.stop();};
      let result = await cli.done.finally(()=>clearInterval(timer));
      record.exitCode = result.exitCode;
      record.readonlyAuditViolation = result.readonlyAuditViolation;
      if (result.readonlyAuditViolation.length) {
        result.error='只读文件发生变更：'+result.readonlyAuditViolation.join('、');
        output('stderr',result.error);
      }
      const stderrSummary = stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0,220);
      if (!abort.signal.aborted && !result.error && /no output produced|auto-denied/i.test(stderrTail)) {
        result.error = formatCliError(profile.modelLabel || profile.name,result.exitCode,stderrTail);
      } else if (!abort.signal.aborted && (result.error || result.exitCode!==0)) {
        result.error = formatCliError(profile.modelLabel || profile.name,result.exitCode,stderrTail,result.error);
      }
      // Re-scan before fallback. A CLI can exit successfully without producing the requested file,
      // or fail after writing one of a character's two images. Never pay to regenerate an existing one.
      let fallbackEpisode=ep;
      if(source==='autopilot'&&targetAssetRef&&!abort.signal.aborted&&!result.readonlyAuditViolation.length){
        fallbackEpisode=getEpisode(projectId,seasonId,episodeId);
        requireInput(ep.files[3].sha256===fallbackEpisode.files[3].sha256,'分镜已变化，请重新核对补图范围');
        const missing=collectMissingStoryboardAssets(validateEpisode(fallbackEpisode,'storyboard') as StoryboardValidationReport);
        if(missing.has(targetAssetRef))result.error||='未补齐指定资产：'+targetAssetRef;
        else if(result.error||result.exitCode!==0)throw Error('执行器异常但目标已落盘，请复核当前文件，未调用备用接口');
      }
      // Codex 失败（非只读违规、非手动取消）时按职责精准降级：
      // - 剪映后期（post_edit）→ 自动切第 2 引擎 DSH（WorkBuddy 池子）
      // - 飞书自动补图仅在本集已授权后可切 APIMart，选图返修始终使用 Codex。
      const codexFailed = !abort.signal.aborted &&
        profile.runnerType==='codex' &&
        profileId===undefined &&
        !result.readonlyAuditViolation.length &&
        (Boolean(result.error) || result.exitCode!==0);
      if (codexFailed && postEdit) {
        const dshProfile = selectCodexFallbackProfile();
        if (dshProfile) {
          const primaryReason = result.error ?? `退出码 ${result.exitCode}`;
          const fallbackLabel = `${dshProfile.modelLabel || dshProfile.name}（自动降级）`;
          output('stdout',`\n[引擎自动降级] ${primaryReason}，正在自动切换第 2 引擎：${fallbackLabel} 继续执行…\n`);
          record.engineLabel = fallbackLabel;
          record.profileId = dshProfile.id;
          if (mode==='cli') saveRun(record);
          emitProgress({
            phase:'generating',
            percent:Math.max(percent,40),
            headline:`Codex 不可用，已自动切换 ${dshProfile.modelLabel || 'DSH WorkBuddy 池子'} 继续执行…`,
            detail:primaryReason,
            engineLabel:fallbackLabel,
            ts:new Date().toISOString(),
          });
          let fbStderrTail = '';
          const fbOutput = (type:'stdout'|'stderr',chunk:string)=>{
            if (type==='stderr') fbStderrTail = (fbStderrTail+stripVTControlCharacters(chunk)).slice(-1500);
            output(type,chunk);
          };
          const fbCli = runCli(ep,step,`${runId}_dsh`,dshProfile,prompt,fbOutput,validating);
          const fbTimer = setInterval(()=>{
            percent += Math.ceil((88-percent)/10);
            emitProgress({
              phase:'generating',
              percent,
              headline,
              detail:latestLine || details[tick++ % details.length],
              engineLabel:fallbackLabel,
              ts:new Date().toISOString(),
            });
            latestLine = '';
          },4000);
          stopChild = ()=>{clearInterval(fbTimer);fbCli.stop();};
          result = await fbCli.done.finally(()=>clearInterval(fbTimer));
          record.exitCode = result.exitCode;
          record.readonlyAuditViolation = result.readonlyAuditViolation;
          if (result.readonlyAuditViolation.length) {
            result.error='只读文件发生变更：'+result.readonlyAuditViolation.join('、');
            output('stderr',result.error);
          } else if (!abort.signal.aborted && (result.error || result.exitCode!==0)) {
            const fbReason = formatCliError(dshProfile.modelLabel || 'DSH WorkBuddy',result.exitCode,fbStderrTail,result.error);
            result.error = `${primaryReason}；降级至 DSH（WorkBuddy 池子）后仍失败：${fbReason}`;
          }
        }
      } else if (codexFailed && image && !requireImageApproval && hasApimartImageFallback(ep.root)) {
        const primaryReason = result.error ?? `退出码 ${result.exitCode}`;
        const fallbackLabel = 'APIMart 生图平台（自动降级）';
        output('stdout',`\n[生图自动降级] ${primaryReason}，正在自动切换至本机对接的 APIMart 生图平台继续出图…\n`);
        record.engineLabel = fallbackLabel;
        if (mode==='cli') saveRun(record);
        emitProgress({
          phase:'generating',
          percent:Math.max(percent,40),
          headline:'Codex 不可用，已自动切换 APIMart 生图平台继续绘制…',
          detail:primaryReason,
          engineLabel:fallbackLabel,
          ts:new Date().toISOString(),
        });
        try {
          await runApimartImageFallback({
            ep:fallbackEpisode,
            missingRefs: targetAssetRef ? [targetAssetRef] : [...missingMapInitial.keys()],
            singleStagingRel: staging,
            singleOriginalRel: asset?.rel,
            userInstruction,
            signal: abort.signal,
            onLog: (msg) => output('stdout', msg),
            onProgress: (pct, det) =>
              emitProgress({ phase: 'generating', percent: pct, headline: 'APIMart 生图平台正在绘制视觉资产…', detail: det, engineLabel: fallbackLabel, ts: new Date().toISOString() }),
          });
          result = { exitCode: 0, readonlyAuditViolation: [] };
          record.exitCode = 0;
        } catch (fbErr) {
          const fbReason = fbErr instanceof Error ? fbErr.message : String(fbErr);
          result = { exitCode: 1, readonlyAuditViolation: [], error: `${primaryReason}；降级至 APIMart 生图平台后仍失败：${fbReason}` };
          record.exitCode = 1;
        }
      }
      if (asset && staging) {
        if (result.readonlyAuditViolation.length) result.error='只读审计失败，拒绝晋升';
        await withProjectLock(projectId,()=>{
          const file = resolveSafeProjectPath(ep.root,staging,{forWrite:true});
          try {
            if (!abort.signal.aborted && !result.error && result.exitCode===0) {
              requireInput(fs.existsSync(file),'未生成暂存图片');
              requireInput(!originalVersion||originalVersion===imageVersion(ep.root,asset.rel),'返修期间原图已变更，保留当前版本，请重新审图');
              commitGeneratedVersion(asset,fs.readFileSync(file),{source:'codex'});
            }
          } finally {
            fs.rmSync(file,{force:true});
          }
        });
      }
      if (image && beforeImages && !abort.signal.aborted && !result.error && result.exitCode===0) {
        const afterEp = getEpisode(projectId,seasonId,episodeId);
        const { generated, afterBoard } = collectDiffGeneratedAssets(afterEp, beforeImages, asset?.rel);
        record.generatedAssets = generated;
        if (targetAssetRef && (!generated.length || !afterBoard || collectMissingStoryboardAssets(afterBoard).has(targetAssetRef)))
          result.error='未补齐指定资产：'+targetAssetRef;
        if (afterBoard) stream.emit({type:'validation',data:{kind:'storyboard',report:afterBoard}});
      }
      if (postEdit && mode==='cli' && !abort.signal.aborted && !result.error && result.exitCode===0) {
        const planPath = resolveSafeProjectPath(ep.root, postEditPlanRel);
        const builderPath = resolveSafeProjectPath(ep.root, '工具/剪映草稿构建工具.py');
        const cuePath = resolveSafeProjectPath(ep.root, postEditCueRel);
        if (source==='autopilot') requireInput(fs.existsSync(planPath) && fs.existsSync(builderPath),'缺少剪映编排单或构建工具');
        if (fs.existsSync(planPath) && fs.existsSync(builderPath)) {
          progress('validating',94,'正在向剪映专业版草稿箱注册多轨工程','宿主机执行剪映草稿构建工具（直接覆盖同名最新草稿）');
          const built = spawnSync('python',[builderPath,'build',planPath,'--mode',postEditMode],{
            cwd:ep.root,encoding:'utf8',windowsHide:true,timeout:120000,
            env:{...process.env,PYTHONIOENCODING:'utf-8'},
          });
          if (built.stdout) output('stdout',built.stdout);
          if (built.stderr) output('stderr',built.stderr);
          if (built.status !== 0) {
            result.error = `剪映草稿构建失败（退出码 ${built.status}）：${(built.stderr || built.stdout || '').trim().slice(-240)}`;
          }
        }
        if (!result.error && !fs.existsSync(cuePath)) {
          result.error = `后期剪辑已结束但未生成导剪操作单（${postEditCueRel}）`+(stderrSummary ? `：${stderrSummary}` : '，请展开详细输出查看原因');
        } else if (!result.error) {
          try {
            const parsed = JSON.parse(fs.readFileSync(cuePath, 'utf8').replace(/^\uFEFF/, ''));
            if (!parsed?.draftName) result.error = '导剪操作单缺少 draftName 字段';
            else if (source==='autopilot' && !(Date.parse(parsed.generatedAt)>Date.parse(startedAt)))
              result.error='未生成新的导剪操作单';
          } catch {
            result.error = '导剪操作单 JSON 格式无效';
          }
        }
      }
      if (ledgerSync && mode==='cli' && !abort.signal.aborted && !result.error && result.exitCode===0) {
        await withProjectLock(projectId,()=>{
          const locked = getEpisode(projectId,seasonId,episodeId);
          const ledger = locked.ledger;
          requireInput(ledger && typeof ledger==='object' && !Array.isArray(ledger) &&
            (!('角色状态账本' in ledger) || Array.isArray(ledger.角色状态账本)),'账本 JSON 结构不合法');
          const count = ledger.已完成集数;
          requireInput((typeof count==='number' || typeof count==='string') && Number.isSafeInteger(Number(count)) &&
            Number(count)>=locked.detail.episodeNumber,'账本已完成集数不足');
          requireInput(locked.files[1].sha256 && locked.files[1].sha256===ep.files[1].sha256,'定稿剧本已变化或缺失');
          locked.state.step6Committed=true;
          locked.state.ledgerScriptSha256=locked.files[1].sha256;
          (locked.state.history ??= []).push({at:new Date().toISOString(),action:'auto-commit-ledger',
            note:'AI 自动回写定稿账本并自动确认完成',batchId});
          recordStep(locked,6);
        });
      }
      if (!image && !postEdit && !abort.signal.aborted && step>=1 && step<=5 && !result.error && result.exitCode===0) {
        const current = getEpisode(projectId,seasonId,episodeId);
        const checkedBaseline=(target:typeof ep)=>{
          const baseline=stepBaseline(target,step);
          requireInput(isDeepStrictEqual(upstream,baseline),'上游文件或规格在任务执行期间已变更，已拒绝登记旧产物');
          return baseline;
        };
        // 先阻止旧产物参与校验和自动补图，登记时在项目锁内再核对一次。
        if (upstream) checkedBaseline(current);
        const written = current.files[step-1];
        if (!written.exists || !written.content.trim()) {
          result.error = `AI 已结束但未生成目标文件（${plan.outputRelPath}）`+(stderrSummary ? `：${stderrSummary}` : '，请展开详细输出查看原因');
        } else {
          const automatic = source==='autopilot';
          if (retryingStep) requireInput(written.sha256!==ep.files[step-1].sha256 ||
            written.mtimeMs!==ep.files[step-1].mtimeMs,'重试未更新上次失败的残留产物');
          if (automatic && step>=2) {
            if (step===2 || step===4) requireInput(current.detail.steps[step-1].status==='completed','产物校验未通过');
            if (step===3) requireInput(qaConclusion(written.content),'缺少唯一质检结论');
            if (ep.detail.steps[step-1].stale)
              requireInput(written.mtimeMs!==ep.files[step-1].mtimeMs || written.sha256!==ep.files[step-1].sha256,'未更新过期产物');
          }
          const kind = step===4 ? 'storyboard' : step===5 ? 'happywan' : step===2 || step===3 ? 'script' : undefined;
          const report = kind ? validateEpisode(current,kind) : undefined;
          if (kind && report) stream.emit({type:'validation',data:{kind,report}});
          if (automatic && step===5) {
            const wan=report as HappyWanValidationReport;
            requireInput(wan.taskCount>0 && !wan.gates.some(g=>g.status==='fail'),'视频提示词内容门禁未通过');
            const reviews=outstandingReviews(wan);
            requireInput(!reviews.length,reviews.slice(0,2).join('；')+'。检查画外陪衬，必要参考保留并在上传清单前写明参考复核。');
          }

          // Step 4 自动闭环：分镜拆解完成后，后端直接检测缺失资产图并自动调用视觉生图引擎补齐（无需人工点击、不受刷新切页影响）
          if (step === 4 && !skipAutoImageGen && mode === 'cli' && report && !abort.signal.aborted) {
            const sbReport = report as StoryboardValidationReport;
            const missingMap = collectMissingStoryboardAssets(sbReport);
            if (missingMap.size > 0) {
              let imageProfile: ReturnType<typeof selectProfile> | undefined;
              try {
                imageProfile = selectProfile('image_gen', 4);
              } catch (error) {
                if (!(error instanceof ApiError && error.code==='UNSUPPORTED_RUNNER')) throw error;
                output('stderr', `检测到 ${missingMap.size} 项缺失资产图，但未检测到已启用的视觉生图引擎，已跳过自动补图。\n`);
              }
              if (imageProfile && !abort.signal.aborted) {
                const missingKeys = [...missingMap.keys()];
                const previewRefs = missingKeys.slice(0, 4).join('、') + (missingKeys.length > 4 ? '…' : '');
                const imgEngineLabel = (imageProfile.modelLabel || imageProfile.name) + '（自动补齐视觉资产）';
                const imgHeadline = `分镜已完成，正在自动补齐 ${missingKeys.length} 项缺失资产图…`;
                const imgBeforeSnap = snapshotImageAssets(current);
                const imgPlan = assembleMount(current, 4, 'image_gen');
                const imgPrompt = buildImageGenPrompt(current, imgPlan, missingMap);
                let imgPercent = 64;
                const imgProgress = (phase: AgentProgressPhase, pct: number, hl: string, dt: string) =>
                  emitProgress({phase,percent:pct,headline:hl,detail:dt,engineLabel:imgEngineLabel,ts:new Date().toISOString()});

                output('stdout', `\n[自动补图] 检测到 ${missingKeys.length} 项缺失资产（${previewRefs}），后端自动调用 ${imgEngineLabel} 补齐…\n`);
                imgProgress('generating', imgPercent, imgHeadline, `缺失资产：${previewRefs}`);

                let imgPending = '';
                let imgLatest = '';
                let imgStderrTail = '';
                const imgOutput = (type:'stdout'|'stderr', chunk:string) => {
                  stream.emit({type,data:{chunk,ts:new Date().toISOString()}});
                  if (type==='stderr') imgStderrTail = (imgStderrTail+stripVTControlCharacters(chunk)).slice(-1500);
                  if (type!=='stdout' || abort.signal.aborted) return;
                  const lines = (imgPending+stripVTControlCharacters(chunk)).split(/[\r\n]/);
                  imgPending = lines.pop()!.slice(0,160);
                  const summary = lines.reverse().find(line=>line.trim());
                  if (summary) {
                    imgLatest = summary.trim().slice(0,160);
                    imgProgress('generating', imgPercent, imgHeadline, imgLatest);
                  }
                };
                const imgValidating = () => {
                  if (imgPending.trim() && !abort.signal.aborted) imgProgress('generating', imgPercent, imgHeadline, imgPending.trim());
                  imgProgress('validating', 94, '正在核验自动补齐的资产图', '校验归档路径、分镜引用与只读文件完整性');
                };

                const imgTargets = missingKeys.map(assetKey);
                this.slots.delete(runId);
                const imgKeys:AutopilotSlotKey[]=[imageProfile.runnerType==='agy' ? 'text' : 'image'];
                this.checkCapacity(imgKeys,imgTargets);
                this.slots.set(runId,imgKeys);
                targets.push(...imgTargets);
                imgTargets.forEach(key=>this.activeTargets.add(key));
                const imgCli = runCli(current, 4, `${runId}_img`, imageProfile, imgPrompt, imgOutput, imgValidating);
                const imgDetails = ['正在核对缺失资产编号与美术锚点…','正在调用视觉引擎绘制缺失资产图…','正在按规范命名归档至资产库…'];
                let imgTick = 0;
                const imgTimer = setInterval(() => {
                  imgPercent += Math.ceil((90 - imgPercent) / 8);
                  imgProgress('generating', imgPercent, imgHeadline, imgLatest || imgDetails[imgTick++ % imgDetails.length]);
                  imgLatest = '';
                }, 4000);
                stopChild = () => { clearInterval(imgTimer); imgCli.stop(); };

                const imgRes = await imgCli.done.finally(() => clearInterval(imgTimer));
                if (imgRes.readonlyAuditViolation.length) {
                  record.readonlyAuditViolation = [...new Set([...(record.readonlyAuditViolation ?? []), ...imgRes.readonlyAuditViolation])];
                  output('stderr', '自动补图触发只读文件变更：' + imgRes.readonlyAuditViolation.join('、') + '\n');
                }
                let finalImgRes = imgRes;
                let finalImgStderr = imgStderrTail;
                if (!requireImageApproval && !abort.signal.aborted && imageProfile.runnerType==='codex' && !imgRes.readonlyAuditViolation.length && (imgRes.error || imgRes.exitCode !== 0) && hasApimartImageFallback(current.root)) {
                  const primaryReason = formatCliError(imageProfile.modelLabel || 'Codex', imgRes.exitCode, imgStderrTail, imgRes.error);
                  output('stdout', `\n[自动补图降级] ${primaryReason}，自动切换至本机对接的 APIMart 生图平台继续补图…\n`);
                  imgProgress('generating', imgPercent, 'Codex 不可用，已切换 APIMart 生图平台补图…', primaryReason);
                  try {
                    await runApimartImageFallback({
                      ep: current,
                      missingRefs: missingKeys,
                      signal: abort.signal,
                      onLog: (msg) => imgOutput('stdout', msg),
                      onProgress: (pct, det) => imgProgress('generating', pct, 'APIMart 生图平台正在自动补齐缺失资产图…', det),
                    });
                    finalImgRes = { exitCode: 0, readonlyAuditViolation: [] };
                    finalImgStderr = '';
                  } catch (fbErr) {
                    const fbReason = fbErr instanceof Error ? fbErr.message : String(fbErr);
                    finalImgRes = { exitCode: 1, readonlyAuditViolation: [], error: `${primaryReason}；降级至 APIMart 生图平台后仍失败：${fbReason}` };
                  }
                }
                const afterImgEp = getEpisode(projectId, seasonId, episodeId);
                const { generated, afterBoard } = collectDiffGeneratedAssets(afterImgEp, imgBeforeSnap);
                if (generated.length > 0) record.generatedAssets = generated;
                if (afterBoard) stream.emit({type:'validation',data:{kind:'storyboard',report:afterBoard}});

                if (!abort.signal.aborted && (finalImgRes.error || finalImgRes.exitCode !== 0 || finalImgRes.readonlyAuditViolation.length)) {
                  const reason = formatCliError('视觉补图引擎', finalImgRes.exitCode, finalImgStderr, finalImgRes.error);
                  result.error = `分镜表已生成并保存，但自动补齐缺失资产图失败：${reason}`;
                }
              }
            }
          }
          if (step>=2 && !result.error && !abort.signal.aborted && (automatic || written.sha256!==ep.files[step-1].sha256)) {
            await withProjectLock(projectId,()=>{
              const locked=getEpisode(projectId,seasonId,episodeId);
              const baseline=checkedBaseline(locked);
              requireInput(locked.files[step-1].sha256===written.sha256,'验收期间目标文件已变化');
              recordStep(locked,step,baseline);
            });
          }
        }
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
        status=abort.signal.aborted ? 'cancelled' : 'failed';
        record.errorMessage = job && err instanceof SyntaxError
          ? 'HappyWan 任务记录格式错误'
          : (err instanceof Error ? err.message : String(err));
        stream.emit({type:'error',data:{code:'INTERNAL_ERROR',message:record.errorMessage}});
      }
      record.status = status;
      record.endedAt = new Date().toISOString();
      const durationMs = record.durationMs = Date.now()-Date.parse(startedAt);
      this.running.delete(runId);
      this.slots.delete(runId);
      targets.forEach(key=>this.activeTargets.delete(key));
      if (mode==='cli') {
        saveRun(record);
        if (job) saveHappywanJob(record,job.result);
      }
      progress('finalizing',100,status==='completed' ? 'AI 生成已完成' : status==='cancelled' ? 'AI 生成已取消' : 'AI 生成失败',
        record.errorMessage ?? `${episodeId} · ${plan.title}`);
      stream.emit({type:'done',data:{status,durationMs,exitCode:record.exitCode,readonlyAuditViolation:record.readonlyAuditViolation,generatedAssets:record.generatedAssets}});
      this.latestProgress.delete(runId);
      this.notify({kind:'finished',record});
    };
    this.records.set(runId,record);
    this.streams.set(runId,stream);
    targets.forEach(key=>this.activeTargets.add(key));
    this.slots.set(runId,keys);
    const current={stop:()=>{stopChild?.();abort.abort();},done:Promise.resolve()};
    this.running.set(runId,current);
    this.notify({kind:'started',record});
    current.done=finish();
    return {...record};
  }

  trackExternalRun(input:{
    projectId:string;
    seasonId:string;
    episodeId:string;
    episodeKey:string;
    step:StepNumber;
    taskKind:AgentTaskKind;
    engineLabel:string;
    happywanTaskNo?:string;
    targetAssetRef?:string;
    estimatedCreditsCents?:number;
    source?:AgentRunRecord['source'];
    batchId?:string;
    slotKey?:AutopilotSlotKey;
    initialLabel?:string;
    initialDetail?:string;
    stop:()=>void;
  }) {
    const runId = randomUUID();
    const startedAt = new Date().toISOString();
    const stageCode = PIPELINE_STAGES[input.step - 1].stageCode;
    const record:AgentRunRecord = {
      runId,
      projectId:input.projectId,
      seasonId:input.seasonId,
      episodeId:input.episodeId,
      episodeKey:input.episodeKey,
      step:input.step,
      stageCode,
      mode:'cli',
      taskKind:input.taskKind,
      happywanTaskNo:input.happywanTaskNo,
      targetAssetRef:input.targetAssetRef,
      source:input.source??'manual',
      batchId:input.batchId,
      engineLabel:input.engineLabel,
      nonSandboxedCli:false,
      estimatedCreditsCents:input.estimatedCreditsCents,
      status:'running',
      startedAt,
    };
    const stream = new EventStream();
    let resolveDone!:()=>void;
    const done = new Promise<void>(resolve=>{ resolveDone = resolve; });
    let closed = false;
    this.records.set(runId,record);
    this.streams.set(runId,stream);
    if (input.slotKey) this.slots.set(runId,[input.slotKey]);
    this.running.set(runId,{stop:input.stop,done});
    saveRun(record);
    const initialProgress:AgentProgressPayload = {
      phase:'mounting',
      percent:5,
      headline:input.initialLabel ?? '任务已启动…',
      detail:input.initialDetail ?? `${input.episodeId} · ${input.targetAssetRef ?? input.engineLabel}`,
      engineLabel:input.engineLabel,
      ts:startedAt,
    };
    this.latestProgress.set(runId,initialProgress);
    stream.emit({type:'progress',data:initialProgress});
    this.notify({kind:'started',record});

    return {
      runId,
      updateProgress:(percent:number,detail:string,opts?:{label?:string;remoteTaskId?:string;phase?:AgentProgressPhase})=>{
        if (closed) return;
        if (opts?.remoteTaskId && opts.remoteTaskId !== record.remoteTaskId) {
          record.remoteTaskId = opts.remoteTaskId;
          saveRun(record);
        }
        const payload:AgentProgressPayload = {
          phase:opts?.phase ?? 'generating',
          percent:Math.max(1,Math.min(99,Math.round(percent))),
          headline:opts?.label ?? '云端处理中…',
          detail,
          engineLabel:input.engineLabel,
          ts:new Date().toISOString(),
        };
        this.latestProgress.set(runId,payload);
        stream.emit({type:'progress',data:payload});
        this.notify({kind:'progress',record,progress:payload});
      },
      finish:(status:'completed'|'failed'|'cancelled',errorMessage?:string,receipt?:Pick<AgentRunRecord,'billedCents'|'remoteTerminalStatus'>)=>{
        if (closed) return;
        closed = true;
        if(receipt)Object.assign(record,receipt);
        record.status = status;
        record.endedAt = new Date().toISOString();
        const durationMs = record.durationMs = Date.now() - Date.parse(startedAt);
        if (errorMessage) record.errorMessage = errorMessage;
        this.running.delete(runId);
        this.slots.delete(runId);
        this.latestProgress.delete(runId);
        saveRun(record);
        stream.emit({
          type:'progress',
          data:{
            phase:'finalizing',
            percent:100,
            headline:status==='completed' ? '任务已完成' : status==='cancelled' ? '任务已取消' : '任务失败',
            detail:errorMessage ?? `${input.episodeId} · ${input.targetAssetRef ?? input.engineLabel}`,
            engineLabel:input.engineLabel,
            ts:record.endedAt,
          },
        });
        stream.emit({type:'done',data:{status,durationMs}});
        resolveDone();
        this.notify({kind:'finished',record});
      },
    };
  }
}
