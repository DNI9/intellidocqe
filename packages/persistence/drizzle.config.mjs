import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { defineConfig } from 'drizzle-kit';
import { readDatabaseUrl } from './dist/config.js';

const envFile = new URL('../../.env', import.meta.url);
if (existsSync(envFile)) loadEnvFile(envFile);

export default defineConfig({
  dialect: 'postgresql',
  schema: './dist/schema.js',
  out: './drizzle',
  schemaFilter: ['intellidocqe'],
  dbCredentials: { url: readDatabaseUrl(process.env.DATABASE_URL) },
});
