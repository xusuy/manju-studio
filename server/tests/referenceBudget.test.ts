import {expect,it} from 'vitest';
import type {MediaAssetItem, HappyWanTaskItem} from '@manju/shared';
import {validateHappywan} from '../src/validators/happywanValidator.js';
import {validateStoryboard} from '../src/validators/storyboardValidator.js';
import {storyboardHints,assetBudgetLabel,referenceIndex,referenceInstructions,reviewReferences,outstandingReviews} from '../src/domain/referenceBudget.js';

const M=1024*1024;
const file=(name:string,size:number)=>({name,relPath:'assets/'+name,size,category:name.endsWith('.wav')?'voice':'prop'} as MediaAssetItem);
const files=Array.from({length:17},(_,i)=>file('道具'+(10+i)+'_物.png',M));
const refs=files.map((a,i)=>({slot:'@图片'+(i+1),fileName:a.name,kind:'image' as const,existsOnDisk:true}));
const task=(n:number)=>({taskNo:'01',assets:refs.slice(0,n),promptText:'【参考素材绑定】\n【整体设定】\n【分镜设计】'+refs.slice(0,n).map(r=>r.slot).join(' ')} as HappyWanTaskItem);
const review='- **参考复核**：保留交互动作用到的道具和正面主体，已用近景收掉后景闲人。';
function script(note=''){
  return ['### 任务 01｜对应镜号：[镜01]','分辨率 720P 时长 10 秒 音轨 关闭',note,'- **上传清单**',
    ...refs.map(r=>'- '+r.slot+'：'+r.fileName),'~~~text','【概要】国漫3D，非真人，保持一致',
    '【参考素材绑定】',...refs.map(r=>r.slot+' 道具'),'【整体设定】','【分镜设计】',
    refs.map(r=>r.slot).join(' '),'~~~'].join('\n').replaceAll('~~~',String.fromCharCode(96).repeat(3));
}

it('分镜先决定是否入画，编译按实际文件大小估算，每个阶段都有分级约束',()=>{
  for (const stage of [4,5] as const) {
    const text=referenceInstructions(stage).join('');
    for(const term of ['P0','P1','P2','P3','50 MiB','56 MiB','64 MiB','16 张','音色'])expect(text).toContain(term);
  }
  expect(assetBudgetLabel(file('道具01_物.png',3*M))).toContain('4.00 MiB');
  const board=validateStoryboard('|镜01|0-10|10|中景|'+files.map(f=>f.name.split('_')[0]).join('+')+'|动作|无|无|A|',files,{});
  expect(board.issues.some(i=>i.rule==='REFERENCE_BUDGET')).toBe(true);
  expect(board.shots[0].assetRefs).toHaveLength(17);
});

it('16 张以下不自动凑图，17 张要求复核，不裁掉群戏所需参考',()=>{
  const sizes=referenceIndex(files);
  for (const count of [1,6,12,16]) expect(reviewReferences(task(count),'',sizes).high).toBe(false);
  const original=validateHappywan(script(),files,[],[],[]);
  expect(outstandingReviews(original)).toHaveLength(1);
  expect(original.gates[5].status).toBe('warn');
  const reviewed=validateHappywan(script(review),files,[],[],[]);
  expect(outstandingReviews(reviewed)).toEqual([]);
  expect(reviewed.tasks[0].assets).toHaveLength(17);
  expect(reviewed.tasks[0].promptText).not.toContain('参考复核');
  expect(reviewed.tasks[0].promptText).toEqual(original.tasks[0].promptText);
});

it('音频、视频、Base64 补齐及中文都计入，未知大小注明待核',()=>{
  const first=files[0];
  const sizes=referenceIndex([file(first.name,36*M),file('配音.wav',3*M),file('引导.mp4',4*M)]);
  const t=task(1);
  t.assets.push({slot:'@音频1',fileName:'配音.wav',kind:'audio',existsOnDisk:true});
  const soft=reviewReferences(t,'',sizes);
  expect(soft.show).toBe(true);
  expect(soft.high).toBe(false);
  expect(soft.bytes).toBeGreaterThan(52*M);
  expect(reviewReferences(t,'- @视频1：引导.mp4',sizes).high).toBe(true);
  expect(reviewReferences(t,'',new Map()).summary).toContain('待核');
  const base=reviewReferences(t,'',new Map([['配音.wav',3]]));
  expect(reviewReferences(t,'',new Map([['配音.wav',4]])).bytes-base.bytes).toBe(4);
  t.promptText+='你';
  expect(reviewReferences(t,'',new Map([['配音.wav',3]])).bytes-base.bytes).toBe(3);
});

it('复核不能豁免分镜必需道具；只写在模型正文的复核无效',()=>{
  const board=validateStoryboard('|镜01|0-10|10|中景|道具99|捏住红单|无|无|A|',files,{});
  const out=validateHappywan(script(review),files,[],board.shots,[]);
  expect(out.gates[5].status).toBe('fail');
  expect(out.gates[5].details.join(' ')).toContain('道具99');
  expect(outstandingReviews(validateHappywan(script().replace('【概要】',review+'\n【概要】'),files,[],[],[]))).toHaveLength(1);
});

it('区分 @图片1 与 @图片10，提示重复和只在绑定区出现的素材',()=>{
  const t=task(10);
  t.promptText='【参考素材绑定】@图片1 A 【整体设定】【分镜设计】@图片10';
  t.assets[1]={...t.assets[1],fileName:t.assets[0].fileName};
  const s=reviewReferences(t,'',referenceIndex(files));
  expect(s.summary).toContain('同图重复绑定 @图片2');
  expect(s.summary).toContain('绑定区出现的 @图片1、');
  expect(s.summary).not.toContain('@图片10');
});

it('跨镜预算按相邻镜头去重，不能把每镜独立计算后漏掉超额合并段',()=>{
  const row=(i:number,from:number,to:number)=>'|镜0'+i+'|0-5|5|近景|'+files.slice(from,to).map(f=>f.name.split('_')[0]).join('+')+'|动作|无|无|A|';
  const board=validateStoryboard(row(1,0,10)+'\n'+row(2,8,17),files,{});
  expect(storyboardHints(board.shots,files).join(' ')).toContain('17 张');
  expect(storyboardHints([board.shots[0],board.shots[0]],files)).toEqual([]);
});

it('已复核的任务不能漏掉分镜实际出镜的角色，旁白不额外要求人物图',()=>{
  const guest=file('客串06_老者_正面定妆.png',M);
  const board=validateStoryboard('|镜01|0-10|10|中景|客串06|老者接住|无|无|A|',[guest],{});
  const out=validateHappywan(script(review),[guest,...files],[],board.shots,[]);
  expect(out.gates[5].details.join()).toContain('分镜出镜角色未绑定：客串06');
  expect(out.gates[5].status).toBe('fail');
});

it('复核占位符不能伪装成实际取舍，缺母带按 1 MiB 暂估',()=>{
  expect(outstandingReviews(validateHappywan(script('- **参考复核**：保留…因为…，已通过…收紧构图'),files,[],[],[]))).toHaveLength(1);
  const t=task(1);
  t.assets.push({slot:'@音频1',fileName:'配音.wav',kind:'audio',existsOnDisk:false});
  const check=reviewReferences(t,'',referenceIndex(files));
  expect(check.summary).toContain('每段待定音预留');
  expect(check.bytes).toBeGreaterThan(2.66*M);
});
