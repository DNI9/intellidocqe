import { describe, expect, it } from 'vitest';
import { buildQuery, parseErrorPayload } from '../src/api/client.js';
import {
  humanizeSetting,
  parseReportDiffs,
  slugifyKey,
} from '../src/lib/format.js';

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

describe('web formatting helpers', () => {
  it('derives clean keys from human names', () => {
    expect(slugifyKey('Monthly Invoice PDF')).toBe('monthly-invoice-pdf');
    expect(
      slugifyKey('Payments PDF Suite!', { separator: '_', uppercase: true }),
    ).toBe('PAYMENTS_PDF_SUITE');
    expect(slugifyKey('   ')).toBe('');
  });

  it('humanizes comparison settings into plain labels', () => {
    expect(humanizeSetting('ignoreWhitespace', false)).toEqual({
      label: 'Ignore whitespace',
      value: 'No',
    });
    expect(humanizeSetting('ignoreWhitespace', true)).toEqual({
      label: 'Ignore whitespace',
      value: 'Yes',
    });
  });

  it('extracts Expected vs Actual excerpts from report JSON safely', () => {
    const parsed = parseReportDiffs(
      JSON.stringify({
        findings: [
          {
            sequenceNo: 0,
            pageNo: 1,
            severity: 'error',
            category: 'text_mismatch',
            summary: 'Text mismatch on page 1',
            details: {
              expectedExcerpt: 'Total Due: $125.00',
              actualExcerpt: 'Total Due: $199.00',
            },
          },
        ],
      }),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.expectedExcerpt).toBe('Total Due: $125.00');
    expect(parsed[0]?.actualExcerpt).toBe('Total Due: $199.00');
    expect(parseReportDiffs('not-json')).toEqual([]);
  });

  it('humanizes execution events and document operations into plain language', async () => {
    const { humanizeEvent, humanizeOperation } =
      await import('../src/lib/format.js');
    expect(humanizeEvent('workflow.triggered')).toBe('Test run triggered');
    expect(humanizeEvent('document.submitted')).toBe(
      'Document generation requested',
    );
    expect(humanizeEvent('document.waiting')).toBe('Waiting for generated PDF');
    expect(
      humanizeEvent('document.waiting', { reason: 'source_unavailable' }),
    ).toBe('Waiting for document service to respond');
    expect(humanizeEvent('comparison.completed', { verdict: 'match' })).toBe(
      'Comparison finished — Matched',
    );
    expect(humanizeEvent('comparison.completed', { verdict: 'mismatch' })).toBe(
      'Comparison finished — Differences found',
    );
    expect(
      humanizeEvent('comparison.failed', { failureCode: 'INVALID_PDF' }),
    ).toBe('Comparison failed (invalid pdf)');
    expect(humanizeOperation('submit')).toBe('Request PDF');
    expect(humanizeOperation('poll')).toBe('Check status');
    expect(humanizeOperation('retrieve')).toBe('Download PDF');
  });
});
