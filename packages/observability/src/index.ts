import pino from 'pino';
export type { Logger } from 'pino';
export function createLogger(service: string, level = 'info') {
  return pino({
    name: service,
    level,
    redact: ['req.headers.authorization', 'req.headers.cookie'],
  });
}
