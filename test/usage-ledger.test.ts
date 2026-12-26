import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMPTY_REPORT, isUsageReport } from '../src/shared/usageLedger';

describe('usage ledger contract', () => {
  it('accepts the report the Rust side writes', () => {
    expect(isUsageReport(JSON.parse(readFileSync('test/fixtures/usage-ledger/report.json', 'utf8')))).toBe(true);
  });
  it('rejects a report missing a breakdown and accepts the empty one', () => {
    const { byAccount: _gone, ...broken } = JSON.parse(readFileSync('test/fixtures/usage-ledger/report.json', 'utf8'));
    expect(isUsageReport(broken)).toBe(false);
    expect(isUsageReport(EMPTY_REPORT(30))).toBe(true);
  });
});
