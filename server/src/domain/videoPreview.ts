import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import type {VideoPreviewSpec} from '@manju/shared';
import {videoVersion} from './videoReview.js';
import {discoverProjects} from './projectScanner.js';
import {projectRoot, resolveSafeProjectPath} from '../security/pathGuard.js';

export type PreviewState='pending'|'ready'|'failed';
export interface PreviewEntry {
  id:string;state:PreviewState;durationMs?:number;error?:string;mp4?:string;cover?:string;bytes?:number;updatedAt:string;
}
interface ProbeInfo {durationMs:number;videoCodec:string;audioCodec?:string;size:number}
interface IndexFile {entries:Record<string,PreviewEntry>;}
const MAX_BYTES=30*1024*1024;
const TARGET_BYTES=24*1024*1024;
const CACHE_LIMIT=1024*1024*1024;
const now=()=>new Date().toISOString();

function run(exe:string,args:string[],timeoutMs:number){
  return new Promise<{code:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
    const child=spawn(exe,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';const timer=setTimeout(()=>{child.kill();},timeoutMs);
    child.stdout.on('data',d=>{stdout+=String(d);});
    child.stderr.on('data',d=>{stderr+=String(d);});
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('close',code=>{clearTimeout(timer);resolve({code,stdout,stderr});});
  });
}
async function probe(file:string):Promise<ProbeInfo>{
  const r=await run('ffprobe',['-v','error','-print_format','json','-show_format','-show_streams','-i',file],15000);
  if(r.code!==0)throw Error('源视频无法探测');
  let parsed:any;try{parsed=JSON.parse(r.stdout);}catch{throw Error('源视频探测结果不可读');}
  const streams=Array.isArray(parsed.streams)?parsed.streams as Array<Record<string,unknown>>:[];
  const v=streams.find(s=>s.codec_type==='video');
  if(!v)throw Error('源文件没有视频流');
  const a=streams.find(s=>s.codec_type==='audio'&&(s.disposition as Record<string,unknown>|undefined)?.default!==0);
  const duration=Number(parsed.format?.duration??v.duration);
  const stat=await fs.promises.stat(file);
  if(!Number.isFinite(duration)||duration<=0)throw Error('源视频时长不可用');
  const rotation=Number((v.tags as Record<string,unknown>|undefined)?.rotate??(v.side_data_list as Array<{rotation?:number}>|undefined)?.[0]?.rotation??0);
  void rotation; // ffmpeg autorotates by default before scale.
  return {durationMs:Math.round(duration*1000),videoCodec:String(v.codec_name??''),audioCodec:a?String(a.codec_name??''):undefined,size:stat.size};
}

