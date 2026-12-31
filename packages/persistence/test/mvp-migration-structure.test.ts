import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
const root = new URL('../drizzle/', import.meta.url);
const journal = JSON.parse(
  readFileSync(new URL('meta/_journal.json', root), 'utf8'),
) as { entries: Array<{ tag: string }> };
test('MVP migration journal is ordered and preserves existing migrations', () => {
  expect(journal.entries.map((entry) => entry.tag)).toEqual([
    '0000_database_foundation',
    '0001_run_api',
    '0002_project_catalog',
    '0003_execution_history',
    '0004_document_links',
    '0005_evidence_links',
    '0006_phase1_to_4_hardening',
    '0007_worker_leases',
    '0008_comparison_findings',
    '0009_reporting_indexes',
    '0010_baseline_metadata',
  ]);
  for (const entry of journal.entries) {
    const sql = readFileSync(new URL(`${entry.tag}.sql`, root), 'utf8');
    expect(sql.length).toBeGreaterThan(100);
    expect(/DROP TABLE|TRUNCATE /i.test(sql)).toBe(false);
  }
});
test('MVP relationships and immutability are declared', () => {
  const read = (file: string) => readFileSync(new URL(file, root), 'utf8');
  expect(read('0002_project_catalog.sql')).toMatch(/project_node_validate/);
  expect(read('0003_execution_history.sql')).toMatch(
    /immutable_test_data_version/,
  );
  expect(read('0003_execution_history.sql')).toMatch(/attempt_data_project/);
  expect(read('0004_document_links.sql')).toMatch(
    /immutable_document_request_inputs/,
  );
  expect(read('0005_evidence_links.sql')).toMatch(/evidence_single_owner/);
  expect(read('0006_phase1_to_4_hardening.sql')).toMatch(
    /immutable_execution_batch_inputs/,
  );
  expect(read('0006_phase1_to_4_hardening.sql')).toMatch(
    /immutable_evidence_links/,
  );
  expect(read('0007_worker_leases.sql')).toMatch(
    /comparison_runs_lease_pair_check/,
  );
  expect(read('0008_comparison_findings.sql')).toMatch(
    /immutable_comparison_findings/,
  );
  expect(read('0009_reporting_indexes.sql')).toMatch(
    /comparison_runs_attempt_created_idx/,
  );
  expect(read('0010_baseline_metadata.sql')).toMatch(
    /baselines_project_created_idx/,
  );
});
