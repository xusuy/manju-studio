import { PIPELINE_STAGES, RHYTHM_MODE_CONFIG, SCRIPT_SPECS, type AgentTaskKind, type MountPlan, type StepNumber } from '@manju/shared';
import { readFile } from './files.js';
import { episodeScriptConfig, expand, type Episode } from './pipelineState.js';
import { validateScript } from '../validators/scriptValidator.js';

export function assembleMount(ep:Episode, step:StepNumber, taskKind:AgentTaskKind='general'):MountPlan {
  const {stageCode,title,role,requiresIsolatedSession,mountTemplates} = PIPELINE_STAGES[step-1];
  const {spec,rhythmMode} = episodeScriptConfig(ep.state);
  const templates = taskKind==='image_gen' ? [
    {pathTemplate:'AGENTS.md',label:'项目归档铁律',readOnly:true},
    {pathTemplate:ep.files[3].relPath,label:'本集分镜表',readOnly:true},
    {pathTemplate:'状态库/05_主角团人设与视觉锚点.md',label:'主角团人设与视觉锚点',readOnly:true},
    {pathTemplate:'状态库/11_场景母图提示词库.md',label:'场景母图提示词库',readOnly:true},
    {pathTemplate:'规则库/09_分镜与3D视觉规范.md',label:'分镜与3D视觉规范',readOnly:true}
  ] : mountTemplates;
  const files = templates.map(m => {
    const file = readFile(ep.root,expand(m.pathTemplate,ep));
    const sizeBytes = Buffer.byteLength(file.content);
    const label = step === 2 && rhythmMode !== 'four_beat' && file.relPath === ep.files[0].relPath ? '本集节拍表' : m.label;
    return {relPath:file.relPath,label,readOnly:m.readOnly || file.readOnly,exists:file.exists,
      sizeBytes,estimatedTokens:Math.ceil(sizeBytes/3)};
  });
  const context = {step,stageCode,requiresIsolatedSession,files,
    totalBytes:files.reduce((n,f)=>n+f.sizeBytes,0),totalEstimatedTokens:files.reduce((n,f)=>n+f.estimatedTokens,0)};
  if (taskKind==='image_gen') return {...context,title:'视觉资产生成',role:'视觉生图 Agent',extraNotes:[]};
  const extraNotes:string[] = [];
  if (step === 3) {
    const r = validateScript(ep.files[1].content,spec,rhythmMode);
    const breakdown = r.beats.length ? '，分拍 '+r.beats.map(b=>b.chars).join('/') : '';
    extraNotes.push('剧本实测 '+r.totalChars+' 字，'+r.totalDurationSec+' 秒'+breakdown+
      '，'+(r.passed ? '通过':'未通过')+' '+r.issues.map(i=>i.message).join('、'));
  }
  if (step <= 3) {
    const mode = RHYTHM_MODE_CONFIG[rhythmMode];
    if (step <= 2) {
      const structure = rhythmMode === 'ensemble' ? '2–3 自然幕连贯推演' :
        rhythmMode === 'continuity' ? '按事件节点无缝接戏' : '4 拍反转结构';
      const target = `按 ${spec}±3 秒${spec === 120 ? '加长集' : '标准集'}与${mode.label}（${structure}）`;
      extraNotes.push(target + (step === 1 ? '确定本集核心笑点与节拍，经主创人工拍板后解锁剧本创作。' :
        '编写完整对白、音效、花字与 3D 微表情动作剧本。'));
    }
    const quota = spec === 90 && mode.enforceBeatLimitsOn90
      ? '四拍配额 '+SCRIPT_SPECS[90].beatLimits.join('/')+' 字' : '免单拍字数判错';
    const action = mode.maxConsecutiveDialogueWarn === null ? '' :
      '，注意每 2–'+mode.maxConsecutiveDialogueWarn+' 句穿插 △ 3D 动作/微表情防站桩';
    extraNotes.push(`当前剧作规格：${spec}s · ${mode.label}（快口硬上限 ${mode.specs[spec].hardMaxChars} 字，${quota}${action}）`);
  }
  if (step === 5) extraNotes.push('磁盘资产与音色清单',...ep.assets.map(a=>a.relPath));
  return {...context,title:step === 1 && rhythmMode !== 'four_beat' ? '选单元与本集节拍' : title,
    role,outputRelPath:ep.files[step-1].relPath,extraNotes};
}
