import {fork,type ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import type {AutopilotManager} from './autopilot.js';
import type {Command,Link,Snapshot} from '../domain/feishu.js';
import {digest} from '../domain/feishu.js';
import type {Config} from '../domain/feishuQueue.js';

export function takeConfig(env:NodeJS.ProcessEnv):Config|undefined{
  const {MANJU_FEISHU_APP_ID:appId,MANJU_FEISHU_APP_SECRET:secret,MANJU_FEISHU_OPEN_ID:owner,MANJU_FEISHU_TENANT_KEY:tenant}=env;
  for(const k of Object.keys(env))if(/^MANJU_FEISHU_/i.test(k))delete env[k];
  if(!appId&&!secret&&!owner&&!tenant)return;
  if(!appId?.startsWith('cli_')||!secret||!owner?.startsWith('ou_')||!tenant){
    console.warn('飞书配置不完整，未开启远程操作。');return;
  }
  return {appId,secret,owner,tenant};
}
export class FeishuBridge implements Link{
  readonly enabled=true;
  private child?:ChildProcess;
  private ready=false;
  private closed=false;
  private timer?:NodeJS.Timeout;
  private failures=0;
  private health:ReturnType<Link['status']>={state:'connecting',updatedAt:new Date().toISOString(),pending:0};
  private pending=new Map<string,Snapshot>();
  private draining=false;
  private monitor?:NodeJS.Timeout;
  readonly ownerKey:string;
  constructor(private config:Config){
    this.ownerKey=digest([config.appId,config.tenant,config.owner]);
  }
  status(){return this.health;}
  update(snapshot:Snapshot){
    if(snapshot.state.commandOwner!==this.ownerKey)return;
    // Coalesce snapshots by batch. No transport, disk I/O or model call inside the scheduler.
    this.pending.set(snapshot.state.batchId!,snapshot);
    this.drain();
  }
  private drain(){
    if(this.draining||!this.ready||!this.child?.connected||!this.pending.size)return;
    this.draining=true;
    setImmediate(()=>{
      this.draining=false;
      const p=this.child;
      if(!p?.connected||!this.ready)return;
      const entry=this.pending.entries().next().value;
      if(!entry)return;
      const [key,snapshot]=entry;
      this.pending.delete(key);
      this.draining=true;
      try{
        p.send({kind:'snapshot',snapshot},error=>{
          this.draining=false;
          if(error){if(!this.pending.has(key))this.pending.set(key,snapshot);p.kill();}
          else this.drain();
        });
      }catch{this.draining=false;this.pending.set(key,snapshot);p.kill();}
    });
  }
  connect(manager:AutopilotManager){
    if(this.closed)return;
    const childPath=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'./feishuWorker.ts':'./feishuWorker.js',import.meta.url));
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/SECRET|TOKEN|PASSWORD|COOKIE|AUTH|API_KEY|CREDENTIAL/i.test(k)));
    let child:ChildProcess;
    try{child=this.child=fork(childPath,[],{env,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});}
    catch{
      this.health={state:'degraded',pending:this.pending.size,lastError:'连接服务暂时无法启动',updatedAt:new Date().toISOString()};
      this.timer=setTimeout(()=>this.connect(manager),30000);
      return;
    }
    let last=Date.now();
    this.monitor=setInterval(()=>{if(Date.now()-last>45000)child.kill();},10000);
    const send=(obj:object)=>{if(child.connected)child.send(obj,err=>{if(err)child.kill();});};
    child.on('message',(m:{kind:string;status:ReturnType<Link['status']>;command:Command;id:string})=>{
      if(child!==this.child)return;
      last=Date.now();
      if(m.kind==='ready'){this.ready=true;manager.syncFeishu();this.drain();}
      if(m.kind==='health'){
        const changed=this.health.state!==m.status.state||this.health.pending!==m.status.pending||
          JSON.stringify(this.health.videoTrial)!==JSON.stringify(m.status.videoTrial)||
          this.health.test?.state!==m.status.test?.state||this.health.test?.code!==m.status.test?.code||
          this.health.test?.drill!==m.status.test?.drill||this.health.test?.text?.phase!==m.status.test?.text?.phase;
        this.health=m.status;
        if(m.status.state==='online')this.failures=0;
        if(changed){
          console.info('[飞书指挥中心]',m.status.state,'待同步',m.status.pending);
          manager.feishuHealthChanged();
        }
      }
      if(m.kind==='command')void manager.command(m.command).then(result=>send({kind:'receipt',id:m.id,result}));
    });
    child.on('error',()=>child.kill());
    child.once('close',()=>{
      clearInterval(this.monitor);
      this.ready=false;this.draining=false;
      this.health={state:'degraded',pending:this.pending.size,lastError:'连接服务重启中',updatedAt:new Date().toISOString()};
      manager.feishuHealthChanged();
      if(!this.closed)this.timer=setTimeout(()=>this.connect(manager),Math.min(60000,1000*2**Math.min(6,this.failures++)));
    });
    send({kind:'init',config:this.config});
  }
  close(){
    this.closed=true;clearTimeout(this.timer);clearInterval(this.monitor);
    if(this.child?.connected)this.child.disconnect();
  }
}
