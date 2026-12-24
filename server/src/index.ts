import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler } from 'express';
import { STUDIO_VERSION } from '@manju/shared';
import { SERVER_HOST, SERVER_PORT, STUDIO_ROOT, WORKSPACE_ROOT } from './config.js';
import { ApiError } from './errors.js';
import { localOriginGuard } from './security/localOriginGuard.js';
import { discoverProjects } from './domain/projectScanner.js';
import { Runner } from './agents/runner.js';
import { versions } from './routes/versions.js';
import { media } from './routes/media.js';
import { projectRoutes } from './routes/projects.js';
import { workflowRoutes } from './routes/workflow.js';
import { agentRoutes } from './routes/agents.js';

export function createApp() {
  discoverProjects();
  const runner = new Runner();
  const app = express();
  app.use(localOriginGuard,express.json());
  app.get('/api/health',(_req,res)=>res.json({ok:true,data:{status:'ok',workspaceRoot:WORKSPACE_ROOT,version:STUDIO_VERSION,expressMajor:4}}));
  app.use('/api/projects',projectRoutes(runner),workflowRoutes(runner),versions);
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
  createApp().listen(SERVER_PORT,SERVER_HOST);
