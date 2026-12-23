import { Router } from 'express';
import { PIPELINE_STAGES } from '@manju/shared';
import { ApiError, found, requireInput } from '../errors.js';
import { getEpisode } from '../domain/projectScanner.js';
import { createEpisode } from '../domain/projectScaffolder.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { saveState } from '../domain/runtimeStore.js';
import { recordStep, validateEpisode } from '../domain/pipelineState.js';
import { assembleMount } from '../domain/mountAssembler.js';
import type { Runner } from '../agents/runner.js';

export function workflowRoutes(runner:Runner) {
  const router = Router();
  const base = '/:projectId/seasons/:seasonId/episodes' as const;
  const single = '/:projectId/seasons/:seasonId/episodes/:episodeId' as const;
  router.post(base,(req,res,next)=>{
    const {projectId,seasonId} = req.params;
    withProjectLock(projectId,()=>res.json({ok:true,data:createEpisode(projectId,seasonId,req.body.force,req.body.reason)})).catch(next);
  });
  router.get(single,(req,res)=>{
    const {projectId,seasonId,episodeId} = req.params;
    res.json({ok:true,data:getEpisode(projectId,seasonId,episodeId,runner.active()).detail});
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
      } else throw new ApiError(404,'NOT_FOUND','闸门不存在');
      res.json({ok:true,data:getEpisode(projectId,seasonId,episodeId,runner.active()).detail});
    }).catch(next);
  });
  router.post(single+'/validate/:kind',(req,res)=>{
    const {projectId,seasonId,episodeId,kind} = req.params;
    const {content,spec} = req.body;
    requireInput(kind === 'script' || kind === 'storyboard' || kind === 'happywan');
    requireInput((content === undefined || typeof content === 'string') && (spec === undefined || spec===90 || spec===120));
    res.json({ok:true,data:validateEpisode(getEpisode(projectId,seasonId,episodeId),kind,content,spec)});
  });
  router.get(single+'/steps/:step/mount',(req,res)=>{
    const {projectId,seasonId,episodeId,step} = req.params;
    const stage = found(PIPELINE_STAGES.find(s=>String(s.step)===step));
    res.json({ok:true,data:assembleMount(getEpisode(projectId,seasonId,episodeId),stage.step)});
  });
  return router;
}
