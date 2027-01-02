import fs from 'node:fs';
import path from 'node:path';
import type {VideoReviewState,VideoTrialStatus} from '@manju/shared';
import {digest,scrub,type Receipt} from './feishu.js';
import {authorized,type Callback,type Config,type Transport} from './feishuQueue.js';
import {defaultVideoView,videoTrialDelivery,type VideoPreviewAdapter,type VideoView} from './feishuCards.js';
import {buildVideoReviewManifest,groupStartEnd,newVideoReview,videoVersion} from './videoReview.js';
import {discoverProjects,scanProject} from './projectScanner.js';
import {projectRoot} from '../security/pathGuard.js';

type Trial={status:VideoTrialStatus;view:VideoView;review:VideoReviewState;message?:string;chat?:string};
export function loadVideoTrial(root:string,id:string):Trial{
  if(!/^[a-f0-9]{32}$/.test(id))throw Error('试审编号无效');
  const {project,episode,task,version,expires}=JSON.parse(fs.readFileSync(path.join(root,'video-trial-'+id+'.json'),'utf8'));
  const left=Date.parse(expires)-Date.now();
  if(!(left>0&&left<=86400000)||!discoverProjects().includes(project))throw Error('试审来源过期');
  const ep=scanProject(project).episodes.find(e=>e.detail.episodeKey===episode);
  if(!ep)throw Error('试审分集无效');
  const manifest=buildVideoReviewManifest(ep,[task]);
  const clip=manifest.clips[0];
  if(manifest.clips.length!==1||clip.mappingIssue||!clip.shots.length||clip.version!==version)throw Error('素材或分镜已变化');
  const review=newVideoReview(manifest.revision,[clip]);
  return {review,view:defaultVideoView(),status:{project,episode,task,code:id.slice(0,6).toUpperCase(),expires,
    state:'preparing',selected:[],revision:0,at:new Date().toISOString()}};
}

