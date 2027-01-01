# End-to-End Workflow Testing Manual

This manual explains how to manually trigger, drive, and verify the complete **IntelliDocQE** production workflow from end to end—combining **HTTP API calls** (standing in for your external automation framework), **background worker processing**, and **dashboard UI verification**.

> **Core architectural rule:** The external automation framework initiates runs via the API; the backend worker autonomously polls, retrieves the generated PDF, compares it against the pinned approved PDF, and stores findings; the web dashboard (`apps/web`) displays results and manages projects, test cases, linked tags, and approved PDFs. There is no simulator built into the dashboard UI.

---

## Contents

1. [Workflow overview](#1-workflow-overview)
2. [Prerequisites and environment startup](#2-prerequisites-and-environment-startup)
3. [Fast path (optional automated workflow script)](#3-fast-path-optional-automated-workflow-script)
4. [Generate sample PDFs and log file](#4-generate-sample-pdfs-and-log-file)
5. [Part A — One-time setup (UI or API)](#5-part-a--one-time-setup-ui-or-api)
6. [Part B — Match scenario (full non-blocking workflow)](#6-part-b--match-scenario-full-non-blocking-workflow)
7. [Part C — Mismatch scenario (differences found)](#7-part-c--mismatch-scenario-differences-found)
8. [Part D — Expected UI verification guide](#8-part-d--expected-ui-verification-guide)
9. [Part E — Additional and negative test scenarios](#9-part-e--additional-and-negative-test-scenarios)
10. [Validation checklist](#10-validation-checklist)
11. [Troubleshooting and cleanup](#11-troubleshooting-and-cleanup)

---

## 1. Workflow overview

```mermaid
sequenceDiagram
  autonumber
  participant Caller as External Automation / curl
  participant API as IntelliDocQE API (:3000)
  participant Worker as IntelliDocQE Worker
  participant Docs as local-documents/
  participant UI as Web Dashboard (:5173)

  Caller->>API: Create batch, scenario run, attempt & step result
  Caller->>API: Create document request & queue comparison (pinned to approved PDF v1)
  API-->>Caller: 201 Created (comparison status: queued)
  Caller->>API: Finish attempt as "passed" immediately (non-blocking)
  Caller->>API: Append event, upload evidence, finish batch
  Note over Docs: External system finishes generating PDF
  Docs-->>Worker: Atomic rename (.tmp → .pdf) makes PDF READY
  Worker->>API: Claims lease, fetches PDF, compares against pinned v1
  Worker->>API: Saves verdict (match / mismatch), findings & report artifact
  UI->>API: Displays separate Test result, PDF check & Match result
```

**Always tracked separately** (never merged into one status):

| Concept                | API Field           | UI Label         | Example Values                                                |
| ---------------------- | ------------------- | ---------------- | ------------------------------------------------------------- |
| Automation outcome     | `automationStatus`  | **Test result**  | `Passed`, `Failed`, `Running`, `Blocked`, `Skipped`           |
| Worker execution state | `comparisonStatus`  | **PDF check**    | `Queued`, `Waiting`, `Running`, `Done`, `Failed`, `Timed out` |
| Comparison outcome     | `comparisonVerdict` | **Match result** | `Matched`, `Differences found` _(or `—` before done)_         |

A test run **can** have **Test result: `Passed`**, **PDF check: `Done`**, and **Match result: `Differences found`**. That is expected behavior when the automated step triggered document generation successfully and handed off PDF validation asynchronously.

---

## 2. Prerequisites and environment startup

You need **Node.js >= 22**, **npm >= 10**, **Docker** (Compose v2), `curl`, and optionally `jq` (for parsing IDs cleanly in the shell).

### 2.1 Install dependencies and configure `.env`

From the repository root:

```sh
npm ci
cp .env.example .env
```

Uncomment these three lines in `.env` (keep `HOST=127.0.0.1` and `NODE_ENV=development` — unauthenticated `v1` routes, `/docs`, and local document retrieval are disabled in production or on non-loopback hosts):

```env
DATABASE_URL=postgresql://intellidocqe:local_dev_only@127.0.0.1:5433/intellidocqe_dev
ARTIFACT_STORAGE_DIR=./local-artifacts
LOCAL_DOCUMENT_API_ENABLED=true
```

### 2.2 Start PostgreSQL, run migrations, and create folders

```sh
docker compose --profile local-db up -d --wait db pgadmin
npm run db:migrate --workspace=@intellidocqe/persistence
mkdir -p local-documents local-artifacts
```

### 2.3 Start API, worker, and web dashboard

Terminal 1 (API + worker):

```sh
npm run dev
```

_(Optional: shorten polling for faster manual feedback by running `WORKER_POLL_INTERVAL_MS=500 npm run dev:worker` and `npm run dev:api` in separate terminals.)_

Terminal 2 (Web dashboard):

```sh
npm run dev:web
```

### 2.4 Verify everything is online

```sh
curl -s http://127.0.0.1:3000/health | jq
# Expected: { "status": "ok" }

curl -s http://127.0.0.1:3000/ready | jq
# Expected: { "status": "ready", "database": "ok", "storage": "ok" }
```

In a browser, open `http://127.0.0.1:5173`.

- **Expected UI:** Top-right status pill shows green **Online**. Clicking it opens **System status** showing **Server: `Online`**, **Database: `Healthy`**, **File storage: `Healthy`**, and the **Scalar UI (`/docs`)** button (no `OpenAPI` button).

---

## 3. Fast path (optional automated workflow script)

To verify the entire backend workflow and seed realistic match + mismatch data in one command (before inspecting the UI), run:

```sh
npm run test:workflow -- --keep
```

- Runs [`scripts/workflow-e2e.mjs`](../scripts/workflow-e2e.mjs) outside `apps/web`: creates a project (`Billing Portal Demo`), section, test case, linked tag (`@invoice_pdf`), approved PDF (`v1`), runs both a **match** and **mismatch** non-blocking workflow, waits for the worker, asserts HTTP statuses and report excerpts (`$125.00` vs `$199.00`), and prints JSON containing direct dashboard URLs.
- Omit `--keep` to run it as a self-cleaning check (archives the created project/baseline and removes generated PDFs from `local-documents/`).

To practice every step manually instead, continue to **Section 4**.

---

## 4. Generate sample PDFs and log file

Run this from the repository root to create three valid PDFs and a sample log file inside an ignored scratch folder (`tmp-manual-test/`):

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
fs.writeFileSync("tmp-manual-test/execution.log", "Automation run log: PDF handoff completed.\n");
console.log("Sample files ready in tmp-manual-test/");
'
```

_(Delete `tmp-manual-test/` during cleanup in Section 11.)_

---

## 5. Part A — One-time setup (UI or API)

Export base URLs and a unique suffix in the terminal you will use for `curl`:

```sh
export API="http://127.0.0.1:3000"
export SUFFIX="$(date +%s)"
```

You can complete setup **either** through the dashboard UI **or** via `curl`. The `curl` commands below capture the IDs needed for Parts B and C.

### 5.1 Create Project, Section Level, Section, Test Case, and Linked Tag

**Via UI (optional walkthrough):**

1. Open **Overview** (`/`) → click **New project** (or **Create project** on empty state).
   - Enter **Project name**: `Manual Billing QA`. _(The key is auto-generated; expand **Advanced** only if you want a custom key.)_
   - **Expected UI:** Project is auto-selected in the top bar dropdown.
2. Open **Test Cases** (`/catalog`) → **Sections & Cases** tab:
   - Click **Add level** → **Level name**: `Module`, **Level order**: `1` → **Save level**.
   - Click **Add section** → **Section name**: `Invoices`, **Level**: `Module` → **Save section**.
   - Click **Add test case** → **Test case name**: `Monthly invoice matches approved PDF`, **Section**: `Invoices` → **Save test case**.
   - **Expected UI:** `Invoices` appears under **Sections**; `Monthly invoice matches approved PDF` appears under **Test cases** with status **Active** (no raw UUID columns).
3. Switch to **Linked tags** tab → click **Link tag**:
   - **Test case**: `Monthly invoice matches approved PDF`, **Tag**: `@invoice_pdf`, **Framework**: `cucumber-jvm`, **Scenario name**: `invoice.monthly.pdf`, **Repository**: `acme/billing-tests` → **Link tag**.
   - **Expected UI:** Row appears showing the test case, `@invoice_pdf`, scenario name, and `cucumber-jvm`.

**Via API (exports IDs for subsequent steps):**

```sh
PROJECT_ID=$(curl -sS -X POST "$API/api/v1/mvp/projects" \
  -H "Content-Type: application/json" \
  -d "{\"project_key\":\"MANUAL_${SUFFIX}\",\"name\":\"Manual Billing QA\"}" | jq -r '.id')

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

echo "PROJECT_ID=$PROJECT_ID NODE_ID=$NODE_ID CASE_ID=$CASE_ID"
```

- **Expected HTTP:** Each `POST` returns `201 Created`.

### 5.2 Create an Approved PDF (Baseline) and upload `v1`

**Via UI (optional walkthrough):**

1. Open **Approved PDFs** (`/baselines`) → click **New approved PDF**.
   - **Name**: `Monthly invoice template`, **Project**: `Manual Billing QA`, **Document type**: `invoice` → **Create**.
2. On **Approved PDF Details** (`/baselines/:id`):
   - Under **Upload a new PDF version**, select `tmp-manual-test/golden-v1.pdf` and click **Upload version** (leave **Version number** blank to auto-assign `v1`).
   - **Expected UI:** **Version history** lists `v1`, file size, approval timestamp, preview (eye) and download icons (no `Version ID` or `SHA-256` columns). **Preview · v1** renders the PDF inline.

**Via API (exports `$BASELINE_ID` and `$BASELINE_VERSION_ID`):**

```sh
BASELINE_ID=$(curl -sS -X POST "$API/api/v1/baselines" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Monthly invoice template\",\"projectId\":\"$PROJECT_ID\",\"documentType\":\"invoice\"}" | jq -r '.id')

BASELINE_VERSION_ID=$(curl -sS -X POST "$API/api/v1/baselines/${BASELINE_ID}/versions/upload?version=1" \
  -H "Content-Type: application/pdf" \
  --data-binary "@tmp-manual-test/golden-v1.pdf" | jq -r '.version.id')

echo "BASELINE_ID=$BASELINE_ID BASELINE_VERSION_ID=$BASELINE_VERSION_ID"
```

- **Expected HTTP:** Both return `201 Created`. Refresh `/baselines` to see `Monthly invoice template` with `1` version (`v1`) and status **Active**.

---

## 6. Part B — Match scenario (full non-blocking workflow)

This section simulates an automation test that triggers PDF generation, hands off comparison to IntelliDocQE, and marks itself **Passed** immediately **before** the generated PDF is even written to disk.

### Step 1: Create execution batch

```sh
MATCH_BATCH_ID=$(curl -sS -X POST "$API/api/v1/mvp/execution_batches" \
  -H "Content-Type: application/json" \
  -d "{
    \"project_id\": \"$PROJECT_ID\",
    \"external_run_id\": \"nightly-match-${SUFFIX}\",
    \"framework\": \"cucumber-jvm\",
    \"environment\": \"qa\",
    \"git_commit\": \"abc1234\"
  }" | jq -r '.id')
echo "MATCH_BATCH_ID=$MATCH_BATCH_ID"
```

- **Expected HTTP:** `201 Created` (`status: "running"`).

### Step 2: Create scenario run

```sh
MATCH_SCENARIO_RUN_ID=$(curl -sS -X POST "$API/api/v1/mvp/scenario_runs" \
  -H "Content-Type: application/json" \
  -d "{
    \"project_id\": \"$PROJECT_ID\",
    \"batch_id\": \"$MATCH_BATCH_ID\",
    \"test_case_id\": \"$CASE_ID\",
    \"example_key\": \"match-row\",
    \"external_execution_id\": \"exec-match-${SUFFIX}\",
    \"tags\": [\"@invoice_pdf\"]
  }" | jq -r '.id')
echo "MATCH_SCENARIO_RUN_ID=$MATCH_SCENARIO_RUN_ID"
```

- **Expected HTTP:** `201 Created`.

### Step 3: Start scenario attempt

```sh
MATCH_ATTEMPT_ID=$(curl -sS -X POST "$API/api/v1/mvp/scenario_attempts" \
  -H "Content-Type: application/json" \
  -d "{
    \"scenario_run_id\": \"$MATCH_SCENARIO_RUN_ID\",
    \"attempt_number\": 1
  }" | jq -r '.id')
echo "MATCH_ATTEMPT_ID=$MATCH_ATTEMPT_ID"
```

- **Expected HTTP:** `201 Created` (`status: "running"`).

### Step 4: Record step result

```sh
curl -sS -X POST "$API/api/v1/mvp/step_results" \
  -H "Content-Type: application/json" \
  -d "{
    \"attempt_id\": \"$MATCH_ATTEMPT_ID\",
    \"sequence_no\": 1,
    \"name\": \"Trigger monthly invoice PDF generation\",
    \"status\": \"passed\",
    \"duration_ms\": 420
  }" | jq
```

- **Expected HTTP:** `201 Created`.

### Step 5: Create document request

```sh
MATCH_DOC_ID="manual-match-${SUFFIX}"
DEADLINE=$(node -e 'console.log(new Date(Date.now() + 600_000).toISOString())')

MATCH_DOC_REQ_ID=$(curl -sS -X POST "$API/api/v1/mvp/document_requests" \
  -H "Content-Type: application/json" \
  -d "{
    \"attempt_id\": \"$MATCH_ATTEMPT_ID\",
    \"request_key\": \"req-match\",
    \"document_type\": \"invoice\",
    \"source_type\": \"local\",
    \"source_reference\": \"$MATCH_DOC_ID\",
    \"mode\": \"fetch-only\",
    \"deadline_at\": \"$DEADLINE\"
  }" | jq -r '.id')
echo "MATCH_DOC_ID=$MATCH_DOC_ID MATCH_DOC_REQ_ID=$MATCH_DOC_REQ_ID"
```

- **Expected HTTP:** `201 Created` (`status: "pending"`).

### Step 6: Queue comparison run (pinned to approved PDF `v1`)

```sh
MATCH_CMP_ID=$(curl -sS -X POST "$API/api/v1/comparison-runs" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: manual-match-key-${SUFFIX}" \
  -d "{
    \"baselineVersionId\": \"$BASELINE_VERSION_ID\",
    \"source\": { \"type\": \"local\", \"documentId\": \"$MATCH_DOC_ID\" },
    \"comparisonOptions\": { \"ignoreWhitespace\": false },
    \"timeoutSeconds\": 120,
    \"scenarioAttemptId\": \"$MATCH_ATTEMPT_ID\",
    \"documentRequestId\": \"$MATCH_DOC_REQ_ID\"
  }" | jq -r '.id')
echo "MATCH_CMP_ID=$MATCH_CMP_ID"
```

- **Expected HTTP:** `201 Created` with `status: "queued"` and `verdict: null`. Response includes `Location: /api/v1/comparison-runs/<id>`.

### Step 7: Finish attempt immediately (non-blocking)

```sh
curl -sS -X POST "$API/api/v1/mvp/scenario_attempts/${MATCH_ATTEMPT_ID}/finish" \
  -H "Content-Type: application/json" \
  -d '{"status":"passed","duration_ms":510}' | jq
```

- **Expected HTTP:** `200 OK` (`status: "passed"`).
- **Check UI right now:** Refresh **Test Runs** (`/runs`). You should see **Test result: `Passed`**, **PDF check: `Waiting`** (or `Queued`), and **Match result: `—`**. This confirms the test does not block on PDF generation or comparison.

### Step 8: Append execution event (allowed after attempt finishes)

```sh
curl -sS -X POST "$API/api/v1/mvp/execution_events" \
  -H "Content-Type: application/json" \
  -d "{
    \"attempt_id\": \"$MATCH_ATTEMPT_ID\",
    \"event_key\": \"evt-handoff-${SUFFIX}\",
    \"event_type\": \"comparison.queued\",
    \"safe_metadata\": { \"note\": \"non-blocking handoff verified\" }
  }" | jq
```

- **Expected HTTP:** `201 Created`.

### Step 9: Upload evidence attached to the attempt

```sh
curl -sS -X POST "$API/api/v1/mvp/evidence-upload/attempt/${MATCH_ATTEMPT_ID}?kind=log" \
  -H "Content-Type: text/plain" \
  --data-binary "@tmp-manual-test/execution.log" | jq
```

_(You can also attach evidence to `document-request` or `comparison-run` by replacing `attempt` and the ID. Supported `kind` values: `pdf`, `report`, `screenshot`, `log`, `payload`, `other`.)_

- **Expected HTTP:** `201 Created` with `artifact.sha256` and `artifact.sizeBytes`.

### Step 10: Finish execution batch

```sh
curl -sS -X POST "$API/api/v1/mvp/execution_batches/${MATCH_BATCH_ID}/finish" \
  -H "Content-Type: application/json" \
  -d '{"status":"passed"}' | jq
```

- **Expected HTTP:** `200 OK` (`status: "passed"`).

### Step 11: Publish generated PDF atomically

First confirm the local document endpoint reports `PENDING`:

```sh
curl -sS "$API/api/v1/documents/${MATCH_DOC_ID}/status" | jq
# Expected: { "documentId": "...", "source": "local", "status": "PENDING" }
```

Write to a `.tmp` file first and atomically rename into place (prevents the worker from reading a partial PDF):

```sh
cp tmp-manual-test/golden-v1.pdf "local-documents/${MATCH_DOC_ID}.pdf.tmp"
mv "local-documents/${MATCH_DOC_ID}.pdf.tmp" "local-documents/${MATCH_DOC_ID}.pdf"

curl -sS "$API/api/v1/documents/${MATCH_DOC_ID}/status" | jq
# Expected: { "documentId": "...", "source": "local", "status": "READY" }
```

### Step 12: Verify worker completion via API

Wait a few seconds for the worker to poll, retrieve, and compare:

```sh
curl -sS "$API/api/v1/reports/comparisons/${MATCH_CMP_ID}" | jq '{comparisonStatus, comparisonVerdict, findingsTotal, failureCode}'
```

- **Expected JSON:**
  ```json
  {
    "comparisonStatus": "completed",
    "comparisonVerdict": "match",
    "findingsTotal": 0,
    "failureCode": null
  }
  ```

---

## 7. Part C — Mismatch scenario (differences found)

Run a second batch where the generated PDF differs on the `Total Due` line (`$199.00` instead of `$125.00`):

```sh
MIS_DOC_ID="manual-mismatch-${SUFFIX}"
DEADLINE=$(node -e 'console.log(new Date(Date.now() + 600_000).toISOString())')

MIS_BATCH_ID=$(curl -sS -X POST "$API/api/v1/mvp/execution_batches" \
  -H "Content-Type: application/json" \
  -d "{\"project_id\":\"$PROJECT_ID\",\"external_run_id\":\"nightly-mismatch-${SUFFIX}\",\"framework\":\"cucumber-jvm\",\"environment\":\"qa\"}" | jq -r '.id')

MIS_SCENARIO_RUN_ID=$(curl -sS -X POST "$API/api/v1/mvp/scenario_runs" \
  -H "Content-Type: application/json" \
  -d "{\"project_id\":\"$PROJECT_ID\",\"batch_id\":\"$MIS_BATCH_ID\",\"test_case_id\":\"$CASE_ID\",\"example_key\":\"mismatch-row\",\"external_execution_id\":\"exec-mismatch-${SUFFIX}\",\"tags\":[\"@invoice_pdf\"]}" | jq -r '.id')

MIS_ATTEMPT_ID=$(curl -sS -X POST "$API/api/v1/mvp/scenario_attempts" \
  -H "Content-Type: application/json" \
  -d "{\"scenario_run_id\":\"$MIS_SCENARIO_RUN_ID\",\"attempt_number\":1}" | jq -r '.id')

curl -sS -X POST "$API/api/v1/mvp/step_results" \
  -H "Content-Type: application/json" \
  -d "{\"attempt_id\":\"$MIS_ATTEMPT_ID\",\"sequence_no\":1,\"name\":\"Trigger monthly invoice PDF generation\",\"status\":\"passed\",\"duration_ms\":390}" > /dev/null

MIS_DOC_REQ_ID=$(curl -sS -X POST "$API/api/v1/mvp/document_requests" \
  -H "Content-Type: application/json" \
  -d "{\"attempt_id\":\"$MIS_ATTEMPT_ID\",\"request_key\":\"req-mismatch\",\"document_type\":\"invoice\",\"source_type\":\"local\",\"source_reference\":\"$MIS_DOC_ID\",\"mode\":\"fetch-only\",\"deadline_at\":\"$DEADLINE\"}" | jq -r '.id')

MIS_CMP_ID=$(curl -sS -X POST "$API/api/v1/comparison-runs" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: manual-mismatch-key-${SUFFIX}" \
  -d "{\"baselineVersionId\":\"$BASELINE_VERSION_ID\",\"source\":{\"type\":\"local\",\"documentId\":\"$MIS_DOC_ID\"},\"comparisonOptions\":{\"ignoreWhitespace\":false},\"timeoutSeconds\":120,\"scenarioAttemptId\":\"$MIS_ATTEMPT_ID\",\"documentRequestId\":\"$MIS_DOC_REQ_ID\"}" | jq -r '.id')

curl -sS -X POST "$API/api/v1/mvp/scenario_attempts/${MIS_ATTEMPT_ID}/finish" \
  -H "Content-Type: application/json" \
  -d '{"status":"passed","duration_ms":480}' > /dev/null

curl -sS -X POST "$API/api/v1/mvp/execution_batches/${MIS_BATCH_ID}/finish" \
  -H "Content-Type: application/json" \
  -d '{"status":"passed"}' > /dev/null

# Publish differing PDF atomically
cp tmp-manual-test/invoice-mismatch.pdf "local-documents/${MIS_DOC_ID}.pdf.tmp"
mv "local-documents/${MIS_DOC_ID}.pdf.tmp" "local-documents/${MIS_DOC_ID}.pdf"

# Wait ~3 seconds, then check outcome
sleep 3
curl -sS "$API/api/v1/reports/comparisons/${MIS_CMP_ID}" | jq '{comparisonStatus, comparisonVerdict, findingsTotal, findings}'
```

- **Expected JSON:** `comparisonStatus: "completed"`, `comparisonVerdict: "mismatch"`, `findingsTotal: 1`, with a finding of `severity: "error"` and `category: "text_mismatch"`.

Check the project summary rollup API as well:

```sh
curl -sS "$API/api/v1/reports/projects/${PROJECT_ID}/summary" | jq '{testCaseCount, automation, comparison: {totalComparisons: .comparison.totalComparisons, completed: .comparison.completed, match: .comparison.match, mismatch: .comparison.mismatch, matchRate: .comparison.matchRate}}'
```

- **Expected JSON:** `testCaseCount: 1`, `automation.passed: 2`, `comparison.completed: 2`, `match: 1`, `mismatch: 1`, `matchRate: 0.5`.

---

## 8. Part D — Expected UI verification guide

Open `http://127.0.0.1:5173`, select **Manual Billing QA** in the top-bar dropdown, and verify every screen below.

### 8.1 Sidebar & navigation

- Exactly **4 primary links**: **Overview**, **Test Runs**, **Approved PDFs**, **Test Cases**, plus **System status** in the footer.
- Navigating to `http://127.0.0.1:5173/history` automatically redirects to `/runs`.

### 8.2 Overview (`/`)

- **KPI cards:**
  - **Test cases:** `1` (`1 sections`)
  - **Tests passed:** `100.0%` (`2 passed · 0 failed · 0 running`)
  - **PDFs checked:** `2` (`2 done · 0 in progress · 0 issues`)
  - **PDF match rate:** `50.0%` (`1 matched · 1 with diffs`)
- Primary button reads **View test runs**.
- **Results by section:** Shows `Invoices` (`Module`, `1` case, `2` runs, `2` passed, `1` matched, `1` difference, `50.0%`). Clicking `Invoices` opens `/runs?nodeId=...` filtered to that section.
- **Recent test runs:** Shows both runs with **separate** status badges (`Passed`, `Done`, and `Matched` / `Differences found`).

### 8.3 Test Runs (`/runs`)

- Two tabs: **All Test Runs** (`2`) and **PDF Checks Only** (`2`). No guided workflow simulator, no local PDF probe, no manual comparison creation modal.
- **Filters (`All Test Runs`):**
  - Filter **PDF match** = `Differences found` → shows `1` row (`mismatch-row`).
  - Filter **Environment** = `prod` → shows **No matching test runs** empty state.
  - Filter **From** / **To** = `2020-01-01` → shows empty state.
  - Click **Clear filters** → restores both rows.
- **PDF Checks Only tab:** Lists both document IDs with **Check status: `Done`** and **Match result: `Matched` / `Differences found`**.
- While a comparison is still `Queued` / `Waiting` / `Running` (up to 25 loaded rows), the page auto-refreshes every 4 seconds until completed.

### 8.4 Test Run Details (`/attempts/:attemptId`)

Click the `mismatch-row` run on **Test Runs**:

- **Strictly read-only:** No `Finish attempt` selector, no document-request transition buttons, no `Events Log` tab, and no upload forms.
- **Header badges:** `Test: Passed` and `PDF: Differences found` shown separately.
- **Metadata grid:** `Batch`, `Environment`, `Duration`, `Started`, `Finished` (plus `Test data: vX` only if linked via API).
- **Tabs:**
  - **Steps (1):** Shows `Trigger monthly invoice PDF generation` (`Passed`).
  - **PDF Checks (1):** Shows `Done`, `Differences found`, `1` difference, and **View details** button.
  - **Generated PDFs (1):** Shows the `source_reference`, `invoice`, and current status (read-only).
  - **Files:** Shows attached files (e.g., `Log file`, `PDF document`, `Comparison report`) with **Type**, **Size**, **Added**, and **Open** (no `SHA-256` column).

### 8.5 PDF Comparison (`/comparisons/:runId`)

Click **View PDF comparison** on the mismatch run:

- **Header badges:** `Done` and `Differences found`, plus **Download report** button.
- **Options:** Displays plain-English chip `Ignore whitespace: No`.
- **Expected vs. Actual:** Renders automatically (no JSON modal needed) with side-by-side cards:
  - **Approved PDF (Expected):** contains `Total Due: $125.00`.
  - **Generated PDF (Actual):** contains `Total Due: $199.00`.
- **Differences (1):** Table shows Page `1`, Severity **`High`**, Type **`Text difference`**, and description. (Severity filter options: `All levels`, `High`, `Warning`, `Note`; page number filter.)
- **Files:** Lists `PDF document` and `Comparison report` with **Open** links (no `SHA-256` column, no upload form).
- Open the **match** comparison (`/comparisons/$MATCH_CMP_ID`): **Expected vs. Actual** card is hidden, and **Differences (0)** shows **No differences found — The generated PDF matched the approved PDF.**

### 8.6 Approved PDFs (`/baselines` & `/baselines/:id`)

- Table lists **Name**, **Document type**, **Versions**, **Latest version**, **Status**, **Created** (no `ID`, `Version ID`, or `SHA-256` columns).
- Detail page shows **Upload a new PDF version**, **Link existing artifact** button, **Archive** button, **Version history**, and **Preview · v1** inline PDF iframe.

### 8.7 Test Cases (`/catalog`)

- Tabs: **Sections & Cases**, **Linked tags**, **Projects** (no `Test Data`, no `Resolve tag` debugger, no UUID columns).
- Clicking **New project**, **Add level**, **Add section**, or **Add test case** shows only the human-friendly fields by default; optional key overrides sit under **Advanced**.

### 8.8 Responsive check (mobile `390×844`)

- Resize the browser to ~`390px` wide: hamburger menu button appears in the top bar; opening it shows the left drawer over a darkened/blurred backdrop; tapping outside or clicking `×` closes it; resizing back to desktop hides the hamburger button.

---

## 9. Part E — Additional and negative test scenarios

Run these to verify backend invariants and edge cases:

### 9.1 Idempotency replay (`200`) and conflict (`409`)

```sh
# Exact same key + same body → 200 OK with same run ID
curl -sS -o /dev/null -w "Replay HTTP %{http_code}\n" -X POST "$API/api/v1/comparison-runs" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: manual-match-key-${SUFFIX}" \
  -d "{\"baselineVersionId\":\"$BASELINE_VERSION_ID\",\"source\":{\"type\":\"local\",\"documentId\":\"$MATCH_DOC_ID\"},\"comparisonOptions\":{\"ignoreWhitespace\":false},\"timeoutSeconds\":120,\"scenarioAttemptId\":\"$MATCH_ATTEMPT_ID\",\"documentRequestId\":\"$MATCH_DOC_REQ_ID\"}"

# Same key + changed options → 409 Conflict
curl -sS -w "\nConflict HTTP %{http_code}\n" -X POST "$API/api/v1/comparison-runs" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: manual-match-key-${SUFFIX}" \
  -d "{\"baselineVersionId\":\"$BASELINE_VERSION_ID\",\"source\":{\"type\":\"local\",\"documentId\":\"$MATCH_DOC_ID\"},\"comparisonOptions\":{\"ignoreWhitespace\":true},\"timeoutSeconds\":120,\"scenarioAttemptId\":\"$MATCH_ATTEMPT_ID\",\"documentRequestId\":\"$MATCH_DOC_REQ_ID\"}"
```

### 9.2 Missing PDF timeout (`timed_out`)

Queue a standalone comparison run for a document ID that will never be written, with the minimum `timeoutSeconds: 10`:

```sh
TIMEOUT_CMP_ID=$(curl -sS -X POST "$API/api/v1/comparison-runs" \
  -H "Content-Type: application/json" \
  -d "{\"baselineVersionId\":\"$BASELINE_VERSION_ID\",\"source\":{\"type\":\"local\",\"documentId\":\"missing-${SUFFIX}\"},\"comparisonOptions\":{\"ignoreWhitespace\":false},\"timeoutSeconds\":10}" | jq -r '.id')

sleep 12
curl -sS "$API/api/v1/reports/comparisons/${TIMEOUT_CMP_ID}" | jq '{comparisonStatus, comparisonVerdict, failureCode}'
```

- **Expected JSON:** `comparisonStatus: "timed_out"`, `comparisonVerdict: null`, non-null `failureCode`.
- **Expected UI:** Appears under **Test Runs → PDF Checks Only** with badge **`Timed out`**; detail page shows **Why this check did not finish**.

### 9.3 Post-finish immutability (`409` on steps, `201` on events)

```sh
# Adding a step result to an already-finished attempt is rejected (409)
curl -sS -w "\nStep after finish HTTP %{http_code}\n" -X POST "$API/api/v1/mvp/step_results" \
  -H "Content-Type: application/json" \
  -d "{\"attempt_id\":\"$MATCH_ATTEMPT_ID\",\"sequence_no\":2,\"name\":\"Late step\",\"status\":\"passed\"}"

# Appending an execution event after finish is still allowed (201)
curl -sS -w "\nEvent after finish HTTP %{http_code}\n" -X POST "$API/api/v1/mvp/execution_events" \
  -H "Content-Type: application/json" \
  -d "{\"attempt_id\":\"$MATCH_ATTEMPT_ID\",\"event_key\":\"evt-late-${SUFFIX}\",\"event_type\":\"post.note\"}"
```

### 9.4 Archiving behavior

1. In **Test Cases**, click the archive icon on a test case, then toggle **Show archived**.
2. Switch to **Linked tags** → click **Link tag** → confirm the archived test case is **excluded** from the **Test case** dropdown.
3. On **Approved PDFs**, archiving a PDF hides it from the default list until **Include archived** is checked, while past comparison runs remain readable.

### 9.5 Document request status transitions (API)

Optional manual transitions (`submitted`, `ready`, `failed`, `timed_out`) are exposed on `POST /api/v1/mvp/document_requests/:id/finish` with `{ "status": "submitted" }` (valid from `pending`).

### 9.6 Link existing artifact (Approved PDFs)

On **Approved PDF Details** (`/baselines/:id`), click **Link existing artifact** and enter an existing PDF artifact UUID from the API upload response (e.g., `jq '.version.artifactId'`) to register another immutable version without re-uploading bytes.

---

## 10. Validation checklist

| #   | Check                          | Expected                                                                                                                    | Pass? |
| --- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ----- |
| 1   | `/ready` & top-bar health chip | `Online` / `Server: Online`, `Database: Healthy`, `File storage: Healthy`, `Scalar UI (/docs)` present, no `OpenAPI` button | ☐     |
| 2   | Setup via UI/API               | Project, section level, section, test case, linked tag (`@invoice_pdf`), approved PDF `v1` visible cleanly                  | ☐     |
| 3   | Non-blocking handoff           | Attempt marked `Passed` before PDF exists; UI shows `Passed` + `Waiting`/`Queued` + `—`                                     | ☐     |
| 4   | Match workflow                 | Worker reaches `Done` + `Matched` with `0` differences                                                                      | ☐     |
| 5   | Mismatch workflow              | Worker reaches `Done` + `Differences found`; `Expected vs. Actual` shows `$125.00` vs `$199.00` automatically               | ☐     |
| 6   | Overview KPIs                  | `Test cases: 1`, `Tests passed: 100.0%`, `PDFs checked: 2`, `PDF match rate: 50.0%`                                         | ☐     |
| 7   | `/history` redirect & filters  | `/history` redirects to `/runs`; Environment, Test result, PDF match, From/To, Clear filters work                           | ☐     |
| 8   | Read-only Test Run Details     | No mutation/simulator forms; `Steps`, `PDF Checks`, `Generated PDFs`, `Files` tabs clean                                    | ☐     |
| 9   | Idempotency & immutability     | Replay `200`, conflict `409`, late step `409`, late event `201`                                                             | ☐     |
| 10  | Missing PDF timeout            | Transitions to `Timed out` after `timeoutSeconds` with reason displayed                                                     | ☐     |
| 11  | Archiving                      | Archived test case excluded from **Link tag** dropdown; historical runs intact                                              | ☐     |
| 12  | Mobile drawer (`390×844`)      | Hamburger opens drawer over darkened backdrop; closes cleanly; no topbar truncation                                         | ☐     |

---

## 11. Troubleshooting and cleanup

### Common issues

- **`404` on `/api/v1/*` or `/docs`:** Confirm `NODE_ENV !== 'production'` and `HOST=127.0.0.1` in `.env`, then restart the API.
- **Comparison stays `waiting` forever:**
  - Verify the worker process is running (`npm run dev` or `npm run dev:worker`).
  - Confirm `LOCAL_DOCUMENT_API_ENABLED=true` is set on the API and `LOCAL_DOCUMENT_DIR` points to the same folder where you moved `.pdf` files.
  - Check `GET /api/v1/documents/<docId>/status` returns `READY` and the file is a valid PDF (not a symlink or `.tmp` file).
- **Overview briefly shows `404` after wiping the DB:** `localStorage` may hold the previous project's UUID. Wait for projects to refresh or select the new project in the top-bar dropdown.
- **Inspecting full request schemas:** Open `http://127.0.0.1:3000/docs` (Scalar UI) to browse and test every endpoint interactively.
- **Additional backend docs:** See [automation-ingestion-api.md](automation-ingestion-api.md), [baseline-api.md](baseline-api.md), and [release-testing.md](release-testing.md).

### Cleanup

Remove temporary local files created during this manual walkthrough:

```sh
rm -rf tmp-manual-test
rm -f local-documents/manual-match-*.pdf local-documents/manual-mismatch-*.pdf
```

To archive the manual test project and approved PDF via API:

```sh
curl -sS -X POST "$API/api/v1/mvp/projects/${PROJECT_ID}/archive" | jq '.archived_at'
curl -sS -X POST "$API/api/v1/baselines/${BASELINE_ID}/archive" | jq '.archivedAt'
```

_(For a completely fresh local database, recreate your disposable DB and rerun `npm run db:migrate --workspace=@intellidocqe/persistence` — do not delete Docker volumes to troubleshoot credentials.)_
