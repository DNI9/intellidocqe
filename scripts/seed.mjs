import assert from 'node:assert/strict';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

/**
 * Repeatable development seed script for IntelliDocQE.
 *
 * Uses the running HTTP API (no direct DB access) to populate a realistic
 * 3-level insurance hierarchy, linked automation tags, versioned approved PDFs,
 * multi-page/text-diff sample PDFs on disk, and completed runs so the dashboard
 * is immediately populated and ready for manual POST /api/v1/triggers testing.
 *
 * Usage:
 *   npm run seed
 *   npm run seed -- --with-waiting   # Also leave 1 live run waiting for its PDF
 *   npm run seed -- --no-runs        # Seed only catalog, approved PDFs, and sample files
 *   npm run seed -- --fresh          # Seed a brand-new project with a timestamp suffix
 */

const apiBase = (process.env.API_URL ?? 'http://127.0.0.1:3000').replace(
  /\/+$/,
  '',
);
const webBase = (process.env.WEB_URL ?? 'http://127.0.0.1:5173').replace(
  /\/+$/,
  '',
);
const localDocDir = resolve(
  process.env.LOCAL_DOCUMENT_DIR ?? './local-documents',
);
const seedPdfDir = resolve(process.env.SEED_PDF_DIR ?? './seed-pdfs');
const pollTimeoutMs = Number(process.env.WORKFLOW_TIMEOUT_MS ?? 45_000);

const args = new Set(process.argv.slice(2));
const fresh = args.has('--fresh');
const noRuns = args.has('--no-runs');
const withWaiting = args.has('--with-waiting');

const baseKey = process.env.SEED_PROJECT_KEY ?? 'INSURANCE_DEMO';
const suffix = fresh ? `_${Date.now()}` : '';
const projectKey = `${baseKey}${suffix}`;
const projectName = fresh
  ? `Insurance PDF Suite (${suffix.slice(1)})`
  : 'Insurance PDF Suite';
const framework = 'cucumber-jvm';
const repository = 'acme/insurance-qe-tests';
const tagSuffix = fresh ? `_${suffix.slice(1)}` : '';

function escapePdfText(text) {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

/** Builds a valid single- or multi-page PDF document (array of pages of lines). */
function buildPdf(pages) {
  const pageCount = pages.length;
  // Object IDs: 1=Catalog, 2=Pages, 3=FontRegular, 4=FontBold, then (Page, Contents) per page.
  const pageObjIds = [];
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '', // placeholder for /Pages
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];

  for (let p = 0; p < pageCount; p += 1) {
    const lines = pages[p];
    const pageId = objs.length + 1;
    const contentId = pageId + 1;
    pageObjIds.push(`${pageId} 0 R`);

    const ops = lines
      .map((line, idx) => {
        const font = idx === 0 ? '/F2' : '/F1';
        const size = idx === 0 ? 15 : 11;
        const y = 740 - idx * 20;
        return `BT ${font} ${size} Tf 64 ${y} Td (${escapePdfText(line)}) Tj ET`;
      })
      .join('\n');

    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    objs.push(
      `<< /Length ${Buffer.byteLength(ops, 'utf8')} >>\nstream\n${ops}\nendstream`,
    );
  }

  objs[1] = `<< /Type /Pages /Kids [${pageObjIds.join(' ')}] /Count ${pageCount} >>`;

  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objs.length; i += 1) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

