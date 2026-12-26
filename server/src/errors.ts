import type { ErrorCode } from '@manju/shared';

export class ApiError extends Error {
  constructor(public status: number, public code: ErrorCode, message: string) {
    super(message);
  }
}

export function requireInput(valid: unknown, message = '请求参数不正确'): asserts valid {
  if (!valid) throw new ApiError(400, 'BAD_REQUEST', message);
}

export function found<T>(value: T | undefined, message = '未找到指定资源'): T {
  if (value === undefined) throw new ApiError(404, 'NOT_FOUND', message);
  return value;
}
