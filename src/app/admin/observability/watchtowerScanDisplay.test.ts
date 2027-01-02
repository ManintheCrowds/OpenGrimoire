import { describe, expect, it } from 'vitest';

import {
  watchtowerScanExitChipClass,
  watchtowerScanListDisplay,
  watchtowerScanSeverityChipClass,
} from './watchtowerScanDisplay';

describe('watchtowerScanListDisplay', () => {
  it('returns display fields for a watchtower_scan summary', () => {
    const d = watchtowerScanListDisplay('watchtower_scan', {
      scanner_version: 1,
      scanned_at: '2026-12-30T15:00:00Z',
      source: 'notes.md',
      exit_code: 1,
      fail_on: 'high',
      counts_by_severity: { total: 3, high: 2, medium: 1, low: 0 },
      counts_by_analyzer: { leak: 2, injection: 1 },
      findings: [
        { rule_id: 'bearer_token', severity: 'high', analyzer: 'leak' },
        { rule_id: 'email_like', severity: 'medium', analyzer: 'leak', line: 4 },
      ],
    });
    expect(d).toMatchObject({
      source: 'notes.md',
      scannerVersion: '1',
      exitCode: 1,
      failOn: 'high',
      total: 3,
      high: 2,
      medium: 1,
      low: 0,
    });
    expect(d?.findings).toHaveLength(2);
    expect(d?.findings[1]?.line).toBe(4);
    expect(d?.analyzerCounts).toEqual([
      { analyzer: 'leak', count: 2 },
      { analyzer: 'injection', count: 1 },
    ]);
  });

  it('returns null for other probe types or malformed summaries', () => {
    expect(watchtowerScanListDisplay('routine_run', { source: 'notes.md' })).toBeNull();
    expect(watchtowerScanListDisplay('watchtower_scan', { source: 'notes.md' })).toBeNull();
    expect(watchtowerScanListDisplay('watchtower_scan', null)).toBeNull();
  });

  it('maps exit codes and severities to chip classes', () => {
    expect(watchtowerScanExitChipClass(0)).toContain('emerald');
    expect(watchtowerScanExitChipClass(1)).toContain('red');
    expect(watchtowerScanSeverityChipClass('high')).toContain('red');
    expect(watchtowerScanSeverityChipClass('low')).toContain('gray');
  });
});
