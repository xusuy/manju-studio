import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_HOST = '127.0.0.1';
export const SERVER_PORT = Number(process.env.PORT) || 3817;
export const STUDIO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const WORKSPACE_ROOT = process.env.MANJU_WORKSPACE_ROOT
  ? path.resolve(process.env.MANJU_WORKSPACE_ROOT) : path.resolve(STUDIO_ROOT, '..');
export const DATA_ROOT = process.env.MANJU_DATA_ROOT
  ? path.resolve(process.env.MANJU_DATA_ROOT) : path.join(STUDIO_ROOT, '.data');
