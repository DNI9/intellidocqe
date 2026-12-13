import { describe, expect, it } from 'vitest';
import { readDatabaseUrl } from '../src/config.js';

describe('readDatabaseUrl', () => {
  it('accepts a PostgreSQL URL with an encoded password', () => {
    const url =
      'postgresql://dev:local%40example@127.0.0.1:5433/intellidocqe_dev';
    expect(readDatabaseUrl(` ${url} `)).toBe(url);
  });

  it('rejects missing or malformed configuration without exposing it', () => {
    expect(() => readDatabaseUrl(undefined)).toThrow('Set DATABASE_URL');
    for (const invalid of [
      'not a URL',
      'https://host/db',
      'postgres://host/',
    ]) {
      expect(() => readDatabaseUrl(invalid)).toThrow(
        'DATABASE_URL must be a PostgreSQL URL with a host and database name',
      );
    }
  });
});
