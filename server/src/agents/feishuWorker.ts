import * as Lark from '@larksuiteoapi/node-sdk';
import path from 'node:path';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import type {ImageReviewItem,VideoPreviewSpec} from '@manju/shared';
import {discoverProjects} from '../domain/projectScanner.js';
import {checkFormat,mediaTarget} from '../domain/mediaVersions.js';
import {imageVersion} from '../domain/feishuImages.js';
import {videoVersion} from '../domain/videoReview.js';
import {projectRoot,resolveSafeProjectPath} from '../security/pathGuard.js';
import {digest} from '../domain/feishu.js';
import {fileURLToPath} from 'node:url';
import {DATA_ROOT} from '../config.js';
import {Outbox,type Config,type Callback,type Transport} from '../domain/feishuQueue.js';
import type {Delivery} from '../domain/feishuCards.js';
import type {Snapshot,Receipt} from '../domain/feishu.js';
import {Advisor} from './feishuAdvisor.js';
import {FeishuVideoTrial} from '../domain/feishuVideoTrial.js';
import {FeishuTestCard} from '../domain/feishuTestCard.js';
import {VideoPreviewStore} from '../domain/videoPreview.js';

export class FeishuTransport implements Transport{
  private token='';
  private until=0;
  private authenticating?:Promise<void>;
  private cache=new Map<string,string>();
  private videoKeys=new Map<string,{fileKey:string;coverKey:string}>();
  private revisions=new Map<string,string>();
  private uploading=new Map<string,Promise<string>>();
  private cacheFile?:string;
  constructor(private cfg:Config,root?:string,private preview?:VideoPreviewStore){
    if(!root)return;
    this.cacheFile=path.join(root,digest([cfg.appId,cfg.tenant,cfg.owner]).slice(0,24),'image-keys.json');
    try{this.cache=new Map(JSON.parse(fs.readFileSync(this.cacheFile,'utf8')));}catch{/* cold cache */}
    try{this.videoKeys=new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(root,digest([cfg.appId,cfg.tenant,cfg.owner]).slice(0,24),'video-keys.json'),'utf8'))));}catch{/* cold cache */}
  }
  forgetPreview(id:string){
    if(!this.videoKeys.delete(id))return;
    if(!this.cacheFile)return;
    try{
      const file=path.join(path.dirname(this.cacheFile),'video-keys.json');
      fs.writeFileSync(file+'.tmp',JSON.stringify(Object.fromEntries(this.videoKeys)),{mode:0o600});
      fs.renameSync(file+'.tmp',file);
    }catch{/* cache miss is safe to repeat */}
  }
  private async videoKey(spec:VideoPreviewSpec){
    const cached=this.videoKeys.get(spec.id);
    if(cached)return cached;
    let mp4:string;
    let cover:Buffer;
    let durationMs:number;
    let fileName='preview.'+spec.id.slice(0,8)+'.mp4';
    if(spec.kind==='episode'){
      // 整集联排由调度进程在项目目录生成并压到飞书视频上限内；
      // 这里直接按当前版本校验并上传，不再经过单段预览缓存或再次转码。
      if(!/\.mp4$/i.test(spec.relPath))throw Error('Episode preview path invalid');
      let root:string;
      try{root=projectRoot(spec.projectId);}catch{discoverProjects();root=projectRoot(spec.projectId);}
      if(videoVersion(root,spec.relPath)!==spec.version)throw Error('Episode preview changed');
      mp4=resolveSafeProjectPath(root,spec.relPath);
      const coverPath=resolveSafeProjectPath(root,spec.relPath.replace(/\.mp4$/i,'.jpg'));
      const stat=await fs.promises.stat(mp4);
      if(stat.size<=0||stat.size>30*1024*1024)throw Error('Episode preview is not deliverable');
      cover=await fs.promises.readFile(coverPath);
      durationMs=spec.durationMs;
      fileName=path.posix.basename(spec.relPath);
    }else{
      if(!this.preview)throw Error('Preview service unavailable');
      const files=this.preview.localFiles(spec.id);
      if(!files)throw Error('Video preview unavailable');
      mp4=files.mp4;
      cover=await fs.promises.readFile(files.cover);
      durationMs=files.durationMs;
    }
    const form=new FormData();
    form.set('file_type','mp4');
    if(durationMs>0)form.set('duration',String(Math.round(durationMs)));
    form.set('file_name',fileName);
    form.set('file',new Blob([new Uint8Array(await fs.promises.readFile(mp4))],{type:'video/mp4'}),'preview.mp4');
    const response=await this.request('im/v1/files',form);
    const fileKey=response.data?.file_key;
    if(typeof fileKey!=='string'||!fileKey)throw Error('Video upload failed');
    const coverKey=await this.upload(cover,'jpg');
    const entry={fileKey,coverKey};
    this.videoKeys.set(spec.id,entry);
    if(this.cacheFile){
      try{
        const file=path.join(path.dirname(this.cacheFile),'video-keys.json');
        fs.writeFileSync(file+'.tmp',JSON.stringify(Object.fromEntries(this.videoKeys)),{mode:0o600});
        fs.renameSync(file+'.tmp',file);
      }catch{/* retry without cached key is safe */}
    }
    return entry;
  }
  private async upload(bytes:Buffer,ext:string){
    const form=new FormData();
    form.set('image_type','message');
    form.set('image',new Blob([new Uint8Array(bytes)],{type:'image/'+(ext==='jpg'?'jpeg':ext)}),'review.'+ext);
    const response=await this.request('im/v1/images',form);
    const key=response.data?.image_key;
    if(typeof key!=='string'||!key)throw Error('Image upload failed');
    return key;
  }
  private async imageKey(project:string,item:ImageReviewItem){
    const target=mediaTarget(project,item.rel);
    if(!target.image||imageVersion(target.root,item.rel)!==item.version)throw Error('Image changed');
    const cached=this.revisions.get(item.version);
    if(cached&&this.cache.has(cached))return this.cache.get(cached)!;
    const file=resolveSafeProjectPath(target.root,item.rel);
    const size=(await fs.promises.stat(file)).size;
    let ext=path.extname(file).slice(1).toLowerCase();
    let bytes:Buffer;
    if(size>2*1024*1024||ext==='webp'){
      // Decode one still only. Never write back to a production asset.
      bytes=await new Promise<Buffer>((resolve,reject)=>execFile('ffmpeg',
        ['-nostdin','-v','error','-protocol_whitelist','file','-f','image2','-pattern_type','none','-i',file,
          '-frames:v','1','-vf','scale=1920:1920:force_original_aspect_ratio=decrease','-q:v','3','-c:v','mjpeg','-f','image2pipe','pipe:1'],
        {encoding:'buffer',windowsHide:true,timeout:15000,maxBuffer:9*1024*1024},(err,out)=>err?reject(err):resolve(out)));
      ext='jpg';
    }else bytes=await fs.promises.readFile(file);
    checkFormat(bytes,'review.'+ext);
    if(imageVersion(target.root,item.rel)!==item.version)throw Error('Image changed');
    const hash=createHash('sha256').update(bytes).digest('hex');
    if(this.revisions.size>=1024)this.revisions.clear();
    this.revisions.set(item.version,hash);
    const hit=this.cache.get(hash);
    if(hit)return hit;
    const pending=this.uploading.get(hash);
    if(pending)return pending;
    const upload=this.upload(bytes,ext);
    this.uploading.set(hash,upload);
    try{
      const key=await upload;
      this.cache.set(hash,key);
      if(this.cache.size>512)this.cache.delete(this.cache.keys().next().value!);
      if(this.cacheFile){
        try{
          fs.writeFileSync(this.cacheFile+'.tmp',JSON.stringify([...this.cache]),{mode:0o600});
          fs.renameSync(this.cacheFile+'.tmp',this.cacheFile);
        }catch{/* Cache misses are safe to repeat. */}
      }
      return key;
    }finally{this.uploading.delete(hash);}
  }
  private async request(url:string,body:object,method='POST',auth=true){
    const response=await fetch('https://open.feishu.cn/open-apis/'+url,{
      method,redirect:'error',signal:AbortSignal.timeout(body instanceof FormData?90000:9000),body:body instanceof FormData?body:JSON.stringify(body),
      headers:{...(body instanceof FormData?{}:{'Content-Type':'application/json'}),...(auth?{Authorization:'Bearer '+this.token}:{})}
    });
    const result=await response.json() as any;
    if(!response.ok||result.code!==0){
      if(response.status===401||[99991663,99991664,99991668].includes(result.code))this.until=0;
      throw Object.assign(Error('Feishu API rejected'),{code:typeof result.code==='number'?result.code:response.status});
    }
    return result;
  }
  async deliver(d:Delivery,uuid:string,existing?:string){
    if(Date.now()>=this.until){
      this.authenticating??=this.request('auth/v3/tenant_access_token/internal',{app_id:this.cfg.appId,app_secret:this.cfg.secret},'POST',false)
        .then(result=>{
          if(!result.tenant_access_token)throw Error('authentication failed');
          this.token=result.tenant_access_token;this.until=Date.now()+1000*Math.max(1,result.expire-120);
        }).finally(()=>{this.authenticating=undefined;});
      await this.authenticating;
    }
    const keys=new Map<string,string>();
    if(d.images){
      const {project,items}=d.images;
      discoverProjects();
      for(let n=0;n<items.length;n+=2){
        const result=await Promise.allSettled(items.slice(n,n+2).map(async item=>keys.set('review:'+item.version,await this.imageKey(project,item))));
        if(result.some(r=>r.status==='rejected'))throw Error('Review image unavailable');
      }
    }
    const raw=JSON.stringify(d.body);
    const videoKeys=new Map<string,{fileKey:string;coverKey:string}>();
    if(d.videoAssets?.length){
      const used=d.messageType==='media' ? d.videoAssets.slice(0,1)
        : d.videoAssets.filter(spec=>raw.includes('preview-video:'+spec.id)||raw.includes('preview-cover:'+spec.id));
      for(const spec of used){
        if(spec.kind!=='episode'&&(!this.preview||this.preview.status(spec.id).state!=='ready'))throw Error('Video preview unavailable');
        videoKeys.set(spec.id,await this.videoKey(spec));
      }
    }
    if(d.messageType==='media'){
      if(existing)return {message:existing};
      const spec=d.videoAssets?.[0];
      const asset=spec ? videoKeys.get(spec.id) : undefined;
      if(!asset)throw Error('Media asset unavailable');
      const content=JSON.stringify({file_key:asset.fileKey,image_key:asset.coverKey});
      const result=await this.request('im/v1/messages?receive_id_type=open_id',
        {receive_id:this.cfg.owner,msg_type:'media',content,uuid});
      return {message:result.data.message_id,chat:result.data.chat_id};
    }
    if(d.messageType==='text'){
      if(existing)return {message:existing};
      const content=JSON.stringify({text:d.text??'整集的视频预览见下方！'});
      const result=await this.request('im/v1/messages?receive_id_type=open_id',
        {receive_id:this.cfg.owner,msg_type:'text',content,uuid});
      return {message:result.data.message_id,chat:result.data.chat_id};
    }
    const content=JSON.stringify(d.body,(k,v)=>{
      if(k==='img_key'&&keys.has(v))return keys.get(v);
      if(k==='img_key'&&typeof v==='string'&&v.startsWith('preview-cover:')){
        const key=videoKeys.get(v.slice('preview-cover:'.length));
        if(key)return key.coverKey;
      }
      if(k==='file_key'&&typeof v==='string'&&v.startsWith('preview-video:')){
        const key=videoKeys.get(v.slice('preview-video:'.length));
        if(key)return key.fileKey;
      }
      return v;
    });
    if(existing){
      await this.request('im/v1/messages/'+encodeURIComponent(existing),{content},'PATCH');
      return {message:existing};
    }
    const result=await this.request('im/v1/messages?receive_id_type=open_id',{receive_id:this.cfg.owner,msg_type:'interactive',content,uuid});
    return {message:result.data.message_id,chat:result.data.chat_id};
  }
}
export function dispatcherFor(q:Pick<Outbox,'receive'>){
  return new Lark.EventDispatcher({loggerLevel:Lark.LoggerLevel.error}).register({
    'card.action.trigger':async (event:Callback)=>{
      try{
        const result=q.receive(event);
        return {toast:{type:result.ok?'success':'warning',content:result.message}};
      }catch{return {toast:{type:'error',content:'无法保存指令，请稍后重试'}};}
    }
  });
}
function boot(cfg:Config){
  const root=path.join(DATA_ROOT,'feishu');
  const advisor=new Advisor(path.join(root,'diagnosis'));
  const send=(packet:object)=>{if(process.connected)process.send?.(packet);};
  let q:Outbox;
  const previews=new VideoPreviewStore(path.join(root,'video-previews',digest([cfg.appId,cfg.tenant,cfg.owner]).slice(0,24)),()=>q?.refresh());
  const transport=new FeishuTransport(cfg,root,previews);
  q=new Outbox(cfg,root,transport,(id,command)=>send({kind:'command',id,command}),input=>advisor.run(input),
    {status:id=>previews.status(id),ensure:spec=>previews.ensure(spec),
      reset:id=>{previews.reset(id);transport.forgetPreview(id);}});
  const textAgent=new Advisor(path.join(root,'text-drill'));
  const probe=new FeishuTestCard(cfg,root,transport,()=>health(),onWriting=>textAgent.repairSample(onWriting));
  let trial:FeishuVideoTrial|undefined;
  if(cfg.videoTrial){
    try{
      discoverProjects();
      trial=new FeishuVideoTrial(cfg,root,transport,previews,()=>health(),cfg.videoTrial);
    }catch{console.warn('未加载视频试审，保留生产连接');}
  }
  let online=false;
  const health=()=>{
    const status=q.status();
    const {test,pending}=probe.status();
    send({kind:'health',status:{...status,test,videoTrial:trial?.status(),pending:status.pending+pending,state:!online?'connecting':status.lastError?'degraded':'online',updatedAt:new Date().toISOString()}});
  };
  const dispatcher=dispatcherFor({receive:e=>String(e.action?.value?.id??'').startsWith('vt:')?
    trial?.receive(e)??{ok:false,message:'试审已结束'}:String(e.action?.value?.id??'').startsWith('test:')?probe.receive(e):q.receive(e)});
  const ready=()=>{online=true;health();void probe.start().catch(()=>{});};
  const ws=new Lark.WSClient({appId:cfg.appId,appSecret:cfg.secret,loggerLevel:Lark.LoggerLevel.error,
    onReady:ready,onReconnected:ready,onReconnecting:()=>{online=false;health();},onError:()=>process.exit(1)});
  process.on('disconnect',()=>{advisor.close();textAgent.close();ws.close({force:true});process.exit(0);});
  process.on('message',(m:{kind:string;snapshot:Snapshot;id:string;result:Receipt})=>{
    if(m.kind==='snapshot')q.accept(m.snapshot);
    if(m.kind==='receipt')q.ack(m.id,m.result);
  });
  setInterval(()=>{q.pump();q.prefetchVideos();if(online){void trial?.flush().catch(()=>{});void q.flush();void q.analyze();}},300);
  setInterval(()=>q.refresh(),30000);
  setInterval(health,5000);
  send({kind:'ready'});
  void ws.start({eventDispatcher:dispatcher}).catch(()=>process.exit(1));
}
if(process.send&&process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  process.once('message',(m:{kind:string;config:Config})=>{if(m.kind==='init')boot(m.config);});
