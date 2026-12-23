import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { ALLOWED_MEDIA_EXTS } from '@manju/shared';
import { ApiError } from '../errors.js';
import { projectRoot, resolveSafeProjectPath } from '../security/pathGuard.js';

export const media = Router();
media.get<{projectId:string;0:string}>('/:projectId/*',(req,res,next)=>{
  const file = resolveSafeProjectPath(projectRoot(req.params.projectId),req.params[0]);
  if (!ALLOWED_MEDIA_EXTS.some(ext=>ext===path.extname(file).toLowerCase()))
    throw new ApiError(403,'PATH_FORBIDDEN','不支持该媒体格式');
  const stat = fs.statSync(file,{throwIfNoEntry:false});
  if (!stat?.isFile()) throw new ApiError(404,'NOT_FOUND','媒体不存在');
  const {size} = stat;
  res.type(file).set('Accept-Ranges','bytes');
  let start = 0, end = size-1;
  if (req.headers.range !== undefined) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(req.headers.range);
    if (m) {
      start = m[1] ? Number(m[1]) : Math.max(0,size-Number(m[2]));
      if (m[1] && m[2]) end = Math.min(end,Number(m[2]));
    }
    if (!m || start > end || start >= size) {
      res.status(416).set('Content-Range','bytes */'+size).end();
      return;
    }
    res.status(206).set('Content-Range','bytes '+start+'-'+end+'/'+size);
  }
  res.set('Content-Length',String(end-start+1));
  if (req.method==='HEAD' || !size) { res.end(); return; }
  const stream = fs.createReadStream(file,{start,end});
  res.on('close',()=>stream.destroy());
  stream.on('error',next).pipe(res);
});
