import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { ALLOWED_MEDIA_EXTS } from '@manju/shared';
import { spawn } from 'node:child_process';
import { DATA_ROOT } from '../config.js';
import { sha256 } from '../domain/files.js';
import { requireInput, ApiError } from '../errors.js';
import { projectRoot, resolveSafeProjectPath } from '../security/pathGuard.js';

const posters = path.join(DATA_ROOT,'posters');
const inFlight = new Map<string,Promise<Buffer>>();
const waiting:(()=>void)[]=[];
let running=0;

async function extract(file:string,offset:number,cache:string) {
  if (running>=2) await new Promise<void>(resolve=>waiting.push(resolve));
  else running++;
  try {
    const bytes = await new Promise<Buffer>((resolve,reject)=>{
      const child = spawn('ffmpeg',['-nostdin','-loglevel','error','-ss',String(offset),'-i',file,'-frames:v','1',
        '-vf','scale=640:-2','-f','image2','-vcodec','mjpeg','pipe:1'],{windowsHide:true,stdio:['ignore','pipe','ignore']});
      const chunks:Buffer[]=[];
      const timer = setTimeout(()=>child.kill('SIGKILL'),8000);
      const fail = ()=>{clearTimeout(timer);reject(new ApiError(404,'NOT_FOUND','视频抽帧失败'));};
      child.stdout.on('data',chunk=>chunks.push(chunk)).once('error',fail);
      child.once('error',fail);
      child.once('close',code=>{
        clearTimeout(timer);
        if (code!==0 || !chunks.length) return fail();
        resolve(Buffer.concat(chunks));
      });
    });
    fs.mkdirSync(posters,{recursive:true});
    fs.writeFileSync(cache,bytes);
    const files = fs.readdirSync(posters).filter(name=>/^[a-f0-9]{64}\.jpg$/.test(name))
      .map(name=>path.join(posters,name)).map(file=>({file,time:fs.statSync(file).mtimeMs}));
    for (const old of files.sort((a,b)=>b.time-a.time).slice(200)) fs.unlinkSync(old.file);
    return bytes;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

export const media = Router();
media.get<{projectId:string;0:string}>('/:projectId/*',(req,res,next)=>{
  const file = resolveSafeProjectPath(projectRoot(req.params.projectId),req.params[0]);
  if (!ALLOWED_MEDIA_EXTS.some(ext=>ext===path.extname(file).toLowerCase()))
    throw new ApiError(403,'PATH_FORBIDDEN','不支持该媒体格式');
  const stat = fs.statSync(file,{throwIfNoEntry:false});
  if (!stat?.isFile()) throw new ApiError(404,'NOT_FOUND','媒体不存在');
  const {size} = stat;
  const hasVersionParam = typeof req.query.v === 'string' && req.query.v.length > 0;
  const cacheHeader = hasVersionParam ? 'public, max-age=31536000, immutable' : 'private, max-age=60';
  if (req.method==='GET' && req.query.poster==='1' && path.extname(file).toLowerCase()==='.mp4') {
    const raw = req.query.offset ?? '0';
    requireInput(typeof raw==='string' && raw.trim() && Number.isFinite(Number(raw)) && Number(raw)>=0,'抽帧偏移量不合法');
    const offset = Math.round(Math.min(600,Number(raw))*10)/10;
    const key = sha256([req.params.projectId,req.params[0],stat.mtimeMs,size,offset].join(':'));
    const etag = `W/"poster-${key.slice(0,24)}"`;
    res.set({'Cache-Control':cacheHeader,'ETag':etag});
    if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
    const cache = path.join(posters,key+'.jpg');
    if (fs.existsSync(cache)) return res.type('jpg').send(fs.readFileSync(cache));
    if (!inFlight.has(key)) inFlight.set(key,extract(file,offset,cache).finally(()=>inFlight.delete(key)));
    inFlight.get(key)!.then(bytes=>res.type('jpg').send(bytes)).catch(next);
    return;
  }
  const etag = `W/"${size}-${Math.trunc(stat.mtimeMs)}"`;
  res.type(file).set({'Accept-Ranges':'bytes','Cache-Control':cacheHeader,'ETag':etag});
  if (req.headers.range === undefined && req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }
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
