import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const target =
  (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process?.env?.['VITE_API_PROXY_TARGET'] ?? 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/health': target,
      '/ready': target,
      '/api': target,
      '/openapi.json': target,
      '/docs': target,
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: {
      '/health': target,
      '/ready': target,
      '/api': target,
      '/openapi.json': target,
      '/docs': target,
    },
  },
});
