import { PIPELINE_STAGES, type MountPlan, type StepNumber } from '@manju/shared';
import { readFile } from './files.js';
import { expand, type Episode } from './pipelineState.js';
import { validateScript } from '../validators/scriptValidator.js';

export function assembleMount(ep:Episode, step:StepNumber):MountPlan {
  const {stageCode,title,role,requiresIsolatedSession,mountTemplates} = PIPELINE_STAGES[step-1];
  const files = mountTemplates.map(m => {
    const file = readFile(ep.root,expand(m.pathTemplate,ep));
    const sizeBytes = Buffer.byteLength(file.content);
    return {relPath:file.relPath,label:m.label,readOnly:m.readOnly || file.readOnly,exists:file.exists,
      sizeBytes,estimatedTokens:Math.ceil(sizeBytes/3)};
  });
  const extraNotes:string[] = [];
  if (step === 3) {
    const r = validateScript(ep.files[1].content);
    extraNotes.push('剧本实测 '+r.totalChars+' 字，'+r.totalDurationSec+' 秒，分拍 '+r.beats.map(b=>b.chars).join('/')+
      '，'+(r.passed ? '通过':'未通过')+' '+r.issues.map(i=>i.message).join('、'));
  }
  if (step === 5) extraNotes.push('磁盘资产与音色清单',...ep.assets.map(a=>a.relPath));
  return {step,stageCode,title,role,requiresIsolatedSession,outputRelPath:ep.files[step-1].relPath,files,
    totalBytes:files.reduce((n,f)=>n+f.sizeBytes,0),totalEstimatedTokens:files.reduce((n,f)=>n+f.estimatedTokens,0),extraNotes};
}
