import { describe, expect, it } from 'vitest';
import { loadApiConfig, loadWorkerConfig } from '../src/index.js';
describe('configuration', () => {
  it('has safe startup defaults', () => {
    expect(loadApiConfig({}).PORT).toBe(3000);
    expect(loadWorkerConfig({}).LOG_LEVEL).toBe('info');
  });
  it('rejects invalid values', () => {
    expect(() => loadApiConfig({ PORT: '0' })).toThrow();
    expect(() => loadWorkerConfig({ LOG_LEVEL: 'invalid' })).toThrow();
  });
  it('parses allow-listed origins', () => {
    expect(
      loadApiConfig({ CORS_ORIGINS: 'https://example.com' }).CORS_ORIGINS,
    ).toEqual(['https://example.com']);
  });
});

it('rejects non-origin CORS entries', () => {
  for (const origin of [
    'https://example.com/path',
    'https://user:pass@example.com',
    'file:///tmp',
    'https://example.com/',
  ]) {
    expect(() => loadApiConfig({ CORS_ORIGINS: origin })).toThrow();
  }
});

it('validates shutdown deadline and worker tuning defaults', () => {
  expect(() => loadApiConfig({ SHUTDOWN_TIMEOUT_MS: 'invalid' })).toThrow();
  expect(() => loadWorkerConfig({ SHUTDOWN_TIMEOUT_MS: 'invalid' })).toThrow();
  const defaults = loadWorkerConfig({});
  expect(defaults.WORKER_LEASE_SECONDS).toBe(60);
  expect(defaults.WORKER_POLL_INTERVAL_MS).toBe(1000);
  expect(defaults.WORKER_CONCURRENCY).toBe(1);
  expect(defaults.DATABASE_URL).toBeUndefined();
});

it('restricts local artifact storage to non-production loopback mode', () => {
  expect(
    loadApiConfig({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      ARTIFACT_STORAGE_DIR: './artifacts',
    }).ARTIFACT_STORAGE_DIR,
  ).toBe('./artifacts');
  expect(() =>
    loadApiConfig({
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      ARTIFACT_STORAGE_DIR: './artifacts',
    }),
  ).toThrow();
  expect(() =>
    loadApiConfig({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      ARTIFACT_STORAGE_DIR: './artifacts',
    }),
  ).toThrow('loopback HOST');
});
