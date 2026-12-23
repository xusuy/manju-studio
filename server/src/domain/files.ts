import fs from 'node:fs';
import { createHash } from 'node:crypto';
import type { FileReadPayload } from '@manju/shared';
import { readOnly, resolveSafeProjectPath, sensitive } from '../security/pathGuard.js';
import { requireInput } from '../errors.js';

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export function readFile(root:string, relPath:string): FileReadPayload {
  const file = resolveSafeProjectPath(root,relPath);
  const stat = fs.statSync(file,{throwIfNoEntry:false});
  requireInput(!stat || stat.isFile(), '需要文件路径');
  const bytes = stat && fs.readFileSync(file);
  return {relPath,content:bytes?.toString('utf8') ?? '',mtimeMs:stat?.mtimeMs ?? 0,
    exists:!!stat,sha256:bytes ? sha256(bytes) : '',readOnly:readOnly(relPath.split(/[\\/]/).filter(p=>p!=='.').join('/'))};
}

export function list(root:string, dir:string) {
  const folder = resolveSafeProjectPath(root,dir);
  return fs.existsSync(folder) ? fs.readdirSync(folder,{withFileTypes:true})
    .filter(f => !f.isSymbolicLink() && !sensitive(f.name)) : [];
}
