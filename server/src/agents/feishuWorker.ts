import * as Lark from '@larksuiteoapi/node-sdk';
import path from 'node:path';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import type {ImageReviewItem} from '@manju/shared';
import {discoverProjects} from '../domain/projectScanner.js';
import {checkFormat,mediaTarget} from '../domain/mediaVersions.js';
import {imageVersion} from '../domain/feishuImages.js';
import {resolveSafeProjectPath} from '../security/pathGuard.js';
import {digest} from '../domain/feishu.js';
import {fileURLToPath} from 'node:url';
import {DATA_ROOT} from '../config.js';
import {Outbox,type Config,type Callback,type Transport} from '../domain/feishuQueue.js';
import type {Delivery} from '../domain/feishuCards.js';
import type {Snapshot,Receipt} from '../domain/feishu.js';
import {Advisor} from './feishuAdvisor.js';
import {FeishuTestCard} from '../domain/feishuTestCard.js';

export class FeishuTransport implements Transport{
  private token='';
  private until=0;
  private authenticating?:Promise<void>;
  private cache=new Map<string,string>();
  private revisions=new Map<string,string>();
  private uploading=new Map<string,Promise<string>>();
  private cacheFile?:string;
  constructor(private cfg:Config,root?:string){
    if(!root)return;
    this.cacheFile=path.join(root,digest([cfg.appId,cfg.tenant,cfg.owner]).slice(0,24),'image-keys.json');
    try{this.cache=new Map(JSON.parse(fs.readFileSync(this.cacheFile,'utf8')));}catch{/* cold cache */}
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
      method,redirect:'error',signal:AbortSignal.timeout(body instanceof FormData?20000:9000),body:body instanceof FormData?body:JSON.stringify(body),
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
    const content=JSON.stringify(d.body,(k,v)=>k==='img_key'&&keys.has(v)?keys.get(v):v);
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
  const transport=new FeishuTransport(cfg,root);
  const q=new Outbox(cfg,root,transport,(id,command)=>send({kind:'command',id,command}),input=>advisor.run(input));
  const textAgent=new Advisor(path.join(root,'text-drill'));
  const probe=new FeishuTestCard(cfg,root,transport,()=>health(),onWriting=>textAgent.repairSample(onWriting));
  let online=false;
  const health=()=>{
    const status=q.status();
    const {test,pending}=probe.status();
    send({kind:'health',status:{...status,test,pending:status.pending+pending,state:!online?'connecting':status.lastError?'degraded':'online',updatedAt:new Date().toISOString()}});
  };
  const dispatcher=dispatcherFor({receive:e=>String(e.action?.value?.id??'').startsWith('test:')?probe.receive(e):q.receive(e)});
  const ready=()=>{online=true;health();void probe.start().catch(()=>{});};
  const ws=new Lark.WSClient({appId:cfg.appId,appSecret:cfg.secret,loggerLevel:Lark.LoggerLevel.error,
    onReady:ready,onReconnected:ready,onReconnecting:()=>{online=false;health();},onError:()=>process.exit(1)});
  process.on('disconnect',()=>{advisor.close();textAgent.close();ws.close({force:true});process.exit(0);});
  process.on('message',(m:{kind:string;snapshot:Snapshot;id:string;result:Receipt})=>{
    if(m.kind==='snapshot')q.accept(m.snapshot);
    if(m.kind==='receipt')q.ack(m.id,m.result);
  });
  setInterval(()=>{q.pump();if(online){void q.flush();void q.analyze();}},300);
  setInterval(()=>q.refresh(),30000);
  setInterval(health,5000);
  send({kind:'ready'});
  void ws.start({eventDispatcher:dispatcher}).catch(()=>process.exit(1));
}
if(process.send&&process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  process.once('message',(m:{kind:string;config:Config})=>{if(m.kind==='init')boot(m.config);});
