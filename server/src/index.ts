import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler } from 'express';
import { STUDIO_VERSION } from '@manju/shared';
import { DATA_ROOT, SERVER_HOST, SERVER_PORT, STUDIO_ROOT, WORKSPACE_ROOT } from './config.js';
import { ApiError } from './errors.js';
import { localOriginGuard } from './security/localOriginGuard.js';
import { discoverProjects, getEpisode } from './domain/projectScanner.js';
import { AutopilotManager } from './agents/autopilot.js';
import { autopilotRoutes } from './routes/autopilot.js';
import { Runner } from './agents/runner.js';
import { FeishuBridge, takeConfig } from './agents/feishuBridge.js';
import { requestTestCard, resumeTestCard } from './domain/feishuTestCard.js';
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

export function createApp(options?:{autoRecoverHappywan?:boolean;bridge?:FeishuBridge}) {
  const projects=discoverProjects();
  const runner = new Runner();
  const manager=new AutopilotManager(runner,projects,options?.bridge);
  if (options?.autoRecoverHappywan) {
    startHappywanAutoRecovery(runner,manager);
    manager.autoRecoverRecentInterrupts();
  }
  const app = express();
  app.get('/api/feishu/status',localOriginGuard,(_req,res)=>res.json({ok:true,data:options?.bridge?.status()??{state:'offline',pending:0}}));
  app.locals.startFeishu=()=>options?.bridge?.connect(manager);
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

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const config=takeConfig(process.env);
  const trial=process.argv.indexOf('--feishu-video-trial');
  if(trial>=0){
    const id=process.argv[trial+1]??'';
    if(!config||!/^[a-f0-9]{32}$/.test(id)||process.argv.length!==4)throw Error('仅可单独启动已配置的视频试审');
    config.videoTrial=id;
  }
  const bridge=config?new FeishuBridge(config):undefined;
  const resume=process.argv.indexOf('--resume-feishu-test');
  const textDrill=process.argv.includes('--feishu-text-drill');
  if(textDrill&&process.argv.includes('--feishu-block-drill'))throw Error('一次只能演练一个场景');
  const drill=textDrill?'text':process.argv.includes('--feishu-block-drill');
  if(drill&&(resume!==-1||process.argv.includes('--test-feishu-card')||!config))throw Error('演练需要独立启动及完整配置');
  const testing=drill||resume!==-1||process.argv.includes('--test-feishu-card');
  if(resume!==-1&&(!config||process.argv.includes('--test-feishu-card')||
    !resumeTestCard(config,path.join(DATA_ROOT,'feishu'),process.argv[resume+1]??''))){
    throw Error('没有可恢复的同编号测试卡，未发消息');
  }
  const app=createApp({autoRecoverHappywan:!testing&&trial===-1,bridge});
  app.listen(SERVER_PORT,SERVER_HOST,()=>{
    if(testing&&config&&resume===-1){
      try{
        if(!requestTestCard(config,path.join(DATA_ROOT,'feishu'),drill))console.warn('已有测试请求，未重复发送');
      }catch{console.warn('测试请求不可用，未发送');}
    }
    app.locals.startFeishu();
  }).once('close',()=>bridge?.close());
}
