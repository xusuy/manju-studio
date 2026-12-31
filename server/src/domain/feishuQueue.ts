import fs from 'node:fs';
import path from 'node:path';
import {choices,digest,scrub,type Command,type Receipt,type Snapshot} from './feishu.js';
import {decisionReceipt,render,pageSize,type Gallery,type Advice,type Delivery} from './feishuCards.js';

export type Config={appId:string;secret:string;owner:string;tenant:string};
export type Callback={
  app_id?:string;tenant_key?:string;operator?:{open_id?:string;tenant_key?:string};
  context?:{open_message_id?:string;open_chat_id?:string};
  action?:{value?:{id?:string};form_value?:{note?:string}};
};
export interface Transport{
  deliver(item:Delivery,uuid:string,existing?:string):Promise<{message:string;chat?:string}>;
}
export function authorized(cfg:Config,e:Callback){
  return e.app_id===cfg.appId && (e.tenant_key??e.operator?.tenant_key)===cfg.tenant &&
    e.operator?.open_id===cfg.owner && (!e.operator.tenant_key||e.operator.tenant_key===cfg.tenant);
}
type Sent={message:string;chat?:string;hash:string;created:number;commands:Delivery['commands'];episode?:string;closed?:boolean};
type Job={key:string;command:Command;at:number;sent?:number};
type Batch={snapshot:Snapshot;sent:Record<string,Sent>;advice:Record<string,Advice>;expanded:string[];feedback:Record<string,string>;galleries?:Record<string,Gallery>;
  pending:Record<string,Job>;handled:Record<string,number>};
