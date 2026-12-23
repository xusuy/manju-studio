import type { RequestHandler } from 'express';
import { SERVER_PORT } from '../config.js';
import { ApiError } from '../errors.js';

const origins = new Set([3818, 3817, SERVER_PORT].flatMap(port =>
  ['localhost', '127.0.0.1'].map(host => `http://` + host + ':' + port)));

export const localOriginGuard: RequestHandler = (req, _res, next) => {
  const { host, origin, referer } = req.headers;
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host ?? '') ||
      (write && ((origin !== undefined && !origins.has(origin)) ||
      (referer !== undefined && !origins.has(URL.parse(referer)?.origin ?? ''))))) {
    throw new ApiError(403, 'FORBIDDEN_ORIGIN', '仅允许本机访问');
  }
  next();
};
