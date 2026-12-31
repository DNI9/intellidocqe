import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { PdfComparisonError } from '@intellidocqe/application';
import {
  PDF_ENGINE_VERSION,
  createDeterministicPdfComparator,
} from '../src/index.js';

function escapePdfText(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

/** Build a minimal valid PDF 1.4 with one page per entry in `pages`. */
function buildPdf(pages: string[]): Uint8Array {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj(''); // placeholder 1
  const pagesId = addObj(''); // placeholder 2
  const fontId = addObj(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  );
  const pageIds: number[] = [];

  for (const text of pages) {
    const lines = text.split('\n');
    const ops = lines
      .map(
        (line, idx) =>
          `BT /F1 12 Tf 72 ${720 - idx * 16} Td (${escapePdfText(line)}) Tj ET`,
      )
      .join('\n');
    const stream = `${ops}\n`;
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream`,
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let output = '%PDF-1.4\n';
  const offsets: number[] = [0];
  objects.forEach((body, idx) => {
    offsets.push(Buffer.byteLength(output, 'utf8'));
    output += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(output, 'utf8');
  output += `xref\n0 ${objects.length + 1}\n`;
  output += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    output += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(output, 'utf8');
}

function buildEncryptedPdf(): Uint8Array {
  const base = Buffer.from(buildPdf(['Secret'])).toString('utf8');
  // Insert an /Encrypt dict reference in trailer to trigger pdf.js PasswordException.
  const encObj =
    '5 0 obj\n<< /Filter /Standard /V 1 /R 2 /O (abc) /U (def) /P -4 >>\nendobj\n';
  const marker = 'xref\n';
  const idx = base.indexOf(marker);
  const modified =
    base.slice(0, idx) +
    encObj +
    base.slice(idx).replace('/Root 1 0 R', '/Root 1 0 R /Encrypt 5 0 R');
  return Buffer.from(modified, 'utf8');
}

const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

it('matches identical PDFs deterministically with repeatable report hashes', async () => {
  const comparator = createDeterministicPdfComparator();
  const pdf = buildPdf(['Policy Schedule', 'Coverage: Active']);
  const first = await comparator.compare(pdf, pdf, { ignoreWhitespace: false });
  const second = await comparator.compare(pdf, pdf, {
    ignoreWhitespace: false,
  });
  expect(first.verdict).toBe('match');
  expect(first.engineVersion).toBe(PDF_ENGINE_VERSION);
  expect(first.findings).toEqual([]);
  expect(sha256(first.reportJson)).toBe(sha256(second.reportJson));
});

it('detects text mismatches and respects ignoreWhitespace setting', async () => {
  const comparator = createDeterministicPdfComparator();
  const golden = buildPdf(['Hello\nWorld']);
  const singleLine = buildPdf(['Hello World']);
  const changed = buildPdf(['Hello Mars']);

  const strict = await comparator.compare(golden, singleLine, {
    ignoreWhitespace: false,
  });
  expect(strict.verdict).toBe('mismatch');
  expect(strict.findings[0]).toMatchObject({
    pageNo: 1,
    category: 'text_mismatch',
    severity: 'error',
  });

  const relaxed = await comparator.compare(golden, singleLine, {
    ignoreWhitespace: true,
  });
  expect(relaxed.verdict).toBe('match');

  const diff = await comparator.compare(golden, changed, {
    ignoreWhitespace: true,
  });
  expect(diff.verdict).toBe('mismatch');
  expect(diff.summary).toMatchObject({ differentPages: [1] });
});

it('detects page count mismatches and bounds findings count', async () => {
  const comparator = createDeterministicPdfComparator({ maxFindings: 2 });
  const golden = buildPdf(['Page 1', 'Page 2', 'Page 3']);
  const generated = buildPdf(['Page A', 'Page B']);
  const result = await comparator.compare(golden, generated, {
    ignoreWhitespace: false,
  });
  expect(result.verdict).toBe('mismatch');
  expect(result.findings).toHaveLength(2);
  expect(result.findings.some((f) => f.category === 'page_count')).toBe(true);
  expect(result.findings.some((f) => f.category === 'truncated')).toBe(true);
  expect(result.summary).toMatchObject({
    goldenPageCount: 3,
    generatedPageCount: 2,
    truncated: true,
  });
});

it('rejects corrupt, encrypted, and oversized-page-count PDFs explicitly', async () => {
  const comparator = createDeterministicPdfComparator({ maxPages: 2 });
  const valid = buildPdf(['ok']);
  await expect(
    comparator.compare(valid, Buffer.from('%PDF-1.4\ngarbage'), {
      ignoreWhitespace: false,
    }),
  ).rejects.toMatchObject({
    name: 'PdfComparisonError',
    code: 'INVALID_PDF',
  });
  await expect(
    comparator.compare(valid, Buffer.from('not-a-pdf'), {
      ignoreWhitespace: false,
    }),
  ).rejects.toBeInstanceOf(PdfComparisonError);
  await expect(
    comparator.compare(valid, buildEncryptedPdf(), {
      ignoreWhitespace: false,
    }),
  ).rejects.toMatchObject({
    code: 'ENCRYPTED_PDF',
  });
  await expect(
    comparator.compare(valid, buildPdf(['1', '2', '3']), {
      ignoreWhitespace: false,
    }),
  ).rejects.toMatchObject({
    code: 'PAGE_LIMIT_EXCEEDED',
  });
});
