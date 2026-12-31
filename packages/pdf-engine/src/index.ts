import {
  PdfComparisonError,
  type ComparisonFinding,
  type ComparisonResult,
  type ComparisonSettings,
  type JsonObject,
  type PdfComparatorPort,
} from '@intellidocqe/application';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const PDF_ENGINE_VERSION = 'mvp-text-v1';
const PDF_MAGIC = Buffer.from('%PDF-');
const DEFAULT_MAX_PAGES = 500;
const DEFAULT_MAX_FINDINGS = 500;
const MAX_EXCERPT_CHARS = 500;

export interface PdfComparatorOptions {
  maxPages?: number;
  maxFindings?: number;
}

interface PositionedTextItem {
  str: string;
  x: number;
  y: number;
  hasEOL: boolean;
}

function isTextItem(value: unknown): value is {
  str: string;
  transform: number[];
  hasEOL?: boolean;
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'str' in value &&
    typeof value.str === 'string' &&
    'transform' in value &&
    Array.isArray(value.transform) &&
    value.transform.length >= 6
  );
}

function normalizePageText(text: string, ignoreWhitespace: boolean): string {
  const unified = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  if (ignoreWhitespace) {
    return unified.replaceAll(/\s+/g, ' ').trim();
  }
  return unified;
}

function firstDiffIndex(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i += 1) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) return i;
  }
  return limit;
}

function excerptAround(text: string, index: number): string {
  if (text.length <= MAX_EXCERPT_CHARS) return text;
  const start = Math.max(0, index - Math.floor(MAX_EXCERPT_CHARS / 3));
  return text.slice(start, start + MAX_EXCERPT_CHARS);
}

function extractLines(items: readonly unknown[]): string {
  const positioned: PositionedTextItem[] = [];
  for (const item of items) {
    if (!isTextItem(item)) continue;
    if (item.str.length === 0 && !item.hasEOL) continue;
    const x = Number(item.transform[4] ?? 0);
    const y = Number(item.transform[5] ?? 0);
    positioned.push({
      str: item.str,
      x: Number.isFinite(x) ? Math.round(x * 10) / 10 : 0,
      y: Number.isFinite(y) ? Math.round(y * 2) / 2 : 0,
      hasEOL: Boolean(item.hasEOL),
    });
  }
  // Sort deterministically top-to-bottom (descending PDF y), then left-to-right.
  positioned.sort((a, b) => (a.y !== b.y ? b.y - a.y : a.x - b.x));

  const lines: string[] = [];
  let currentY: number | null = null;
  let lineParts: string[] = [];

  for (const item of positioned) {
    if (currentY !== null && Math.abs(item.y - currentY) > 1.5) {
      lines.push(lineParts.join(''));
      lineParts = [];
    }
    currentY = item.y;
    lineParts.push(item.str);
    if (item.hasEOL) {
      lines.push(lineParts.join(''));
      lineParts = [];
      currentY = null;
    }
  }
  if (lineParts.length > 0) {
    lines.push(lineParts.join(''));
  }
  return lines.join('\n');
}

function classifyPdfError(error: unknown): PdfComparisonError {
  if (error instanceof PdfComparisonError) return error;
  if (typeof error === 'object' && error !== null) {
    const name = 'name' in error ? String(error.name) : '';
    const message = 'message' in error ? String(error.message) : '';
    if (name === 'PasswordException' || /password|encrypted/i.test(message)) {
      return new PdfComparisonError('ENCRYPTED_PDF', 'PDF is encrypted');
    }
  }
  return new PdfComparisonError('INVALID_PDF', 'PDF could not be parsed');
}

