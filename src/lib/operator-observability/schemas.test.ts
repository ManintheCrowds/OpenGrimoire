import { describe, expect, it } from 'vitest';

import {
  operatorProbeIngestBodySchema,
  ROUTINE_RUN_REASON_MAX,
  WATCHTOWER_SCAN_FINDINGS_MAX,
} from './schemas';

describe('operatorProbeIngestBodySchema', () => {
  it('parses minimal valid body', () => {
    const r = operatorProbeIngestBodySchema.safeParse({
      probe_type: 'cursor_path_analysis',
      target_host: 'api.cursor.com',
      runner_id: 'ci-1',
      runner_type: 'ci',
      summary: { ok: true },
    });
    expect(r.success).toBe(true);
  });

  it('rejects oversized raw_blob', () => {
    const r = operatorProbeIngestBodySchema.safeParse({
      probe_type: 'cursor_path_analysis',
      target_host: 'api.cursor.com',
      runner_id: 'x',
      runner_type: 'laptop_script',
      summary: {},
      raw_blob: 'a'.repeat(512_001),
    });
    expect(r.success).toBe(false);
  });

  it('rejects invalid runner_type', () => {
    const r = operatorProbeIngestBodySchema.safeParse({
      probe_type: 'cursor_path_analysis',
      target_host: 'api.cursor.com',
      runner_id: 'x',
      runner_type: 'datacenter',
      summary: {},
    });
    expect(r.success).toBe(false);
  });
});

describe('operatorProbeIngestBodySchema — routine_run', () => {
  const validRoutineRun = () => ({
    probe_type: 'routine_run' as const,
    runner_id: 'box-routine-collector',
    runner_type: 'og_server' as const,
    summary: {
      agent_id: 'a40a9b69-b1d1-4603-9bc6-14825fa9a9ac',
      routine_id: 'friday-raise',
      routine_name: 'Friday raise',
      fired_at: '2026-11-14T15:00:00Z',
      finished_at: '2026-11-14T15:04:30Z',
      outcome: 'done',
      reason: 'Opened draft PR; CI green.',
    },
  });

  it('parses a valid routine run record', () => {
    const r = operatorProbeIngestBodySchema.safeParse(validRoutineRun());
    expect(r.success).toBe(true);
  });

  it('parses minimal routine run (optional fields omitted)', () => {
    const r = operatorProbeIngestBodySchema.safeParse({
      probe_type: 'routine_run',
      runner_id: 'x',
      runner_type: 'ci',
      summary: {
        agent_id: 'bot-1',
        routine_id: 'nightly',
        fired_at: '2026-11-14T09:00:00-06:00',
        outcome: 'nothing_to_do',
      },
    });
    expect(r.success).toBe(true);
  });

  it('rejects an unknown outcome', () => {
    const body = validRoutineRun();
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: { ...body.summary, outcome: 'partial' },
    });
    expect(r.success).toBe(false);
  });

  it('rejects an overlong reason', () => {
    const body = validRoutineRun();
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: { ...body.summary, reason: 'r'.repeat(ROUTINE_RUN_REASON_MAX + 1) },
    });
    expect(r.success).toBe(false);
  });

  it('accepts reason at the length cap', () => {
    const body = validRoutineRun();
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: { ...body.summary, reason: 'r'.repeat(ROUTINE_RUN_REASON_MAX) },
    });
    expect(r.success).toBe(true);
  });

  it('rejects unknown/extra fields in summary (e.g. free-form message text)', () => {
    const body = validRoutineRun();
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: { ...body.summary, message: 'full chat transcript here' },
    });
    expect(r.success).toBe(false);
  });

  it('rejects extra top-level fields (target_host, raw_blob)', () => {
    expect(
      operatorProbeIngestBodySchema.safeParse({ ...validRoutineRun(), target_host: 'api.cursor.com' }).success
    ).toBe(false);
    expect(operatorProbeIngestBodySchema.safeParse({ ...validRoutineRun(), raw_blob: 'x' }).success).toBe(false);
  });

  it('rejects missing agent_id', () => {
    const body = validRoutineRun();
    const { agent_id: _omit, ...summary } = body.summary;
    void _omit;
    const r = operatorProbeIngestBodySchema.safeParse({ ...body, summary });
    expect(r.success).toBe(false);
  });

  it('rejects agent_id with whitespace (display names are not ids)', () => {
    const body = validRoutineRun();
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: { ...body.summary, agent_id: 'Grok Bot' },
    });
    expect(r.success).toBe(false);
  });

  it('rejects non-ISO fired_at and finished_at before fired_at', () => {
    const body = validRoutineRun();
    expect(
      operatorProbeIngestBodySchema.safeParse({ ...body, summary: { ...body.summary, fired_at: 'yesterday' } })
        .success
    ).toBe(false);
    expect(
      operatorProbeIngestBodySchema.safeParse({
        ...body,
        summary: { ...body.summary, finished_at: '2026-11-14T14:00:00Z' },
      }).success
    ).toBe(false);
  });

  it('rejects unknown probe_type', () => {
    const r = operatorProbeIngestBodySchema.safeParse({ ...validRoutineRun(), probe_type: 'chat_log' });
    expect(r.success).toBe(false);
  });
});

