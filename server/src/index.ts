import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler } from 'express';
import { STUDIO_VERSION } from '@manju/shared';
import { SERVER_HOST, SERVER_PORT, STUDIO_ROOT, WORKSPACE_ROOT } from './config.js';
import { ApiError } from './errors.js';
import { localOriginGuard } from './security/localOriginGuard.js';
import { discoverProjects, getEpisode } from './domain/projectScanner.js';
import { AutopilotManager } from './agents/autopilot.js';
import { autopilotRoutes } from './routes/autopilot.js';
import { Runner } from './agents/runner.js';
import { recoverHappywanJob } from './agents/happywanRunner.js';
import { versions } from './routes/versions.js';
import { media } from './routes/media.js';
import { projectRoutes } from './routes/projects.js';
import { workflowRoutes } from './routes/workflow.js';
import { pickupRoutes } from './routes/pickups.js';
import { agentRoutes } from './routes/agents.js';

function startHappywanAutoRecovery(runner:Runner,manager:AutopilotManager) {
  const MAX_AGE_MS = 24 * 60 * 60 * 1000;
  let round = 0;
  const sweep = async () => {
    const all = [...runner.records.values()];
    const candidates = all.filter(r =>
      r.taskKind === 'video_gen' && !r.targetAssetRef?.startsWith('补镜') && r.status === 'interrupted' && r.remoteTaskId &&
      Date.now() - Date.parse(r.startedAt) < MAX_AGE_MS &&
      !manager.isSupersededInterrupt(r, all)
    );
    if (!candidates.length) return;
    let stillPending = false;
    for (const rec of candidates) {
      try {
        const ep = getEpisode(rec.projectId, rec.seasonId, rec.episodeId);
        const res = await recoverHappywanJob(ep, rec.runId, runner.records);
        if (res.recovered) manager.recovered(runner.records.get(rec.runId)!);
        if (!res.recovered && (res.remoteStatus === 'running' || res.remoteStatus === 'queued')) {
          stillPending = true;
        }
      } catch (error) {
        stillPending=true;
        console.warn('云端任务恢复失败',rec.runId,error instanceof Error ? error.name : '未知错误');
      }
    }
    if (stillPending && ++round < 40) {
      setTimeout(() => void sweep(), 25000).unref();
    }
  };
  setTimeout(() => void sweep(), 3000).unref();
}

export function createApp(options?:{autoRecoverHappywan?:boolean}) {
  const projects=discoverProjects();
  const runner = new Runner();
  const manager=new AutopilotManager(runner,projects);
  if (options?.autoRecoverHappywan) {
    startHappywanAutoRecovery(runner,manager);
    manager.autoRecoverRecentInterrupts();
  }
  const app = express();
  app.use(localOriginGuard,express.json());
  app.get('/api/health',(_req,res)=>res.json({ok:true,data:{status:'ok',workspaceRoot:WORKSPACE_ROOT,version:STUDIO_VERSION,expressMajor:4}}));
  app.use('/api/projects',projectRoutes(runner),workflowRoutes(runner),pickupRoutes(runner),versions,autopilotRoutes(manager));
  app.use('/api/media',media);
  app.use('/api/agents',agentRoutes(runner));
  app.use('/api',()=>{throw new ApiError(404,'NOT_FOUND','接口不存在');});
  const client = path.join(STUDIO_ROOT,'client/dist');
  if (fs.existsSync(client)) {
    app.use(express.static(client));
    app.get('*',(_req,res)=>res.sendFile(path.join(client,'index.html')));
  }
  const errors:ErrorRequestHandler = (err,_req,res,next)=>{
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) res.status(err.status).json({ok:false,error:{code:err.code,message:err.message}});
    else if (err instanceof SyntaxError || err instanceof URIError || err.status===413)
      res.status(err.status===413 ? 413 : 400).json({ok:false,error:{code:'BAD_REQUEST',message:'请求格式错误'}});
    else {
      console.error(err.name,err.code);
      res.status(500).json({ok:false,error:{code:'INTERNAL_ERROR',message:'服务器内部错误'}});
    }
  };
  app.use(errors);
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  createApp({autoRecoverHappywan:true}).listen(SERVER_PORT,SERVER_HOST);
