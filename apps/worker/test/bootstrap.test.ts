import { expect, it, vi } from 'vitest';
import { loadWorkerConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { startWorker } from '../src/bootstrap.js';

it('releases its idle timer and stops idempotently', () => {
  vi.useFakeTimers();
  const worker = startWorker(
    loadWorkerConfig({}),
    createLogger('test', 'silent'),
  );
  try {
    expect(vi.getTimerCount()).toBe(1);
    worker.stop();
    worker.stop();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    worker.stop();
    vi.useRealTimers();
  }
});