type Item={delivery:Delivery;batch:string;due:number;attempts:number;version:number};
export class Outbox{
  private batches=new Map<string,Batch>();
  private items=new Map<string,Item>();
  private index=new Map<string,{batch:string;key:string}>();
  private inFlight=new Map<string,boolean>(); // one media PATCH and one ordinary notification at a time
  private seq=0;
  private db:string;
  private latest=new Map<string,string>();
  private pendingAi=new Set<string>();
  private aiBusy=false;
  private nextAI=0;
  private failed=new Set<string>();
  private revisions=new Map<string,string>();
  constructor(private cfg:Config,root:string,private transport:Transport,
    private dispatch:(id:string,c:Command)=>void,
    private diagnose?:(input:{error:string;stage:string;allowed:string[]})=>Promise<Advice>){
    this.db=path.join(root,digest([cfg.appId,cfg.tenant,cfg.owner]).slice(0,24));
    fs.mkdirSync(this.db,{recursive:true,mode:0o700});
    for(const f of fs.readdirSync(this.db).filter(f=>/^[a-f0-9-]+\.json$/i.test(f))){
      try{
        const b:Batch=JSON.parse(fs.readFileSync(path.join(this.db,f),'utf8'));
        const id=b.snapshot.state.batchId!;
        if(!id||f!==id+'.json')continue;
        this.batches.set(id,b);
        this.setLatest(b);
        for(const [key,sent] of Object.entries(b.sent))this.index.set(sent.message,{batch:id,key});
      }catch{this.failed.add('disk');}
    }
    for(const b of this.batches.values())this.plan(b);
  }
  private setLatest(b:Batch){
    const s=b.snapshot.state;
    const prev=this.batches.get(this.latest.get(s.projectId)??'');
    if(!prev||String(prev.snapshot.state.startedAt)<=String(s.startedAt))this.latest.set(s.projectId,s.batchId!);
  }
  private persist(b:Batch){
    const id=b.snapshot.state.batchId!;
    if(!/^[a-f0-9-]+$/i.test(id))throw Error('invalid batch');
    const file=path.join(this.db,id+'.json');
    // All journal writes run in the isolated child. Never persist SDK headers, tokens or the app secret.
    fs.writeFileSync(file+'.tmp',JSON.stringify(b),{mode:0o600,flush:true});
    fs.renameSync(file+'.tmp',file);
  }
  status(){
    return {pending:this.items.size+[...this.batches.values()].reduce((n,b)=>n+Object.keys(b.pending).length,0),
      lastError:[...this.failed].some(k=>this.items.get(k)?.delivery.images)?'图片卡投递失败，正在重试。请检查飞书 im:resource 权限及图片文件':
        this.failed.size?'飞书投递或本地回执异常，正在重试':undefined};
  }
  accept(snapshot:Snapshot){
    const id=snapshot.state.batchId!;
    if(!id||!snapshot.state.commandEnabled)return;
    const revision=digest(JSON.stringify(snapshot,(key,value)=>key==='updatedAt'?undefined:value));
    if(this.revisions.get(id)===revision)return;
    const b:Batch=this.batches.get(id)??{snapshot,sent:{},advice:{},expanded:[],feedback:{},pending:{},handled:{}};
    const old=b.snapshot.state;
    if(old.commandRevision!==snapshot.state.commandRevision)delete b.feedback.overview;
    b.snapshot=snapshot;
    if(b.galleries)for(const key of Object.keys(b.galleries)){
      if(!snapshot.state.episodes.some(w=>w.incident?.review&&w.incident.id===key))delete b.galleries[key];
    }
    this.batches.set(id,b);
    this.setLatest(b);
    this.persist(b);
    this.revisions.set(id,revision);
    this.plan(b);
  }
  private plan(b:Batch){
    const s=b.snapshot.state, batch=s.batchId!;
    const list=render(b.snapshot,b.advice,b.expanded,b.feedback,b.galleries);
    const live=new Set(list.map(d=>d.key));
    // Retire buttons even if the operator resolved this on the web or started another batch.
    for(const [key,sent] of Object.entries(b.sent)){
      if(!key.startsWith('issue-')||live.has(key)||sent.closed)continue;
      const body=decisionReceipt(s,key,sent.episode);
      list.push({key,body,commands:{},priority:0});
    }
    const names=new Set(list.map(d=>batch+'/'+d.key));
    for(const [k,item] of this.items)if(item.batch===batch&&!names.has(k)){this.items.delete(k);this.failed.delete(k);}
    for(const d of list){
      const k=batch+'/'+d.key;
      const existing=b.sent[d.key];
      const hash=digest(d.body);
      if(existing?.hash===hash && (Date.now()-existing.created<13*86400000||!Object.keys(d.commands).length||s.status==='completed'||s.stoppedAt)){
        this.items.delete(k);this.failed.delete(k);continue;
      }
      const previous=this.items.get(k);
      if(previous&&digest(previous.delivery.body)===hash)continue;
      const immediate=!existing||d.priority<3;
      this.items.set(k,{batch,delivery:d,attempts:previous?.attempts??0,version:++this.seq,
        due:previous?.attempts?previous.due:immediate?Date.now():previous?.due??Date.now()+3000});
    }
  }
  async flush(){
    const busy=new Set(this.inFlight.values());
    if(busy.size===2)return;
    // A delayed or failed detail page must never expose a partial batch for approval.
    const pair=[...this.items.entries()].filter(([key,v])=>!this.inFlight.has(key)&&!busy.has(!!v.delivery.images)&&v.due<=Date.now() &&
      !v.delivery.requires?.some(key=>!this.batches.get(v.batch)?.sent[key] || this.items.has(v.batch+'/'+key)))
      .sort((a,b)=>a[1].delivery.priority-b[1].delivery.priority||a[1].due-b[1].due)[0];
    if(!pair)return;
    const [k,item]=pair;
    this.inFlight.set(k,!!item.delivery.images);
    const b=this.batches.get(item.batch)!;
    const d=item.delivery;
    const sent=b.sent[d.key];
    const existing=sent&&Date.now()-sent.created<13*86400000?sent:undefined;
    try{
      const result=await this.transport.deliver(d,digest([item.batch,d.key,existing?0:sent?.created??0]).slice(0,40),existing?.message);
      if(!result.message)throw Error('missing receipt');
      const episode=Object.values(d.commands)[0]?.episode??sent?.episode;
      const closed=d.key.startsWith('issue-')&&!d.images&&!Object.keys(d.commands).length&&['grey','green'].includes(d.body.header.template);
      b.sent[d.key]={message:result.message,chat:result.chat??existing?.chat,commands:d.commands,hash:digest(d.body),episode,created:existing?.created??Date.now(),closed};
      this.index.set(result.message,{batch:item.batch,key:d.key});
      this.persist(b);
      this.failed.delete(k);
      if(this.items.get(k)?.version===item.version)this.items.delete(k);
      this.plan(b);
    }catch{
      const current=this.items.get(k);
      if(current)this.failed.add(k);
      if(current)current.due=Date.now()+Math.min(120000,1000*2**Math.min(7,current.attempts++));
    }finally{this.inFlight.delete(k);}
  }
  receive(e:Callback):Receipt{
    const deny=(message:string)=>({ok:false,message});
    if(!authorized(this.cfg,e))return deny('未授权的操作人');
    const mid=e.context?.open_message_id??'';
    const entry=this.index.get(mid);
    const id=e.action?.value?.id;
    if(!entry||typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id))return deny('未识别的卡片');
    const b=this.batches.get(entry.batch)!;
    const key=entry.key;
    const sent=b.sent[key];
    const cmd=sent.commands[id];
    if(!cmd||sent.message!==mid || !sent.chat || sent.chat!==e.context?.open_chat_id)return deny('操作已失效，请使用最新卡片');
    if(cmd.action==='details'||cmd.action==='refresh'){
      if(cmd.action==='details')b.expanded=b.expanded.includes(key)?b.expanded.filter(k=>k!==key):[...b.expanded,key];
      else b.feedback[key]='已同步本地状态 · '+new Date().toLocaleTimeString('zh-CN');
      this.persist(b);this.plan(b);
      const update=this.items.get(entry.batch+'/'+key);if(update)update.due=Date.now();
      return {ok:true,message:'正在更新卡片'};
    }
    const s=b.snapshot.state, w=s.episodes.find(r=>r.episodeKey===cmd.episode);
    if(this.latest.get(cmd.project)!==cmd.batch || (cmd.episode?w?.incident?.id:s.commandRevision)!==cmd.revision ||
      !choices(s,w,b.snapshot.previews[cmd.revision]).includes(cmd.action))return deny('状态已变化或报价已过期');
    if(b.handled[id]||Object.values(b.pending).some(j=>j.command.revision===cmd.revision))return deny('该项已经受理');
    if(cmd.episode&&!w)return deny('本集状态已变化');
    if(w?.incident?.review){
      const gallery=b.galleries?.[cmd.revision]??{page:0,selected:[],view:0,furthest:0};
      const size=w.incident.review.items.length,pages=Math.ceil(size/pageSize);
      if(cmd.view!==gallery.view)return deny('图审卡正在更新，请按最新状态操作');
      if(cmd.action==='selectImage'||cmd.action==='imagePage'){
        const n=cmd.index;
        if(n===undefined||!Number.isInteger(n)||n<0)return deny('无效选择');
        const next={...gallery,view:gallery.view+1,selected:gallery.selected.slice()};
        if(cmd.action==='selectImage'){
          if(n>=size||Math.floor(n/pageSize)!==gallery.page)return deny('图片已变化');
          next.selected=next.selected.includes(n)?next.selected.filter(v=>v!==n):[...next.selected,n].sort((a,b)=>a-b);
        }else{
          if(n>=pages||Math.abs(n-gallery.page)!==1)return deny('无效页码');
          next.page=n;next.furthest=Math.max(next.furthest,n);
        }
        (b.galleries??={})[cmd.revision]=next;
        try{this.persist(b);}catch{b.galleries[cmd.revision]=gallery;return deny('无法保存选择，请重试');}
        this.plan(b);
        return {ok:true,message:cmd.action==='imagePage'?'正在载入第 '+(n+1)+' 页':'已选择 '+next.selected.length+' 张，尚未提交'};
      }
      if(cmd.action==='approveImages'&&(gallery.selected.length||gallery.furthest<pages-1))return deny('请完成全部图片审核');
      if(cmd.action==='repairImages'&&(!gallery.selected.length||digest(cmd.selected)!==digest(gallery.selected)))return deny('请重新选择图片');
    }
    const note=cmd.action==='note'||cmd.action==='repairImages'||cmd.action==='reviseBeat'?e.action?.form_value?.note:undefined;
    if(cmd.action==='repairImages'&&note!=null&&(typeof note!=='string'||note.length>500||scrub(note,500)!==note))
      return deny('意见最多 500 字，勿含链接、路径或凭据');
    if((cmd.action==='note'||cmd.action==='reviseBeat')&&(typeof note!=='string'||!note.trim()||note.length>500||scrub(note,500)!==note))
      return deny('请填写 1–500 字修改意见，勿含链接、路径或凭据');
    b.pending[id]={key,command:{...cmd,note},at:Date.now()};
    try{this.persist(b);}catch{delete b.pending[id];return deny('未能持久化，请稍后重试');}
    return {ok:true,message:'指令已入队，执行结果将在卡片更新'};
  }
  pump(){
    for(const b of this.batches.values()){
      for(const [id,j] of Object.entries(b.pending)){
        if(Date.now()-j.at>120000){this.ack(id,{ok:false,message:'受理超时，请先核对状态'});continue;}
        if(j.sent&&Date.now()-j.sent<30000)continue;
        j.sent=Date.now();
        this.dispatch(id,j.command);
      }
    }
  }
  ack(id:string,result:Receipt){
    for(const b of this.batches.values()){
      const j=b.pending[id];if(!j)continue;
      if(result.ok)b.handled[id]=Date.now();
      b.feedback[j.key]=(result.ok?'已受理 · ':'未执行 · ')+scrub(result.message,120);
      delete b.pending[id];
      this.persist(b);this.plan(b);
      return;
    }
  }
  refresh(){
    for(const b of this.batches.values()){
      const s=b.snapshot.state;
      if(!s.stoppedAt&&s.status!=='completed'&&this.latest.get(s.projectId)===s.batchId)this.plan(b);
    }
  }
  async analyze(){
    if(!this.diagnose||this.aiBusy||Date.now()<this.nextAI)return;
    for(const b of this.batches.values()){
      const s=b.snapshot.state;
      if(s.status!=='running'||this.latest.get(s.projectId)!==s.batchId)continue;
      for(const w of s.episodes){
        const i=w.incident;
        if(!i||i.kind==='image_gen'||i.held||b.advice[i.id]||this.pendingAi.has(i.id)||!b.sent['issue-'+i.id])continue;
        const allowed=choices(s,w,b.snapshot.previews[i.id]).filter(a=>['repair','retry','switch','recover'].includes(a));
        if(!allowed.length||i.kind==='video_gen'&&b.snapshot.previews[i.id])continue;
        this.pendingAi.add(i.id);this.aiBusy=true;
        try{
          const advice=await this.diagnose({error:scrub(w.lastError??''),stage:scrub(w.currentStageLabel??''),allowed});
          if(allowed.includes(advice.pick)&&advice.reason && b.snapshot.state.episodes.some(r=>r.incident?.id===i.id)){
            b.advice[i.id]={pick:advice.pick,reason:scrub(advice.reason,160)};
            this.persist(b);this.plan(b);
          }
        }catch{this.nextAI=Date.now()+60000;}
        finally{this.aiBusy=false;}
        return;
      }
    }
  }
}
