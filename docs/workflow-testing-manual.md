# End-to-End Manual Run & Testing Guide

This manual walks you through manually triggering, observing live, and validating the complete **IntelliDocQE** production workflow—using the **single-call trigger API (`POST /api/v1/triggers`)**, the **background worker**, **live SSE streams**, and the **web dashboard (`apps/web`)**.

> **Core architectural rule:** External automation makes **one HTTP call per test case** (`POST /api/v1/triggers`) and stops. The backend worker autonomously submits the document-generation request, polls until ready, retrieves and stores the PDF, compares it against the pinned approved PDF, records every lifecycle event, and pushes live updates to the dashboard. There is no simulator inside the dashboard UI.

---

## Contents

1. [Workflow overview](#1-workflow-overview)
2. [Prerequisites and startup](#2-prerequisites-and-startup)
3. [Fast path (automated single-call script)](#3-fast-path-automated-single-call-script)
4. [Generate sample PDFs](#4-generate-sample-pdfs)
5. [Part A — One-time setup (UI or API)](#5-part-a--one-time-setup-ui-or-api)
6. [Part B — Live single-call trigger (watch Waiting → Done)](#6-part-b--live-single-call-trigger-watch-waiting--done)
7. [Part C — Match run (using `projectKey` + `caseKey`)](#7-part-c--match-run-using-projectkey--casekey)
8. [Part D — Expected UI verification guide](#8-part-d--expected-ui-verification-guide)
9. [Part E — Verify raw SSE live streams](#9-part-e--verify-raw-sse-live-streams)
10. [Part F — Negative & edge-case checks](#10-part-f--negative--edge-case-checks)
11. [Appendix — Legacy multi-call endpoints](#11-appendix--legacy-multi-call-endpoints)
12. [Validation checklist & cleanup](#12-validation-checklist--cleanup)

---

## 1. Workflow overview

```mermaid
sequenceDiagram
  autonumber
  participant Ext as External Automation / curl
  participant API as IntelliDocQE API (:3000)
  participant DB as PostgreSQL 17
  participant Worker as IntelliDocQE Worker
  participant Docs as local-documents/
  participant UI as Web Dashboard (:5173)

  UI->>API: Subscribe SSE (/reports/projects/:id/stream)
  Ext->>API: POST /api/v1/triggers (1 call + optional payload)
  API->>DB: Tx: resolve test case + baseline, create batch/run/attempt/doc req/comparison + workflow.triggered
  API-->>Ext: 201 Created (automationStatus: passed, comparisonStatus: queued)
  Worker->>DB: Claim leased job (includes payload artifact)
  Worker->>Docs: submit() (pending → submitted, logs document.submitted)
  Worker->>DB: Poll & log throttled document.waiting
  API-->>UI: Live push: Waiting for PDF = 1 + Activity Log
  Note over Docs: External system finishes generating PDF
  Docs-->>Worker: Atomic rename (.tmp → .pdf) makes PDF READY
  Worker->>DB: Retrieve PDF, log document.retrieved & comparison.started
  Worker->>DB: Compare vs pinned approved PDF, save findings/report & comparison.completed
  API-->>UI: Live push: Done + Matched / Differences found + diff excerpts
```

**Always tracked separately** (never collapsed into one status):

| Concept                | API Field           | UI Label         | Example Values                                                |
| ---------------------- | ------------------- | ---------------- | ------------------------------------------------------------- |
| Automation outcome     | `automationStatus`  | **Test result**  | `Passed`, `Failed`, `Running`, `Blocked`, `Skipped`           |
| Worker execution state | `comparisonStatus`  | **PDF check**    | `Queued`, `Waiting`, `Running`, `Done`, `Failed`, `Timed out` |
| Comparison outcome     | `comparisonVerdict` | **Match result** | `Matched`, `Differences found` _(or `—` before done)_         |

---

## 2. Prerequisites and startup

You need **Node.js >= 22**, **npm >= 10**, **Docker** (Compose v2), `curl`, and optionally `jq`.

### 2.1 Configure `.env`

```sh
npm ci
cp .env.example .env
```

Uncomment these lines in `.env` (keep `HOST=127.0.0.1` and `NODE_ENV=development` — unauthenticated `v1` routes, `/docs`, and local document retrieval are disabled in production or on non-loopback hosts):

```env
DATABASE_URL=postgresql://intellidocqe:local_dev_only@127.0.0.1:5433/intellidocqe_dev
ARTIFACT_STORAGE_DIR=./local-artifacts
LOCAL_DOCUMENT_API_ENABLED=true
```

### 2.2 Start PostgreSQL and run migrations

```sh
docker compose --profile local-db up -d --wait db pgadmin
npm run db:migrate --workspace=@intellidocqe/persistence
mkdir -p local-documents local-artifacts
```

### 2.3 Start API, worker, and web dashboard

Use faster polling (`WORKER_POLL_INTERVAL_MS=500`) so live status transitions are snappy while testing:

- **Terminal 1 (API):** `npm run dev:api`
- **Terminal 2 (Worker):** `WORKER_POLL_INTERVAL_MS=500 npm run dev:worker`
- **Terminal 3 (Web UI):** `npm run dev:web`

_(Or run API + worker together with `npm run dev`.)_

### 2.4 Verify readiness

```sh
curl -s http://127.0.0.1:3000/health | jq
# Expected: { "status": "ok" }

curl -s http://127.0.0.1:3000/ready | jq
# Expected: { "status": "ready", "database": "ok", "storage": "ok" }
```

Open `http://127.0.0.1:5173`. Top-right status pill should show green **Online**. Clicking it opens **System status** (`Online`, Database `Healthy`, File storage `Healthy`, and the **Scalar UI (`/docs`)** link).

---

## 3. Fast path (automated single-call script)

To verify the entire single-call workflow and seed match + mismatch runs in one command:

```sh
npm run test:workflow -- --keep
```

Runs [`scripts/workflow-e2e.mjs`](../scripts/workflow-e2e.mjs):

- Creates project (`Billing Portal Demo`), section, test case, linked tag (`@invoice_pdf`), and approved PDF (`v1`).
- Fires **one `POST /api/v1/triggers` call** per scenario (and verifies `200 OK` idempotent replay).
- Asserts `document_requests.status === 'submitted'` and `summary.comparison.waiting >= 1` **before** publishing the PDF.
- Atomically publishes matching (`$125.00`) and mismatching (`$199.00`) PDFs and asserts final verdicts, 6+ durable `execution_events` per attempt, `documentAttempts`, project events, and report JSON excerpts.
- Prints direct URLs for the dashboard. Omit `--keep` to clean up automatically.

---

## 4. Generate sample PDFs

```sh
mkdir -p tmp-manual-test
node -e '
const fs = require("fs");
function makePdf(lines) {
  const esc = (s) => s.replace(/([()\\])/g, "\\$1");
  const ops = lines.map((l, i) => `BT /F1 12 Tf 72 ${720 - i * 18} Td (${esc(l)}) Tj ET`).join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  objs.forEach((b, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${b}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) out += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}
fs.writeFileSync("tmp-manual-test/golden-v1.pdf", makePdf([
  "IntelliDocQE Invoice #1001",
  "Customer: Acme Corp",
  "Total Due: $125.00",
]));
fs.writeFileSync("tmp-manual-test/invoice-mismatch.pdf", makePdf([
  "IntelliDocQE Invoice #1001",
  "Customer: Acme Corp",
  "Total Due: $199.00",
]));
console.log("Sample PDFs ready in tmp-manual-test/");
'
```

---

## 5. Part A — One-time setup (UI or API)

Export base URL and suffix in your shell:

```sh
export API="http://127.0.0.1:3000"
export SUFFIX="$(date +%s)"
export PROJECT_KEY="MANUAL_${SUFFIX}"
```

### 5.1 Create Project, Section Level, Section, Test Case, and Linked Tag

```sh
PROJECT_ID=$(curl -sS -X POST "$API/api/v1/mvp/projects" \
  -H "Content-Type: application/json" \
  -d "{\"project_key\":\"$PROJECT_KEY\",\"name\":\"Manual Billing QA\"}" | jq -r '.id')

LEVEL_ID=$(curl -sS -X POST "$API/api/v1/mvp/project_node_types" \
  -H "Content-Type: application/json" \
  -d "{\"project_id\":\"$PROJECT_ID\",\"type_key\":\"module\",\"label\":\"Module\",\"depth\":1}" | jq -r '.id')

NODE_ID=$(curl -sS -X POST "$API/api/v1/mvp/project_nodes" \
  -H "Content-Type: application/json" \
  -d "{\"project_id\":\"$PROJECT_ID\",\"node_type_id\":\"$LEVEL_ID\",\"node_key\":\"invoices\",\"name\":\"Invoices\"}" | jq -r '.id')

CASE_ID=$(curl -sS -X POST "$API/api/v1/mvp/test_cases" \
  -H "Content-Type: application/json" \
  -d "{\"project_id\":\"$PROJECT_ID\",\"node_id\":\"$NODE_ID\",\"case_key\":\"TC_MONTHLY_INVOICE\",\"name\":\"Monthly invoice matches approved PDF\"}" | jq -r '.id')

curl -sS -X POST "$API/api/v1/mvp/automation_bindings" \
  -H "Content-Type: application/json" \
  -d "{\"test_case_id\":\"$CASE_ID\",\"framework\":\"cucumber-jvm\",\"repository\":\"acme/billing-tests\",\"scenario_key\":\"invoice.monthly.pdf\",\"tag\":\"@invoice_pdf\"}" | jq
```

_(You can also create all of these directly in the UI under **Overview → New project** and **Test Cases**.)_

### 5.2 Create Approved PDF and upload `v1`

```sh
BASELINE_ID=$(curl -sS -X POST "$API/api/v1/baselines" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Monthly invoice template\",\"projectId\":\"$PROJECT_ID\",\"documentType\":\"invoice\"}" | jq -r '.id')

BASELINE_VERSION_ID=$(curl -sS -X POST "$API/api/v1/baselines/${BASELINE_ID}/versions/upload?version=1" \
  -H "Content-Type: application/pdf" \
  --data-binary "@tmp-manual-test/golden-v1.pdf" | jq -r '.version.id')

echo "PROJECT_ID=$PROJECT_ID CASE_ID=$CASE_ID BASELINE_ID=$BASELINE_ID BASELINE_VERSION_ID=$BASELINE_VERSION_ID"
```

---

## 6. Part B — Live single-call trigger (watch Waiting → Done)

### Step 1: Open the dashboard **before** firing the trigger

1. Open `http://127.0.0.1:5173/` and select **Manual Billing QA** in the top-bar dropdown.
2. Confirm the green **Live** dot is visible.
3. Optionally open **Test Runs** (`/runs`) in a second tab to watch the live summary bar update simultaneously.

### Step 2: Send **one** trigger request (without publishing the PDF yet)

This resolves the test case by `binding` (`framework + repository + tag`), resolves the unique active approved PDF for `documentType: "invoice"`, stores `payload` immutably as an artifact, closes the auto-created batch immediately with `passed`, and queues the worker job:

```sh
MIS_DOC_ID="manual-live-${SUFFIX}"
MIS_KEY="manual-live-key-${SUFFIX}"

RESP=$(curl -sS -X POST "$API/api/v1/triggers" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $MIS_KEY" \
  -d "{
    \"binding\": {
      \"framework\": \"cucumber-jvm\",
      \"repository\": \"acme/billing-tests\",
      \"tag\": \"@invoice_pdf\"
    },
    \"environment\": \"staging\",
    \"documentType\": \"invoice\",
    \"sourceReference\": \"$MIS_DOC_ID\",
    \"exampleKey\": \"live-mismatch\",
    \"timeoutSeconds\": 300,
    \"steps\": [
      {
        \"sequenceNo\": 1,
        \"name\": \"Trigger monthly invoice PDF\",
        \"status\": \"passed\",
        \"durationMs\": 340
      }
    ],
    \"payload\": {
      \"invoiceNumber\": \"INV-LIVE-001\",
      \"customer\": \"Acme Corp\"
    }
  }")

echo "$RESP" | jq
MIS_ATTEMPT_ID=$(echo "$RESP" | jq -r '.attemptId')
MIS_CMP_ID=$(echo "$RESP" | jq -r '.comparisonRunId')
```

- **Expected HTTP:** `201 Created`, `Location: /api/v1/reports/attempts/<attemptId>`, `reused: false`, `automationStatus: "passed"`, `batchStatus: "passed"`, `documentRequestStatus: "pending"`, `comparisonStatus: "queued"`.

### Step 3: Observe live **Waiting** state (do not refresh)

Within ~1–2 seconds (without refreshing the browser):

- **Overview (`/`):**
  - **PDFs checked:** `1` (`0 running · 1 waiting for PDF · 0 done · 0 issues`).
  - **Live activity** panel shows plain-language entries:
    - _Waiting for generated PDF_
    - _Document generation requested_
    - _Test run triggered_
- **Test Runs (`/runs`):**
  - Live summary bar shows **`0` Running · `1` Waiting for PDF · `0` Done · `0` Matched · `0` Differences found · `0` Issues**.
  - Top row (`live-mismatch`, `staging`) shows **Test result: `Passed`**, **PDF check: `Waiting`**, **Match result: `—`**.
- **Test Run Details (`/attempts/$MIS_ATTEMPT_ID`):**
  - Opens directly on the read-only **Activity Log** tab (no input box or append form).
  - Click **Details** on any event to expand its safe metadata JSON (e.g., `pollAttempts`, `sourceReference`).
  - Click **Generated PDFs** tab: **Mode** shows `Request & fetch`, **Status** shows `Requested`, and **Delivery attempts** lists `Request PDF` (`Success`) and `Check status` (`Pending`).

### Step 4: Publish the mismatching PDF atomically

Leave the **Activity Log** tab open and run:

```sh
cp tmp-manual-test/invoice-mismatch.pdf "local-documents/${MIS_DOC_ID}.pdf.tmp"
mv "local-documents/${MIS_DOC_ID}.pdf.tmp" "local-documents/${MIS_DOC_ID}.pdf"
```

### Step 5: Observe live completion (do not refresh)

Within ~2 seconds:

- Header pills flip to **Test: `Passed`** and **PDF: `Differences found`**.
- **Activity Log** appends:
  - _Generated PDF received_
  - _Comparing PDF against approved version_
  - _Comparison finished — Differences found_
- **Generated PDFs** tab flips to **Status: `Ready`** and adds `Download PDF` (`Success`) under **Delivery attempts**.
- **Files** tab shows `2` attachments (`PDF document` and `Comparison report`).
- Click **View PDF comparison**:
  - **Approved PDF (Expected):** `Total Due: $125.00`
  - **Generated PDF (Actual):** `Total Due: $199.00`
  - **Differences (1):** Page `1`, Severity `High`, **Text difference**.
- **Overview** & **Test Runs** live summary bar automatically update to `0 waiting for PDF · 1 done · 1 with diffs`.

Verify via API:

```sh
curl -sS "$API/api/v1/reports/attempts/${MIS_ATTEMPT_ID}/events?limit=20" | jq '.items[] | {eventType, occurredAt, safeMetadata}'
curl -sS "$API/api/v1/reports/comparisons/${MIS_CMP_ID}" | jq '{comparisonStatus, comparisonVerdict, findingsTotal, failureCode}'
```

---

## 7. Part C — Match run (using `projectKey` + `caseKey`)

You can also resolve the test case using `projectKey` + `caseKey` (or `testCaseId`) and pin an explicit `baselineVersionId` (or `baselineId` + optional `baselineVersion`):

```sh
MATCH_DOC_ID="manual-match-${SUFFIX}"

# Pre-publish PDF to also verify connector submit() returning status: "ready"
cp tmp-manual-test/golden-v1.pdf "local-documents/${MATCH_DOC_ID}.pdf.tmp"
mv "local-documents/${MATCH_DOC_ID}.pdf.tmp" "local-documents/${MATCH_DOC_ID}.pdf"

MATCH_RESP=$(curl -sS -X POST "$API/api/v1/triggers" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: manual-match-key-${SUFFIX}" \
  -d "{
    \"projectKey\": \"$PROJECT_KEY\",
    \"caseKey\": \"TC_MONTHLY_INVOICE\",
    \"baselineVersionId\": \"$BASELINE_VERSION_ID\",
    \"environment\": \"qa\",
    \"documentType\": \"invoice\",
    \"sourceReference\": \"$MATCH_DOC_ID\",
    \"exampleKey\": \"match-row\"
  }")

echo "$MATCH_RESP" | jq
MATCH_CMP_ID=$(echo "$MATCH_RESP" | jq -r '.comparisonRunId')
sleep 3
curl -sS "$API/api/v1/reports/comparisons/${MATCH_CMP_ID}" | jq '{comparisonStatus, comparisonVerdict, findingsTotal}'
```

- **Expected:** `comparisonStatus: "completed"`, `comparisonVerdict: "match"`, `findingsTotal: 0`.

---

## 8. Part D — Expected UI verification guide

Select **Manual Billing QA** in the top-bar dropdown (`http://127.0.0.1:5173`):

| Screen                                  | What to verify                                                                                                                                                                                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sidebar**                             | Exactly 4 links (**Overview**, **Test Runs**, **Approved PDFs**, **Test Cases**) + **System status** footer.                                                                                                                                                                      |
| **Overview (`/`)**                      | Green **Live** dot; **Test cases: `1`**; **Tests passed: `100.0%`**; **PDFs checked: `2`** (`0 running · 0 waiting for PDF · 2 done · 0 issues`); **PDF match rate: `50.0%`** (`1 matched · 1 with diffs`); **Live activity** panel with latest events linked to `/attempts/:id`. |
| **Test Runs (`/runs`)**                 | Live summary bar (`0 Running · 0 Waiting for PDF · 2 Done · 1 Matched · 1 Differences found · 0 Issues`). Filters (`Environment`, `Test result`, `PDF match`, `From`, `To`) work without breaking live counts.                                                                    |
| **Test Run Details (`/attempts/:id`)**  | Read-only **Activity Log** tab (expandable `Details`, no append form), **Steps**, **PDF Checks**, **Generated PDFs** (with **Mode** and **Delivery attempts**), and **Files**.                                                                                                    |
| **PDF Comparison (`/comparisons/:id`)** | Side-by-side **Expected vs. Actual** diff card for mismatch run (`$125.00` vs `$199.00`); clean zero-difference state for match run.                                                                                                                                              |
| **Approved PDFs (`/baselines`)**        | Shows `Monthly invoice template` with `v1` preview and download.                                                                                                                                                                                                                  |

---

## 9. Part E — Verify raw SSE live streams

Project-wide stream (emits `event: snapshot` and `: ping` every `15s`):

```sh
timeout 5 curl -sS -N "$API/api/v1/reports/projects/${PROJECT_ID}/stream"
```

Attempt-specific stream (emits `event: update` and `: ping` every `15s`):

```sh
timeout 5 curl -sS -N "$API/api/v1/reports/attempts/${MIS_ATTEMPT_ID}/stream"
```

Project events REST endpoint (keyset-paginated):

```sh
curl -sS "$API/api/v1/reports/projects/${PROJECT_ID}/events?limit=10" | jq '.items[] | {testCaseName, eventType, environment, occurredAt}'
```

---

## 10. Part F — Negative & edge-case checks

### 10.1 Idempotent replay (`200 OK`)

Re-send the exact request from Part B with the same `Idempotency-Key`:

```sh
curl -i -sS -X POST "$API/api/v1/triggers" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $MIS_KEY" \
  -d "{
    \"binding\": {\"framework\":\"cucumber-jvm\",\"repository\":\"acme/billing-tests\",\"tag\":\"@invoice_pdf\"},
    \"environment\": \"staging\",
    \"documentType\": \"invoice\",
    \"sourceReference\": \"$MIS_DOC_ID\",
    \"exampleKey\": \"live-mismatch\",
    \"timeoutSeconds\": 300,
    \"steps\": [{\"sequenceNo\":1,\"name\":\"Trigger monthly invoice PDF\",\"status\":\"passed\",\"durationMs\":340}],
    \"payload\": {\"invoiceNumber\":\"INV-LIVE-001\",\"customer\":\"Acme Corp\"}
  }"
```

- **Expected:** `HTTP/1.1 200 OK`, `reused: true`, same `attemptId` & `comparisonRunId`, and `documentRequestStatus: "ready"`.

### 10.2 Idempotency conflict (`409 Conflict`)

Same `Idempotency-Key`, changed `payload` (or changed `steps`, `tags`, `gitCommit`, `ciId`, or `closeBatch`):

```sh
curl -i -sS -X POST "$API/api/v1/triggers" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $MIS_KEY" \
  -d "{
    \"binding\": {\"framework\":\"cucumber-jvm\",\"repository\":\"acme/billing-tests\",\"tag\":\"@invoice_pdf\"},
    \"environment\": \"staging\",
    \"documentType\": \"invoice\",
    \"sourceReference\": \"$MIS_DOC_ID\",
    \"payload\": {\"invoiceNumber\":\"INV-DIFFERENT\"}
  }"
```

- **Expected:** `HTTP/1.1 409 Conflict` with `"code": "IDEMPOTENCY_CONFLICT"`.

### 10.3 Missing test case / missing baseline / missing SSE target (`404`)

```sh
# Unknown tag -> 404 TEST_CASE_NOT_FOUND
curl -i -sS -X POST "$API/api/v1/triggers" -H "Content-Type: application/json" \
  -d '{"binding":{"framework":"cucumber-jvm","repository":"acme/billing-tests","tag":"@does_not_exist"},"documentType":"invoice"}'

# Unknown documentType without baselineId -> 404 BASELINE_NOT_FOUND
curl -i -sS -X POST "$API/api/v1/triggers" -H "Content-Type: application/json" \
  -d "{\"projectKey\":\"$PROJECT_KEY\",\"caseKey\":\"TC_MONTHLY_INVOICE\",\"documentType\":\"unknown_doc\"}"

# Unknown project or attempt SSE stream -> 404 NOT_FOUND (closes immediately)
curl -i -sS "$API/api/v1/reports/projects/00000000-0000-4000-8000-000000000000/stream"
curl -i -sS "$API/api/v1/reports/attempts/00000000-0000-4000-8000-000000000000/stream"
```

### 10.4 Ambiguous baseline (`409 BASELINE_AMBIGUOUS`)

Create a second active baseline in the same project with `documentType: "invoice"`, then trigger without `baselineId` or `baselineVersionId`:

```sh
DUP_BASELINE_ID=$(curl -sS -X POST "$API/api/v1/baselines" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Second invoice template\",\"projectId\":\"$PROJECT_ID\",\"documentType\":\"invoice\"}" | jq -r '.id')

curl -i -sS -X POST "$API/api/v1/triggers" -H "Content-Type: application/json" \
  -d "{\"projectKey\":\"$PROJECT_KEY\",\"caseKey\":\"TC_MONTHLY_INVOICE\",\"documentType\":\"invoice\"}"
# Expected: 409 Conflict with "code": "BASELINE_AMBIGUOUS"

# Archive the duplicate baseline to restore unambiguous auto-resolution
curl -sS -X POST "$API/api/v1/baselines/${DUP_BASELINE_ID}/archive" > /dev/null
```

### 10.5 Attempt still `running` with `closeBatch: true`

```sh
curl -sS -X POST "$API/api/v1/triggers" -H "Content-Type: application/json" \
  -d "{
    \"projectKey\": \"$PROJECT_KEY\",
    \"caseKey\": \"TC_MONTHLY_INVOICE\",
    \"documentType\": \"invoice\",
    \"automationStatus\": \"running\",
    \"closeBatch\": true
  }" | jq '{automationStatus, batchStatus, comparisonStatus}'
```

- **Expected:** `automationStatus: "running"`, `batchStatus: "running"` (batch is not prematurely closed as `passed`).

### 10.6 Invalid PDF (`INVALID_PDF`)

Trigger a run with `sourceReference: "manual-bad-${SUFFIX}"`, write `not a pdf` to `local-documents/manual-bad-${SUFFIX}.pdf`, and verify `comparisonStatus: "failed"`, `failureCode: "INVALID_PDF"`, and _Comparison failed (invalid pdf)_ appears in **Activity Log**.

### 10.7 Selector validation (`400`)

Sending neither (or more than one) of `testCaseId`, `binding`, or `projectKey + caseKey`, or sending a short `Idempotency-Key` (`< 8` chars), returns `400 INVALID_REQUEST`.

---

## 11. Appendix — Legacy multi-call endpoints

For backward compatibility, the granular endpoints remain mounted under the same loopback non-production gate (see **Scalar UI** at `http://127.0.0.1:3000/docs` or [`docs/openapi.json`](openapi.json)):

- `POST /api/v1/mvp/execution_batches` → `scenario_runs` → `scenario_attempts` → `step_results` → `document_requests` → `comparison-runs` → `scenario_attempts/:id/finish` → `execution_events` → `evidence-upload` → `execution_batches/:id/finish`.
- All new production integrations should prefer the single-call `POST /api/v1/triggers` workflow above.

---

## 12. Validation checklist & cleanup

### Checklist

- [ ] `/health` and `/ready` return `ok` / `ready`, UI shows green **Online**.
- [ ] Single-call `POST /api/v1/triggers` returns `201 Created` with `Location` header.
- [ ] Before publishing PDF: Overview & Test Runs live bar show **Waiting for PDF: `1`**; **Activity Log** updates live with _Test run triggered → Document generation requested → Waiting for generated PDF_.
- [ ] **Generated PDFs** shows **Mode: `Request & fetch`**, **Status: `Requested` → `Ready`**, and **Delivery attempts** (`Request PDF`, `Check status`, `Download PDF`).
- [ ] After atomic PDF publish: UI updates **without refresh** to **Done** + **Differences found** (`$125.00` vs `$199.00`) / **Matched** (`0` findings).
- [ ] Raw SSE streams emit `event: snapshot` / `event: update` and return `404` for unknown IDs.
- [ ] Replay returns `200 OK` (`reused: true`), conflicting payload/steps/tags returns `409 IDEMPOTENCY_CONFLICT`, duplicate active baseline returns `409 BASELINE_AMBIGUOUS`, and `automationStatus: "running"` keeps `batchStatus: "running"`.

### Troubleshooting

| Symptom                                                      | Cause / Fix                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `404` on `/api/v1/triggers` or `/docs`                       | Confirm `NODE_ENV` is not `production` and `HOST=127.0.0.1`.                                                       |
| `400` mentioning artifact storage on `POST /api/v1/triggers` | Set `ARTIFACT_STORAGE_DIR=./local-artifacts` in `.env` when sending `payload`.                                     |
| Runs stay `Queued` / `Waiting` forever                       | Ensure the worker process is running (`npm run dev:worker`) with the same `DATABASE_URL` and `LOCAL_DOCUMENT_DIR`. |
| `Live` dot shows `Auto-refresh`                              | SSE disconnected; UI automatically falls back to `3s` polling and resumes SSE on reconnect.                        |
| Worker logs `INVALID_PDF`                                    | Always write to `.pdf.tmp` and `mv` to `.pdf` atomically so the worker never reads a partial file.                 |

### Cleanup

```sh
rm -rf tmp-manual-test
rm -f local-documents/manual-*.pdf local-documents/manual-*.pdf.tmp
curl -sS -X POST "$API/api/v1/mvp/projects/${PROJECT_ID}/archive" > /dev/null
curl -sS -X POST "$API/api/v1/baselines/${BASELINE_ID}/archive" > /dev/null
```

To reset your local dev database completely (after stopping API/worker):

```sh
docker compose --profile local-db down -v
docker compose --profile local-db up -d --wait db pgadmin
npm run db:migrate --workspace=@intellidocqe/persistence
```