// One local test ticket, one message. No scheduler, production command or pricing adapter.
export class FeishuVideoTrial{
  private busy=false;
  private file:string;
  private data:Trial;
  private delivered=-1;
  private lastHash='';
  private next=0;
  constructor(private cfg:Config,root:string,private transport:Transport,private preview:VideoPreviewAdapter,private notify:()=>void,
    private id:string,initial?:Trial){
    if(!/^[a-f0-9]{32}$/.test(id))throw Error('试审编号无效');
    const dir=path.join(root,digest([cfg.appId,cfg.tenant,cfg.owner]).slice(0,24));
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    this.file=path.join(dir,'video-trial-'+id+'.json');
    this.data=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')):initial??loadVideoTrial(root,id);
    if(!initial&&fs.existsSync(this.file)){
      // 旧试审记录可能省去了完整提示词；版本与镜号时间未变时只刷新展示元数据，保留已保存意见，不重新提问或扣费。
      try{
        const fresh=loadVideoTrial(root,id);
        const oldClip=this.data.review.clips[0],freshClip=fresh.review.clips[0];
        const sameShots=oldClip&&freshClip&&freshClip.version===oldClip.version&&freshClip.relPath===oldClip.relPath&&
          freshClip.shots.length===oldClip.shots.length&&freshClip.shots.every((s,i)=>
            s.shotNo===oldClip.shots[i].shotNo&&Math.abs(s.startSec-oldClip.shots[i].startSec)<0.001&&
            Math.abs(s.endSec-oldClip.shots[i].endSec)<0.001);
        if(sameShots){
          const before=this.data.review;
          const groups=before.groups.filter(g=>g.taskNo===freshClip.taskNo&&g.pickupId===undefined&&
            g.shotNos.every(n=>freshClip.shots.some(s=>s.shotNo===n)));
          this.data.review={...before,manifestRevision:fresh.review.manifestRevision,clips:fresh.review.clips,
            groups,updatedAt:fresh.review.updatedAt};
          if(before.manifestRevision!==this.data.review.manifestRevision||oldClip.prompt!==freshClip.prompt||
            before.groups.length!==groups.length)this.persist();
        }
      }catch{/* 清单过期或源片变化时保留原卡，不强行替换 */ }
    }
    if(this.data.message)this.delivered=this.data.status.revision;
    else if(this.data.status.state==='sending')this.data.status.state='failed';
  }
  status(){return this.data.status;}
  private persist(){
    fs.writeFileSync(this.file+'.tmp',JSON.stringify(this.data),{mode:0o600,flush:true});
    fs.renameSync(this.file+'.tmp',this.file);
  }
  private delivery(){
    const {status,view,review}=this.data;
    return videoTrialDelivery(this.id,status.revision,status.episode,review,view,this.preview);
  }
  async flush(){
    const {status,review}=this.data;
    if(this.busy||Date.now()<this.next||!(Date.parse(status.expires)>Date.now())||status.state==='failed')return;
    this.next=Date.now()+1500;
    this.busy=true;
    try{
      const d=this.delivery(),spec=d.videoAssets![0];
      if(!spec)throw Error('没有预览');
      const stage=this.preview.status(spec.id).state;
      if(stage==='pending'){this.preview.ensure(spec);return;}
      if(stage==='failed'&&!this.data.message)throw Error('首次预览失败');
      const hash=digest(d.body);
      if(hash===this.lastHash)return;
      const clip=review.clips[0];
      if(videoVersion(projectRoot(status.project),clip.relPath)!==clip.version)throw Error('正片已变化');
      if(!this.data.message){status.state='sending';this.persist();this.notify();}
      const result=await this.transport.deliver(d,this.id,this.data.message);
      if(!result.message||(!this.data.chat&&!result.chat))throw Error('缺少回执');
      this.data.message=result.message;this.data.chat??=result.chat;
      this.lastHash=hash;this.delivered=status.revision;
      status.state=this.data.view.mode==='edit'?'editing':review.groups.length?'saved':'waiting';
      status.errorCode=undefined;status.at=new Date().toISOString();
      this.persist();this.notify();
    }catch(error){
      status.state=this.data.message?'updateFailed':'failed';
      const code=(error as {code?:unknown}).code;
      status.errorCode=typeof code==='number'?code:undefined;
      this.next=Date.now()+15000;this.persist();this.notify();
    }finally{this.busy=false;}
  }
  receive(event:Callback):Receipt{
    const deny=(message:string)=>({ok:false,message});
    const {status,review,view,message,chat}=this.data;
    if(!authorized(this.cfg,event)||!message||!chat||event.context?.open_message_id!==message||
      event.context?.open_chat_id!==chat||!(Date.parse(status.expires)>Date.now()))return deny('试审卡不匹配或已过期');
    if(this.busy||status.revision!==this.delivered)return deny('正在同步上一操作，请稍后再点');
    const cmd=this.delivery().commands[event.action?.value?.id??''];
    if(!cmd)return deny('请使用最新试审卡');
    const before=structuredClone(this.data);
    const clip=review.clips[0];
    if(videoVersion(projectRoot(status.project),clip.relPath)!==clip.version)return deny('原片版本已变化');
    switch(cmd.action){
      case 'beginShotEdit':
        view.mode='edit';view.selected=review.groups[0]?.shotNos.slice()??[];view.rangeActive=false;break;
      case 'toggleShot':{
        if(!clip.shots.some(s=>s.shotNo===cmd.shotNo))return deny('镜号无效');
        const selected=new Set(view.selected);
        if(selected.has(cmd.shotNo!))selected.delete(cmd.shotNo!);else selected.add(cmd.shotNo!);
        view.selected=clip.shots.map(s=>s.shotNo).filter(n=>selected.has(n));view.rangeActive=false;break;
      }
      case 'previewRange':
        try{groupStartEnd(review,clip.taskNo,view.selected);}catch{return deny('请选择连续镜号');}
        view.rangeActive=!view.rangeActive;break;
      case 'retryPreview':{
        const spec=this.delivery().videoAssets![0];
        this.preview.reset?.(spec.id);this.preview.ensure(spec);break;
      }
      case 'cancelShotEdit':
        view.mode='view';view.rangeActive=false;view.selected=review.groups[0]?.shotNos.slice()??[];break;
      case 'saveShotNote':{
        const raw=event.action?.form_value?.note;
        if(typeof raw!=='string'||!raw.trim()||raw.length>500||scrub(raw,500)!==raw)return deny('请填写 1–500 字意见，勿含链接、路径或凭据');
        if(!view.selected.length||digest(view.selected)!==digest(cmd.shotNos))return deny('请重新选镜');
        const {startSec,endSec}=groupStartEnd(review,clip.taskNo,view.selected);
        const at=new Date().toISOString();
        review.groups=[{groupId:'sample',taskNo:clip.taskNo,shotNos:view.selected.slice(),startSec,endSec,
          instruction:raw.trim(),state:'draft',createdAt:at,updatedAt:at}];
        view.mode='view';view.rangeActive=false;break;
      }
      default:return deny('试审禁止调用生产操作');
    }
    status.selected=view.selected.slice();status.note=view.mode==='view'?review.groups[0]?.instruction:undefined;
    status.at=new Date().toISOString();status.revision++;status.state=view.mode==='edit'?'editing':review.groups.length?'saved':'waiting';
    try{this.persist();}catch{this.data=before;return deny('试审记录未保存');}
    this.next=0;this.notify();
    return {ok:true,message:cmd.action==='saveShotNote'?'试审意见已保存，0 积分':'已记录，正在更新原卡'};
  }
}