async function extractPdfPages(
  bytes: Uint8Array,
  maxPages: number,
  label: string,
): Promise<string[]> {
  if (
    bytes.length < PDF_MAGIC.length ||
    !Buffer.from(bytes.subarray(0, PDF_MAGIC.length)).equals(PDF_MAGIC)
  ) {
    throw new PdfComparisonError('INVALID_PDF', `${label} PDF header invalid`);
  }
  // Copy bytes so pdf.js never detaches caller-owned buffers.
  const copy = new Uint8Array(bytes);
  const loadingTask = getDocument({
    data: copy,
    useSystemFonts: false,
    verbosity: 0,
  });

  try {
    const doc = await loadingTask.promise;
    if (doc.numPages < 1) {
      throw new PdfComparisonError('INVALID_PDF', `${label} PDF has no pages`);
    }
    if (doc.numPages > maxPages) {
      throw new PdfComparisonError(
        'PAGE_LIMIT_EXCEEDED',
        `${label} PDF exceeds max pages (${maxPages})`,
      );
    }
    const pages: string[] = [];
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      pages.push(extractLines(content.items));
      page.cleanup();
    }
    return pages;
  } catch (error) {
    throw classifyPdfError(error);
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

export function createDeterministicPdfComparator(
  options: PdfComparatorOptions = {},
): PdfComparatorPort {
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  const maxFindings = options.maxFindings ?? DEFAULT_MAX_FINDINGS;

  return {
    async compare(
      goldenBytes: Uint8Array,
      generatedBytes: Uint8Array,
      settings: ComparisonSettings,
    ): Promise<ComparisonResult> {
      const goldenPages = await extractPdfPages(
        goldenBytes,
        maxPages,
        'Golden',
      );
      const generatedPages = await extractPdfPages(
        generatedBytes,
        maxPages,
        'Generated',
      );

      const findings: ComparisonFinding[] = [];
      let truncated = false;

      const maxContentFindings = Math.max(0, maxFindings - 1);
      const pushFinding = (finding: Omit<ComparisonFinding, 'sequenceNo'>) => {
        if (truncated || findings.length >= maxContentFindings) {
          truncated = true;
          return;
        }
        findings.push({ sequenceNo: findings.length, ...finding });
      };

      if (goldenPages.length !== generatedPages.length) {
        pushFinding({
          pageNo: null,
          category: 'page_count',
          severity: 'error',
          summary: `Page count mismatch: expected ${goldenPages.length}, got ${generatedPages.length}`,
          details: {
            expectedPages: goldenPages.length,
            actualPages: generatedPages.length,
          },
        });
      }

      const differentPages: number[] = [];
      const maxPageCount = Math.max(goldenPages.length, generatedPages.length);
      for (let i = 0; i < maxPageCount; i += 1) {
        const expected = normalizePageText(
          goldenPages[i] ?? '',
          settings.ignoreWhitespace,
        );
        const actual = normalizePageText(
          generatedPages[i] ?? '',
          settings.ignoreWhitespace,
        );
        if (expected === actual) continue;
        const pageNo = i + 1;
        differentPages.push(pageNo);
        const diffAt = firstDiffIndex(expected, actual);
        pushFinding({
          pageNo,
          category: 'text_mismatch',
          severity: 'error',
          summary: `Text mismatch on page ${pageNo} at offset ${diffAt}`,
          details: {
            diffOffset: diffAt,
            expectedLength: expected.length,
            actualLength: actual.length,
            expectedExcerpt: excerptAround(expected, diffAt),
            actualExcerpt: excerptAround(actual, diffAt),
          },
        });
      }

      if (truncated) {
        findings.push({
          sequenceNo: findings.length,
          pageNo: null,
          category: 'truncated',
          severity: 'info',
          summary: `Additional findings omitted beyond limit (${maxFindings})`,
          details: {
            maxFindings,
            totalDifferentPages: differentPages.length,
          },
        });
      }

      const verdict = findings.some((f) => f.severity === 'error')
        ? 'mismatch'
        : 'match';
      const summary: JsonObject = {
        engineVersion: PDF_ENGINE_VERSION,
        verdict,
        ignoreWhitespace: settings.ignoreWhitespace,
        goldenPageCount: goldenPages.length,
        generatedPageCount: generatedPages.length,
        differentPages,
        findingCount: findings.length,
        truncated,
      };
      // Deterministic report payload (no wall-clock timestamps) so hashes repeat identically.
      const reportJson = JSON.stringify({
        engineVersion: PDF_ENGINE_VERSION,
        verdict,
        settings: { ignoreWhitespace: settings.ignoreWhitespace },
        summary,
        findings,
      });

      return {
        verdict,
        engineVersion: PDF_ENGINE_VERSION,
        summary,
        findings,
        reportJson,
      };
    },
  };
}