export class VideoPreviewStore{
  private entries=new Map<string,PreviewEntry>();
  private specs=new Map<string,VideoPreviewSpec>();
  private queue:string[]=[];
  private queued=new Set<string>();
  private busy=false;
  private indexFile:string;
  constructor(private dir:string,private onChange?:()=>void,private onReady?:(spec:VideoPreviewSpec)=>void){
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    this.indexFile=path.join(dir,'index.json');
    try{
      const raw=JSON.parse(fs.readFileSync(this.indexFile,'utf8')) as IndexFile;
      for(const [id,e] of Object.entries(raw.entries??{})){
        if(e.state==='ready'&&(!e.mp4||!e.cover||!fs.existsSync(path.join(dir,e.mp4))||!fs.existsSync(path.join(dir,e.cover))))continue;
        this.entries.set(id,e);
      }
    }catch{/* cold cache */}
  }
  private persist(){
    const tmp=this.indexFile+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify({entries:Object.fromEntries(this.entries)}));
    fs.renameSync(tmp,this.indexFile);
  }
  status(id:string):PreviewEntry{
    return this.entries.get(id)??{id,state:'pending',updatedAt:now()};
  }
  localFiles(id:string){
    const e=this.status(id);
    if(e.state!=='ready'||!e.mp4||!e.cover)return;
    return {mp4:path.join(this.dir,e.mp4),cover:path.join(this.dir,e.cover),durationMs:e.durationMs??0};
  }
  ensure(spec:VideoPreviewSpec){
    const cur=this.status(spec.id);
    if(cur.state==='ready'||cur.state==='failed')return;
    this.specs.set(spec.id,spec);
    if(this.queued.has(spec.id))return;
    this.queued.add(spec.id);this.queue.push(spec.id);
    void this.pump();
  }
  reset(id:string){
    const cur=this.status(id);
    for(const key of [cur.mp4,cur.cover,`${id}.tmp.mp4`,`${id}.tmp.jpg`]){
      if(key)try{fs.rmSync(path.join(this.dir,path.basename(key)),{force:true});}catch{/* best effort */}
    }
    this.entries.delete(id);this.queued.delete(id);this.queue=this.queue.filter(v=>v!==id);
    try{this.persist();}catch{/* next write will retry */}
    this.onChange?.();
  }
  private async pump(){
    if(this.busy)return;this.busy=true;
    try{
      while(this.queue.length){
        const id=this.queue.shift()!;this.queued.delete(id);
        const spec=this.specs.get(id);if(!spec)continue;
        const cur=this.status(id);
        if(cur.state==='ready'||cur.state==='failed')continue;
        this.entries.set(id,{id,state:'pending',updatedAt:now()});this.persist();
        try{
          await this.generate(spec);
          this.onChange?.();
        }catch(error){
          const message=(error instanceof Error?error.message:'预览生成失败').slice(0,140);
          this.entries.set(id,{id,state:'failed',error:message,updatedAt:now()});
          try{this.persist();}catch{/* retry on next run */}
          this.onChange?.();
        }
      }
    }finally{this.busy=false;}
  }
  private cacheBytes(){
    let total=0;
    try{for(const e of this.entries.values())total+=e.bytes??0;}catch{/* ignore */}
    return total;
  }
  private async generate(spec:VideoPreviewSpec){
    if(this.cacheBytes()>=CACHE_LIMIT)throw Error('预览缓存已达 1 GB 上限，请清理缓存后再试');
    let root:string;
    try{root=projectRoot(spec.projectId);}
    catch{discoverProjects();root=projectRoot(spec.projectId);}
    const src=resolveSafeProjectPath(root,spec.relPath);
    if(videoVersion(root,spec.relPath)!==spec.version)throw Error('正片已换版，旧预览不再发送');
    const info=await probe(src);
    const trimStart=Math.max(0,spec.trimStartMs??0);
    const trimEnd=spec.trimEndMs!==undefined?Math.min(info.durationMs,spec.trimEndMs):info.durationMs;
    if(trimEnd-trimStart<300)throw Error('预览区间太短');
    const targetDuration=(trimEnd-trimStart)/1000;
    const mp4=`${spec.id}.mp4`,cover=`${spec.id}.jpg`;
    const tmpMp4=`${spec.id}.tmp.mp4`,tmpCover=`${spec.id}.tmp.jpg`;
    const out=path.join(this.dir,tmpMp4);
    const isFull=trimStart===0&&spec.trimEndMs===undefined;
    const tryCopy=await run('ffmpeg',['-y','-nostdin','-v','error','-protocol_whitelist','file','-i',src,
      '-map','0:v:0','-map','0:a:0?','-c','copy','-movflags','+faststart','-f','mp4',out],60000).catch(()=>({code:1}));
    let ok=tryCopy.code===0&&info.size<=TARGET_BYTES&&isFull&&['h264'].includes(info.videoCodec)&&(!info.audioCodec||['aac','mp3'].includes(info.audioCodec));
    if(ok){try{ok=fs.statSync(out).size<=TARGET_BYTES;}catch{ok=false;}}
    if(!ok){
      let lastError='';
      for(const attempt of [0,1]){
        const crf=attempt===0?24:30;
        const maxrate=attempt===0?'3000k':'1500k';
        const buf=attempt===0?'6000k':'3000k';
        const audioBitrate=attempt===0?'128k':'96k';
        const args=['-y','-nostdin','-v','error','-protocol_whitelist','file','-i',src,'-map','0:v:0','-map','0:a:0?'];
        if(!isFull){args.push('-ss',startTime(trimStart),'-t',targetDuration.toFixed(3));}
        args.push('-vf',"scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
          '-c:v','libx264','-preset','veryfast','-crf',String(crf),'-maxrate',maxrate,'-bufsize',buf,'-pix_fmt','yuv420p',
          '-c:a','aac','-b:a',audioBitrate,'-movflags','+faststart','-f','mp4',out);
        const r=await run('ffmpeg',args,180000);
        if(r.code===0){lastError='';break;}
        lastError=r.stderr.slice(-100).replace(/[A-Za-z]:\\[^\s]+/g,'[路径]');
      }
      if(lastError)throw Error('转码失败：'+lastError);
    }
    const outStat=await fs.promises.stat(out);
    if(outStat.size>MAX_BYTES)throw Error('单段预览超过 30 MB，暂不能安全发送，请重试或改用工作台原片');
    const outProbe=await probe(out);
    if(Math.abs(outProbe.durationMs-(trimEnd-trimStart))>500)
      throw Error('预览时长与源片不一致，已停止发送');
    const coverOut=path.join(this.dir,tmpCover);
    const coverAt=Math.min(0.5,targetDuration/4);
    const coverRes=await run('ffmpeg',['-y','-nostdin','-v','error','-ss',String(coverAt),'-i',out,'-frames:v','1',
      '-vf',"scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      '-q:v','4','-f','image2',coverOut],15000);
    if(coverRes.code!==0)
      await run('ffmpeg',['-y','-nostdin','-v','error','-i',out,'-frames:v','1','-q:v','4','-f','image2',coverOut],15000);
    if(!fs.existsSync(coverOut))throw Error('预览封面生成失败');
    if(videoVersion(root,spec.relPath)!==spec.version)throw Error('转码期间正片已换版，已丢弃旧预览');
    fs.renameSync(out,path.join(this.dir,mp4));
    fs.renameSync(coverOut,path.join(this.dir,cover));
    this.entries.set(spec.id,{id:spec.id,state:'ready',durationMs:outProbe.durationMs,mp4,cover,
      bytes:outStat.size,updatedAt:now()});
    this.persist();
    this.onReady?.(spec);
  }
}
function startTime(ms:number){return (ms/1000).toFixed(3);}
