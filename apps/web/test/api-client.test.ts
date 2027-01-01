import { describe, expect, it } from 'vitest';
import { buildQuery, parseErrorPayload } from '../src/api/client.js';

describe('web API client helpers', () => {
  it('omits empty, null, and undefined query parameters', () => {
    expect(
      buildQuery({
        environment: 'qa',
        nodeId: '',
        cursor: undefined,
        limit: 20,
        includeArchived: false,
      }),
    ).toBe('?environment=qa&limit=20&includeArchived=false');
    expect(buildQuery({ a: undefined, b: '' })).toBe('');
  });

  it('normalizes problem+json, code, error, and plain error payloads', () => {
    const problem = parseErrorPayload(
      503,
      'Service Unavailable',
      JSON.stringify({
        type: 'about:blank',
        title: 'Service Unavailable',
        status: 503,
        code: 'DB_DOWN',
        requestId: 'req-1',
      }),
    );
    expect(problem.status).toBe(503);
    expect(problem.message).toBe('Service Unavailable (DB_DOWN)');
    expect(problem.code).toBe('DB_DOWN');
    expect(problem.requestId).toBe('req-1');

    const coded = parseErrorPayload(
      409,
      'Conflict',
      JSON.stringify({ code: 'VERSION_CONFLICT' }),
    );
    expect(coded.message).toBe('VERSION CONFLICT');
    expect(coded.code).toBe('VERSION_CONFLICT');

    const msg = parseErrorPayload(
      400,
      'Bad Request',
      JSON.stringify({ error: 'Invalid artifact kind' }),
    );
    expect(msg.message).toBe('Invalid artifact kind');

    const plain = parseErrorPayload(404, 'Not Found', '');
    expect(plain.message).toBe('Not Found');
  });
});
