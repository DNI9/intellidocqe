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

export type ApiConfig = z.infer<typeof api>;
export type WorkerConfig = z.infer<typeof common>;

export function loadEnvironment(): void {
  const path = resolve(
    fileURLToPath(new URL('../../../', import.meta.url)),
    '.env',
  );
  if (existsSync(path)) process.loadEnvFile(path);
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return api.parse(env);
}

export function loadWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
): WorkerConfig {
  return common.parse(env);
}
