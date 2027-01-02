import path from 'node:path';
import { DATA_ROOT, STUDIO_ROOT } from '../config.js';

// Keep run (including dry-run) on the same client and payload builder. Estimates,
// remote status and downloads have no reference images and use the original CLI.
export function happywanCommand(script:string, command:'run'|'estimate', args:string[]) {
  const env = {...process.env, PYTHONIOENCODING:'utf-8', PYTHONUNBUFFERED:'1', PYTHONDONTWRITEBYTECODE:'1'};
  if (command === 'estimate') return {args:[script, command, ...args], env};
  const adapter = path.join(STUDIO_ROOT, 'server', 'src', 'agents', 'happywanUpload.py');
  return {
    args:[adapter, command, ...args],
    env:{...env, STUDIO_HW_CLIENT:script, STUDIO_HW_NODE:process.execPath,
      STUDIO_HW_CACHE:path.join(DATA_ROOT, 'happywan-lossless', 'v1')},
  };
}
