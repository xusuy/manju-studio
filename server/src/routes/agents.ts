import { Router } from 'express';
import { TRUSTED_RUNNER_TYPES } from '@manju/shared';
import { found, requireInput } from '../errors.js';
import { getProfiles, saveProfiles } from '../domain/runtimeStore.js';
import { buildAutoProfiles, checkProfile, clearExecutableCache, probe } from '../agents/cliAdapter.js';
import type { Runner } from '../agents/runner.js';

export function agentRoutes(runner:Runner) {
  const router = Router();
  router.get('/profiles',(_req,res)=>res.json({ok:true,data:getProfiles()}));
  router.post('/profiles/auto-configure',(_req,res)=>{
    clearExecutableCache();
    const profiles = buildAutoProfiles();
    saveProfiles(profiles);
    res.json({ok:true,data:profiles});
  });
  router.put('/profiles',(req,res)=>{
    requireInput(Array.isArray(req.body));
    const profiles = req.body.map(checkProfile);
    requireInput(new Set(profiles.map(p=>p.id)).size===profiles.length);
    saveProfiles(profiles);
    res.json({ok:true,data:profiles});
  });
  router.get('/profiles/probe',(_req,res)=>res.json({ok:true,data:TRUSTED_RUNNER_TYPES.map(probe)}));
  router.post('/runs',(req,res)=>res.json({ok:true,data:runner.start(req.body)}));
  router.get('/runs',(req,res)=>{
    const {projectId,episodeKey} = req.query;
    const data = [...runner.records.values()].filter(r=>(!projectId || r.projectId===projectId) && (!episodeKey || r.episodeKey===episodeKey));
    res.json({ok:true,data:data.sort((a,b)=>b.startedAt.localeCompare(a.startedAt))});
  });
  router.get('/runs/:id',(req,res)=>res.json({ok:true,data:found(runner.records.get(req.params.id))}));
  router.get('/runs/:id/stream',(req,res)=>{
    const last = Number(req.get('Last-Event-ID') ?? 0);
    requireInput(Number.isSafeInteger(last) && last>=0);
    found(runner.streams.get(req.params.id)).subscribe(res,last);
  });
  router.post('/runs/:id/cancel',(req,res,next)=>{
    runner.cancel(req.params.id).then(data=>res.json({ok:true,data})).catch(next);
  });
  return router;
}
