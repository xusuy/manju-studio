import type {BeatReview} from '@manju/shared';
import {scrub} from './feishu.js';

// This is a deliberately small, deterministic digest. Never put the beat table itself
// into a chat card: only the two labelled paragraphs needed for a story decision.
const synopsisLabel=/^(?:本集|剧情|故事|内容)?(?:概要|梗概|简介)$/;
const designLabel=/^(?:本集|整体)?(?:设计思路|设计说明|设计意图|设计|创作思路|创作策略|创作说明)$/;
const mechanismLabel=/^(?:核心)?(?:喜剧机制|创作机制)$|^主喜剧引擎$/;
const anyLabel=/^(?:(?:本集|剧情|故事|内容)?(?:概要|梗概|简介)|(?:本集|整体)?(?:设计思路|设计说明|设计意图|设计|创作思路|创作策略|创作说明)|(?:核心)?(?:喜剧机制|创作机制)|主喜剧引擎)$/;
const beatNumber:Record<string,string>={'1':'一','一':'一','2':'二','二':'二','3':'三','三':'三','4':'四','四':'四'};
const maxSynopsis=280,maxDesign=180;

function strip(line:string){
  return line
    .replace(/<br\s*\/?>/gi,' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,'')
    .replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
    .replace(/[*_`~]/g,'')
    .replace(/^\s{0,3}#{1,6}\s*/,'')
    .replace(/^\s*(?:[-+•>]|\d+[.、)])\s*/,'')
    .replace(/\s+/g,' ')
    .trim();
}
function clip(value:string,max:number){
  const chars=Array.from(value);
  return chars.length<=max?value:chars.slice(0,max-1).join('').replace(/[，、；;：:\s]+$/,'')+'…';
}
function headingLevel(line:string){return line.match(/^(#{1,6})\s+/)?.[1].length??0;}
function isTableLine(line:string){return /^\s*\|/.test(line);}
function tableCells(line:string){
  let s=line.trim();
  if(s.startsWith('|'))s=s.slice(1);
  if(s.endsWith('|'))s=s.slice(0,-1);
  return s.split('|').map(x=>x.trim());
}
function tables(lines:string[]){
  const out:{header:string[];rows:string[][]}[]=[];
  for(let i=0;i<lines.length;i++){
    if(!isTableLine(lines[i]))continue;
    const header=tableCells(lines[i]);
    let j=i+1;
    if(j<lines.length&&/^\s*\|?\s*:?-{2,}/.test(lines[j]))j++;
    const rows:string[][]=[];
    while(j<lines.length&&isTableLine(lines[j])){rows.push(tableCells(lines[j]));j++;}
    out.push({header,rows});
    i=j-1;
  }
  return out;
}
function section(lines:string[], test:(plain:string)=>boolean){
  for(let i=0;i<lines.length;i++){
    const level=headingLevel(lines[i]);
    if(!level)continue;
    if(!test(strip(lines[i])))continue;
    const out:string[]=[];
    for(let j=i+1;j<lines.length;j++){
      const next=headingLevel(lines[j]);
      if(next&&next<=level)break;
      out.push(lines[j]);
    }
    return out;
  }
  return [];
}
function namedLabel(value:string){
  const m=value.match(/^(.{1,30}?)[：:]\s*(.*)$/);
  if(m){
    const name=m[1].trim();
    if(anyLabel.test(name))return {name,inline:m[2].trim()};
  }
  if(anyLabel.test(value))return {name:value,inline:''};
  return undefined;
}
function textAfterLabel(value:string){
  let depth=0;
  for(let i=0;i<value.length;i++){
    const ch=value[i];
    if(ch==='（'||ch==='(')depth++;
    else if(ch==='）'||ch===')')depth=Math.max(0,depth-1);
    else if(depth===0&&(ch==='：'||ch===':'))return value.slice(i+1).trim();
  }
  return '';
}
// Pick one of the labelled paragraphs from a block, or from the whole document if no block.
function labelledField(lines:string[], test:(name:string)=>boolean, max:number){
  for(let i=0;i<lines.length;i++){
    const value=strip(lines[i]);
    if(!value||isTableLine(lines[i]))continue;
    const label=namedLabel(value);
    if(!label||!test(label.name))continue;
    const parts:string[]=[];
    if(label.inline)parts.push(label.inline);
    if(!label.inline)for(let j=i+1;j<lines.length&&parts.join(' ').length<max;j++){
      const raw=lines[j], plain=strip(raw);
      if(!plain){if(parts.length)break;else continue;}
      if(headingLevel(raw)||isTableLine(raw))break;
      const next=namedLabel(plain);
      if(next)break;
      parts.push(plain);
      if(parts.length>=4)break;
    }
    const out=clip(parts.join(' '),max);
    if(out)return out;
  }
  return '';
}
function titleOf(lines:string[],fallback:string){
  const heading=lines.find(line=>/^#\s+/.test(line));
  const value=heading?strip(heading).replace(/[（(]\s*草案\s*[）)]\s*$/,''):fallback;
  return clip(value||fallback,60);
}
type BeatEntry={label:string;event:string;func?:string};
function beatTables(lines:string[]):BeatEntry[]{
  for(const {header,rows} of tables(lines)){
    const beatRows=rows.filter(row=>/第\s*[一二三四1-4]\s*拍/.test(strip(row[0]??'')));
    if(beatRows.length<3)continue;
    let eventCol=header.findIndex(h=>/核心|事件|剧情|情节|推进|内容|梗概|桥段/.test(strip(h))&&!/字数|配额|时间|时长|拍次/.test(strip(h)));
    if(eventCol<0){
      let best=-1,bestLength=0;
      for(let col=1;col<Math.max(...beatRows.map(row=>row.length));col++){
        const length=beatRows.reduce((n,row)=>n+Array.from(strip(row[col]??'')).length,0);
        if(length>bestLength){best=col;bestLength=length;}
      }
      eventCol=best;
    }
    const funcCol=header.findIndex(h=>/戏剧功能|节拍功能|作用|功能/.test(strip(h)));
    if(eventCol<0)continue;
    const entries:BeatEntry[]=[];
    for(const row of beatRows){
      const name=strip(row[0]??'').match(/第\s*([一二三四1-4])\s*拍/);
      const event=clip(strip(row[eventCol]??''),54);
      if(!name||!event)continue;
      const func=funcCol>=0?clip(strip(row[funcCol]??''),10):undefined;
      entries.push({label:'第'+(beatNumber[name[1]]??'一')+'拍',event,...(func?{func}:{})});
    }
    if(entries.length>=3)return entries.slice(0,4);
  }
  return [];
}
function numberedBeats(lines:string[]){
  const out:BeatEntry[]=[];
  for(const raw of lines){
    if(!/^\s*\d+[.、)]\s+/.test(raw))continue;
    const value=strip(raw);
    const match=value.match(/^第\s*([一二三四1-4])\s*拍/);
    if(!match)continue;
    const event=clip(textAfterLabel(value),54);
    if(!event)continue;
    out.push({label:'第'+(beatNumber[match[1]]??'一')+'拍',event});
  }
  return out.slice(0,4);
}
function headedBeats(lines:string[]){
  const out:BeatEntry[]=[];
  for(let i=0;i<lines.length;i++){
    const level=headingLevel(lines[i]);
    if(level<2||level>4)continue;
    const title=strip(lines[i]);
    if(!/第\s*[一二三四1-4]\s*拍/.test(title)||/总览|结构|时长|字数/.test(title))continue;
    const body:string[]=[];
    for(let j=i+1;j<lines.length;j++){
      if(headingLevel(lines[j]))break;
      const value=strip(lines[j]);
      if(!value||isTableLine(lines[j]))continue;
      body.push(value);
      if(body.join(' ').length>90)break;
    }
    const event=clip(body.join(' '),54);
    if(!event)continue;
    const name=title.match(/第\s*([一二三四1-4])\s*拍/);
    out.push({label:'第'+(beatNumber[name![1]]??'一')+'拍',event});
  }
  return out.slice(0,4);
}
function fallbackParagraphs(lines:string[],max:number){
  const parts:string[]=[];
  for(const raw of lines){
    if(!raw.trim()||isTableLine(raw)||/^\s*>/.test(raw)||/^\s*```/.test(raw)||/^\s*---+\s*$/.test(raw))continue;
    if(headingLevel(raw))continue;
    const value=strip(raw).replace(/^(?:状态|所属项目|项目|规格|时长|大纲来源|所属单元|统一空间|本集规格)[：:]\s*.*$/,'').trim();
    if(Array.from(value).length<8)continue;
    parts.push(value);
    if(parts.join(' ').length>=max||parts.length>=2)break;
  }
  return clip(parts.join(' '),max);
}
function designFromTable(lines:string[]){
  for(const {rows} of tables(lines)){
    for(const row of rows){
      const name=strip(row[0]??'');
      if(!mechanismLabel.test(name))continue;
      const value=row.slice(1).map(strip).filter(Boolean)[0]??'';
      if(!value)continue;
      const text=clip(value,maxDesign);
      if(text)return text;
    }
  }
  return '';
}
function beatFunctionsFromTable(lines:string[]){
  for(const {header,rows} of tables(lines)){
    const funcCol=header.findIndex(h=>/戏剧功能|节拍功能|作用|功能/.test(strip(h)));
    if(funcCol<0)continue;
    const values=rows
      .filter(row=>/第\s*[一二三四1-4]\s*拍/.test(strip(row[0]??'')))
      .map(row=>strip(row[funcCol]??''));
    if(values.length>=3)return values;
  }
  return [];
}

export function beatBrief(content:string,fallbackTitle:string,revision:string):BeatReview{
  const lines=content.replace(/\r\n?/g,'\n').split('\n');
  const approval=section(lines,plain=>/主创.*审批摘要|审批摘要|主创摘要|节拍审批摘要/.test(plain));
  const synopsis=clip(
    labelledField(approval,name=>synopsisLabel.test(name),maxSynopsis)||
    labelledField(lines,name=>synopsisLabel.test(name),maxSynopsis)||
    beatTables(lines).map(e=>e.label+(e.func?'·'+e.func:'')+'：'+e.event).join('\n')||
    numberedBeats(lines).map(e=>e.label+(e.func?'·'+e.func:'')+'：'+e.event).join('\n')||
    headedBeats(lines).map(e=>e.label+(e.func?'·'+e.func:'')+'：'+e.event).join('\n')||
    section(lines,plain=>/开场衔接|开场概要|本集概览/.test(plain)).map(strip).filter(Boolean).slice(0,2).join(' ')||
    fallbackParagraphs(lines,maxSynopsis),maxSynopsis);
  const beatRows=beatTables(lines);
  const funcs=beatFunctionsFromTable(lines);
  const design=clip(
    labelledField(approval,name=>designLabel.test(name),maxDesign)||
    labelledField(lines,name=>designLabel.test(name),maxDesign)||
    labelledField(lines,name=>mechanismLabel.test(name),maxDesign)||
    designFromTable(lines)||
    section(lines,plain=>/核心(?:喜剧)?机制|创作机制|设计思路|创作思路|创作策略/.test(plain))
      .map(strip).filter(Boolean).slice(0,3).join(' ')||
    (funcs.length>=3?'四拍节奏：'+funcs.join(' → ')+'。':'')||
    (beatRows.some(e=>e.func)?'四拍设计：'+beatRows.map(e=>e.func).filter(Boolean).join(' → ')+'。':'')||
    '按本集节拍表的结构推进，完整设计见任务大厅。',maxDesign);
  return {
    revision,
    title:scrub(titleOf(lines,fallbackTitle),60),
    synopsis:scrub(synopsis||'本集节拍表已生成，请在任务大厅查看完整内容。',maxSynopsis),
    design:scrub(design||'请在任务大厅查看本集节拍设计。',maxDesign),
  };
}
