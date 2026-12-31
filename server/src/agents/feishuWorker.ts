import * as Lark from '@larksuiteoapi/node-sdk';
import path from 'node:path';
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
  constructor(private cfg:Config){}
  private async request(url:string,body:object,method='POST',auth=true){
    const response=await fetch('https://open.feishu.cn/open-apis/'+url,{
      method,redirect:'error',signal:AbortSignal.timeout(9000),body:JSON.stringify(body),
      headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+this.token}:{})}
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
      const result=await this.request('auth/v3/tenant_access_token/internal',{app_id:this.cfg.appId,app_secret:this.cfg.secret},'POST',false);
      if(!result.tenant_access_token)throw Error('authentication failed');
      this.token=result.tenant_access_token;this.until=Date.now()+1000*Math.max(1,result.expire-120);
    }
    const content=JSON.stringify(d.body);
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
  const transport=new FeishuTransport(cfg);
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
