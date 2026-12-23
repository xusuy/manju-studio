import fs from 'node:fs';
import path from 'node:path';
import { ApiError, found } from '../errors.js';

const projects = new Map<string, string>();
export function registerProjects(entries: [string, string][]) {
  projects.clear();
  for (const [id, root] of entries) projects.set(id, root);
}
export const projectRoot = (id: string) => found(projects.get(id));
export const sensitive = (name: string) => /^(?:\.env(?:\..+)?|\.git)$|\.(key|pem)$/i.test(name);
export const readOnly = (rel: string) => /^(规则库(?:[\\/]|$)|AGENTS\.md$)/i.test(rel);

function forbidden(): never {
  throw new ApiError(403, 'PATH_FORBIDDEN', '不允许访问该路径');
}

export function checkSegment(name: string) {
  if (sensitive(name)) throw new ApiError(403, 'SENSITIVE_FILE_BLOCKED', '敏感文件禁止访问');
  if (!name || /[\x00-\x1f\x7f<>:"/\\|?*]|[. ]$/.test(name) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(name)) forbidden();
}

export function resolveSafeProjectPath(root: string, rel: string, { forWrite = false } = {}) {
  const parts = rel.split(/[\\/]/).filter(part=>part!=='.');
  if (!parts.length) forbidden();
  parts.forEach(checkSegment);
  if (fs.lstatSync(root).isSymbolicLink()) forbidden();
  const base = fs.realpathSync.native(root);
  let parent = base;
  let i = 0;
  for (; i < parts.length; i++) {
    const candidate = path.join(parent, parts[i]);
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) forbidden();
    parent = candidate;
  }
  const real = fs.realpathSync.native(parent);
  const relative = path.relative(base,real);
  if (relative === '..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative)) forbidden();
  if (relative) relative.split(path.sep).forEach(checkSegment);
  const target = path.join(real,...parts.slice(i));
  if (forWrite && (readOnly(parts.join('/')) || readOnly(path.relative(base,target)))) {
    throw new ApiError(403, 'RULE_LIBRARY_READONLY', '规则库和 AGENTS.md 只读');
  }
  return target;
}
