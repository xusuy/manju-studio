import type {AutopilotEpisodeState as Row, AutopilotState, FeishuTextDrill,ImageReviewItem} from '@manju/shared';
import {captions, choices, digest, isBlocked, scrub, type Action, type Command, type Snapshot, type Preview} from './feishu.js';

export type Advice={reason:string;pick:Action};
export type Gallery={page:number;selected:number[];view:number;furthest:number};
export const pageSize=4;
export type Delivery={key:string;body:ReturnType<typeof card>;commands:Record<string,Command>;priority:number;requires?:string[];
  images?:{project:string;items:ImageReviewItem[]}};
const plain=(content:string)=>({tag:'plain_text',content});
const text=(content:string)=>({tag:'div',text:plain(content)});
const md=(content:string)=>({tag:'markdown',content,text_size:'large'});
const line={tag:'hr'};
const fmt=(n:number)=> (n/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const cap=(n:number|null)=>n===null?'不限':fmt(n*100);
const pad=(n:number)=>String(n).padStart(2,'0');
const clock=(at:string)=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const elapsed=(ms:number)=>Math.floor(ms/3600000)+' 小时 '+Math.floor(ms/60000%60)+' 分';
function card(title:string,template:string,elements:object[],subtitle?:string){
  return {schema:'2.0',config:{update_multi:true,enable_forward:false},
    header:{template,title:plain(title),...(subtitle?{subtitle:plain(subtitle)}:{})},body:{elements}};
}
const captionText=(content:string)=>({tag:'div',text:{...plain(content),text_size:'notation',text_color:'grey'}});
function columns(groups:object[][],weights:number[]=[]){
  return {tag:'column_set',flex_mode:'none',horizontal_spacing:'8px',
    columns:groups.map((elements,i)=>({tag:'column',width:'weighted',weight:weights[i]??1,vertical_spacing:'2px',elements}))};
}
// Markdown is only for fixed labels and computed values. Free text goes in plain_text.
function metrics(cells:[string,string][],accent='blue',weights:number[]=[]){
  return columns(cells.map(([label,value],i)=>[
    {tag:'markdown',text_align:'center',text_size:'normal',content:label},
    {tag:'markdown',text_align:'center',text_size:value.length>8?'normal':'heading-3',
      content:i===2?"<font color='"+accent+"'>**"+value+"**</font>":'**'+value+'**'}
  ]),weights);
}
function videoTotals({items,cost}:Preview){
  const duration=Number(items.reduce((n,t)=>n+t.duration,0).toFixed(2));
  return metrics([['视频数量',items.length+' 条'],['总时长',duration+' 秒'],['预估总积分',fmt(cost)]],'blue',[3,3,4]);
}
function panel(title:string,elements:object[],expanded=false){
  return {tag:'collapsible_panel',expanded,padding:'8px 10px 10px 10px',vertical_spacing:'6px',
    header:{title:{tag:'markdown',content:title},padding:'10px',background_color:'grey',vertical_align:'center',
      icon:{tag:'standard_icon',token:'down-small-ccm_outlined',size:'16px 16px'},icon_position:'right',icon_expanded_angle:-180},
    elements};
}
const section=(name:string)=>({tag:'markdown',content:'**'+name+'**'});
function narrative(label:string,raw:string,limit=56){
  const clean=scrub(raw,1801).trim();
  const chars=Array.from(clean);
  if(chars.length<=limit && !/[\r\n]/.test(clean))return [text(clean)];
  const short=chars.slice(0,limit-1).join('').split(/\r?\n/)[0];
  return [text(short+(/[。！？]$/.test(short)?'':'…')),panel('**'+label+'**',[text(chars.slice(0,1800).join('')+(chars.length>1800?'\n（内容过长，余下部分见任务大厅）':''))])];
}
function ledgerPanel(title:string,rows:string[],expanded:boolean){
  const visible:string[]=[];
  let bytes=0;
  for(const row of rows){
    bytes+=Buffer.byteLength(row)+1;
    if(bytes>9000||visible.length>=100)break;
    visible.push(row);
  }
  if(visible.length<rows.length)visible.push('另有 '+(rows.length-visible.length)+' 条，请在任务大厅查看。');
  return panel('**'+title+'**　·　'+rows.length+' 条',[text(visible.join('\n')||'暂无记录')],expanded);
}
// Use plain text for the full source, including Markdown-like prompts and @ references.
// Count encoded bytes (including JSON escapes), reserving space for headers and controls.
function reviewPages(preview:Preview){
  const pages:object[][]=[[]];
  let used=0;
  for(const t of preview.items){
    const meta=t.shots+' · '+t.resolution+' · 种子 '+t.seed;
    const refs=t.assets.join('\n')||'无';
    const source=[meta,'参考素材\n'+refs,'完整提示词\n'+t.prompt].join('\n\n');
    const parts=source.match(/[\s\S]{1,3200}/gu)!;
    for(const [n,part] of parts.entries()){
      const name='**'+(t.voice?'定音 ':'正片 ')+t.taskNo+'**　·　**'+t.duration+' 秒**　·　**'+fmt(t.cost)+' 积分**'+
        (parts.length>1?'  ('+(n+1)+'/'+parts.length+')':'');
      const entry=panel(name,parts.length>1?[text(part)]:[captionText(meta),section('参考素材'),text(refs),
        section('完整提示词'),text(t.prompt)]);
      const size=Buffer.byteLength(JSON.stringify(entry))+1;
      if(used+size>21600 || pages.at(-1)!.length===10){pages.push([]);used=0;}
      pages.at(-1)!.push(entry);
      used+=size;
    }
  }
  return pages;
}
export function account(s:AutopilotState,ep?:string){
  const rows=[...(s.historyCharges??[]),...Object.values(s.reservations)].filter(r=>!ep||r.episodeKey===ep);
  let paid=0,verified=0,estimate=0,held=0,unknown=0,released=0;
  const details=rows.map(r=>{
    const v=r.creditsCents;
    let label='';
    if(r.status==='released'){ released+=v;label='占款释放'; }
    else if(r.status==='uncertain'){unknown+=v;label='待核对';}
    else if(r.status==='reserved'){held+=v;label='占款';}
    else if(r.billedCents!==undefined){paid+=r.billedCents;verified++;label='实扣';}
    else {estimate+=v;label='预估';}
    return '任务 '+r.taskNo+'　'+label+' '+fmt(r.billedCents??v);
  });
  return {rows,paid,verified,estimate,held,unknown,released,details,
    summary:['实际扣款　'+(verified?'**'+fmt(paid)+'**':'暂无回执'),'待回执预估　**'+fmt(estimate)+'**',
      held?'已占用　**'+fmt(held)+'**':'',unknown?'⚠ 待核对　**'+fmt(unknown)+'**':'',released?'已释放　**'+fmt(released)+'**':''].filter(Boolean).join('\n')};
}
export function suggestion(w:Row,allowed:Action[]):Advice{
  const reason:Partial<Record<Action,string>>={
    recover:'保留占款，先核实原订单，避免重复提交。',requote:'仅获取新报价，确认前不会提交生成。',
    repair:'保留已通过的产物，修复当前问题后重新校验。',switch:'当前执行器异常，临时切换文本执行器，保留原校验。',
    retry:'从现有产物复核本集，只运行仍需处理的步骤。',defer:'缺少安全恢复依据，请先保留现场。',
    budget:'已超过预算，追加上限后仍需确认具体生成任务。',confirmImage:'仅本集一次生效：Codex 成功不调用 API；失败时自动切 APIMart gpt-image-2，按 API 实际用量计费，不占用 HappyWan 积分。',
    approve:'仅限本次清单，新增、变更或重提需再次确认。',
    approveBeat:'节拍决定本集剧本走向；仅展示概要与设计，通过后才开始写剧本。',
    reviseBeat:'只返修本集节拍表，改完重新发卡，再由你拍板。'
  };
  return {pick:allowed[0],reason:reason[allowed[0]]??'请复核当前状态。'};
}
const stages=['节拍','剧本','分镜','提示词','生片','剪映','账本'];
function progress(w:Row,paused:boolean){
  const m=w.milestone;
  const blocked=isBlocked(w);
  const active=[...new Set(m?.active)].join(' · ');
  const raw=blocked?w.currentStageLabel:active||w.waitingReason||w.currentStageLabel;
  const status=blocked?(w.incident?.held?'暂缓':w.incident?.budget?'预算不足':'待处理'):
    paused?'已暂停':w.status==='queued'?'排队中':'进行中';
  const label=w.incident?.beat?'节拍待拍板':w.incident?.review?'图片审批':w.incident?.imagePlan?'API 授权':w.imageRepairs?'选图返修':raw?.includes('质检')?'质检':raw?.includes('补图')?'补图':stages.find(x=>raw?.includes(x))??'';
  const heading='**第 '+pad(w.episodeNumber)+' 集**　'+(label?'**'+label+'**　':'')+
    "<font color='"+(blocked?'orange':'blue')+"'>"+status+'</font>';
  const cells=stages.map(x=>{
    const match=active.includes(x)||x==='剧本'&&active.includes('质检')||x==='分镜'&&active.includes('补图');
    const done=m?.done.includes(x)&&(x!=='剧本'||m.done.includes('质检'));
    return (match?'🔵':done?'✅':'▫️')+(x==='剧本'&&active.includes('质检')?'质检':x);
  });
  const counts=[m?.images?.[1]?'素材 **'+m.images.join('/')+'**':'',m?.clips?.[1]?'正片 **'+m.clips.join('/')+'**':''].filter(Boolean);
  const blocks:object[]=[{tag:'markdown',content:heading+(counts.length?'\n'+counts.join('　'):'')}];
  if(w.imageRepairs)blocks.push(md('返修进度　**'+(w.imageRepairs.total-w.imageRepairs.items.length)+' / '+w.imageRepairs.total+' 张**'));
  else if(w.imageApproval)blocks.push(captionText(w.imageApproval.trial?'试审通过　·　本集图片不再整集复审':'图审已通过　·　'+w.imageApproval.count+' 张'));
  if(m)blocks.push(text(cells.slice(0,4).join('  ')+'\n'+cells.slice(4).join('  ')));
  if(raw&&raw!==label&&raw!==status)blocks.push(...narrative('本集任务详情',raw,32));
  return blocks;
}
function issueTitle(w:Row,allowed:Action[]){
  const i=w.incident!;
  if(i.held)return '本集已暂缓';
  if(i.budget)return '预算上限不足';
  if(i.beat)return '本集节拍待拍板';
  if(i.kind==='image_gen')return i.imagePlan?'API 生图确认':w.imageRepairs?'返修未完成':'补图异常';
  if(i.kind==='video_gen'){
    if(allowed.includes('recover')||allowed.length===1&&allowed[0]==='defer')return '订单待核对';
    return /待确认|重新估价/.test(w.lastError??'')?'视频待估价':'生片异常';
  }
  if(i.kind==='post_edit')return '剪映处理异常';
  if(i.step===6)return '账本回写异常';
  if(allowed.includes('switch')&&allowed[0]==='switch')return '执行器异常';
  return i.step===3?'质检未通过':'需要决策';
}
export function decisionReceipt(s:AutopilotState,key:string,episode?:string){
  const w=s.episodes.find(row=>row.episodeKey===episode);
  const decision=w?.decision?.id===key.slice(6)?w.decision:undefined;
  const working=decision?.outcome==='working' && w && !s.stoppedAt && !isBlocked(w) && s.status==='running';
  const ok=decision?.outcome==='resolved';
  const changed=w&&isBlocked(w);
  const repair=decision?.label.startsWith('退回 ');
  const api=decision?.label===captions.confirmImage;
  const passed=decision?.label===captions.approveImages;
  const beatPassed=decision?.label===captions.approveBeat;
  const beatRevise=decision?.label===captions.reviseBeat;
  const status=beatPassed&&ok?'节拍已拍板，开始写剧本':beatRevise&&working?'正在按意见修改节拍':beatRevise&&ok?'节拍已修改，请在新卡重新拍板':passed&&ok?'图片已通过，生成视频仍需另行确认':repair&&working?'仅重绘所选图片，原版本会保留':repair&&ok?'已完成重绘，请在新卡复审':api&&(working||ok)?'本集已授权备用接口，仍优先使用 Codex':working?'执行与复验中':ok?'本次操作已完成':changed?'请使用最新卡片':'本次决策已关闭';
  const title=beatPassed&&ok?'节拍已通过':beatRevise&&working?'节拍返修中':beatRevise&&ok?'节拍返修完成':passed&&ok?'整集图审通过':repair&&working?'图片返修中':repair&&ok?'图片返修完成':api&&(working||ok)?'API 已授权':working?'已受理':ok?'已通过':changed?'已更新':'已关闭';
  const subtitle=scrub(s.projectId,60)+'  ·  '+scrub(w?.seasonId??s.seasonId,36);
  const blocks:object[]=[md('**'+status+'**'),line];
  if(repair&&working&&w?.imageRepairs){
    const r=w.imageRepairs;
    blocks.push(metrics([['所选图片',r.total+' 张'],['已完成',r.total-r.items.length+' 张'],['待完成',r.items.length+' 张']]),line);
  }
  if(decision)blocks.push(section('飞书指令'),...narrative('指令详情',decision.label));
  else blocks.push(text('已同步任务生产大厅，原卡片操作已失效。'));
  if(w?.currentStageLabel)blocks.push(...narrative('当前阶段','当前阶段　'+w.currentStageLabel,38));
  blocks.push(captionText('批次 '+s.batchId!.slice(0,8)+(decision?'  ·  操作 '+clock(decision.at):'')));
  return card(title+' · '+(w?'第 '+pad(w.episodeNumber)+' 集':'处理回执'),working?'blue':ok?'green':'grey',blocks,subtitle);
}
function actionButton(action:Action,id:string,label:string,primary:boolean){
  return {tag:'button',name:'do_'+action,text:plain(label),width:'fill',type:primary?'primary':'default',
    behaviors:[{type:'callback',value:{id}}]};
}
export const textSample='你有没有注意到，这封信明明已经送到了我的手里，可邮戳上面盖着的日期为什么会是明天呢？';
export function textDrillDelivery(id:string,result:FeishuTextDrill):Delivery{
  const done=result.phase==='completed',blocked=result.phase==='blocked';
  const title=done?'台词返修完成':blocked?'台词超长':result.phase==='deferred'?'已暂缓':'返修未通过';
  const len=(s:string)=>[...s].length+' 字';
  const blocks:object[]=[metrics([['原台词',len(textSample)],['长度上限','22 字'],done?['返修后',len(result.line!)]:['平台积分','0']],done?'green':'blue'),line];
  if(blocked){
    blocks.push(section('阻塞原因 · 第 02 场'),text('林澈收到一封盖着明天邮戳的信。台词超长，字幕编排已暂停。'),
      panel('**查看原台词**',[text(textSample)]),section('处理建议'),
      text('交给 WorkBuddy 精简为一句疑问句。保留「邮戳」「明天」，复验通过后自动编排两行字幕。'),
      section('本次授权 · 仅一次文本请求'),
      text('仅用 hy4flash-free（×0.00），不切换付费模型。无法预查账号剩余免费额度，超额可能扣 WorkBuddy 积分。如需绝对零扣分，请选暂缓。'),
      actionButton('repair','test:'+id+':repair','推荐 · 同意本次返修并续跑',true),
      actionButton('defer','test:'+id+':defer','暂缓返修',false));
  }else if(done){
    blocks.push(section('复验通过 · 字幕已编排'),text(result.subtitles!.join('\n')),
      panel('**对照原台词**',[text(textSample)]),text('长度、关键词和疑问句校验均已通过。'));
  }else blocks.push(text(result.reason??'已暂缓本次返修，未调用模型。'));
  blocks.push(captionText('真实 WorkBuddy  ·  隔离样稿  ·  0 视频  ·  0 平台积分'));
  return {key:'test-'+id,priority:0,commands:{},body:card('文本联调 · '+title,done?'green':blocked?'orange':'grey',
    blocks,'雾港来信  ·  第 04 集  ·  '+id.slice(0,6).toUpperCase())};
}
export function blockDrillDelivery(id:string,outcome?:'completed'|'deferred'|'failed',timeline:number[]=[]):Delivery{
  const code=id.slice(0,6).toUpperCase();
  const done=outcome==='completed';
  const title=done?'续跑完成':outcome==='deferred'?'已暂缓':outcome?'复核失败':'分镜质检未通过';
  const blocks:object[]=[
    metrics([['有效分镜',done?timeline.length+' / 3':'2 / 3'],['AI 积分','0'],done?['总时长',timeline.at(-1)+' 秒']:['视频生成','0 条']],done?'green':'blue'),line];
  if(!outcome){
    blocks.push(section('阻塞原因'),text('第 02 镜缺失，分镜编号从 01 跳到 03，时间轴编排已暂停。'),
      section('处理建议'),text('从本地样例补回第 02 镜。复核通过后，自动编排本集时间轴。'),
      panel('**查看演练范围**',[text('仅处理内置样例，演练在时间轴编排后结束。不改动实际项目，不调用模型，不生成视频，不扣积分。')]),
      actionButton('retry','test:'+id+':retry','推荐 · '+captions.retry,true),
      actionButton('defer','test:'+id+':defer',captions.defer,false));
  }else if(done){
    blocks.push(section('分镜复核通过 · 已自动续跑'),text('第 02 镜已恢复，时间轴编排完成。'),
      panel('**查看时间轴**',timeline.map((end,i)=>text('第 '+pad(i+1)+' 镜　'+(timeline[i-1]??0)+' – '+end+' 秒'))));
  }else blocks.push(text(outcome==='deferred'?'已按你的选择暂缓本集，未执行续跑。':'样例复核未通过，已停止演练。'));
  blocks.push(captionText('隔离演练　·　未生成视频　·　零消耗'));
  return {key:'test-'+id,commands:{},priority:0,body:card('演练 · '+title,done?'green':outcome==='deferred'?'grey':'red',
    blocks,'雾港来信  ·  第 03 集  ·  '+code)};
}
export function testDelivery(id:string,receivedAt?:string):Delivery{
  const code=id.slice(0,6).toUpperCase();
  const blocks:object[]=[metrics([['视频生成','0 条'],['AI 积分','0'],['回调状态',receivedAt?'已收到':'待点击']],receivedAt?'green':'blue'),line];
  if(receivedAt)blocks.push(md('**已收到你的点击**'),text('任务生产大厅同步显示本次回调结果，请核对测试编号。'),
    captionText('回调时间　'+clock(receivedAt)));
  else blocks.push(md('**点击下方按钮，验证网页同步**'),text('请在任务生产大厅查看「飞书在线」旁的测试状态。'),
    panel('**测试范围**',[text('只验证飞书回调、原卡更新与网页同步。不运行流水线，不调用模型，不生成视频或扣除积分。')]),
    {tag:'button',name:'verify_sync',text:plain('验证网页同步'),width:'fill',type:'primary',
      behaviors:[{type:'callback',value:{id:'test:'+id}}]});
  return {key:'test-'+id,commands:{},priority:0,body:card(receivedAt?'飞书回调成功':'飞书指挥中心 · 连接测试',
    receivedAt?'green':'blue',blocks,'漫剧片场  ·  测试编号 '+code)};
}
function galleryCard(s:AutopilotState,w:Row,heading:string,footer:string,g?:Gallery,feedback?:string):Delivery{
  const i=w.incident!,items=i.review!.items,key='issue-'+i.id;
  const {page,selected,view,furthest}=g??{page:0,selected:[],view:0,furthest:0};
  const pages=Math.ceil(items.length/pageSize),offset=page*pageSize;
  const visible=items.slice(offset,offset+pageSize),running=(s.status==='running'||s.status==='paused'&&!!w.trialImages)&&!s.stoppedAt;
  const commands:Record<string,Command>={};
  const button=(action:Action,label:string,primary=false,index?:number)=>{
    const id=digest([s.batchId,i.id,view,action,index]).slice(0,32);
    commands[id]={project:s.projectId,batch:s.batchId!,episode:w.episodeKey,revision:i.id,action,index,view,
      selected:action==='repairImages'?selected.slice():undefined};
    return {...actionButton(action,id,label,primary),name:'image_'+id.slice(0,12)};
  };
  const count=(src:string)=>items.filter(v=>v.source===src).length+' 张';
  const blocks:object[]=[metrics([['全部图片',items.length+' 张'],['Codex',count('Codex')],['APIMart',count('API')]],'blue'),
    captionText('含已有素材 '+count('已有')+'　·　点击图片放大　·　'+(page+1)+' / '+pages+' 页'),line];
  if(w.trialImages)blocks.push(section('仅试审这 '+items.length+' 张 · 整集保持暂停'));
  const group=(ref:string)=>ref.startsWith('角色')||ref.startsWith('客串')?'角色资产':ref.startsWith('场景')?'场景母图':'道具与界面';
  for(let n=0;n<visible.length;){
    const category=group(visible[n].ref);
    blocks.push(section(category));
    while(n<visible.length&&group(visible[n].ref)===category){
      const pair:object[][]=[];
      while(pair.length<2&&n<visible.length&&group(visible[n].ref)===category){
        const item=visible[n],idx=offset+n,checked=selected.includes(idx);
        const label=scrub(item.label,26).replace(/[^\p{L}\p{N} ·_-]/gu,'');
        const elements:object[]=[
          {tag:'img',img_key:'review:'+item.version,alt:plain(label),scale_type:'fit_horizontal',preview:true},
          section(pad(idx+1)+'  '+label.replaceAll('_',' ')),captionText(item.source+'　·　版本 '+item.version.slice(0,6))];
        if(running)elements.push(button('selectImage',checked?'☑ 已选返修':'☐ 选择返修',checked,idx));
        pair.push(elements);n++;
      }
      blocks.push(pair.length===1?columns([[pair[0][0]],pair[0].slice(1)],[3,2]):columns(pair));
    }
  }
  blocks.push(line);
  if(feedback)blocks.push(...narrative('操作详情',feedback));
  if(!running)blocks.push(text('整批已暂停，恢复后可继续审图。'));
  else{
    const nav:object[][]=[];
    if(page>0)nav.push([button('imagePage','上一页',false,page-1)]);
    if(page+1<pages)nav.push([button('imagePage','下一页',false,page+1)]);
    if(nav.length)blocks.push(columns(nav));
    if(selected.length){
      blocks.push(section('已选 '+selected.length+' 张 · 仅返修所选图片'),
        ...narrative('查看全部已选图片',selected.map(n=>pad(n+1)+' '+items[n].label).join('、'),48),
        captionText('跨页保留选择。请最后填写意见，翻页或改选会清空未提交的文字。'),
        {tag:'form',name:'image_notes',elements:[
          {tag:'input',name:'note',placeholder:plain('修改意见（选填，最多 500 字）'),max_length:500},
          {...button('repairImages','退回 '+selected.length+' 张 · Codex 返修',true),form_action_type:'submit'}]},
        captionText('保留原版本，不自动调用付费接口。取消所有勾选后可整集通过。'));
    }else if(furthest>=pages-1){
      blocks.push(button('approveImages',w.trialImages?'试审通过 · 保持暂停':'整集通过 · 继续流水线',true),
        captionText(w.trialImages?'仅记录这批样图的结果，不补其他图片，不生成视频。':'仅通过本版图片，生成视频仍需另行确认。'));
    }else blocks.push(text('请翻页查看余下图片。全部查看后可确认通过。'));
  }
  blocks.push(captionText(footer));
  return {key,commands,priority:0,images:{project:s.projectId,items:visible},
    body:card((selected.length?'选择返修':w.trialImages?'图片试审':'图片审批')+' · 第 '+pad(w.episodeNumber)+' 集',
      !running?'grey':selected.length?'orange':'blue',blocks,heading)};
}
export function render(snapshot:Snapshot,advice:Record<string,Advice>={},expanded:string[]=[],feedback:Record<string,string>={},galleries:Record<string,Gallery>={}){
  const {state:s,previews}=snapshot;
  const out:Delivery[]=[];
  if(!s.config||!s.batchId||!s.startedAt)return out;
  const cfg=s.config;
  const batch=s.batchId;
  const project=s.projectId;
  const terminal=!!s.stoppedAt||s.status==='completed';
  const ended=terminal||s.status==='failed';
  const rows=s.episodes;
  const total=cfg.targetEpisodeNumber-cfg.startEpisodeNumber+1;
  const done=rows.filter(w=>w.status==='completed');
  const blocked=rows.filter(isBlocked);
  const active=rows.filter(w=>w.status==='running'||w.status==='queued');
  const skipped=rows.filter(w=>w.status==='skipped');
  const title=s.stoppedAt?'生产已停止':s.status==='failed'?'批次异常中断':terminal?
    done.length===total?'自动生产全部完成':'生产结束 · 部分完成':s.status==='paused'?'流水线已暂停':blocked.length?'等待决策 · '+blocked.length+' 集':'自动生产中';
  const color=s.stoppedAt||s.status==='failed'?'red':terminal?(done.length===total?'green':'orange'):blocked.length||s.status==='paused'?'orange':'blue';
  const heading=scrub(project,60)+'  ·  '+scrub(cfg.seasonId??s.seasonId,36);
  const period='第 '+pad(cfg.startEpisodeNumber)+(total>1?' – '+pad(cfg.targetEpisodeNumber):'')+' 集';
  const footer='批次 '+batch.slice(0,8)+'  ·  启动 '+clock(s.startedAt);
  const cash=account(s);
  function emit(key:string,name:string,tone:string,blocks:object[],priority:number,actions:Action[]=[],w?:Row,pick?:Action,
    review?:{subtitle:string;requires?:string[]}){
    const {subtitle,requires}=review??{};
    const commands:Record<string,Command>={};
    const secondary:object[][]=[];
    const forms:object[]=[];
    const revision=w?.incident?.id??s.commandRevision!;
    if(feedback[key])blocks.push(...narrative('查看回执',feedback[key]));
    for(const action of actions){
      const id=digest(action==='confirmImage'?[batch,key,revision,action,'episode-api']: [batch,key,revision,action]).slice(0,32);
      commands[id]={project,batch,episode:w?.episodeKey,revision,action};
      const label=action==='approve'?'确认生成本集 '+previews[revision].items.length+' 条 · '+fmt(previews[revision].cost)+' 积分':captions[action];
      const button=actionButton(action,id,(action===pick?'推荐 · ':'')+(w?.incident?.imagePlan&&action==='retry'?'仅重试 Codex':label),action===pick||action==='approve'||action==='confirmImage');
      if(action==='note'||action==='reviseBeat')forms.push({tag:'form',name:'revision',elements:[
        {tag:'input',name:'note',required:true,placeholder:plain(action==='reviseBeat'?'填写节拍修改意见，最多 500 字':'填写本次返修要求，最多 500 字'),max_length:500},
        {...button,form_action_type:'submit'}]});
      else if(button.type==='primary'||['switch','restart','resume','budget','confirmImage'].includes(action))blocks.push(button);
      else secondary.push([button]);
    }
    for(let j=0;j<secondary.length;j+=2)blocks.push(columns(secondary.slice(j,j+2)));
    if(forms.length)blocks.push(line,section(actions.includes('reviseBeat')?'提出修改意见':'自定义返修'),...forms);
    blocks.push(captionText(footer));
    let body=card(name,tone,blocks,subtitle);
    if(Buffer.byteLength(JSON.stringify(body))>28000){
      body=card('内容过长 · 已保护','orange',[md('**本卡操作已停用**'),text('超出卡片容量，请在任务大厅核对完整内容。'),captionText(footer)],heading);
      for(const id of Object.keys(commands))delete commands[id];
    }
    out.push({key,body,commands,priority,requires});
  }
  const concurrency=cfg.concurrency;
  const plan=(cfg.videoResolutionPolicy==='from_prompt'?'按提示词分辨率':cfg.videoResolutionPolicy)+'  ·  '+(cfg.postEditMode==='full'?'完整剪辑':'粗剪');
  const report:object[]=[metrics([['完成集数',done.length+' / '+total],['已出片',snapshot.videos+' 条'],
    ended?['未完成',total-done.length+' 集']:blocked.length?['待处理',blocked.length+' 集']:['运行中',snapshot.running+' 项']],
    ended&&done.length===total?'green':blocked.length||ended?'orange':'blue'),line];
  if(s.pauseReason)report.push(section(s.status==='paused'?'暂停原因':'状态说明'),...narrative('查看完整原因',s.pauseReason));
  if(ended){
    const last=s.stoppedAt??s.updatedAt;
    report.push(md('生产用时　**'+elapsed(Date.parse(last)-Date.parse(s.startedAt))+'**'),
      captionText('结束 '+clock(last)+'  ·  跳过 '+skipped.length+' 集'),
      text('剪映完成 '+rows.filter(w=>w.postEditDone).length+' 集　账本完成 '+rows.filter(w=>w.ledgerDone).length+' 集'));
    if(done.length<total){
      const missing=rows.filter(w=>w.status!=='completed').map(w=>'第 '+pad(w.episodeNumber)+' 集 · '+
        (w.status==='skipped'?'已跳过':scrub(w.currentStageLabel||'未完成',48)));
      if(total>rows.length)missing.push('尚未创建 '+(total-rows.length)+' 集');
      report.push(panel('**未完成分集**　·　'+(total-done.length)+' 集',[text(missing.slice(0,40).join('\n')+(missing.length>40?'\n其余分集见任务大厅。':''))]));
    }
    if(snapshot.running)report.push(text('仍有 '+snapshot.running+' 项运行中，结算回执将继续更新。'));
  }else{
    const live=[...blocked,...active];
    for(const [idx,w] of live.slice(0,6).entries()){
      if(idx)report.push(line);
      report.push(...progress(w,s.status==='paused'));
    }
    if(live.length>6)report.push(captionText('另有 '+(live.length-6)+' 集，展开分集进度查看。'));
    if(!live.length)report.push(text('等待调度下一集'));
  }
  report.push(line,section('HappyWan 积分'),md(cash.summary),
    {tag:'markdown',content:'预算占用　**'+fmt(s.batchSpentCreditsCents)+'**'+(cfg.maxBatchCredits!==null?'　可用 **'+fmt(cfg.maxBatchCredits*100-s.batchSpentCreditsCents)+'**':'')});
  report.push(panel('**生产设置与统计**　·　'+plan,[
    text('单集上限 '+cap(cfg.maxEpisodeCredits)+'　整批上限 '+cap(cfg.maxBatchCredits)),
    text('并发　文本 '+concurrency.text+' · 图 '+concurrency.image+' · 视频 '+concurrency.video+' · 剪映 '+concurrency.postEdit+' · 账本 '+concurrency.ledger),
    text('成功 '+snapshot.completed+' 项　历史失败 '+snapshot.errors+' 次　跳过 '+skipped.length+' 集')
  ]));
  if(total>1||cash.details.length){
    const details=total===1?cash.details:rows.map(w=>'第 '+pad(w.episodeNumber)+' 集　'+
      (w.status==='completed'?'完成':w.status==='skipped'?'跳过':scrub(w.currentStageLabel||'等待调度',40))+' · 占用 '+fmt(w.spentCreditsCents));
    report.push(ledgerPanel(total===1?'逐笔积分':'分集进度与预算',details,expanded.includes('overview')));
  }
  if(!terminal)report.push(captionText('更新于 '+clock(s.updatedAt)));
  const overview={subtitle:heading+'  ·  '+period};
  const starting=s.status==='running'&&!blocked.length&&!done.length&&!skipped.length&&!snapshot.running&&!snapshot.completed&&!snapshot.errors&&
    rows.every(w=>!w.milestone?.done.length&&!w.milestone?.active.length);
  emit('overview',starting?'自动生产已启动':title,color,[...report],blocked.length||ended||s.status==='paused'?1:3,choices(s),undefined,undefined,overview);
  if(ended)emit('finish','生产战报 · '+title,color,report,1,[],undefined,undefined,overview);
  for(const w of rows){
    const key='bill-'+w.episodeKey;
    const bill=account(s,w.episodeKey);
    if((total>1||!ended)&&(w.status==='completed'||w.status==='skipped'||ended||isBlocked(w)&&bill.rows.length&&!previews[w.incident?.id??''])){
      const amounts=cfg.maxEpisodeCredits===null?'不限':fmt(cfg.maxEpisodeCredits*100-w.spentCreditsCents);
      const sections:object[]=[metrics([['订单',bill.rows.length+' 笔'],['预算占用',fmt(w.spentCreditsCents)],['预算可用',amounts]],'blue',[2,4,4]),line,
        section('HappyWan 积分'),md(bill.summary),
        captionText('单集上限 '+cap(cfg.maxEpisodeCredits)+'  ·  剪映'+(w.postEditDone?'完成':'待完成')+'  ·  账本'+(w.ledgerDone?'完成':'待回写'))];
      if(bill.details.length)sections.push(ledgerPanel('逐笔积分',bill.details,expanded.includes(key)));
      sections.push(captionText('仅统计本批次视频订单，预估与占款不代表实扣。'));
      const stage=isBlocked(w)&&!ended?'阶段账单':w.status==='skipped'?'跳过结算':'生产账单';
      emit(key,'第 '+pad(w.episodeNumber)+' 集 · '+stage,'purple',sections,2,[],w,undefined,{subtitle:heading});
    }
    const i=w.incident;
    if(!i||!isBlocked(w)||terminal)continue;
    if(i.review){
      out.push(galleryCard(s,w,heading,footer,galleries[i.id],feedback['issue-'+i.id]));
      continue;
    }
    const preview=previews[i.id]?.items?.length?previews[i.id]:undefined;
    const requires:string[]=[];
    const allowed=choices(s,w,preview);
    const ai=advice[i.id];
    const rec=ai && allowed.includes(ai.pick)?ai:suggestion(w,allowed);
    if(i.beat){
      const blocks:object[]=[section('本集剧情概要'),text(i.beat.synopsis),
        section('设计思路'),text(i.beat.design),line,
        captionText('仅展示概要与设计，不发送整份节拍表。通过后才开始写剧本；提出意见会先返修节拍，再重新发卡拍板。')];
      if(i.held)blocks.unshift(text('本集节拍已暂缓，恢复后在原卡重新确认。'));
      emit('issue-'+i.id,issueTitle(w,allowed)+' · 第 '+pad(w.episodeNumber)+' 集','orange',blocks,0,allowed,w,rec.pick,{subtitle:heading});
      continue;
    }
    const info:object[]=[];
    if(i.imagePlan){
      const p=i.imagePlan;
      info.push(metrics([['待补图片',p.count+' 张'],['涉及素材',p.refs.length+' 项'],['清晰度','2K']],'orange'),
        line,section('Codex 未完成 · 申请本集备用接口'),...narrative('查看错误详情',w.lastError??'本机执行器不可用',38),
        md('**APIMart**　·　gpt-image-2'),
        md('参考费用　**约 $'+(p.count*0.015).toFixed(3)+'**'),
        captionText('按 $0.015 / 张估算，实际按账户费率和出图数量结算，独立于 HappyWan 积分。'),
        panel('**查看待补素材**',[text(p.refs.join('、'))]),
        section('授权范围 · 仅本批次第 '+pad(w.episodeNumber)+' 集'),
        text('仍优先使用 Codex。本集补图失败时可使用 API，不再逐张询问。选图返修不自动调用 API。'));
      if(i.held)info.push(text('本集已暂缓，未授权 API。重试 Codex 失败后可重新决定。'));
      else if(!allowed.length)info.push(text('整批已暂停，请先恢复。'));
    }else if(!preview){
      const task=i.taskNo?'  ·  任务 '+i.taskNo:'';
      info.push(metrics([['发生时间',clock(i.at).slice(-8,-3)],['批次完成',done.length+' / '+total],['占用积分',fmt(w.spentCreditsCents)]],'blue',[3,3,4]),
        line,section('当前阶段'),...narrative('阶段详情',(w.currentStageLabel||'待处理')+task,36),
        captionText(s.status==='running'?'仅影响本集，其他独立任务可继续。':'批次已暂停或中断。'));
      if(i.asset)info.push(section('待补素材'),...narrative('素材名称',i.asset,36));
      if(i.budget){
        const b=i.budget;
        const change=(v:number|null,n:number)=>cap(v)+' → **'+cap(v===null?null:Math.max(v,n/100))+'**';
        info.push(section('预算上限调整 · 积分'),{tag:'markdown',content:'单集　'+change(cfg.maxEpisodeCredits,b.episode)+'\n整批　'+change(cfg.maxBatchCredits,b.batch)});
      }
      if(i.kind==='video_gen'&&i.taskNo){
        const hold=s.reservations[w.episodeKey+':video:'+i.taskNo];
        if(hold&&['reserved','uncertain'].includes(hold.status))info.push(md('**待核对 '+fmt(hold.creditsCents)+' 积分**'),text('已保留占款，请勿重复提交。'));
      }
      info.push(section('阻塞原因'),...narrative('查看异常详情',w.lastError||'等待复核'));
    }
    const subtitle=preview?heading+'  ·  清单 '+i.id.slice(0,6):heading;
    if(preview){
      const {items,expires}=preview;
      const voice=items.filter(t=>t.voice).length;
      const pages=reviewPages(preview);
      info.length=0;
      const model='HappyWan  ·  '+[...new Set(items.map(t=>t.resolution))].join(' / ');
      const types=voice?'正片 '+(items.length-voice)+' 条  ·  定音 '+voice+' 条':'正片';
      info.push(videoTotals(preview),line,
        text('本集预算占用 '+fmt(w.spentCreditsCents)+'  /  '+cap(cfg.maxEpisodeCredits)),
        captionText(model+'  ·  '+types));
      if(preview.deferred)info.push(text('另有 '+preview.deferred+' 条待定音后估价，不计入本次确认。'));
      if(pages.length===1)info.push({tag:'markdown',content:"**生成清单**　<font color='grey'>展开查看提示词与素材</font>"},...pages[0]);
      else{
        for(const [n,panels] of pages.entries()){
          const key='video-'+i.id+'-'+n;
          requires.push(key);
          emit(key,'第 '+pad(w.episodeNumber)+' 集 · 任务明细 '+(n+1)+' / '+pages.length,'blue',
            [captionText('展开查看提示词与素材，整集在汇总卡确认。'),...panels],0,[],undefined,undefined,{subtitle:subtitle!});
        }
        info.push(section('生成清单 · '+pages.length+' 张明细卡'),text('完整提示词及参考素材见同一清单的明细卡。'),
          panel('**任务编号**　·　'+items.length+' 条',[text(items.map(t=>t.taskNo).join('、'))]));
      }
      info.push(line,{tag:'markdown',content:Date.parse(expires)>Date.now()?
        '确认截止　**'+clock(expires)+'**':"**报价已过期，请重新估价**"});
    }
    if(i.imagePlan){
      emit('issue-'+i.id,(i.held?'API 授权已暂缓':'API 生图授权')+' · 第 '+pad(w.episodeNumber)+' 集','orange',info,0,allowed,w,undefined,{subtitle});
      continue;
    }
    if(allowed.length && preview)info.push(captionText(rec.reason));
    else if(allowed.length)info.push(line,section(ai===rec?'WorkBuddy 分析':'处理建议'),...narrative('查看完整建议',rec.reason));
    else info.push(text('请从总览恢复批次后再处理。'));
    const pick=['repair','switch','recover','requote','retry'].includes(rec.pick)?rec.pick:undefined;
    const sorted=allowed.slice().sort((a,b)=>Number(b===pick)-Number(a===pick)||Number(a==='note')-Number(b==='note'));
    const caption=preview?(allowed.includes('approve')?'整集生成确认':'整集报价'):issueTitle(w,allowed);
    const tone=preview&&allowed.includes('approve')?'blue':preview||i.held||i.budget||i.kind==='image_gen'?'orange':'red';
    emit('issue-'+i.id,caption+' · 第 '+pad(w.episodeNumber)+' 集',tone,info,0,sorted,w,pick,{subtitle,requires});
  }
  return out;
}
