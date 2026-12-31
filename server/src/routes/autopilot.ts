import { Router } from 'express';
import type { AutopilotManager } from '../agents/autopilot.js';

export function autopilotRoutes(manager:AutopilotManager) {
  const router=Router();
  const base='/:projectId/autopilot' as const;
  router.get(base,(req,res)=>res.json({ok:true,data:manager.getSnapshot(req.params.projectId)}));
  router.get(base+'/batches',(req,res)=>res.json({ok:true,data:manager.getBatches(req.params.projectId)}));
  router.get(base+'/history',(req,res)=>res.json({ok:true,data:manager.getHistory(req.params.projectId,req.query)}));
  router.get(base+'/stream',(req,res)=>manager.subscribe(req.params.projectId,res));
  router.post(base+'/start',(req,res)=>res.json({ok:true,data:manager.start(req.params.projectId,req.body)}));
  router.post(base+'/pause',(req,res)=>res.json({ok:true,data:manager.pause(req.params.projectId)}));
  router.post(base+'/resume',(req,res)=>res.json({ok:true,data:manager.resume(req.params.projectId)}));
  router.post(base+'/stop',(req,res,next)=>{
    manager.stop(req.params.projectId,req.body?.cancelRunning===true).then(data=>res.json({ok:true,data})).catch(next);
  });
  router.post(base+'/episodes/:episodeKey/image-trial',(req,res)=>
    res.json({ok:true,data:manager.startImageTrial(req.params.projectId,req.params.episodeKey,req.body?.batchId)}));
  router.post(base+'/episodes/:episodeKey/retry',(req,res)=>
    res.json({ok:true,data:manager.retryEpisode(req.params.projectId,req.params.episodeKey)}));
  router.post(base+'/episodes/:episodeKey/skip',(req,res)=>
    res.json({ok:true,data:manager.skipEpisode(req.params.projectId,req.params.episodeKey)}));
  router.post(base+'/runs/:runId/recover',(req,res,next)=>{
    manager.recoverInterruptedRun(req.params.projectId,req.params.runId)
      .then(data=>res.json({ok:true,data})).catch(next);
  });
  router.post(base+'/runs/:runId/dismiss',(req,res)=>
    res.json({ok:true,data:manager.dismissInterruptedRun(req.params.projectId,req.params.runId)}));
  return router;
}