function buildSamplePdfs() {
  const decV1 = buildPdf([
    [
      'Auto Policy Declarations - v1',
      'Policy Number: AUT-2027-4410',
      'Named Insured: Jordan Patel',
      'Effective: 2027-01-01 to 2027-07-01',
      'Vehicle: 2024 Honda Civic Touring',
    ],
    [
      'Coverage Summary - Page 2',
      'Bodily Injury: $100,000 / $300,000',
      'Collision Deductible: $500.00',
      'Comprehensive Deductible: $250.00',
      'Six-Month Premium: $612.00',
    ],
  ]);

  const decV2 = buildPdf([
    [
      'Auto Policy Declarations - v2',
      'Policy Number: AUT-2027-4410',
      'Named Insured: Jordan Patel',
      'Effective: 2027-01-01 to 2027-07-01',
      'Vehicle: 2024 Honda Civic Touring',
    ],
    [
      'Coverage Summary - Page 2',
      'Bodily Injury: $250,000 / $500,000',
      'Collision Deductible: $500.00',
      'Comprehensive Deductible: $250.00',
      'Six-Month Premium: $648.00',
    ],
  ]);

  const decMismatch = buildPdf([
    [
      'Auto Policy Declarations - v2',
      'Policy Number: AUT-2027-4410',
      'Named Insured: Jordan Patel',
      'Effective: 2027-01-01 to 2027-07-01',
      'Vehicle: 2024 Honda Civic Touring',
    ],
    [
      'Coverage Summary - Page 2',
      'Bodily Injury: $250,000 / $500,000',
      'Collision Deductible: $1,000.00',
      'Comprehensive Deductible: $250.00',
      'Six-Month Premium: $724.00',
    ],
  ]);

  const idCardV1 = buildPdf([
    [
      'Auto Insurance Identification Card',
      'Policy Number: AUT-2027-4410',
      'Insured: Jordan Patel',
      'VIN: 2HGFE2F59RH001234',
      'State: California - Valid Through 2027-07-01',
    ],
  ]);

  const invoiceV1 = buildPdf([
    [
      'Monthly Billing Invoice #1001',
      'Account: ACME-88210',
      'Customer: Acme Corp',
      'Billing Period: January 2027',
      'Due Date: 2027-01-25',
      'Total Due: $125.00',
    ],
  ]);

  const invoiceMismatch = buildPdf([
    [
      'Monthly Billing Invoice #1001',
      'Account: ACME-88210',
      'Customer: Acme Corp',
      'Billing Period: January 2027',
      'Due Date: 2027-01-28',
      'Total Due: $199.50',
    ],
  ]);

  const renewalV1 = buildPdf([
    [
      'Homeowners Renewal Notice',
      'Policy Number: HOM-2027-9042',
      'Insured: Maya Lin',
      'Property: 742 Evergreen Terrace',
      'Dwelling Limit: $450,000',
      'Annual Renewal Premium: $1,420.00',
    ],
  ]);

  const renewalPageMismatch = buildPdf([
    [
      'Homeowners Renewal Notice',
      'Policy Number: HOM-2027-9042',
      'Insured: Maya Lin',
      'Property: 742 Evergreen Terrace',
      'Dwelling Limit: $450,000',
      'Annual Renewal Premium: $1,420.00',
    ],
    [
      'Supplemental Wildfire Endorsement',
      'This additional page should not appear on standard renewals.',
    ],
  ]);

  return {
    'policy-dec-v1.pdf': decV1,
    'policy-dec-v2.pdf': decV2,
    'policy-dec-match.pdf': decV2,
    'policy-dec-mismatch.pdf': decMismatch,
    'id-card-v1.pdf': idCardV1,
    'id-card-match.pdf': idCardV1,
    'billing-invoice-v1.pdf': invoiceV1,
    'billing-invoice-match.pdf': invoiceV1,
    'billing-invoice-mismatch.pdf': invoiceMismatch,
    'renewal-notice-v1.pdf': renewalV1,
    'renewal-notice-match.pdf': renewalV1,
    'renewal-notice-page-count-mismatch.pdf': renewalPageMismatch,
    'corrupt-sample.pdf': Buffer.from(
      'This is intentionally not a valid PDF.\n',
      'utf8',
    ),
  };
}

async function httpJson(url, init = {}) {
  const headers = {
    ...(init.body && typeof init.body === 'string'
      ? { 'content-type': 'application/json' }
      : {}),
    ...init.headers,
  };
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, text };
}

async function publishPdfAtomically(docId, bytes) {
  await mkdir(localDocDir, { recursive: true });
  const tmpPath = join(localDocDir, `${docId}.pdf.tmp`);
  const finalPath = join(localDocDir, `${docId}.pdf`);
  await writeFile(tmpPath, bytes);
  await rename(tmpPath, finalPath);
  return finalPath;
}

