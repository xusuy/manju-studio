import fs from 'node:fs';
import path from 'node:path';
import {choices,digest,scrub,type Action,type Command,type Receipt,type Snapshot} from './feishu.js';
import {progressPageSize,quotePages,decisionReceipt,render,pageSize,defaultVideoView,closedVideoResult,episodePreviewSuperseded,type Gallery,type Advice,type Delivery,type VideoView,type VideoPreviewAdapter} from './feishuCards.js';
import {videoQuoteFingerprint,rangePreviewSpec} from './videoReview.js';

export type Config={videoTrial?:string;appId:string;secret:string;owner:string;tenant:string};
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
  videoViews?:Record<string,VideoView>;pending:Record<string,Job>;handled:Record<string,number>};
type Item={delivery:Delivery;batch:string;due:number;attempts:number;version:number};
const normalizedView=(v?:VideoView):VideoView=>({...defaultVideoView(),...v,seen:[...(v?.seen??[])],
  selected:[...(v?.selected??[])]});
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
    private diagnose?:(input:{error:string;stage:string;allowed:string[]})=>Promise<Advice>,
    private preview?:VideoPreviewAdapter){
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
    b.videoViews??={};
    const list=render(b.snapshot,b.advice,b.expanded,b.feedback,b.galleries,{views:b.videoViews,preview:this.preview});
    const live=new Set(list.map(d=>d.key));
    // Retire buttons even if the operator resolved this on the web or started another batch.
    for(const [key,sent] of Object.entries(b.sent)){
      if(!key.startsWith('issue-')||live.has(key)||sent.closed)continue;
      const body=decisionReceipt(s,key,sent.episode);
      list.push({key,body,commands:{},priority:0});
    }
    for(const [key,sent] of Object.entries(b.sent)){
      if(!key.startsWith('video-result-')||live.has(key)||sent.closed)continue;
      list.push({key,body:closedVideoResult(s,sent.episode),commands:{},priority:0});
    }
    for(const [key,sent] of Object.entries(b.sent)){
      if(!key.startsWith('episode-preview-')||live.has(key)||sent.closed)continue;
      const ep=s.episodes.find(w=>key.startsWith('episode-preview-'+w.episodeKey+'-'));
      list.push({key,body:episodePreviewSuperseded(ep?ep.episodeId+' · 整集联排预览':undefined),commands:{},priority:0});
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
    const pair=[...this.items.entries()].filter(([key,v])=>!this.inFlight.has(key)&&!busy.has(!!(v.delivery.images||v.delivery.videoAssets?.length))&&v.due<=Date.now() &&
      !v.delivery.requires?.some(key=>!this.batches.get(v.batch)?.sent[key] || this.items.has(v.batch+'/'+key)))
      .sort((a,b)=>a[1].delivery.priority-b[1].delivery.priority||a[1].due-b[1].due)[0];
    if(!pair)return;
    const [k,item]=pair;
    this.inFlight.set(k,!!(item.delivery.images||item.delivery.videoAssets?.length));
    const b=this.batches.get(item.batch)!;
    const d=item.delivery;
    const sent=b.sent[d.key];
    const existing=sent&&Date.now()-sent.created<13*86400000?sent:undefined;
    try{
      const result=await this.transport.deliver(d,digest([item.batch,d.key,existing?0:sent?.created??0]).slice(0,40),existing?.message);
      if(!result.message)throw Error('missing receipt');
      const episode=Object.values(d.commands)[0]?.episode??sent?.episode;
      const closed=(d.key.startsWith('issue-')||d.key.startsWith('video-result-')||d.key.startsWith('episode-preview-'))&&
        !d.images&&!Object.keys(d.commands).length&&['grey','green'].includes(d.body.header.template);
      b.sent[d.key]={message:result.message,chat:result.chat??existing?.chat,commands:d.commands,hash:digest(d.body),episode,created:existing?.created??Date.now(),closed};
      this.index.set(result.message,{batch:item.batch,key:d.key});
      if(d.quotePage){
        const view=normalizedView(b.videoViews?.[d.key]);
        const {id,index}=d.quotePage;
        if(view.quoteId!==id){view.quoteId=id;view.quoteSeen=[];view.quotePage=0;}
        view.quoteSeen=[...new Set([...(view.quoteSeen??[]),index])];
        (b.videoViews??={})[d.key]=view;
      }
      if(d.videoReview){
        const view=normalizedView(b.videoViews?.[d.key]);
        if(!view.seen.includes(d.videoReview.index))view.seen=[...view.seen,d.videoReview.index].sort((a,bb)=>a-bb);
        (b.videoViews??={})[d.key]=view;
      }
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
    let cmd=sent.commands[id];
    if(!cmd||sent.message!==mid || !sent.chat || sent.chat!==e.context?.open_chat_id)return deny('操作已失效，请使用最新卡片');
    if(cmd.action==='details'||cmd.action==='refresh'){
      if(cmd.action==='details')b.expanded=b.expanded.includes(key)?b.expanded.filter(k=>k!==key):[...b.expanded,key];
      else b.feedback[key]='已同步本地状态 · '+new Date().toLocaleTimeString('zh-CN');
      this.persist(b);this.plan(b);
      const update=this.items.get(entry.batch+'/'+key);if(update)update.due=Date.now();
      return {ok:true,message:'正在更新卡片'};
    }
    const local=this.receiveLocal(cmd,entry.key,b,sent);
    if(local)return local;
    const s=b.snapshot.state, w=s.episodes.find(r=>r.episodeKey===cmd.episode);
    if(this.latest.get(cmd.project)!==cmd.batch || (cmd.episode?w?.incident?.id:s.commandRevision)!==cmd.revision ||
      !choices(s,w,b.snapshot.previews[cmd.revision]).includes(cmd.action))return deny('状态已变化或报价已过期');
    if(b.handled[id]||Object.values(b.pending).some(j=>j.command.revision===cmd.revision))return deny('该项已经受理');
    if(cmd.episode&&!w)return deny('本集状态已变化');
    const video=w?.incident?.videoReview;
    if(video){
      if(!['retry','defer'].includes(cmd.action)&&(cmd.editRevision!==video.editRevision||cmd.quoteId!==video.quote?.quoteId))
        return deny('清单已变化，请使用最新卡片');
      const view=normalizedView(b.videoViews?.[key]);
      if(cmd.action==='saveShotNote'){
        if(view.mode!=='edit'||!view.selected.length)return deny('请先选择要补拍的镜头');
        if(!video.clips.some(c=>c.shots.some(s=>view.selected.includes(s.shotNo))))return deny('镜号已变化，请重新选择');
        const clip=video.clips[view.index];
        const preview=clip&&this.preview?.status(clip.preview.id);
        if(!clip||preview?.state!=='ready'||clip.mappingIssue||
          clip.shots.some(shot=>view.selected.includes(shot.shotNo)&&preview.durationMs!==undefined&&shot.endSec*1000>preview.durationMs+1))
          return deny('所选范围超出预览实测片长或分镜待校准');
        if(cmd.clipIndex!==view.index||cmd.groupId!==view.editingGroupId||digest(cmd.shotNos)!==digest(view.selected))
          return deny('选镜已变化，请使用最新表单');
      }
      if(cmd.action==='noPickup'){
        if(video.groups.length)return deny('已有保存的补镜意见，请先处理或移出清单');
        if(view.mode==='edit'||view.selected.length)return deny('请先保存或放弃本次选择');
        if(!video.clips.every(c=>this.preview?.status(c.preview.id).state==='ready'))
          return deny('还有正片预览未就绪，暂不能判断无需补镜');
        if(!video.clips.every((_,i)=>view.seen.includes(i)))return deny('请先翻看本集全部正片');
      }
      if(cmd.action==='quotePickups'){
        if(!video.groups.length)return deny('请先选择镜头并保存意见');
        if(!video.clips.every(c=>this.preview?.status(c.preview.id).state==='ready'))
          return deny('请先等本集全部正片预览就绪');
      }
      if(cmd.action==='confirmPickups'){
        const q=video.quote;
        for(const item of q?.items??[]){
          const clip=video.clips.find(c=>c.taskNo===item.taskNo);
          const preview=clip&&this.preview?.status(clip.preview.id);
          if(preview?.state!=='ready'||preview.durationMs!==undefined&&item.endSec*1000>preview.durationMs+1)
            return deny('请先核对预览实测片长');
        }
        if(video.phase!=='quoted'||!q||!q.ready||!Number.isFinite(Date.parse(q.expiresAt))||Date.parse(q.expiresAt)<=Date.now()||
          view.mode==='edit'||view.quoteId!==q.quoteId||cmd.fingerprint!==q.fingerprint||q.fingerprint!==videoQuoteFingerprint(video)||
          !q.items.length||q.items.some(it=>!it.inputDigest||it.model!=='happywan'||!it.ready)||
          quotePages(q).some((p,i)=>p.redacted||!view.quoteSeen?.includes(i))||
          video.groups.some(g=>g.state!=='draft'&&g.state!=='ready'))return deny('请重新核对本次补镜清单与报价');
      }
    }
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
    let note=cmd.action==='note'||cmd.action==='repairImages'||cmd.action==='reviseBeat'||cmd.action==='saveShotNote'?e.action?.form_value?.note:undefined;
    if(cmd.action==='repairImages'&&note!=null&&(typeof note!=='string'||note.length>500||scrub(note,500)!==note))
      return deny('意见最多 500 字，勿含链接、路径或凭据');
    if((cmd.action==='note'||cmd.action==='reviseBeat'||cmd.action==='saveShotNote')&&(typeof note!=='string'||!note.trim()||note.length>500||scrub(note,500)!==note))
      return deny('请填写 1–500 字修改意见，勿含链接、路径或凭据');
    if(cmd.action==='saveShotNote'&&typeof note==='string'){note=note.trim();cmd={...cmd,note};}
    b.pending[id]={key,command:{...cmd,note},at:Date.now()};
    try{this.persist(b);}catch{delete b.pending[id];return deny('未能持久化，请稍后重试');}
    return {ok:true,message:'指令已入队，执行结果将在卡片更新'};
  }
  prefetchVideos(){
    if(!this.preview?.ensure)return;
    for(const item of this.items.values())for(const spec of item.delivery.videoAssets??[])
      if(spec.kind!=='episode')this.preview.ensure(spec);
  }
  private receiveLocal(cmd:Command,key:string,b:Batch,sent:Sent):Receipt|undefined{
    const local=new Set<Action>(['progressPage','quotePage','clipPage','resultPage','previewRange','toggleShot','beginShotEdit','cancelShotEdit','editGroup','retryPreview','resultSource']);
    if(!local.has(cmd.action))return undefined;
    const deny=(message:string):Receipt=>({ok:false,message});
    const s=b.snapshot.state,w=s.episodes.find(r=>r.episodeKey===cmd.episode);
    if(!w)return deny('本集状态已变化');
    const result=key.startsWith('video-result-');
    const review=result?w.videoReview:w.incident?.videoReview;
    if(!review)return deny('状态已变化，请使用最新卡片');
    if(result&&review.id!==cmd.revision)return deny('状态已变化，请使用最新卡片');
    if(result&&(review.phase!=='resolved'||review.result!=='pickups_ready'))return deny('补镜结果已更新，请使用最新卡片');
    if(!result&&w.incident?.id!==cmd.revision)return deny('状态已变化，请使用最新卡片');
    if(this.latest.get(s.projectId)!==s.batchId)return deny('已有新批次，请使用最新卡片');
    if(!result&&(w.incident?.held||cmd.editRevision!==review.editRevision||cmd.quoteId!==review.quote?.quoteId))
      return deny('清单已变化，请使用最新卡片');
    const prev=normalizedView(b.videoViews?.[key]);
    const view:VideoView={...prev,seen:prev.seen.slice(),selected:prev.selected.slice()};
    const clipCount=review.clips.length;
    const currentIndex=Math.min(Math.max(view.index,0),Math.max(0,clipCount-1));
    const current=review.clips[currentIndex];
    const denyPreview=(specId:string)=>this.preview?.status(specId).state!=='ready';
    const contiguous=(shotNos:string[])=>{
      if(!current||!shotNos.length)return false;
      const idx=shotNos.map(no=>current.shots.findIndex(x=>x.shotNo===no)).sort((a,b)=>a-b);
      return idx.every((v,i)=>v>=0&&(i===0||v===idx[i-1]+1));
    };
    let message='已更新卡片';
    switch(cmd.action){
      case 'progressPage':{
        const n=cmd.index;
        if(review.phase!=='generating'||n===undefined||!Number.isInteger(n)||n<0||
          n*progressPageSize>=review.groups.length||Math.abs(n-(view.progressPage??0))!==1)
          return deny('请使用当前进度卡翻页');
        view.progressPage=n;break;
      }
      case 'quotePage':{
        const q=review.quote,n=cmd.index;
        if(!q||review.phase!=='quoted'||view.mode==='edit'||view.quoteId!==q.quoteId||n===undefined||
          !Number.isInteger(n)||n<0||n>=quotePages(q).length||Math.abs(n-(view.quotePage??0))!==1)
          return deny('请使用当前清单翻页');
        view.quotePage=n;
        break;
      }
      case 'clipPage':{
        if(view.mode==='edit')return deny('请先保存或放弃本次编辑');
        const target=cmd.index;
        if(target===undefined||!Number.isInteger(target)||target<0||target>=clipCount||Math.abs(target-currentIndex)!==1)
          return deny('请按上一条/下一条顺序翻看正片');
        view.index=target;view.mode='view';view.selected=[];view.editingGroupId=undefined;view.rangeActive=false;
        message='正在载入正片 '+(target+1)+' / '+clipCount;
        break;
      }
      case 'beginShotEdit':{
        if(review.phase!=='collecting'||review.quote)return deny('请使用最新卡片');
        if(!current||current.mappingIssue||denyPreview(current.preview.id))return deny('该正片预览尚未就绪或镜号边界待核对');
        view.mode='edit';view.selected=[];view.editingGroupId=undefined;view.rangeActive=false;
        message='请选择需要补拍的镜号';
        break;
      }
      case 'cancelShotEdit':{
        view.mode='view';view.selected=[];view.editingGroupId=undefined;view.rangeActive=false;
        message=result?'已返回补镜结果':'已放弃本次未保存的选择';
        break;
      }
      case 'editGroup':{
        const group=review.groups.find(g=>g.groupId===cmd.groupId&&g.state==='draft');
        if(!group)return deny('这组意见已提交或已变化');
        const idx=review.clips.findIndex(c=>c.taskNo===group.taskNo);
        if(idx<0)return deny('父片已变化');
        view.index=idx;view.mode='edit';view.selected=group.shotNos.slice();view.editingGroupId=group.groupId;view.rangeActive=false;
        message='可修改这组意见，保存后会重新估价';
        break;
      }
      case 'toggleShot':{
        if(view.mode!=='edit'||!current||current.mappingIssue||denyPreview(current.preview.id))return deny('该正片预览尚未就绪或不在编辑状态');
        const no=cmd.shotNo;
        if(typeof no!=='string'||!current.shots.some(s=>s.shotNo===no))return deny('镜号已变化，请重新选择');
        view.selected=view.selected.includes(no)?view.selected.filter(x=>x!==no):[...view.selected,no];
        view.selected.sort((a,bb)=>current.shots.findIndex(s=>s.shotNo===a)-current.shots.findIndex(s=>s.shotNo===bb));
        view.rangeActive=contiguous(view.selected);
        message=view.selected.length?'已选 '+view.selected.length+' 镜，尚未保存':'已清空当前选择';
        break;
      }
      case 'previewRange':{
        if(view.mode!=='edit'||!current)return deny('请先在分镜卡中选择镜号');
        if(!view.selected.length||!contiguous(view.selected))return deny('请选择连续的镜号后再预览衔接');
        if(denyPreview(current.preview.id))return deny('原片预览尚未就绪');
        view.rangeActive=!view.rangeActive;
        message=view.rangeActive?'正在切换为所选镜号及前后衔接':'正在切回整条正片';
        break;
      }
      case 'retryPreview':{
        if(result){
          const group=review.groups.filter(g=>g.state==='ready')[view.resultIndex??0];
          const spec=view.resultSource==='original'?review.clips.find(c=>c.taskNo===group?.taskNo)?.preview:group?.videoPreview;
          if(!spec||!this.preview?.reset)return deny('预览暂不可用');
          this.preview.reset(spec.id);this.preview.ensure(spec);message='仅重试结果预览';break;
        }
        if(!current)return deny('正片已变化');
        const selected=view.selected;
        const spec=selected.length&&contiguous(selected)&&view.rangeActive?rangePreviewSpec(current,selected,s.projectId):current.preview;
        if(!this.preview?.reset)return deny('预览服务暂时不可用');
        this.preview.reset(spec.id);
        message='已重新排队生成该段预览，未触发任何视频生成';
        break;
      }
      case 'resultSource':{
        if(!result)return deny('只有补镜结果卡可切换素材');
        if(cmd.source!=='pickup'&&cmd.source!=='original')return deny('无效的查看素材');
        view.resultSource=cmd.source;
        message=cmd.source==='original'?'正在查看整段原片':'正在查看本次补镜';
        break;
      }
      case 'resultPage':{
        if(!result)return deny('只有补镜结果卡可翻看补镜');
        const ready=review.groups.filter(g=>g.state==='ready');
        const target=cmd.index;
        if(target===undefined||!Number.isInteger(target)||target<0||target>=ready.length||
          Math.abs(target-(view.resultIndex??0))!==1)return deny('请按上一段/下一段顺序翻看补镜');
        view.resultIndex=target;view.resultSource='pickup';
        message='正在载入补镜 '+(target+1)+' / '+ready.length;
        break;
      }
      default:return undefined;
    }
    const old=b.videoViews?.[key];
    (b.videoViews??={})[key]=view;
    try{this.persist(b);}catch{if(old)b.videoViews![key]=old;else delete b.videoViews![key];return deny('无法保存本次操作，请重试');}
    this.plan(b);
    return {ok:true,message};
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
      if(result.ok&&['saveShotNote','removeShotNote','quotePickups','confirmPickups'].includes(j.command.action)){
        const view=b.videoViews?.[j.key];
        if(view){view.progressPage=0;view.mode='view';view.selected=[];view.editingGroupId=undefined;view.rangeActive=false;}
      }
      b.feedback[j.key]=(result.ok?'已受理 · ':'未执行 · ')+scrub(result.message,120);
      delete b.pending[id];
      this.persist(b);this.plan(b);
      return;
    }
  }
  refresh(){
    for(const b of this.batches.values()){
      const s=b.snapshot.state;
      if(!s.stoppedAt&&(s.status!=='completed'||s.episodes.some(w=>w.videoReview?.result==='pickups_ready'))&&this.latest.get(s.projectId)===s.batchId)this.plan(b);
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
