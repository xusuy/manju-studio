import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { HappyWanValidationReport, StoryboardValidationReport } from '@manju/shared';
import { normalizeShot, taskHeadings } from '../validators/happywanValidator.js';
import { estimateHappywanTask, recoverHappywanJob } from '../agents/happywanRunner.js';
import { resolveSafeProjectPath } from '../security/pathGuard.js';
import { sha256 } from '../domain/files.js';
import { Router } from 'express';
import { PIPELINE_STAGES, RHYTHM_MODES, SCRIPT_SPEC_OPTIONS, type EpisodeSettingsReq } from '@manju/shared';
import { ApiError, found, requireInput } from '../errors.js';
import { getEpisode } from '../domain/projectScanner.js';
import { createEpisode, createSeason } from '../domain/projectScaffolder.js';
import { autoPlanEpisodeBeat } from '../domain/beatPlanner.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { saveState } from '../domain/runtimeStore.js';
import { recordStep, validateEpisode } from '../domain/pipelineState.js';
import { assembleMount } from '../domain/mountAssembler.js';
import type { Runner } from '../agents/runner.js';

export function workflowRoutes(runner:Runner) {
  const router = Router();
  const base = '/:projectId/seasons/:seasonId/episodes' as const;
  const single = '/:projectId/seasons/:seasonId/episodes/:episodeId' as const;
  router.post('/:projectId/seasons',(req,res,next)=>{
    const {projectId} = req.params;
    withProjectLock(projectId,()=>res.json({ok:true,data:createSeason(projectId,req.body)})).catch(next);
  });
  router.post(base,(req,res,next)=>{
    const {projectId,seasonId} = req.params;
    withProjectLock(projectId,()=>res.json({ok:true,data:createEpisode(projectId,seasonId,req.body.force,req.body.reason,req.body.skipAutoBeat===true)})).catch(next);
  });
  router.get(single,(req,res)=>{
    const {projectId,seasonId,episodeId} = req.params;
    res.json({ok:true,data:getEpisode(projectId,seasonId,episodeId,runner.active()).detail});
  });
  router.post(single+'/happywan/estimate',(req,res,next)=>{
    const {projectId,seasonId,episodeId} = req.params;
    const {taskNo,resolution,seed,dryRunOnly} = req.body;
    requireInput(dryRunOnly===undefined || typeof dryRunOnly==='boolean');
    estimateHappywanTask(getEpisode(projectId,seasonId,episodeId),taskNo,resolution,seed,Boolean(dryRunOnly))
      .then(data=>res.json({ok:true,data})).catch(next);
  });
  router.post(single+'/happywan/recover',(req,res,next)=>{
    const {projectId,seasonId,episodeId} = req.params;
    const {runId} = req.body;
    requireInput(typeof runId==='string' && runId.trim());
    recoverHappywanJob(getEpisode(projectId,seasonId,episodeId),runId.trim(),runner.records)
      .then(data=>res.json({ok:true,data})).catch(next);
  });
  router.patch(single+'/happywan/mapping',(req,res,next)=>{
    const {projectId,seasonId,episodeId} = req.params;
    withProjectLock(projectId,()=>{
      const ep = getEpisode(projectId,seasonId,episodeId,runner.active());
      if (ep.detail.activeRunId) throw new ApiError(409,'RUN_ALREADY_ACTIVE','本集已有任务运行中');
      const {taskNo,shotNos,expectedSha256} = req.body;
      requireInput(typeof expectedSha256==='string' && expectedSha256 && typeof taskNo==='string' && /^\d{2}$/.test(taskNo));
      const prompt = ep.files[4];
      if (expectedSha256!==prompt.sha256) throw new ApiError(409,'FILE_CONFLICT','提示词已变化，请刷新后重试');
      requireInput(Array.isArray(shotNos) && shotNos.length && shotNos.every(s=>typeof s==='string' && /^(镜\s*)?\d+$/.test(s)),
        '任务需保留至少 1 镜，镜号格式须正确');
      const {tasks} = validateEpisode(ep,'happywan') as HappyWanValidationReport;
      const {shots} = validateEpisode(ep,'storyboard') as StoryboardValidationReport;
      const selected = new Set(shotNos.map(normalizeShot));
      requireInput(tasks.filter(t=>t.taskNo===taskNo).length===1,'任务号不存在或重复');
      const ordered = [...new Set(shots.map(s=>normalizeShot(s.shotNo)).filter(n=>selected.has(n)))];
      requireInput(ordered.length===selected.size && !tasks.some(t=>t.isSkip && t.shotNos.some(n=>selected.has(n))),
        '镜号不存在或属于 SKIP');
      let content = prompt.content;
      for (const [i,match] of [...taskHeadings(content).entries()].reverse()) {
        const task = tasks[i];
        if (task.isSkip) continue;
        const moved = task.taskNo===taskNo;
        const remaining = moved ? ordered : task.shotNos.filter(n=>!selected.has(n));
        requireInput(remaining.length,'任务 '+task.taskNo+' 需保留至少 1 镜');
        if (!moved && remaining.length===task.shotNos.length) continue;
        const bracket = /\[[^\]]*\]/.exec(match[0]);
        requireInput(bracket,'任务标题缺少镜号括号');
        const start = match.index!+bracket.index;
        content = content.slice(0,start)+'['+remaining.join('+')+']'+content.slice(start+bracket[0].length);
      }
      const report = validateEpisode(ep,'happywan',content);
      const file = resolveSafeProjectPath(ep.root,prompt.relPath,{forWrite:true});
      const tmp = resolveSafeProjectPath(ep.root,prompt.relPath+'.tmp',{forWrite:true});
      fs.writeFileSync(tmp,content,{flag:'wx'});
      fs.renameSync(tmp,file);
      res.json({ok:true,data:{report,sha256:sha256(content)}});
    }).catch(next);
  });
  router.post(single+'/auto-beat',(req,res,next)=>{
    const {projectId,seasonId,episodeId} = req.params;
    withProjectLock(projectId,()=>{
      const {overwrite} = req.body;
      requireInput(!Array.isArray(req.body) && (overwrite === undefined || typeof overwrite === 'boolean'));
      if (runner.active().some(r=>r.projectId===projectId && r.seasonId===seasonId && r.episodeId===episodeId))
        throw new ApiError(409,'RUN_ALREADY_ACTIVE','本集已有任务运行中，暂不能生成节拍表');
      res.json({ok:true,data:autoPlanEpisodeBeat(projectId,seasonId,episodeId,{overwrite})});
    }).catch(next);
  });
  router.patch(single+'/settings',(req,res,next)=>{
    const {projectId,seasonId,episodeId} = req.params;
    withProjectLock(projectId,()=>{
      const {state,detail} = getEpisode(projectId,seasonId,episodeId);
      if (runner.active().some(r=>r.projectId===projectId && r.episodeKey===detail.episodeKey))
        throw new ApiError(409,'RUN_ALREADY_ACTIVE','本集已有任务运行中，暂不能修改剧作规格');
      const body = req.body;
      requireInput(body && typeof body === 'object' && Object.getPrototypeOf(body) === Object.prototype);
      const keys = Object.keys(body);
      requireInput(keys.length && keys.every(key=>key==='rhythmMode' || key==='scriptSpec'));
      const {rhythmMode,scriptSpec}:EpisodeSettingsReq = body;
      requireInput(rhythmMode === undefined || RHYTHM_MODES.includes(rhythmMode));
      requireInput(scriptSpec === undefined || SCRIPT_SPEC_OPTIONS.includes(scriptSpec));
      if (rhythmMode !== undefined) state.rhythmMode = rhythmMode;
      if (scriptSpec !== undefined) state.scriptSpec = scriptSpec;
      (state.history ??= []).push({at:new Date().toISOString(),action:'settings',note:JSON.stringify(body)});
      saveState(projectId,detail.episodeKey,state);
      if (scriptSpec !== undefined) {
        const ep = getEpisode(projectId,seasonId,episodeId);
        const beatFile = ep.files[0];
        if (beatFile.exists && beatFile.content) {
          const specLabel = scriptSpec === 70 ? '65–70 秒' : `${scriptSpec} 秒`;
          const splitIdx = beatFile.content.search(/^##\s/m);
          const head = splitIdx === -1 ? beatFile.content : beatFile.content.slice(0, splitIdx);
          const tail = splitIdx === -1 ? '' : beatFile.content.slice(splitIdx);
          const updatedHead = head.replace(
            /(?:65\s*[–—\-~～]\s*70|(?:90|120)(?:\s*±\s*3)?)\s*秒/g,
            specLabel
          );
          if (updatedHead !== head) {
            const abs = resolveSafeProjectPath(ep.root, beatFile.relPath, { forWrite: true });
            fs.writeFileSync(abs, updatedHead + tail);
            if (state.step1Approved) recordStep(getEpisode(projectId,seasonId,episodeId), 1);
          }
        }
      }
      res.json({ok:true,data:getEpisode(projectId,seasonId,episodeId,runner.active()).detail});
    }).catch(next);
  });
  router.post(single+'/gates/:action',(req,res,next)=>{
    const {projectId,seasonId,episodeId,action} = req.params;
    withProjectLock(projectId,()=>{
      const ep = getEpisode(projectId,seasonId,episodeId);
      const {state,detail} = ep;
      const {approved,note,reason,step,completed} = req.body;
      requireInput(note === undefined || typeof note === 'string');
      (state.history ??= []).push({at:new Date().toISOString(),action,note:reason ?? note});
      if (action === 'approve-beat') {
        requireInput(typeof approved === 'boolean');
        const {expectedSha256} = req.body;
        requireInput(expectedSha256 === undefined || typeof expectedSha256 === 'string');
        if (expectedSha256 !== undefined && expectedSha256 !== ep.files[0].sha256)
          throw new ApiError(409,'FILE_CONFLICT','节拍表已变化，请刷新后重试');
        if (approved && !ep.files[0].exists) throw new ApiError(409,'STEP_GATE_BLOCKED','请先填写节拍表');
        state.step1Approved = approved;
        recordStep(ep,1);
      } else if (action === 'override-circuit') {
        requireInput(typeof reason === 'string' && reason.trim());
        state.qaRejectCount = 0;
        state.circuitBreakerOverridden = true;
        saveState(projectId,detail.episodeKey,state);
      } else if (action === 'mark-step') {
        requireInput((step === 6 || step === 7) && typeof completed === 'boolean');
        if (completed && detail.steps[step-1].status==='locked')
          throw new ApiError(409,'STEP_GATE_BLOCKED','请先完成上一步');
        if (step === 6) state.step6Committed = completed;
        else state.step7Archived = completed;
        recordStep(ep,step);
      } else if (action === 'ack-stale') {
        const rawSteps = Array.isArray(req.body.steps) ? req.body.steps : step !== undefined ? [step] : [];
        requireInput(
          rawSteps.length > 0 && rawSteps.every((s: unknown) => typeof s === 'number' && [2,3,4,5,6].includes(s)),
          '请指定需要确认复核的步骤编号（2–6）'
        );
        for (const s of rawSteps as (2|3|4|5|6)[]) recordStep(ep,s);
      } else throw new ApiError(404,'NOT_FOUND','闸门不存在');
      res.json({ok:true,data:getEpisode(projectId,seasonId,episodeId,runner.active()).detail});
    }).catch(next);
  });
  router.post(single+'/validate/:kind',(req,res)=>{
    const {projectId,seasonId,episodeId,kind} = req.params;
    const {content,spec,rhythmMode} = req.body;
    requireInput(kind === 'script' || kind === 'storyboard' || kind === 'happywan');
    requireInput((content === undefined || typeof content === 'string') && (spec === undefined || SCRIPT_SPEC_OPTIONS.includes(spec)));
    requireInput(rhythmMode === undefined || RHYTHM_MODES.includes(rhythmMode));
    res.json({ok:true,data:validateEpisode(getEpisode(projectId,seasonId,episodeId),kind,content,spec,rhythmMode,{allowHistoricalExempt:content===undefined})});
  });
  router.post(single+'/post-edit/open-folder',(req,res)=>{
    const {projectId,seasonId,episodeId} = req.params;
    const {target} = req.body ?? {};
    requireInput(target==='draft' || target==='output','目录目标仅支持 draft 或 output');
    const ep = getEpisode(projectId,seasonId,episodeId);
    let absDir:string;
    if (target==='output') {
      absDir = resolveSafeProjectPath(ep.root,`${ep.episodeDir}/剪映成片`,{forWrite:true});
      fs.mkdirSync(absDir,{recursive:true});
    } else {
      const draftsRoot = path.resolve(
        path.join(process.env.LOCALAPPDATA || '', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')
      );
      const rawDraftDir = ep.detail.postEdit?.cueSheet?.draftDir;
      const candidate = rawDraftDir ? path.resolve(rawDraftDir) : draftsRoot;
      const rel = path.relative(draftsRoot, candidate);
      const insideDrafts = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      absDir = insideDrafts && fs.existsSync(candidate) ? candidate : draftsRoot;
      if (!fs.existsSync(absDir)) throw new ApiError(404,'NOT_FOUND','本机未找到剪映草稿目录');
    }
    if (process.platform==='win32') {
      const child = spawn(path.join(process.env.SYSTEMROOT || 'C:\\Windows','explorer.exe'),[absDir],{
        detached:true,stdio:'ignore',windowsHide:false,shell:false
      });
      child.unref();
    }
    res.json({ok:true,data:{path:absDir}});
  });
  router.get(single+'/steps/:step/mount',(req,res)=>{
    const {projectId,seasonId,episodeId,step} = req.params;
    const stage = found(PIPELINE_STAGES.find(s=>String(s.step)===step));
    res.json({ok:true,data:assembleMount(getEpisode(projectId,seasonId,episodeId),stage.step)});
  });
  return router;
}
