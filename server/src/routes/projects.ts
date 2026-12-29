import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import type { FileWriteReq, StepNumber } from '@manju/shared';
import { projectRoot, resolveSafeProjectPath } from '../security/pathGuard.js';
import { ApiError, requireInput } from '../errors.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { readFile } from '../domain/files.js';
import { discoverProjects, ledgerPath, readLedger, scanProject, scanProjectAssets, scanProjectRules } from '../domain/projectScanner.js';
import { createProject } from '../domain/projectScaffolder.js';
import { recordStep } from '../domain/pipelineState.js';
import type { Runner } from '../agents/runner.js';

export function projectRoutes(runner:Runner) {
  const router = Router();
  router.get('/',(_req,res)=>{
    const data = discoverProjects().map(id=>{
      const {ledgerSummary,rules,...summary} = scanProject(id,runner.active()).detail;
      return summary;
    });
    res.json({ok:true,data});
  });
  router.post('/',(req,res)=>res.json({ok:true,data:createProject(req.body)}));
  router.get('/:projectId',(req,res)=>res.json({ok:true,data:scanProject(req.params.projectId,runner.active()).detail}));
  router.get('/:projectId/assets',(req,res)=>{
    const {seasonId} = req.query;
    requireInput(seasonId === undefined || typeof seasonId === 'string');
    res.json({ok:true,data:scanProjectAssets(req.params.projectId,seasonId)});
  });
  router.get('/:projectId/rules',(req,res)=>res.json({ok:true,data:scanProjectRules(req.params.projectId)}));
  router.get('/:projectId/ledger',(req,res)=>res.json({ok:true,data:readLedger(projectRoot(req.params.projectId))}));
  router.get('/:projectId/file',(req,res)=>{
    requireInput(typeof req.query.path === 'string');
    res.json({ok:true,data:readFile(projectRoot(req.params.projectId),req.query.path)});
  });
  router.put('/:projectId/file',(req,res,next)=>{
    const id = req.params.projectId;
    const {relPath,content,expectedSha256}:FileWriteReq = req.body;
    requireInput(typeof relPath === 'string' && typeof content === 'string');
    withProjectLock(id,()=>{
      const root = projectRoot(id);
      const file = resolveSafeProjectPath(root,relPath,{forWrite:true});
      const rel = relPath.split(/[\\/]/).filter(p=>p!=='.').join('/');
      if (rel.split('/').some(part=>/^(?:\.versions|HappyWan任务记录\.json)$/i.test(part)))
        throw new ApiError(403,'PATH_FORBIDDEN','请使用媒体版本接口');
      const before = readFile(root,rel);
      if (expectedSha256 !== undefined && expectedSha256 !== before.sha256)
        throw new ApiError(409,'FILE_CONFLICT','文件已变化，请刷新后重试');
      requireInput(/\.(?:md|json)$/i.test(rel),'仅允许编辑 Markdown 和 JSON 文档');
      if (rel.toLowerCase() === ledgerPath.toLowerCase()) {
        const ledger = JSON.parse(content);
        requireInput(ledger && typeof ledger === 'object' && !Array.isArray(ledger));
        requireInput(!('角色状态账本' in ledger) || Array.isArray(ledger.角色状态账本),'角色状态账本必须为数组');
      }
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,content);
      const {sha256,mtimeMs} = readFile(root,rel);
      if (rel.startsWith('分季生产/')) {
        for (const ep of scanProject(id).episodes) {
          const index = ep.files.findIndex(f=>f.relPath.toLowerCase()===rel.toLowerCase());
          if (index >= 1 && index <= 4) recordStep(ep,(index+1) as StepNumber);
        }
      }
      res.json({ok:true,data:{relPath:rel,sha256,mtimeMs}});
    }).catch(next);
  });
  return router;
}