async function ensureProject() {
  const list = await httpJson(`${apiBase}/api/v1/mvp/projects`);
  assert.equal(list.status, 200, `GET projects failed: ${list.text}`);
  const found = list.json.find((p) => p.project_key === projectKey);
  if (found) return found;

  const created = await httpJson(`${apiBase}/api/v1/mvp/projects`, {
    method: 'POST',
    body: JSON.stringify({ project_key: projectKey, name: projectName }),
  });
  assert.equal(created.status, 201, `Create project failed: ${created.text}`);
  return created.json;
}

async function ensureNodeType(projectId, typeKey, label, depth) {
  const list = await httpJson(
    `${apiBase}/api/v1/mvp/project_node_types?projectId=${encodeURIComponent(projectId)}`,
  );
  assert.equal(list.status, 200, list.text);
  const found = list.json.find((t) => t.type_key === typeKey);
  if (found) return found;

  const created = await httpJson(`${apiBase}/api/v1/mvp/project_node_types`, {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      type_key: typeKey,
      label,
      depth,
    }),
  });
  assert.equal(created.status, 201, created.text);
  return created.json;
}

async function ensureNode(projectId, nodeTypeId, nodeKey, name, parentId) {
  const list = await httpJson(
    `${apiBase}/api/v1/mvp/project_nodes?projectId=${encodeURIComponent(projectId)}`,
  );
  assert.equal(list.status, 200, list.text);
  const found = list.json.find(
    (n) =>
      n.node_key === nodeKey && (n.parent_id ?? null) === (parentId ?? null),
  );
  if (found) return found;

  const body = {
    project_id: projectId,
    node_type_id: nodeTypeId,
    node_key: nodeKey,
    name,
    ...(parentId ? { parent_id: parentId } : {}),
  };
  const created = await httpJson(`${apiBase}/api/v1/mvp/project_nodes`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  assert.equal(created.status, 201, created.text);
  return created.json;
}

async function ensureTestCase(projectId, nodeId, caseKey, name) {
  const list = await httpJson(
    `${apiBase}/api/v1/mvp/test_cases?projectId=${encodeURIComponent(projectId)}`,
  );
  assert.equal(list.status, 200, list.text);
  const found = list.json.find((c) => c.case_key === caseKey);
  if (found) return found;

  const created = await httpJson(`${apiBase}/api/v1/mvp/test_cases`, {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      node_id: nodeId,
      case_key: caseKey,
      name,
    }),
  });
  assert.equal(created.status, 201, created.text);
  return created.json;
}

let cachedBindings = null;
async function ensureBinding(testCaseId, scenarioKey, tag) {
  if (!cachedBindings) {
    const list = await httpJson(`${apiBase}/api/v1/mvp/automation_bindings`);
    assert.equal(list.status, 200, list.text);
    cachedBindings = list.json;
  }
  const existing = cachedBindings.find(
    (b) =>
      b.framework === framework && b.repository === repository && b.tag === tag,
  );
  if (existing) return existing;

  const created = await httpJson(`${apiBase}/api/v1/mvp/automation_bindings`, {
    method: 'POST',
    body: JSON.stringify({
      test_case_id: testCaseId,
      framework,
      repository,
      scenario_key: scenarioKey,
      tag,
    }),
  });
  assert.equal(created.status, 201, created.text);
  cachedBindings.push(created.json);
  return created.json;
}

function formatError(err) {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause;
  if (cause && typeof cause === 'object') {
    const code = 'code' in cause ? String(cause.code) : '';
    const msg = 'message' in cause ? String(cause.message) : '';
    const detail = [code, msg].filter(Boolean).join(': ');
    if (detail) return `${err.message} (${detail})`;
  }
  return err.message;
}

