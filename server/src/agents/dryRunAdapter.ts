import { setTimeout as delay } from 'node:timers/promises';
import type { StepNumber } from '@manju/shared';
import { validateEpisode, type Episode } from '../domain/pipelineState.js';

export async function dryRun(ep:Episode,step:StepNumber,signal:AbortSignal,
  write:(text:string)=>void,onValidating:()=>void,validation:(kind:'script'|'storyboard'|'happywan',report:unknown)=>void) {
  for (const message of ['已装配本步上下文','模拟执行，不改写项目文件','核对现有交付物']) {
    await delay(30);
    if (signal.aborted) break;
    write(message+'\n');
  }
  onValidating();
  if (signal.aborted) return;
  const kind = step===4 ? 'storyboard' : step===5 ? 'happywan' : step===2 || step===3 ? 'script' : undefined;
  if (kind) validation(kind,validateEpisode(ep,kind));
}
