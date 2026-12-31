import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const common = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

const api = common.extend({
  SHUTDOWN_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60000)
    .default(10000),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().optional(),
  LOCAL_DOCUMENT_API_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  DOCUMENT_SOURCE: z.enum(['local']).default('local'),
  LOCAL_DOCUMENT_DIR: z.string().min(1).default('./local-documents'),
  MAX_DOCUMENT_SIZE_MB: z.coerce.number().int().min(1).max(100).default(10),
  ARTIFACT_STORAGE_DIR: z.string().min(1).optional(),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(
      z.array(
        z.url().refine((value) => {
          const url = new URL(value);
          return (
            (url.protocol === 'http:' || url.protocol === 'https:') &&
            value === url.origin
          );
        }, 'CORS entries must be exact HTTP(S) origins without paths or credentials'),
      ),
    ),
});

const worker = common.extend({
  DATABASE_URL: z.string().optional(),
  LOCAL_DOCUMENT_DIR: z.string().min(1).optional(),
  ARTIFACT_STORAGE_DIR: z.string().min(1).optional(),
  MAX_DOCUMENT_SIZE_MB: z.coerce.number().int().min(1).max(100).default(10),
  SHUTDOWN_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60000)
    .default(10000),
  WORKER_ID: z.string().min(1).max(128).optional(),
  WORKER_POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(50)
    .max(60000)
    .default(1000),
  WORKER_MAX_POLL_BACKOFF_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(300000)
    .default(30000),
  WORKER_LEASE_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(1),
  WORKER_MAX_CRASH_ATTEMPTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(10),
});

export type ApiConfig = z.infer<typeof api>;
export type WorkerConfig = z.infer<typeof worker>;

export function loadEnvironment(): void {
  const path = resolve(
    fileURLToPath(new URL('../../../', import.meta.url)),
    '.env',
  );
  if (existsSync(path)) process.loadEnvFile(path);
}

export function isLoopbackHost(host: string): boolean {
  return ['127.0.0.1', '::1', 'localhost'].includes(host);
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const config = api.parse(env);
  if (config.LOCAL_DOCUMENT_API_ENABLED) {
    if (config.NODE_ENV === 'production') {
      throw new Error('Local document API cannot be enabled in production');
    }
    if (!isLoopbackHost(config.HOST)) {
      throw new Error('Local document API requires a loopback HOST');
    }
  }
  if (config.ARTIFACT_STORAGE_DIR !== undefined) {
    if (config.NODE_ENV === 'production') {
      throw new Error(
        'Local artifact storage cannot be enabled in production without authenticated storage',
      );
    }
    if (!isLoopbackHost(config.HOST)) {
      throw new Error('Local artifact storage requires a loopback HOST');
    }
  }
  return config;
}

export function loadWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
): WorkerConfig {
  return worker.parse(env);
}
