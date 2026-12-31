import {it,expect,vi,afterEach} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {checkDialogue,FeishuTestCard,requestTestCard,resumeTestCard} from '../src/domain/feishuTestCard.js';
import path from 'node:path';
import {render,account,decisionReceipt} from '../src/domain/feishuCards.js';
import {Outbox,type Transport} from '../src/domain/feishuQueue.js';
import {billed,captions,choices,scrub,type Snapshot} from '../src/domain/feishu.js';
import {takeConfig} from '../src/agents/feishuBridge.js';
import {freeTextModel,modelId} from '../src/agents/feishuAdvisor.js';
import {FeishuTransport,dispatcherFor} from '../src/agents/feishuWorker.js';
const cfg={appId:'cli_demo',owner:'ou_owner',tenant:'org',secret:'fictional-test-value'};
function snapshot():Snapshot{
  return {running:0,completed:3,errors:1,videos:1,previews:{},state:{projectId:'测试剧目',batchId:'abcd-1234',commandEnabled:true,
    commandRevision:'running:abcd',seasonId:'第一季',status:'running',startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
    config:{mode:'until_episode',seasonId:'第一季',startEpisodeNumber:1,targetEpisodeNumber:2,videoResolutionPolicy:'720p',postEditMode:'full',
      maxBatchCredits:250,maxEpisodeCredits:125,concurrency:{text:2,image:2,ledger:1,postEdit:1,video:3}},
    batchSpentCreditsCents:1200,reservations:{},episodes:[{episodeKey:'S01E01',episodeNumber:1,episodeId:'第01集',seasonId:'第一季',
      status:'paused_error',title:'测试',currentStageLabel:'剧本',lastError:'剧本未通过校验',spentCreditsCents:0,
      ledgerDone:false,postEditDone:false,retryMap:{},qaAttempts:0,updatedAt:new Date().toISOString(),
      milestone:{done:['节拍'],active:['剧本']},incident:{at:new Date().toISOString(),step:2,id:'inc'}}]}};
}
function fixture(){
  mkdirSync('.data',{recursive:true});
  const dir=mkdtempSync(path.resolve('.data/feishu-'));
  const deliver=vi.fn<Transport['deliver']>(async(d,_uuid,message)=>({message:message??d.key,chat:'oc_mock'}));
  const dispatch=vi.fn();
  const make=()=>new Outbox(cfg,dir,{deliver},dispatch);
  const q=make();const s=snapshot();
  const cb=(action:string)=>{
    const card=render(s).find(d=>d.key==='issue-inc')!;
    const id=Object.keys(card.commands).find(k=>card.commands[k].action===action)!;
    return {app_id:cfg.appId,tenant_key:cfg.tenant,operator:{open_id:cfg.owner},context:{open_message_id:'issue-inc',open_chat_id:'oc_mock'},action:{value:{id}}};
  };
  return {q,s,make,dir,deliver,dispatch,cb};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function galleryFixture(){
  const f=fixture(),w=f.s.state.episodes[0];
  w.incident={id:'inc',at:w.updatedAt,step:4,kind:'image_gen',review:{revision:'original',items:
    Array.from({length:7},(_,n)=>({ref:'场景0'+n,label:'黄昏 · 石桥 '+n,source:'Codex',version:'version'+n,rel:'资产目录/'+n+'.png'}))}};
  const latest=()=>f.deliver.mock.calls.filter(([d])=>d.key==='issue-inc').at(-1)![0];
  function click(action:string,index?:number,note?:string){
    const id=Object.keys(latest().commands).find(k=>latest().commands[k].action===action&&latest().commands[k].index===index)!;
    expect(id).toBeTruthy();
    return {...f.cb('retry'),action:{value:{id},form_value:{note}}};
  }
  f.q.accept(f.s);
  return {...f,latest,click};
}
it('试审返修失败后服务重启暂停，总览可恢复整批；试审待审批时仍只允许刷新',()=>{
  const s=snapshot().state,w=s.episodes[0];
  s.status='paused';w.status='paused_error';w.trialImages=['a'];
  w.incident={id:'fail',at:w.updatedAt,step:4,kind:'image_gen'};
  expect(choices(s)).toEqual(['resume']);
  w.incident={...w.incident,review:{revision:'v',items:[]}};
  expect(choices(s)).toEqual(['refresh']);
});
it('新集节拍卡只展示概要与设计，拍板或按意见返修都要明确操作',async()=>{
  const {q,s,deliver,dispatch}=fixture(),w=s.state.episodes[0];
  w.status='paused_error';
  w.incident={id:'inc',at:w.updatedAt,step:1,beat:{revision:'beat-v1',title:'第01集 节拍表',
    synopsis:'主角为守住体面签下担保，反被一张旧账单当众揭穿。',design:'身份反差开场，四拍递进到当众社死再留钩子。'}};
  expect(choices(s.state,w)).toEqual(['approveBeat','reviseBeat','defer']);
  q.accept(s);await q.flush();
  const card=deliver.mock.calls.find(([d])=>d.key==='issue-inc')![0];
  const actions=Object.values(card.commands).map(c=>c.action);
  expect(actions.filter(a=>a==='approveBeat')).toHaveLength(1);
  expect(actions.filter(a=>a==='reviseBeat')).toHaveLength(1);
  expect(JSON.stringify(card.body)).toContain('本集剧情概要');
  expect(JSON.stringify(card.body)).toContain('设计思路');
  expect(JSON.stringify(card.body)).toContain('主角为守住体面签下担保');
  expect(Buffer.byteLength(JSON.stringify(card.body))).toBeLessThan(5000);
  const reviseId=Object.keys(card.commands).find(k=>card.commands[k].action==='reviseBeat')!;
  const event=(note:string)=>({...fixtureEventBase(),action:{value:{id:reviseId},form_value:{note}}});
  expect(q.receive(event(''))).toMatchObject({ok:false});
  expect(q.receive(event('https://invalid.example'))).toMatchObject({ok:false});
  expect(q.receive(event('第三拍的反转再狠一点'))).toMatchObject({ok:true});
  expect(q.receive(event('第三拍的反转再狠一点'))).toMatchObject({ok:false});
  expect(dispatch).not.toHaveBeenCalled();
  q.pump();
  expect(dispatch).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({action:'reviseBeat',note:'第三拍的反转再狠一点'}));
  function fixtureEventBase(){
    return {app_id:cfg.appId,tenant_key:cfg.tenant,operator:{open_id:cfg.owner},
      context:{open_message_id:'issue-inc',open_chat_id:'oc_mock'}};
  }
});
it('节拍卡拍板通过后动作才入队，重复点击和旧卡都由原卡与状态绑定拦截',async()=>{
  const {q,s,cb,dispatch}=fixture(),w=s.state.episodes[0];
  w.status='paused_error';
  w.incident={id:'inc',at:w.updatedAt,step:1,beat:{revision:'beat-v1',title:'第01集 节拍表',
    synopsis:'主角签下担保后反被追债。',design:'先扬后抑，最后把旁观者拉下水。'}};
  q.accept(s);await q.flush();
  const event=cb('approveBeat');
  expect(q.receive(event)).toMatchObject({ok:true});
  expect(q.receive(event)).toMatchObject({ok:false});
  expect(dispatch).not.toHaveBeenCalled();
  q.pump();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch.mock.calls[0][1]).toMatchObject({action:'approveBeat',episode:'S01E01'});
});
it('后续自动创建的新集节拍另发新卡消息，不翻回上一集的旧卡',async()=>{
  const {q,s,deliver}=fixture(),old=s.state.episodes[0];
  old.status='paused_error';
  old.incident={id:'beat-old',at:old.updatedAt,step:1,beat:{revision:'beat-old',title:'第01集 节拍表',
    synopsis:'旧集概要。',design:'旧集设计。'}};
  q.accept(s);
  for(let i=0;i<8;i++)await q.flush();
  const first=deliver.mock.calls.find(([d])=>d.key==='issue-beat-old');
  expect(first).toBeTruthy();
  expect(first![2]).toBeUndefined();
  old.status='completed';
  old.decision={id:'beat-old',at:old.updatedAt,label:captions.approveBeat,outcome:'resolved'};
  delete old.incident;
  const next={...old,episodeKey:'S01E02',episodeId:'第02集',episodeNumber:2,status:'paused_error',
    incident:{id:'beat-new',at:old.updatedAt,step:1,beat:{revision:'beat-new',title:'第02集 节拍表',
      synopsis:'新集概要。',design:'新集设计。'}}};
  delete next.decision;
  s.state.episodes.push(next);
  q.accept(s);
  for(let i=0;i<10;i++)await q.flush();
  const fresh=deliver.mock.calls.find(([d])=>d.key==='issue-beat-new');
  expect(fresh).toBeTruthy();
  expect(fresh![0].body.header.title.content).toContain('第 02 集');
  expect(fresh![2]).toBeUndefined();
  expect(deliver.mock.calls.some(([d,_uuid,existing])=>d.key==='issue-beat-old'&&existing==='issue-beat-old')).toBe(true);
});
it('图审原卡跨页勾选可恢复，拒绝旧视图与重复提交，选填意见绑定选择',async()=>{
  const {q,make,latest,click,dispatch}=galleryFixture();
  await q.flush();
  expect(latest().images?.items).toHaveLength(4);
  expect(JSON.stringify(latest().body)).not.toContain('资产目录');
  expect(Object.values(latest().commands).some(c=>c.action==='approveImages')).toBe(false);
  const choose=click('selectImage',1);
  expect(q.receive(choose).ok).toBe(true);
  expect(q.receive(choose).ok).toBe(false);
  await q.flush();
  const old=click('repairImages');
  expect(q.receive(click('imagePage',1)).ok).toBe(true);
  await q.flush();
  expect(latest().images?.items).toHaveLength(3);
  const reloaded=make();
  expect(reloaded.receive(click('selectImage',6)).ok).toBe(true);await reloaded.flush();
  expect(reloaded.receive(old).ok).toBe(false);
  expect(JSON.stringify(latest().body)).toContain('退回 2 张');
  expect(reloaded.receive(click('repairImages',undefined,'长'.repeat(501))).ok).toBe(false);
  expect(reloaded.receive(click('repairImages',undefined,'https://invalid.example')).ok).toBe(false);
  const c=click('repairImages',undefined,'石桥保留，调整日照');
  expect(reloaded.receive(c).ok).toBe(true);
  expect(reloaded.receive(c).ok).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();reloaded.pump();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch.mock.calls[0][1]).toMatchObject({action:'repairImages',selected:[1,6],note:'石桥保留，调整日照'});
});
it('图审末页看完可整集通过，暂停后原按钮不能放行',async()=>{
  const {q,s,click,latest}=galleryFixture();await q.flush();
  expect(q.receive(click('imagePage',1)).ok).toBe(true);await q.flush();
  const ok=click('approveImages');s.state.status='paused';q.accept(s);
  expect(q.receive(ok).ok).toBe(false);await q.flush();
  expect(latest().commands).toEqual({});
});
it('图审慢上传和失败不阻塞普通卡，重试时不重发普通通知',async()=>{
  const {q,deliver}=galleryFixture();
  let reject!:(e:Error)=>void;
  deliver.mockImplementationOnce(()=>new Promise((_,r)=>{reject=r;}));
  const pending=q.flush();await q.flush();await q.flush();
  expect(deliver.mock.calls.map(([d])=>d.key)).toEqual(['issue-inc','overview']);
  reject(Error('upload rejected'));await pending;
  expect(q.status().lastError).toContain('im:resource');
  expect(q.status().pending).toBe(1);
  vi.useFakeTimers();vi.advanceTimersByTime(2000);await q.flush();
  expect(q.status().pending).toBe(0);expect(q.status().lastError).toBeUndefined();
});
it('飞书 SDK 2.0 原始回调扁平化后返回 Toast，指令稍后执行',async()=>{
  const {q,s,cb,dispatch}=fixture();q.accept(s);await q.flush();
  const {app_id,tenant_key,...event}=cb('repair');
  const res=await dispatcherFor(q).invoke({schema:'2.0',header:{app_id,tenant_key,event_type:'card.action.trigger'},event},{needCheck:false});
  expect(res).toMatchObject({toast:{type:'success'}});
  expect(dispatch).not.toHaveBeenCalled();
  q.pump();expect(dispatch).toHaveBeenCalledTimes(1);
});
it('规则首卡先投递，AI 慢响应不能拦住用户操作或跨异常写回',async()=>{
  const {dir,dispatch,deliver,s,cb}=fixture();
  let resolve!:(value:any)=>void;
  const ai=vi.fn(()=>new Promise<any>(done=>resolve=done));
  const q=new Outbox(cfg,dir,{deliver},dispatch,ai);
  q.accept(s);await q.analyze();expect(ai).not.toHaveBeenCalled();
  await q.flush();const slow=q.analyze();
  expect(q.receive(cb('repair')).ok).toBe(true);q.pump();expect(dispatch).toHaveBeenCalledTimes(1);
  const w=s.state.episodes[0];delete w.incident;w.status='running';q.accept(s);
  resolve({reason:'过期诊断',pick:'repair'});await slow;await q.flush();
  expect(JSON.stringify(deliver.mock.calls)).not.toContain('过期诊断');
});
it('只接受绑定应用、租户、操作者和原会话原卡片，跨重启去重',async()=>{
  const {q,s,cb,dispatch,make,dir}=fixture();q.accept(s);await q.flush();
  const event=cb('repair');
  for(const patch of [{app_id:'x'},{tenant_key:'x'},{operator:{open_id:'x'}},{context:{...event.context,open_chat_id:'x'}},{context:{...event.context,open_message_id:'x'}}])
    expect(q.receive({...event,...patch}).ok).toBe(false);
  expect(q.receive(event).ok).toBe(true);
  expect(q.receive(cb('retry')).ok).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
  const second=make();
  second.pump();second.pump();
  expect(dispatch).toHaveBeenCalledTimes(1);
  second.ack(event.action.value.id,{ok:true,message:'受理'});
  expect(make().receive(event).ok).toBe(false);
  const file=path.join(dir,readdirSync(dir)[0],'abcd-1234.json');
  expect(readFileSync(file,'utf8')).not.toContain(cfg.secret);
});
it('已通过网页处理后旧按钮无效，旧消息更新且不再可点',async()=>{
  const {q,s,cb,deliver}=fixture();const event=cb('retry');q.accept(s);await q.flush();
  const e=s.state.episodes[0];e.status='running';delete e.incident;
  q.accept(s);expect(q.receive(event).ok).toBe(false);await q.flush();
  expect(deliver.mock.calls.at(-1)?.[2]).toBe('issue-inc');
  expect(deliver.mock.calls.at(-1)?.[0].commands).toEqual({});
});
it('表单意见要有正文，不接受凭据或越界输入',async()=>{
  const {q,s,cb,dispatch}=fixture();q.accept(s);await q.flush();const e=cb('note');
  expect(q.receive(e).ok).toBe(false);
  expect(q.receive({...e,action:{...e.action,form_value:{note:'按原分镜修正'}}}).ok).toBe(true);
  q.pump();expect(dispatch.mock.calls[0][1].note).toBe('按原分镜修正');
});
it('断线退避使用稳定 uuid，连续 100 次快照只合并更新一次',async()=>{
  vi.useFakeTimers();
  const {q,s,deliver}=fixture();const e=s.state.episodes[0];delete e.incident;e.status='running';
  deliver.mockRejectedValueOnce(Error('offline'));
  q.accept(s);await q.flush();expect(q.status().lastError).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2000);await q.flush();
  expect(deliver.mock.calls[0][1]).toBe(deliver.mock.calls[1][1]);
  for(let n=1;n<=100;n++){e.milestone!.clips=[n,100];q.accept(s);}
  await q.flush();expect(deliver).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3000);await q.flush();
  expect(deliver).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(deliver.mock.calls[2][0].body)).toContain('100/100');
});
it('飞书 API 模拟发送、原消息 PATCH 和 token 复用',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(Response.json({code:0,tenant_access_token:'mock',expire:3600}))
    .mockResolvedValueOnce(Response.json({code:0,data:{message_id:'om_demo',chat_id:'oc_mock'}}))
    .mockResolvedValueOnce(Response.json({code:0}));
  vi.stubGlobal('fetch',fetch);
  const t=new FeishuTransport(cfg);const d=render(snapshot())[0];
  await t.deliver(d,'id');await t.deliver(d,'id','om_demo');
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[2][1].method).toBe('PATCH');
  expect(JSON.parse(fetch.mock.calls[1][1].body).receive_id).toBe(cfg.owner);
});
it('预估、已扣、占款、未决、释放分开，秒数不能当成实扣',()=>{
  const s=snapshot().state;
  for(const [n,status] of (['committed','reserved','uncertain','released','committed'] as const).entries()){
    s.reservations[n]={key:String(n),episodeKey:'S01E01',taskNo:String(n),creditsCents:1200,status,billedCents:n===4?900:undefined,updatedAt:s.updatedAt};
  }
  expect(account(s)).toMatchObject({paid:900,held:1200,estimate:1200,unknown:1200,released:1200});
  for(const key of ['overview','bill-S01E01']){
    const card=render({...snapshot(),state:s}).find(d=>d.key===key)!;
    expect(card.body.body.elements).toContainEqual(expect.objectContaining({
      tag:'markdown',content:expect.stringContaining('实际扣款　**9.00**\n待回执预估　**12.00**')
    }));
  }
  expect(billed({total_seconds:12})).toBeUndefined();expect(billed({charged_credits:9.11})).toBe(911);
});
it('账单按集，跳过不得算全部完成，停止不显示继续按钮',()=>{
  const s=snapshot();const e=s.state.episodes[0];e.status='completed';delete e.incident;
  s.state.episodes.push({...e,status:'skipped',episodeKey:'S01E02',episodeNumber:2});
  s.state.status='completed';const list=render(s);
  expect(list.filter(d=>d.key.startsWith('bill-'))).toHaveLength(2);
  expect(list.find(d=>d.key==='finish')!.body.header.title.content).toContain('部分完成');
  expect(list.find(d=>d.key==='finish')!.body.body.elements).toContainEqual(expect.objectContaining({
    tag:'markdown',content:expect.stringContaining('生产用时　**0 小时 0 分**')
  }));
  s.state.stoppedAt=new Date().toISOString();s.state.status='idle';expect(choices(s.state)).toEqual([]);
});
it('视频整集确认默认折叠原文，过期、未知占款不能重提',()=>{
  const s=snapshot(),w=s.state.episodes[0];Object.assign(w.incident!,{kind:'video_gen',taskNo:'03'});
  const item={taskNo:'03',voice:false,assets:['甲.png'],cost:500,prompt:'测试完整文本',resolution:'720p',duration:4,seed:12,shots:'镜03'};
  const preview=s.previews.inc={items:[item,{...item,taskNo:'04'}],cost:1000,expires:new Date(Date.now()+10000).toISOString()};
  expect(JSON.stringify(render(s))).toContain('测试完整文本');
  expect(choices(s.state,w,preview)).toContain('approve');
  const card=render(s).find(d=>d.key==='issue-inc')!;
  expect(JSON.stringify(card)).toContain('确认生成本集 2 条 · 10.00 积分');
  const rows=card.body.body.elements.filter((p:any)=>p.tag==='column_set') as {columns:{elements:{content?:string;name?:string}[]}[]}[];
  expect(rows[0].columns.map(c=>c.elements.map(e=>e.content))).toEqual([
    ['视频数量','**2 条**'],['总时长','**8 秒**'],['预估总积分',"<font color='blue'>**10.00**</font>"]
  ]);
  expect(rows[1].columns.map(c=>c.elements[0].name)).toEqual(['do_requote','do_defer']);
  const panels=card.body.body.elements.filter((p:any)=>p.tag==='collapsible_panel');
  expect(panels).toEqual(['03','04'].map(no=>expect.objectContaining({expanded:false,
    header:expect.objectContaining({title:{tag:'markdown',content:'**正片 '+no+'**　·　**4 秒**　·　**5.00 积分**'}})
  })));
  expect(Object.values(card.commands).filter(c=>c.action==='approve')).toHaveLength(1);
  preview.expires=new Date(1).toISOString();expect(choices(s.state,w,preview)).not.toContain('approve');
  s.state.reservations['S01E01:video:03']={episodeKey:w.episodeKey,taskNo:'03',key:'k',creditsCents:500,status:'uncertain',updatedAt:s.state.updatedAt};
  expect(choices(s.state,w,preview)).toEqual(['defer']);
});
it('多页明细完整保留长提示词，任一页投递失败时不发送汇总确认',async()=>{
  vi.useFakeTimers();
  const {s,q,deliver,cb}=fixture();
  Object.assign(s.state.episodes[0].incident!,{kind:'video_gen'});
  const prompt='长🎥\n'.repeat(7000)+'末尾';
  s.previews.inc={items:[{taskNo:'01',voice:true,assets:[],cost:500,prompt,resolution:'720p',duration:4,seed:12,shots:'镜01'}],
    cost:500,expires:new Date(Date.now()+600000).toISOString()};
  const cards=render(s),pages=cards.filter(c=>c.key.startsWith('video-'));
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.every(d=>Buffer.byteLength(JSON.stringify(d.body))<=28000&&!Object.keys(d.commands).length)).toBe(true);
  const panels=pages.flatMap(d=>d.body.body.elements).filter((p:any)=>p.tag==='collapsible_panel');
  expect(panels.every((p:any)=>!p.expanded && p.header.title.tag==='markdown' && p.header.title.content.startsWith('**定音 01**'))).toBe(true);
  expect(panels.map((p:any)=>p.elements[0].text.content).join('')).toContain(prompt);
  deliver.mockRejectedValueOnce(Error('offline'));
  q.accept(s);
  for(let j=0;j<cards.length+1;j++)await q.flush();
  expect(deliver.mock.calls.some(([d])=>d.key==='issue-inc')).toBe(false);
  await vi.advanceTimersByTimeAsync(1100);await q.flush();await q.flush();
  expect(q.receive(cb('approve')).ok).toBe(true);
});
it('统一卡片样式，长异常和诊断收起，预算调整与建议按钮仍可见',()=>{
  const s=snapshot(),w=s.state.episodes[0];
  w.lastError='校验失败\n**原样输出**  '+ '请核对'.repeat(50)+' 结束标识';
  const advice={inc:{pick:'repair' as const,reason:'优先修复第一处对白。'+'保留原文。'.repeat(20)+'建议末尾'}};
  const card=render(s,advice).find(d=>d.key==='issue-inc')!;
  const blocks=card.body.body.elements as any[];
  const folds=blocks.filter(b=>b.tag==='collapsible_panel');
  expect(folds).toHaveLength(2);
  expect(folds.every(b=>!b.expanded&&b.elements[0].text.tag==='plain_text')).toBe(true);
  expect(JSON.stringify(folds)).toContain('结束标识');
  expect(JSON.stringify(folds)).toContain('建议末尾');
  expect(JSON.stringify(blocks.filter(b=>b.tag!=='collapsible_panel'))).not.toMatch(/结束标识|建议末尾/);
  expect(blocks.find(b=>b.name==='do_repair')?.type).toBe('primary');
  w.incident!.budget={episode:20100,batch:43200};
  const budget=render(s).find(d=>d.key==='issue-inc')!;
  expect(JSON.stringify(budget.body.body.elements.filter((b:any)=>b.tag!=='collapsible_panel'))).toContain('**432.00**');
});
it('长暂停原因、逐笔账单和回执默认折叠，旧操作关闭后不再显示按钮',()=>{
  const s=snapshot(),w=s.state.episodes[0];
  s.state.pauseReason='等待核对。'.repeat(45);
  s.state.status='paused';
  s.state.reservations.k={key:'k',episodeKey:w.episodeKey,taskNo:'07',creditsCents:1290,status:'committed',updatedAt:s.state.updatedAt};
  const cards=render(s);
  expect(cards.find(d=>d.key==='overview')!.body.body.elements).toContainEqual(expect.objectContaining({tag:'collapsible_panel',expanded:false}));
  const bill=cards.find(d=>d.key==='bill-S01E01')!;
  expect(JSON.stringify(bill.body.body.elements.filter((b:any)=>b.tag==='collapsible_panel'&&!b.expanded))).toContain('任务 07');
  w.currentStageLabel='回执'.repeat(60);
  w.decision={id:'inc',at:s.state.updatedAt,label:'确认',outcome:'resolved'};
  const receipt=decisionReceipt(s.state,'issue-inc',w.episodeKey);
  expect(receipt.header.template).toBe('green');
  expect(receipt.body.elements).toContainEqual(expect.objectContaining({tag:'collapsible_panel',expanded:false}));
  expect(JSON.stringify(receipt)).not.toContain('callback');
});
it('联调单次发卡，仅本人原卡可回写，不进入流水线与模型',async()=>{
  const {dir,deliver,dispatch,cb}=fixture();
  const file=path.join(dir,readdirSync(dir)[0],'test-card.json');
  const id='a'.repeat(32);
  writeFileSync(file,JSON.stringify({id,parent:process.ppid,at:new Date().toISOString(),state:'requested'}));
  const probe=new FeishuTestCard(cfg,dir,{deliver},()=>{});
  await Promise.all([probe.start(),probe.start()]);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(deliver.mock.calls[0][0].commands).toEqual({});
  const event=cb('retry');event.context.open_message_id='test-'+id;event.action.value.id='test:'+id;
  for(const invalid of [{tenant_key:'wrong'},{operator:{...event.operator,tenant_key:'wrong'}}]){
    expect(probe.receive({...event,...invalid})).toMatchObject({ok:false,message:expect.stringContaining('租户')});
  }
  expect(probe.status().test?.state).toBe('waiting');
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(probe.receive({...event,operator:{open_id:'other'}}).ok).toBe(false);
  expect(probe.receive({...event,context:{...event.context,open_chat_id:'other'}}).ok).toBe(false);
  const {app_id,tenant_key,...rest}=event;
  expect(await dispatcherFor(probe).invoke({schema:'2.0',header:{app_id,tenant_key,event_type:'card.action.trigger'},event:rest},{needCheck:false})).toMatchObject({toast:{type:'success'}});
  expect(probe.receive(event).ok).toBe(false);
  await new Promise(resolve=>setImmediate(resolve));
  expect(probe.status()).toMatchObject({pending:0,test:{state:'received'}});
  await new FeishuTestCard(cfg,dir,{deliver},()=>{}).start();
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls[1][2]).toBe('test-'+id);
  expect(dispatch).not.toHaveBeenCalled();
});
it('阻塞演练只发一张，点击后复核、编排、回写同一消息，拒绝错误来源及重放',async()=>{
  const {dir,cb,deliver,dispatch}=fixture();
  const file=path.join(dir,readdirSync(dir)[0],'test-card.json');
  expect(requestTestCard(cfg,dir,true)).toBe(true);
  const r=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...r,parent:process.ppid}));
  const states:string[]=[];
  const probe:FeishuTestCard=new FeishuTestCard(cfg,dir,{deliver},()=>states.push(probe.status().test?.drill??''));
  await Promise.all([probe.start(),probe.start()]);
  const card=deliver.mock.calls[0][0];
  const raw=JSON.stringify(card.body);
  expect(card.commands).toEqual({});
  expect(raw).toContain('推荐 · 复核并续跑本集');
  expect(raw).toContain('暂缓本集');
  expect(raw).toContain('test:'+r.id+':retry');
  expect(raw).not.toContain('do_approve');
  expect(probe.status().test).toMatchObject({state:'waiting',drill:'blocked'});
  const e=cb('retry');
  e.context.open_message_id=card.key;e.action.value.id='test:'+r.id+':retry';
  for(const invalid of [{operator:{open_id:'other'}},{tenant_key:'other'},{context:{...e.context,open_chat_id:'other'}},
    {context:{...e.context,open_message_id:'other'}},{action:{value:{id:'test:'+r.id+':approve'}}},{action:{value:{id:'test:'+r.id}}}])
    expect(probe.receive({...e,...invalid}).ok).toBe(false);
  const {app_id,tenant_key,...event}=e;
  expect(await dispatcherFor(probe).invoke({schema:'2.0',header:{app_id,tenant_key,event_type:'card.action.trigger'},event},{needCheck:false}))
    .toMatchObject({toast:{type:'success'}});
  expect(probe.status()).toMatchObject({pending:1,test:{drill:'checking'}});
  for(let i=0;i<20;i++)expect(probe.receive(e).ok).toBe(false);
  await probe.start();
  await vi.waitFor(()=>expect(probe.status()).toMatchObject({pending:0,test:{state:'received',drill:'completed',seconds:18,shots:3}}),{timeout:5000});
  expect([...new Set(states)]).toEqual(['blocked','checking','continuing','completed']);
  expect(JSON.parse(readFileSync(file,'utf8')).timeline).toEqual([5,11,18]);
  expect(deliver.mock.calls[1][2]).toBe(card.key);
  expect(JSON.stringify(deliver.mock.calls[1][0].body)).not.toContain('callback');
  await new FeishuTestCard(cfg,dir,{deliver},()=>{}).start();
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(dispatch).not.toHaveBeenCalled();
},8000);
it('演练暂缓不续跑，原卡更新失败不补发',async()=>{
  const {dir,cb,deliver}=fixture();
  const id='d'.repeat(32);
  const file=path.join(dir,readdirSync(dir)[0],'test-card.json');
  writeFileSync(file,JSON.stringify({id,parent:process.ppid,at:new Date().toISOString(),state:'requested',drill:'blocked'}));
  const probe=new FeishuTestCard(cfg,dir,{deliver},()=>{});
  await probe.start();
  const event=cb('defer');event.context.open_message_id='test-'+id;event.action.value.id='test:'+id+':defer';
  deliver.mockRejectedValueOnce(Error('PATCH'));
  expect(probe.receive(event).ok).toBe(true);
  await new Promise(resolve=>setImmediate(resolve));
  expect(probe.status()).toMatchObject({pending:0,test:{state:'updateFailed',drill:'deferred'}});
  expect(probe.status().test?.seconds).toBeUndefined();
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls[1][2]).toBe('test-'+id);
});
it('断线重连后只恢复未结束的演练步骤，不重新发卡',async()=>{
  const {dir,deliver}=fixture();
  const file=path.join(dir,readdirSync(dir)[0],'test-card.json');
  writeFileSync(file,JSON.stringify({id:'e'.repeat(32),parent:process.ppid,at:new Date().toISOString(),state:'received',drill:'continuing',message:'om_drill',chat:'oc_mock'}));
  const probe=new FeishuTestCard(cfg,dir,{deliver},()=>{});
  await Promise.all([probe.start(),probe.start()]);
  expect(probe.status().test).toMatchObject({drill:'completed',seconds:18});
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(deliver.mock.calls[0][2]).toBe('om_drill');
},8000);
it('文本演练锁定零倍率 WorkBuddy，拒绝同名付费版、未知价格和过期目录',()=>{
  const value='["workbuddy","hy4flash-free"]',name='Hy4 flash · x0.00';
  const choose=(v:string,label:string,now=1798646400000)=>freeTextModel([{id:'model',options:[{options:[{value:v,name:label}]}]}],now);
  expect(choose(value,name)).toEqual({configId:'model',value});
  expect(choose(value,name,1798732800000)).toBeUndefined();
  expect(choose(value,'Hy4 flash · x0.03')).toBeUndefined();
  expect(choose(value,'Hy4 flash')).toBeUndefined();
  expect(choose('["workbuddy","hy4flash"]',name)).toBeUndefined();
  expect(choose('["other","hy4flash-free"]',name)).toBeUndefined();
});
async function textFixture(output:string){
  const {dir,cb,deliver}=fixture();
  const file=path.join(dir,readdirSync(dir)[0],'test-card.json');
  expect(requestTestCard(cfg,dir,'text')).toBe(true);
  const r=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...r,parent:process.ppid}));
  const repair=vi.fn(async(onWriting:()=>void)=>{if(!output)throw Error('no ACP');onWriting();return output;});
  const states:string[]=[];
  const probe:FeishuTestCard=new FeishuTestCard(cfg,dir,{deliver},()=>states.push(probe.status().test?.text?.phase??''),repair);
  await probe.start();
  const event=cb('repair');event.context.open_message_id='test-'+r.id;event.action.value.id='test:'+r.id+':repair';
  return {probe,event,repair,states,deliver,file,dir};
}
it('只接受原卡本人推荐项，执行一次真实返修接口并以返回值编排字幕',async()=>{
  const line='信已到了，邮戳怎么会是明天？';
  const {probe,event,repair,states,deliver}=await textFixture(line);
  expect(repair).not.toHaveBeenCalled();
  expect(deliver.mock.calls[0][0].commands).toEqual({});
  expect(JSON.stringify(deliver.mock.calls[0][0].body)).toContain(event.action.value.id);
  expect(probe.receive({...event,operator:{open_id:'x'}}).ok).toBe(false);
  expect(probe.receive({...event,action:{value:{id:event.action.value.id.replace('repair','retry')}}}).ok).toBe(false);
  expect(probe.receive(event).ok).toBe(true);
  expect(probe.receive(event).ok).toBe(false);
  await new Promise(resolve=>setImmediate(resolve));
  expect(repair).toHaveBeenCalledTimes(1);
  expect([...new Set(states)]).toEqual(['blocked','connecting','writing','review','completed']);
  const text=probe.status().test?.text;
  expect(text?.subtitles).toHaveLength(2);
  expect(text?.subtitles?.join('')).toBe(line);
  expect(deliver.mock.calls[1][2]).toBe(event.context.open_message_id);
  expect(deliver.mock.calls).toHaveLength(2);
});
it('文本联调暂缓、失联、模型不可用、复验失败均不自动重试或伪造结果',async()=>{
  for(const output of ['','无效返回','defer','interrupted']){
    const {probe,event,repair,deliver,file,dir}=await textFixture(output);
    if(output==='interrupted'){
      const r=JSON.parse(readFileSync(file,'utf8'));
      writeFileSync(file,JSON.stringify({...r,state:'received',text:{phase:'writing'}}));
      const next=new FeishuTestCard(cfg,dir,{deliver},()=>{},repair);
      await next.start();
      expect(next.status().test?.text?.phase).toBe('failed');
      expect(repair).not.toHaveBeenCalled();
      continue;
    }
    const deferred=output==='defer';
    if(deferred)event.action.value.id=event.action.value.id.replace('repair','defer');
    expect(probe.receive(event).ok).toBe(true);
    await new Promise(resolve=>setImmediate(resolve));
    expect(repair).toHaveBeenCalledTimes(deferred?0:1);
    expect(probe.status().test?.text?.phase).toBe(deferred?'deferred':'failed');
    expect(probe.status().test?.text?.line).toBeUndefined();
  }
  expect(checkDialogue('邮戳为何是明天？\n附带额外内容')).toBeUndefined();
  expect(checkDialogue('邮戳上的日子怎么不对？')).toBeUndefined();
});
it('原卡恢复仅绑定本租户未过期的指定待点击消息，保留原始时间，不新建请求',()=>{
  const {dir}=fixture();
  const file=path.join(dir,readdirSync(dir)[0],'test-card.json');
  const r={id:'b'.repeat(32),parent:0,at:new Date(Date.now()-5000).toISOString(),state:'waiting',message:'om_test',chat:'oc_test'};
  const resume=()=>resumeTestCard(cfg,dir,'BBBBBB');
  expect(resume()).toBe(false);
  for(const patch of [{state:'requested'},{state:'received'},{at:'invalid'},{at:new Date(Date.now()-3600000).toISOString()},{chat:''},{message:''}]){
    writeFileSync(file,JSON.stringify({...r,...patch}));
    expect(resume()).toBe(false);
  }
  writeFileSync(file,JSON.stringify(r));
  expect(resumeTestCard({...cfg,tenant:'other'},dir,'BBBBBB')).toBe(false);
  expect(resumeTestCard(cfg,dir,'AAAAAA')).toBe(false);
  expect(resume()).toBe(true);
  expect(JSON.parse(readFileSync(file,'utf8'))).toEqual({...r,parent:process.pid});
  expect(requestTestCard(cfg,dir)).toBe(false);
});
it('联调请求不会因重复启动或空目录自动重发',async()=>{
  const {dir,deliver}=fixture();
  await new FeishuTestCard(cfg,dir,{deliver},()=>{}).start();
  expect(deliver).not.toHaveBeenCalled();
  expect(requestTestCard(cfg,dir)).toBe(true);
  expect(requestTestCard(cfg,dir)).toBe(false);
  await new FeishuTestCard(cfg,dir,{deliver},()=>{}).start();
  expect(deliver).not.toHaveBeenCalled();
});
it('仅 WorkBuddy 可选，密钥不进入后续子进程',()=>{
  expect(modelId(['["other","workbuddy"]'])).toBeUndefined();
  expect(modelId(['["workbuddy","m"]'])).toBe('["workbuddy","m"]');
  const env={MANJU_FEISHU_APP_ID:cfg.appId,MANJU_FEISHU_APP_SECRET:cfg.secret,MANJU_FEISHU_TENANT_KEY:cfg.tenant,MANJU_FEISHU_OPEN_ID:cfg.owner};
  expect(takeConfig(env)).toEqual(cfg);expect(env).toEqual({});
  expect(scrub('api_key=test-secret')).not.toContain('test-secret');
});
