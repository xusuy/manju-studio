import express, { Router } from 'express';
import { ApiError, requireInput } from '../errors.js';
import { checkSegment } from '../security/pathGuard.js';
import { withProjectLock } from '../domain/projectWriteLock.js';
import { activateVersion, checkFormat, commitGeneratedVersion, deleteVersion, mediaTarget, readVersions } from '../domain/mediaVersions.js';

function target(id:string,params:Record<string,unknown>) {
  const {relPath,seasonId,episodeId,taskNo,fileName,resolution} = params;
  requireInput(resolution===undefined || (typeof resolution==='string' && /^(480|720|1080)p$/i.test(resolution)));
  if (relPath!==undefined) {
    requireInput(typeof relPath==='string');
    const t = mediaTarget(id,relPath);
    requireInput(taskNo===undefined || (taskNo===t.taskNo && t.dir==='分季生产/'+seasonId+'/分集产出/'+episodeId+'/视频底片'));
    return t;
  }
  requireInput(typeof seasonId==='string' && typeof episodeId==='string' && typeof taskNo==='string' && /^\d{2}$/.test(taskNo));
  checkSegment(seasonId);
  checkSegment(episodeId);
  const name = typeof fileName==='string' && fileName.startsWith('任务'+taskNo+'_') ? fileName :
    '任务'+taskNo+'_'+(resolution ?? '720p')+'.mp4';
  checkSegment(name);
  return mediaTarget(id,'分季生产/'+seasonId+'/分集产出/'+episodeId+'/视频底片/'+name);
}

export const versions = Router();
const base = '/:projectId/versions';
versions.get(base,(req,res)=>res.json({ok:true,data:readVersions(target(req.params.projectId,req.query))}));
for (const [verb,action] of [['post',activateVersion],['delete',deleteVersion]] as const) {
  versions[verb](base+(verb==='post'?'/activate':''),(req,res,next)=>{
    const id = req.params.projectId;
    withProjectLock(id,()=>{
      requireInput(typeof req.body.versionId==='string' && req.body.versionId);
      res.json({ok:true,data:action(target(id,req.body),req.body.versionId)});
    }).catch(next);
  });
}

let uploads=0;
versions.post(base+'/upload',(req,res,next)=>{
  if (uploads>=2) return next(new ApiError(429,'BAD_REQUEST','同时最多上传两个文件'));
  uploads++;
  res.once('close',()=>uploads--);
  next();
},express.raw({type:'application/octet-stream',limit:'120mb'}),(req,res,next)=>{
  const id = req.params.projectId;
  withProjectLock(id,()=>{
    const {fileName,note,resolution} = req.query;
    requireInput(Buffer.isBuffer(req.body) && (note===undefined || typeof note==='string'));
    if (fileName!==undefined) {
      requireInput(typeof fileName==='string');
      checkSegment(fileName);
      checkFormat(req.body,fileName);
    }
    const t = target(id,req.query);
    const data = commitGeneratedVersion(t,req.body,{source:'upload',note,resolution:resolution as string|undefined});
    res.json({ok:true,data});
  }).catch(next);
});
