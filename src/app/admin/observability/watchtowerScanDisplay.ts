/** Display helpers for `probe_type: watchtower_scan` rows on `/admin/observability` (read-only, defensive). */

export type WatchtowerScanFindingDisplay = {
  ruleId: string;
  severity: string;
  analyzer: string;
  line: number | null;
};

export type WatchtowerScanListDisplay = {
  source: string;
  scannerVersion: string;
  scannedAt: string;
  exitCode: number;
  failOn: string;
  total: number;
  high: number;
  medium: number;
  low: number;
  analyzerCounts: { analyzer: string; count: number }[];
  findings: WatchtowerScanFindingDisplay[];
};

const EXIT_CHIP_CLASS: Record<number, string> = {
  0: 'bg-emerald-100 text-emerald-900',
  1: 'bg-red-100 text-red-900',
  2: 'bg-amber-100 text-amber-900',
};

const SEVERITY_CHIP_CLASS: Record<string, string> = {
  high: 'bg-red-100 text-red-900',
  medium: 'bg-amber-100 text-amber-900',
  low: 'bg-gray-100 text-gray-800',
};

const CHIP_BASE = 'inline-block w-fit rounded text-xs font-semibold px-2 py-0.5';

export function watchtowerScanExitChipClass(exitCode: number): string {
  return `${CHIP_BASE} ${EXIT_CHIP_CLASS[exitCode] ?? 'bg-amber-100 text-amber-900'}`;
}

export function watchtowerScanSeverityChipClass(severity: string): string {
  return `${CHIP_BASE} ${SEVERITY_CHIP_CLASS[severity] ?? 'bg-amber-100 text-amber-900'}`;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function versionLabel(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return str(v);
}

function findingDisplay(raw: unknown): WatchtowerScanFindingDisplay | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  const ruleId = str(f.rule_id);
  const severity = str(f.severity);
  const analyzer = str(f.analyzer);
  if (!ruleId || !severity || !analyzer) return null;
  const line = num(f.line);
  return { ruleId, severity, analyzer, line: line !== null && line > 0 ? line : null };
}

/** Returns null when the row is not a watchtower scan or the stored summary is malformed. */
export function watchtowerScanListDisplay(
  probeType: string,
  summary: unknown
): WatchtowerScanListDisplay | null {
  if (probeType !== 'watchtower_scan' || !summary || typeof summary !== 'object') return null;
  const s = summary as Record<string, unknown>;
  const source = str(s.source);
  const scannerVersion = versionLabel(s.scanner_version);
  const scannedAt = str(s.scanned_at);
  const exitCode = num(s.exit_code);
  const failOn = str(s.fail_on);
  if (!source || !scannerVersion || !scannedAt || exitCode === null || !failOn) return null;

  const counts =
    s.counts_by_severity && typeof s.counts_by_severity === 'object'
      ? (s.counts_by_severity as Record<string, unknown>)
      : {};
  const total = num(counts.total) ?? 0;
  const high = num(counts.high) ?? 0;
  const medium = num(counts.medium) ?? 0;
  const low = num(counts.low) ?? 0;

  const analyzerCounts: { analyzer: string; count: number }[] = [];
  if (s.counts_by_analyzer && typeof s.counts_by_analyzer === 'object') {
    for (const [analyzer, count] of Object.entries(s.counts_by_analyzer as Record<string, unknown>)) {
      const n = num(count);
      if (n !== null) analyzerCounts.push({ analyzer, count: n });
    }
  }

  const findings: WatchtowerScanFindingDisplay[] = [];
  if (Array.isArray(s.findings)) {
    for (const item of s.findings) {
      const d = findingDisplay(item);
      if (d) findings.push(d);
    }
  }

  return {
    source,
    scannerVersion,
    scannedAt,
    exitCode,
    failOn,
    total,
    high,
    medium,
    low,
    analyzerCounts,
    findings,
  };
}