describe('operatorProbeIngestBodySchema — watchtower_scan', () => {
  const validScan = () => ({
    probe_type: 'watchtower_scan' as const,
    runner_id: 'watchtower-scan-ingest',
    runner_type: 'laptop_script' as const,
    summary: {
      scanner_version: 1,
      scanned_at: '2026-12-30T15:00:00Z',
      source: 'notes.md',
      exit_code: 1 as const,
      fail_on: 'high' as const,
      counts_by_severity: { total: 3, high: 2, medium: 1, low: 0 },
      counts_by_analyzer: { leak: 2, injection: 1 },
      findings: [
        { rule_id: 'bearer_token', severity: 'high' as const, analyzer: 'leak' },
        { rule_id: 'email_like', severity: 'medium' as const, analyzer: 'leak', line: 4 },
        { rule_id: 'ignore_safe_mode', severity: 'high' as const, analyzer: 'injection' },
      ],
    },
  });

  it('parses a valid watchtower scan record', () => {
    const r = operatorProbeIngestBodySchema.safeParse(validScan());
    expect(r.success).toBe(true);
  });

  it('parses a scan with zero findings', () => {
    const body = validScan();
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: {
        ...body.summary,
        exit_code: 0,
        counts_by_severity: { total: 0, high: 0, medium: 0, low: 0 },
        counts_by_analyzer: {},
        findings: [],
      },
    });
    expect(r.success).toBe(true);
  });

  it('rejects unknown keys in summary (snippets / raw text cannot ride along)', () => {
    const body = validScan();
    expect(
      operatorProbeIngestBodySchema.safeParse({
        ...body,
        summary: { ...body.summary, snippet: 'Bearer ***' },
      }).success
    ).toBe(false);
    expect(
      operatorProbeIngestBodySchema.safeParse({
        ...body,
        summary: { ...body.summary, raw_text: 'file contents' },
      }).success
    ).toBe(false);
  });

  it('rejects a snippet field on a finding', () => {
    const body = validScan();
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: {
        ...body.summary,
        findings: [{ ...body.summary.findings[0], redacted_snippet: 'Bearer ***' }],
      },
    });
    expect(r.success).toBe(false);
  });

  it('rejects an oversized findings list', () => {
    const body = validScan();
    const findings = Array.from({ length: WATCHTOWER_SCAN_FINDINGS_MAX + 1 }, (_, i) => ({
      rule_id: `rule_${i}`,
      severity: 'low' as const,
      analyzer: 'leak',
    }));
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: { ...body.summary, findings },
    });
    expect(r.success).toBe(false);
  });

  it('accepts findings at the list cap', () => {
    const body = validScan();
    const findings = Array.from({ length: WATCHTOWER_SCAN_FINDINGS_MAX }, (_, i) => ({
      rule_id: `rule_${i}`,
      severity: 'low' as const,
      analyzer: 'leak',
    }));
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: { ...body.summary, findings },
    });
    expect(r.success).toBe(true);
  });

  it('rejects extra top-level fields (target_host, raw_blob)', () => {
    expect(
      operatorProbeIngestBodySchema.safeParse({ ...validScan(), target_host: 'scan' }).success
    ).toBe(false);
    expect(operatorProbeIngestBodySchema.safeParse({ ...validScan(), raw_blob: 'x' }).success).toBe(false);
  });

  it('rejects an absolute source path and unknown exit_code', () => {
    const body = validScan();
    expect(
      operatorProbeIngestBodySchema.safeParse({
        ...body,
        summary: { ...body.summary, source: '/tmp/notes.md' },
      }).success
    ).toBe(false);
    expect(
      operatorProbeIngestBodySchema.safeParse({
        ...body,
        summary: { ...body.summary, exit_code: 3 },
      }).success
    ).toBe(false);
  });

  it('rejects scanned_at without an offset', () => {
    const body = validScan();
    const r = operatorProbeIngestBodySchema.safeParse({
      ...body,
      summary: { ...body.summary, scanned_at: '2026-12-30T15:00:00' },
    });
    expect(r.success).toBe(false);
  });
});