async function ensureBaselineWithVersions(
  projectId,
  documentType,
  name,
  versionFiles,
) {
  const list = await httpJson(
    `${apiBase}/api/v1/baselines?projectId=${encodeURIComponent(projectId)}&documentType=${encodeURIComponent(documentType)}`,
  );
  assert.equal(list.status, 200, list.text);
  let baseline = list.json.items.find((b) => !b.archivedAt);

  if (!baseline) {
    const created = await httpJson(`${apiBase}/api/v1/baselines`, {
      method: 'POST',
      body: JSON.stringify({ projectId, documentType, name }),
    });
    assert.equal(created.status, 201, created.text);
    baseline = created.json;
  }

  const versionsRes = await httpJson(
    `${apiBase}/api/v1/baselines/${baseline.id}/versions`,
  );
  assert.equal(versionsRes.status, 200, versionsRes.text);
  const existingVersions = new Map(
    versionsRes.json.items.map((v) => [v.version, v]),
  );

  const versionIds = [];
  for (let i = 0; i < versionFiles.length; i += 1) {
    const versionNo = i + 1;
    const existing = existingVersions.get(versionNo);
    if (existing) {
      versionIds.push(existing.id);
      continue;
    }
    const uploaded = await httpJson(
      `${apiBase}/api/v1/baselines/${baseline.id}/versions/upload?version=${versionNo}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/pdf' },
        body: versionFiles[i],
      },
    );
    assert.equal(uploaded.status, 201, uploaded.text);
    versionIds.push(uploaded.json.version.id);
  }

  return {
    id: baseline.id,
    documentType,
    name,
    latestVersionId: versionIds.at(-1),
    versionCount: versionIds.length,
  };
}

async function waitForComparison(runId) {
  const deadline = Date.now() + pollTimeoutMs;
  let lastTransientError = null;
  let warnedTransient = false;
  while (Date.now() < deadline) {
    try {
      const res = await httpJson(
        `${apiBase}/api/v1/reports/comparisons/${runId}`,
      );
      lastTransientError = null;
      if (res.status === 200) {
        const status = res.json.comparisonStatus;
        if (
          status === 'completed' ||
          status === 'failed' ||
          status === 'timed_out'
        ) {
          return res.json;
        }
      }
    } catch (err) {
      lastTransientError = err;
      if (!warnedTransient) {
        warnedTransient = true;
        console.warn(
          `[seed] Transient error polling ${runId}, retrying: ${formatError(err)}`,
        );
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  const suffix = lastTransientError
    ? ` Last error: ${formatError(lastTransientError)}`
    : '';
  throw new Error(
    `Timed out waiting for comparison ${runId} after ${pollTimeoutMs}ms. Make sure the API and worker are running (npm run dev).${suffix}`,
  );
}

async function main() {
  // 1. Check API readiness
  const ready = await httpJson(`${apiBase}/ready`);
  assert.equal(
    ready.status,
    200,
    `API /ready failed (${ready.status}): ${ready.text}. Start API with "npm run dev" first.`,
  );
  assert.equal(ready.json.status, 'ready', 'API is not ready');
  assert.equal(ready.json.database, 'ok', 'Database is not ready');
  assert.equal(ready.json.storage, 'ok', 'Artifact storage is not ready');

  // 2. Write sample PDFs into ./seed-pdfs/
  const pdfs = buildSamplePdfs();
  await mkdir(seedPdfDir, { recursive: true });
  for (const [filename, bytes] of Object.entries(pdfs)) {
    await writeFile(join(seedPdfDir, filename), bytes);
  }
  const relPdfDir = relative(process.cwd(), seedPdfDir) || '.';
  const relDocDir = relative(process.cwd(), localDocDir) || '.';
  console.log(
    `[seed] Wrote ${Object.keys(pdfs).length} sample PDFs to ${relPdfDir}/`,
  );

  // 3. Seed project hierarchy (LOB -> Transaction -> Feature)
  const project = await ensureProject();
  const projectId = project.id;

  const lobType = await ensureNodeType(projectId, 'lob', 'LOB', 1);
  const txType = await ensureNodeType(
    projectId,
    'transaction',
    'Transaction',
    2,
  );
  const featureType = await ensureNodeType(projectId, 'feature', 'Feature', 3);

  const autoLob = await ensureNode(
    projectId,
    lobType.id,
    'auto',
    'Auto Insurance',
  );
  const homeLob = await ensureNode(
    projectId,
    lobType.id,
    'home',
    'Homeowners Insurance',
  );

  const newBizTx = await ensureNode(
    projectId,
    txType.id,
    'new_business',
    'New Business',
    autoLob.id,
  );
  const billingTx = await ensureNode(
    projectId,
    txType.id,
    'billing',
    'Billing & Payments',
    autoLob.id,
  );
  const renewalsTx = await ensureNode(
    projectId,
    txType.id,
    'renewals',
    'Renewals',
    homeLob.id,
  );

  const decFeature = await ensureNode(
    projectId,
    featureType.id,
    'policy_declarations',
    'Policy Declarations',
    newBizTx.id,
  );
  const idCardFeature = await ensureNode(
    projectId,
    featureType.id,
    'id_cards',
    'ID Cards',
    newBizTx.id,
  );
  const invoicesFeature = await ensureNode(
    projectId,
    featureType.id,
    'invoices',
    'Monthly Invoices',
    billingTx.id,
  );
  const noticesFeature = await ensureNode(
    projectId,
    featureType.id,
    'renewal_notices',
    'Renewal Notices',
    renewalsTx.id,
  );

  // 4. Seed test cases and linked automation tags
  const caseDefs = [
    {
      nodeId: decFeature.id,
      caseKey: 'TC_AUTO_DEC_PDF',
      name: 'Auto policy declaration matches approved PDF',
      scenarioKey: 'auto.policy_dec.pdf',
      tag: `@auto_policy_dec${tagSuffix}`,
    },
    {
      nodeId: idCardFeature.id,
      caseKey: 'TC_AUTO_ID_CARD',
      name: 'Auto ID card matches approved PDF',
      scenarioKey: 'auto.id_card.pdf',
      tag: `@auto_id_card${tagSuffix}`,
    },
    {
      nodeId: invoicesFeature.id,
      caseKey: 'TC_BILLING_INVOICE',
      name: 'Monthly billing invoice matches approved PDF',
      scenarioKey: 'billing.invoice.pdf',
      tag: `@billing_invoice${tagSuffix}`,
    },
    {
      nodeId: invoicesFeature.id,
      caseKey: 'TC_BILLING_AUTOPAY',
      name: 'AutoPay invoice receipt matches approved PDF',
      scenarioKey: 'billing.autopay.pdf',
      tag: `@billing_autopay${tagSuffix}`,
    },
    {
      nodeId: noticesFeature.id,
      caseKey: 'TC_HOME_RENEWAL',
      name: 'Home renewal notice matches approved PDF',
      scenarioKey: 'home.renewal.pdf',
      tag: `@home_renewal${tagSuffix}`,
    },
    {
      nodeId: noticesFeature.id,
      caseKey: 'TC_HOME_SUMMARY',
      name: 'Home renewal summary page count check',
      scenarioKey: 'home.renewal_summary.pdf',
      tag: `@home_renewal_summary${tagSuffix}`,
    },
  ];

  const cases = {};
  for (const def of caseDefs) {
    const tc = await ensureTestCase(
      projectId,
      def.nodeId,
      def.caseKey,
      def.name,
    );
    await ensureBinding(tc.id, def.scenarioKey, def.tag);
    cases[def.caseKey] = { ...def, id: tc.id };
  }
  console.log(
    `[seed] Ready: project "${projectName}" (${projectKey}), 9 sections, ${caseDefs.length} test cases + tags`,
  );

  // 5. Seed approved PDFs (baselines) with immutable versions
  const baselines = [
    await ensureBaselineWithVersions(
      projectId,
      'policy_dec',
      'Auto Policy Declarations',
      [pdfs['policy-dec-v1.pdf'], pdfs['policy-dec-v2.pdf']],
    ),
    await ensureBaselineWithVersions(projectId, 'id_card', 'Auto ID Card', [
      pdfs['id-card-v1.pdf'],
    ]),
    await ensureBaselineWithVersions(
      projectId,
      'invoice',
      'Monthly Billing Invoice',
      [pdfs['billing-invoice-v1.pdf']],
    ),
    await ensureBaselineWithVersions(
      projectId,
      'renewal_notice',
      'Home Renewal Notice',
      [pdfs['renewal-notice-v1.pdf']],
    ),
  ];
  console.log(
    `[seed] Ready: ${baselines.length} approved PDFs (${baselines.reduce((s, b) => s + b.versionCount, 0)} versions total)`,
  );

  // 6. Seed historical runs via single-call POST /api/v1/triggers
  const runResults = [];
  let waitingSample = null;
  if (!noRuns) {
    const keySlug = projectKey.toLowerCase().replaceAll(/[^a-z0-9-]/g, '-');
    const scenarios = [
      {
        key: 'dec-match-qa',
        tag: cases.TC_AUTO_DEC_PDF.tag,
        environment: 'qa',
        documentType: 'policy_dec',
        exampleKey: 'honda-civic-match',
        pdfFile: 'policy-dec-match.pdf',
        automationStatus: 'passed',
        stepName: 'Generate 2-page auto policy declaration',
        payload: { policyNumber: 'AUT-2027-4410', state: 'CA' },
      },
      {
        key: 'dec-mismatch-stg',
        tag: cases.TC_AUTO_DEC_PDF.tag,
        environment: 'staging',
        documentType: 'policy_dec',
        exampleKey: 'honda-civic-rate-diff',
        pdfFile: 'policy-dec-mismatch.pdf',
        automationStatus: 'passed',
        stepName: 'Generate 2-page auto policy declaration',
        payload: { policyNumber: 'AUT-2027-4410', state: 'CA' },
      },
      {
        key: 'id-match-qa',
        tag: cases.TC_AUTO_ID_CARD.tag,
        environment: 'qa',
        documentType: 'id_card',
        exampleKey: 'california-id-card',
        pdfFile: 'id-card-match.pdf',
        automationStatus: 'passed',
        stepName: 'Generate auto ID card PDF',
        payload: { vin: '2HGFE2F59RH001234', state: 'CA' },
      },
      {
        key: 'id-match-prod',
        tag: cases.TC_AUTO_ID_CARD.tag,
        environment: 'prod',
        documentType: 'id_card',
        exampleKey: 'california-smoke',
        pdfFile: 'id-card-match.pdf',
        automationStatus: 'passed',
        stepName: 'Generate auto ID card PDF',
        payload: { vin: '2HGFE2F59RH001234', state: 'CA' },
      },
      {
        key: 'inv-match-qa',
        tag: cases.TC_BILLING_INVOICE.tag,
        environment: 'qa',
        documentType: 'invoice',
        exampleKey: 'jan-invoice-match',
        pdfFile: 'billing-invoice-match.pdf',
        automationStatus: 'passed',
        stepName: 'Trigger monthly billing invoice',
        payload: { accountId: 'ACME-88210', invoiceNumber: 'INV-1001' },
      },
      {
        key: 'inv-mismatch-stg',
        tag: cases.TC_BILLING_INVOICE.tag,
        environment: 'staging',
        documentType: 'invoice',
        exampleKey: 'jan-invoice-total-diff',
        pdfFile: 'billing-invoice-mismatch.pdf',
        automationStatus: 'passed',
        stepName: 'Trigger monthly billing invoice',
        payload: { accountId: 'ACME-88210', invoiceNumber: 'INV-1001-STG' },
      },
      {
        key: 'inv-auto-fail-qa',
        tag: cases.TC_BILLING_INVOICE.tag,
        environment: 'qa',
        documentType: 'invoice',
        exampleKey: 'assertion-failed-pdf-ok',
        pdfFile: 'billing-invoice-match.pdf',
        automationStatus: 'failed',
        stepName: 'Assert toast notification after invoice submit',
        payload: { accountId: 'ACME-88210', invoiceNumber: 'INV-1002' },
      },
      {
        key: 'autopay-match-qa',
        tag: cases.TC_BILLING_AUTOPAY.tag,
        environment: 'qa',
        documentType: 'invoice',
        exampleKey: 'autopay-receipt',
        pdfFile: 'billing-invoice-match.pdf',
        automationStatus: 'passed',
        stepName: 'Trigger AutoPay receipt invoice',
        payload: { accountId: 'ACME-88210', autoPay: true },
      },
      {
        key: 'renewal-match-qa',
        tag: cases.TC_HOME_RENEWAL.tag,
        environment: 'qa',
        documentType: 'renewal_notice',
        exampleKey: 'standard-renewal',
        pdfFile: 'renewal-notice-match.pdf',
        automationStatus: 'passed',
        stepName: 'Generate home renewal notice',
        payload: { policyNumber: 'HOM-2027-9042' },
      },
      {
        key: 'renewal-pages-stg',
        tag: cases.TC_HOME_SUMMARY.tag,
        environment: 'staging',
        documentType: 'renewal_notice',
        exampleKey: 'extra-page-mismatch',
        pdfFile: 'renewal-notice-page-count-mismatch.pdf',
        automationStatus: 'passed',
        stepName: 'Generate home renewal summary PDF',
        payload: { policyNumber: 'HOM-2027-9042', includeEndorsement: true },
      },
    ];

    const pendingToWait = [];
    for (const sc of scenarios) {
      const docId = `seed-${keySlug}-${sc.key}`;
      const idemKey = `seed-${keySlug}-${sc.key}`;

      // Pre-publish PDF so worker completes immediately on first poll.
      await publishPdfAtomically(docId, pdfs[sc.pdfFile]);

      const trig = await httpJson(`${apiBase}/api/v1/triggers`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey },
        body: JSON.stringify({
          binding: { framework, repository, tag: sc.tag },
          environment: sc.environment,
          documentType: sc.documentType,
          sourceReference: docId,
          exampleKey: sc.exampleKey,
          automationStatus: sc.automationStatus,
          timeoutSeconds: 120,
          steps: [
            {
              sequenceNo: 1,
              name: sc.stepName,
              status: sc.automationStatus === 'failed' ? 'failed' : 'passed',
              durationMs: 320,
              ...(sc.automationStatus === 'failed'
                ? {
                    errorMessage:
                      'Toast banner assertion timed out (PDF was still generated)',
                  }
                : {}),
            },
          ],
          payload: sc.payload,
        }),
      });
      assert.equal(trig.status === 200 || trig.status === 201, true, trig.text);
      if (!trig.json.reused) {
        pendingToWait.push({ key: sc.key, runId: trig.json.comparisonRunId });
      }
      runResults.push({
        key: sc.key,
        reused: trig.json.reused,
        comparisonRunId: trig.json.comparisonRunId,
        attemptId: trig.json.attemptId,
      });
    }

    if (pendingToWait.length > 0) {
      console.log(
        `[seed] Waiting for worker to process ${pendingToWait.length} seeded runs...`,
      );
      for (const item of pendingToWait) {
        const detail = await waitForComparison(item.runId);
        console.log(
          `  - ${item.key}: status=${detail.comparisonStatus}, verdict=${detail.comparisonVerdict ?? 'none'}, findings=${detail.findingsTotal}`,
        );
      }
    } else {
      console.log(
        `[seed] All ${scenarios.length} historical runs already seeded (idempotent replay).`,
      );
    }

    if (withWaiting) {
      const waitDocId = `seed-waiting-${Date.now()}`;
      const waitTrig = await httpJson(`${apiBase}/api/v1/triggers`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `seed-wait-${Date.now()}` },
        body: JSON.stringify({
          binding: { framework, repository, tag: cases.TC_BILLING_INVOICE.tag },
          environment: 'staging',
          documentType: 'invoice',
          sourceReference: waitDocId,
          exampleKey: 'live-waiting-demo',
          timeoutSeconds: 600,
          payload: { accountId: 'ACME-88210', invoiceNumber: 'INV-LIVE-DEMO' },
        }),
      });
      assert.equal(waitTrig.status, 201, waitTrig.text);
      waitingSample = {
        docId: waitDocId,
        attemptId: waitTrig.json.attemptId,
        comparisonRunId: waitTrig.json.comparisonRunId,
      };
    }
  }

  // 7. Print summary and ready-to-run manual trigger commands
  const invoiceBaseline = baselines.find((b) => b.documentType === 'invoice');
  const summary = await httpJson(
    `${apiBase}/api/v1/reports/projects/${projectId}/summary`,
  );

  console.log('\n=== Seed Complete ===');
  console.log(`Project:      ${projectName} (${projectKey})`);
  console.log(`Project ID:   ${projectId}`);
  console.log(`Sample PDFs:  ${relPdfDir}/`);
  if (summary.status === 200) {
    const a = summary.json.automation;
    const c = summary.json.comparison;
    console.log(
      `Totals:       ${summary.json.testCaseCount} test cases | Tests: ${a.passed} passed, ${a.failed} failed | PDFs: ${c.completed} done (${c.match} matched, ${c.mismatch} with diffs), ${c.queued} queued, ${c.waiting} waiting`,
    );
  }

  console.log('\n=== Dashboard URLs ===');
  console.log(`Overview:      ${webBase}/`);
  console.log(`Test Runs:     ${webBase}/runs`);
  console.log(`Approved PDFs: ${webBase}/baselines`);
  console.log(`Test Cases:    ${webBase}/catalog`);
  console.log(`Scalar Docs:   ${apiBase}/docs`);

  if (waitingSample) {
    console.log('\n=== Live Waiting Run Created ===');
    console.log(`Attempt UI: ${webBase}/attempts/${waitingSample.attemptId}`);
    console.log('Publish its PDF to watch it flip live to Differences found:');
    console.log(
      `  cp ${relPdfDir}/billing-invoice-mismatch.pdf ${relDocDir}/${waitingSample.docId}.pdf.tmp && mv ${relDocDir}/${waitingSample.docId}.pdf.tmp ${relDocDir}/${waitingSample.docId}.pdf`,
    );
  }

  console.log('\n=== Ready-to-Run Manual Trigger Commands ===');
  console.log(
    '# 1. Trigger a live run that WAITS for its PDF (mismatch diff):',
  );
  console.log(`DOC_ID="manual-$(date +%s)"
curl -sS -X POST ${apiBase}/api/v1/triggers \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: $DOC_ID" \\
  -d '{
    "binding": {
      "framework": "${framework}",
      "repository": "${repository}",
      "tag": "${cases.TC_BILLING_INVOICE.tag}"
    },
    "environment": "staging",
    "documentType": "invoice",
    "sourceReference": "'"$DOC_ID"'",
    "exampleKey": "manual-live-diff",
    "timeoutSeconds": 300,
    "payload": { "accountId": "ACME-88210", "invoiceNumber": "INV-MANUAL-1" }
  }' | jq`);
  console.log(
    `\n#    Check Overview/Test Runs (Waiting for PDF = 1), then publish the PDF:`,
  );
  console.log(
    `cp ${relPdfDir}/billing-invoice-mismatch.pdf ${relDocDir}/$DOC_ID.pdf.tmp && mv ${relDocDir}/$DOC_ID.pdf.tmp ${relDocDir}/$DOC_ID.pdf`,
  );

  console.log(
    '\n# 2. Trigger a MATCH run by projectKey + caseKey + explicit baselineVersionId:',
  );
  console.log(`DOC_ID="manual-match-$(date +%s)"
cp ${relPdfDir}/billing-invoice-match.pdf ${relDocDir}/$DOC_ID.pdf.tmp && mv ${relDocDir}/$DOC_ID.pdf.tmp ${relDocDir}/$DOC_ID.pdf
curl -sS -X POST ${apiBase}/api/v1/triggers \\
  -H "Content-Type: application/json" \\
  -d '{
    "projectKey": "${projectKey}",
    "caseKey": "TC_BILLING_INVOICE",
    "baselineVersionId": "${invoiceBaseline.latestVersionId}",
    "environment": "qa",
    "documentType": "invoice",
    "sourceReference": "'"$DOC_ID"'",
    "exampleKey": "manual-match"
  }' | jq`);

  console.log('\n# 3. Test an invalid PDF failure (INVALID_PDF):');
  console.log(`DOC_ID="manual-bad-$(date +%s)"
cp ${relPdfDir}/corrupt-sample.pdf ${relDocDir}/$DOC_ID.pdf.tmp && mv ${relDocDir}/$DOC_ID.pdf.tmp ${relDocDir}/$DOC_ID.pdf
curl -sS -X POST ${apiBase}/api/v1/triggers \\
  -H "Content-Type: application/json" \\
  -d '{
    "projectKey": "${projectKey}",
    "caseKey": "TC_BILLING_INVOICE",
    "environment": "qa",
    "documentType": "invoice",
    "sourceReference": "'"$DOC_ID"'",
    "exampleKey": "manual-invalid-pdf"
  }' | jq`);
  if (process.platform === 'win32') {
    console.log(
      '\n(Tip: run the cp/mv commands in Git Bash/WSL, or replace them with Copy-Item / Move-Item in PowerShell.)',
    );
  }
}

main().catch((err) => {
  console.error('[seed] Failed:', formatError(err));
  process.exitCode = 1;
});
