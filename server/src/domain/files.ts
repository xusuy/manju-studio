import fs from 'node:fs';
import { createHash } from 'node:crypto';
import type { FileReadPayload } from '@manju/shared';
import { readOnly, resolveSafeProjectPath, sensitive } from '../security/pathGuard.js';
import { requireInput } from '../errors.js';

const FILE_CACHE_MAX = 600;
const fileCache = new Map<string, { mtimeMs: number; size: number; content: string; sha256: string }>();

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export function readFile(root:string, relPath:string): FileReadPayload {
  const file = resolveSafeProjectPath(root,relPath);
  const stat = fs.statSync(file,{throwIfNoEntry:false});
  requireInput(!stat || stat.isFile(), '需要文件路径');
  const ro = readOnly(relPath.split(/[\\/]/).filter(p=>p!=='.').join('/'));
  if (!stat) {
    fileCache.delete(file);
    return {relPath,content:'',mtimeMs:0,exists:false,sha256:'',readOnly:ro};
  }
  const cached = fileCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return {relPath,content:cached.content,mtimeMs:stat.mtimeMs,exists:true,sha256:cached.sha256,readOnly:ro};
  }
  const bytes = fs.readFileSync(file);
  const content = bytes.toString('utf8');
  const hash = sha256(bytes);
  if (fileCache.size >= FILE_CACHE_MAX) {
    const firstKey = fileCache.keys().next().value;
    if (firstKey !== undefined) fileCache.delete(firstKey);
  }
  fileCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, content, sha256: hash });
  return {relPath,content,mtimeMs:stat.mtimeMs,exists:true,sha256:hash,readOnly:ro};
}

export function list(root:string, dir:string) {
  const folder = resolveSafeProjectPath(root,dir);
  return fs.existsSync(folder) ? fs.readdirSync(folder,{withFileTypes:true})
    .filter(f => !f.isSymbolicLink() && !sensitive(f.name)) : [];
}
