const queues = new Map<string, Promise<void>>();

export async function withProjectLock<T>(id: string, action: () => T | Promise<T>): Promise<T> {
  const previous = queues.get(id);
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  queues.set(id, current);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (queues.get(id) === current) queues.delete(id);
  }
}
