import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {MissionControlSnapshot} from '@manju/shared';
import {digest,type Receipt} from './feishu.js';
import {setTimeout as delay} from 'node:timers/promises';
import {blockDrillDelivery,testDelivery,textDrillDelivery,textSample} from './feishuCards.js';
import {authorized,type Callback,type Config,type Transport} from './feishuQueue.js';

type Status=NonNullable<NonNullable<MissionControlSnapshot['feishu']>['test']>;
type RecordData={id:string;parent:number;at:string;state:'requested'|Status['state'];message?:string;chat?:string;errorCode?:number;
  drill?:Status['drill'];timeline?:number[];text?:Status['text']};
type TextStage=NonNullable<Status['text']>;
type Repair=(onWriting:()=>void)=>Promise<string>;
export function checkDialogue(raw:string){
  const line=raw.trim().replace(/^“(.+)”$/u,'$1').replace(/\?$/u,'？');
  if(!/^[\p{Script=Han}，、…！。]{9,21}？$/u.test(line)||!line.includes('邮戳')||!line.includes('明天'))return;
  return line;
}
function subtitleLines(line:string){
  const chars=[...line],middle=Math.ceil(chars.length/2);
  const candidates=chars.map((_,i)=>i).filter(i=>i>=4&&i<=chars.length-4&&Math.abs(i-middle)<=3&&
    !/[，、…！。？]/.test(chars[i])&&!['邮戳','明天'].includes(chars[i-1]+chars[i]));
  const score=(i:number)=>Math.abs(i-middle)-(/[，、…！。]/.test(chars[i-1])?5:0)-(/^(怎么|为什么|为何|竟|却|是|难道|明天)/.test(chars.slice(i).join(''))?3:0);
  const cut=candidates.sort((a,b)=>score(a)-score(b))[0]??middle;
  return [chars.slice(0,cut).join(''),chars.slice(cut).join('')];
}
const sample=[{shot:1,seconds:5},{shot:3,seconds:7}];
function validShots(rows:typeof sample){
  return rows.length===3&&rows.every((row,index)=>row.shot===index+1&&Number.isSafeInteger(row.seconds)&&row.seconds>0);
}
function testFile(cfg:Config,root:string){
  return path.join(root,digest([cfg.appId,cfg.tenant,cfg.owner]).slice(0,24),'test-card.json');
}
// Resume only a delivered message in the current binding. Never enqueue a replacement.
export function resumeTestCard(cfg:Config,root:string,code:string){
  const file=testFile(cfg,root);
  if(!/^[a-fA-F0-9]{6}$/.test(code)||!fs.existsSync(file))return false;
  const r:RecordData=JSON.parse(fs.readFileSync(file,'utf8'));
  const age=Date.now()-Date.parse(r.at);
  if(r.state!=='waiting'||!/^[a-f0-9]{32}$/.test(r.id)||!r.id.startsWith(code.toLowerCase())||
    !r.message||!r.chat||!Number.isFinite(age)||age<0||age>=3600000)return false;
  fs.writeFileSync(file+'.tmp',JSON.stringify({...r,parent:process.pid}),{mode:0o600,flush:true});
  fs.renameSync(file+'.tmp',file);
  return true;
}
export function requestTestCard(cfg:Config,root:string,drill:boolean|'text'=false){
  const file=testFile(cfg,root);
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  if(fs.existsSync(file)){
    const previous:RecordData=JSON.parse(fs.readFileSync(file,'utf8'));
    if(previous.text&&['connecting','writing','review'].includes(previous.text.phase))return false;
    if(previous.state==='sending'||previous.state==='requested'||['checking','continuing'].includes(previous.drill??'')||previous.state==='waiting'&&
      Date.now()-Date.parse(previous.at)<3600000)return false;
  }
  const request:RecordData={id:randomUUID().replaceAll('-',''),parent:process.pid,at:new Date().toISOString(),state:'requested'};
  if(drill==='text'){
    if(textSample.length<=22)throw Error('Sample is no longer blocked');
    request.text={phase:'blocked'};
  }else if(drill){
    if(validShots(sample))throw Error('Expected a blocked sample');
    request.drill='blocked';
  }
  fs.writeFileSync(file+'.tmp',JSON.stringify(request),{mode:0o600,flush:true});
  fs.renameSync(file+'.tmp',file);
  return true;
}
// All scenarios are bound to one message. No production runner, project or command dispatcher.
export class FeishuTestCard{
  private record?:RecordData;
  private file:string;
  private busy=false;
  constructor(private cfg:Config,root:string,private transport:Transport,private changed:()=>void,private repair?:Repair){
    this.file=testFile(cfg,root);
    try{
      const r:RecordData=JSON.parse(fs.readFileSync(this.file,'utf8'));
      if(r.parent===process.ppid && /^[0-9a-f]{32}$/.test(r.id) &&
        ['requested','waiting','received','failed','updateFailed'].includes(r.state) &&
        Math.abs(Date.now()-Date.parse(r.at))<(r.state==='requested'?120000:3600000))this.record=r;
    }catch{/* No test requested. */}
  }
  private save(r:RecordData){
    fs.writeFileSync(this.file+'.tmp',JSON.stringify(r),{mode:0o600,flush:true});
    fs.renameSync(this.file+'.tmp',this.file);
    this.record=r;
    this.changed();
  }
  status(){
    const r=this.record;
    const test:Status|undefined=r&&r.state!=='requested'&&Date.now()-Date.parse(r.at)<3600000?
      {state:r.state,code:r.id.slice(0,6).toUpperCase(),at:r.at,errorCode:r.errorCode,drill:r.drill,
        shots:r.timeline?.length,seconds:r.timeline?.at(-1),text:r.text}:undefined;
    return {test,pending:this.busy?1:0};
  }
  async start(){
    const r=this.record;
    if(!this.busy&&r?.state==='received'&&r.text&&['connecting','writing','review'].includes(r.text.phase)){
      this.busy=true;
      await this.finishText(r,{phase:'failed',reason:'连接中断，已停止。为防重复请求，未自动重试。'});
      return;
    }
    if(r?.state==='received'&&(r.drill==='checking'||r.drill==='continuing')&&!this.busy){
      this.busy=true;this.changed();
      await this.continueDrill(r);
      return;
    }
    if(!r||r.state!=='requested'||this.busy||Date.now()-Date.parse(r.at)>120000)return;
    this.busy=true;
    try{
      this.save({...r,state:'sending'});
      const card=r.text?textDrillDelivery(r.id,r.text):r.drill?blockDrillDelivery(r.id):testDelivery(r.id);
      const result=await this.transport.deliver(card,r.id);
      if(!result.message||!result.chat)throw Error('No message receipt');
      this.save({...r,...result,state:'waiting',at:new Date().toISOString()});
    }catch(error){
      this.save({...r,state:'failed',errorCode:this.code(error)});
    }finally{this.busy=false;this.changed();}
  }
  private code(error:unknown){
    const code=(error as {code?:number})?.code;
    return typeof code==='number'?code:undefined;
  }
  private async finishText(r:RecordData,text:TextStage){
    const final={...r,text,at:new Date().toISOString()};
    try{
      this.save(final);
      if(!r.message)throw Error('No original message');
      await this.transport.deliver(textDrillDelivery(r.id,text),r.id,r.message);
    }catch(error){
      const failed:RecordData={...final,state:'updateFailed',errorCode:this.code(error)};
      try{this.save(failed);}catch{this.record=failed;}
    }finally{this.busy=false;this.changed();}
  }
  private async continueText(r:RecordData){
    if(r.text?.phase==='deferred')return this.finishText(r,r.text);
    let writing=false;
    let result:TextStage;
    try{
      if(!this.repair)throw Error('No ACP');
      const raw=await this.repair(()=>{
        this.save({...r,text:{phase:'writing'},at:new Date().toISOString()});
        writing=true;
      });
      const line=checkDialogue(raw);
      if(!line||!writing)result={phase:'failed',reason:'返修结果未通过长度、问句或关键词复验，未重试。'};
      else{
        this.save({...r,text:{phase:'review',line},at:new Date().toISOString()});
        result={phase:'completed',line,subtitles:subtitleLines(line)};
      }
    }catch{
      result={phase:'failed',reason:writing?'WorkBuddy 未正常返回，未重试或切换模型。':'未能确认可用的免费 WorkBuddy 会话，未提交文本。'};
    }
    await this.finishText(r,result);
  }
  private async continueDrill(r:RecordData){
    // Yield between milestones so the web client can observe both stages. No production dependencies.
    try{
      if(!r.message)throw Error('Missing original message');
      let outcome:'completed'|'deferred'|'failed'='deferred';
      const timeline:number[]=[];
      if(r.drill!=='deferred'){
        const restored=[...sample,{shot:2,seconds:6}].sort((a,b)=>a.shot-b.shot);
        await delay(1500);
        if(validShots(restored)){
          this.save({...r,drill:'continuing',at:new Date().toISOString()});
          await delay(1500);
          for(const row of restored)timeline.push((timeline.at(-1)??0)+row.seconds);
          outcome='completed';
        }else outcome='failed';
      }
      const final:RecordData={...r,drill:outcome,timeline:timeline.length?timeline:undefined,at:new Date().toISOString()};
      this.save(final);
      try{await this.transport.deliver(blockDrillDelivery(r.id,outcome,timeline),r.id,r.message);}
      catch(error){this.save({...final,state:'updateFailed',errorCode:this.code(error)});}
    }catch{
      this.record={...r,state:'updateFailed',drill:'failed'};
    }finally{this.busy=false;this.changed();}
  }
  receive(e:Callback):Receipt{
    const r=this.record;
    if(!r)return {ok:false,message:'请使用任务大厅显示的最新测试卡'};
    const id=e.action?.value?.id,base='test:'+r.id;
    const allowed=r.text?[base+':repair',base+':defer']:r.drill?[base+':retry',base+':defer']:[base];
    if(!id||!allowed.includes(id))return {ok:false,message:'请使用任务大厅显示的最新测试卡'};
    if(Date.now()-Date.parse(r.at)>=3600000)return {ok:false,message:'测试卡已超过一小时有效期'};
    if(e.app_id!==this.cfg.appId||e.operator?.open_id!==this.cfg.owner)
      return {ok:false,message:'请用接收测试卡的本人账号操作'};
    if(!r.message||!r.chat||r.message!==e.context?.open_message_id||r.chat!==e.context?.open_chat_id)
      return {ok:false,message:'请点击机器人私聊里的原始测试卡'};
    if(!authorized(this.cfg,e))return {ok:false,message:'租户校验失败，请核对 MANJU_FEISHU_TENANT_KEY'};
    if(r.state!=='waiting')return {ok:false,message:'本次测试已收到点击，无需重复操作'};
    const received:RecordData={...r,state:'received',at:new Date().toISOString()};
    if(r.text)received.text={phase:id===base+':repair'?'connecting':'deferred'};
    if(r.drill)received.drill=id===base+':retry'?'checking':'deferred';
    this.busy=true;
    try{this.save(received);}catch{this.busy=false;throw Error('Test receipt unavailable');}
    if(received.text){
      setImmediate(()=>void this.continueText(received));
      return {ok:true,message:received.text.phase==='connecting'?'正在连接 DSH WorkBuddy，返修后将自动复验':'已暂缓，不调用模型'};
    }
    if(received.drill){
      setImmediate(()=>void this.continueDrill(received));
      return {ok:true,message:received.drill==='checking'?'已开始复核演练分镜，将自动续跑':'演练已暂缓'};
    }
    // Acknowledge immediately. Only PATCH the same message, never resend on failure.
    setImmediate(()=>void this.transport.deliver(testDelivery(r.id,received.at),r.id,r.message)
      .catch(error=>this.save({...received,state:'updateFailed',errorCode:this.code(error)}))
      .finally(()=>{this.busy=false;this.changed();}).catch(()=>{}));
    return {ok:true,message:'已收到测试回调，未触发生产或扣费'};
  }
}
