/**
 * Map moltbook_watchtower `watchtower_scan` JSON to a metadata-only OpenGrimoire ingest body.
 * Snippets, raw text, and unknown finding fields are dropped. Loopback URL policy lives here.
 *
 * Scanner: https://github.com/ManintheCrowds/moltbook_watchtower (README § Scan any text).
 */

export const DEFAULT_BASE_URL = 'http://127.0.0.1:3001';
export const ALLOW_REMOTE_ENV = 'WATCHTOWER_SCAN_INGEST_ALLOW_REMOTE';
export const INGEST_SECRET_ENV = 'OPERATOR_PROBE_INGEST_SECRET';
export const INGEST_HEADER = 'x-operator-probe-ingest-key';
export const INGEST_PATH = '/api/operator-probes/ingest';
export const FINDINGS_MAX = 50;
export const FAIL_ON_LEVELS = ['high', 'medium', 'low', 'none'];
export const SEVERITIES = ['high', 'medium', 'low'];
export const RUNNER_TYPES = ['laptop_script', 'ci', 'og_server'];

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const SOURCE_LABEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const RULE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const ANALYZER_ID = /^[a-z][a-z0-9_]{0,31}$/;
const SEVERITY_RANK = { low: 1, medium: 2, high: 3 };

/**
 * @param {unknown} value
 * @returns {string}
 */
function trimEnv(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Replace secret values in text so CLI errors never echo them.
 * @param {unknown} text
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {string}
 */
export function redactSecrets(text, env = process.env) {
  let out = String(text ?? '');
  const secret = trimEnv(env[INGEST_SECRET_ENV]);
  if (secret) out = out.split(secret).join('[redacted]');
  return out;
}

/**
 * Fail-closed base URL policy.
 * Loopback hosts only, unless WATCHTOWER_SCAN_INGEST_ALLOW_REMOTE is exactly `1`.
 * Embedded username/password credentials are always refused.
 *
 * @param {string | undefined} rawUrl
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {{ ok: true, origin: string, href: string } | { ok: false, reason: string }}
 */
export function validateBaseUrl(rawUrl, env = process.env) {
  const candidate = trimEnv(rawUrl) || DEFAULT_BASE_URL;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'invalid_scheme' };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'credentials_in_url' };
  }

  const host = parsed.hostname;
  const allowRemote = trimEnv(env[ALLOW_REMOTE_ENV]) === '1';
  if (!LOOPBACK_HOSTS.has(host) && !allowRemote) {
    return { ok: false, reason: 'remote_host_refused' };
  }

  return { ok: true, origin: parsed.origin, href: parsed.href };
}

/**
 * Turn a scanner `source` (often a filesystem path) into a stored label.
 * Absolute paths collapse to the basename; empty / unsafe values become `stdin`.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function sourceLabelFromScanner(raw) {
  if (typeof raw !== 'string') return 'stdin';
  let s = raw.trim();
  if (!s || s === '-' || s === '<stdin>') return 'stdin';
  s = s.replace(/\\/g, '/');
  if (s.startsWith('/') || /^[A-Za-z]:\//.test(s)) {
    const parts = s.split('/').filter(Boolean);
    s = parts[parts.length - 1] ?? 'stdin';
  }
  s = s.replace(/^\.\//, '');
  if (!SOURCE_LABEL.test(s) || s.includes('..') || s.includes('//')) return 'stdin';
  return s;
}

/**
 * @param {unknown} value
 * @returns {value is 0 | 1 | 2}
 */
function isExitCode(value) {
  return value === 0 || value === 1 || value === 2;
}

/**
 * Derive watchtower_scan exit code from findings and --fail-on (same rule as the scanner).
 * @param {{ severity?: unknown }[]} findings
 * @param {string} failOn
 * @returns {0 | 1}
 */
export function deriveExitCode(findings, failOn) {
  if (failOn === 'none') return 0;
  const floor = SEVERITY_RANK[failOn] ?? SEVERITY_RANK.high;
  const hit = findings.some((f) => (SEVERITY_RANK[f.severity] ?? 0) >= floor);
  return hit ? 1 : 0;
}

/**
 * @param {unknown} raw
 * @returns {{ analyzer: string, rule_id: string, severity: string, line?: number } | null}
 */
function mapFinding(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const f = /** @type {Record<string, unknown>} */ (raw);
  const analyzer = typeof f.analyzer === 'string' ? f.analyzer.trim() : '';
  const ruleId = typeof f.rule_id === 'string' ? f.rule_id.trim() : '';
  const severity = typeof f.severity === 'string' ? f.severity.trim() : '';
  if (!ANALYZER_ID.test(analyzer) || !RULE_ID.test(ruleId) || !SEVERITIES.includes(severity)) {
    return null;
  }
  /** @type {{ analyzer: string, rule_id: string, severity: string, line?: number }} */
  const out = { rule_id: ruleId, severity, analyzer };
  if (typeof f.line === 'number' && Number.isInteger(f.line) && f.line > 0) {
    out.line = f.line;
  }
  return out;
}

/**
 * Map a watchtower_scan JSON document to the ingest POST body.
 * Drops `redacted_snippet` and any other finding keys. Caps the stored finding list.
 *
 * @param {unknown} scanDoc
 * @param {{
 *   source?: string,
 *   failOn?: string,
 *   exitCode?: number,
 *   scannedAt?: string,
 *   runnerId?: string,
 *   runnerType?: string,
 * }} [opts]
 * @returns {{ ok: true, body: Record<string, unknown> } | { ok: false, reason: string }}
 */
export function mapWatchtowerScanToIngestBody(scanDoc, opts = {}) {
  if (!scanDoc || typeof scanDoc !== 'object' || Array.isArray(scanDoc)) {
    return { ok: false, reason: 'scan_not_object' };
  }
  const doc = /** @type {Record<string, unknown>} */ (scanDoc);
  if (!Array.isArray(doc.findings)) {
    return { ok: false, reason: 'findings_missing' };
  }

  const failOn = FAIL_ON_LEVELS.includes(opts.failOn ?? '') ? opts.failOn : 'high';
  const allMapped = [];
  /** @type {Record<string, number>} */
  const countsByAnalyzer = {};
  const countsBySeverity = { total: 0, high: 0, medium: 0, low: 0 };

  for (const raw of doc.findings) {
    const finding = mapFinding(raw);
    if (!finding) continue;
    countsBySeverity.total += 1;
    countsBySeverity[finding.severity] += 1;
    countsByAnalyzer[finding.analyzer] = (countsByAnalyzer[finding.analyzer] ?? 0) + 1;
    allMapped.push(finding);
  }
  const mapped = allMapped.slice(0, FINDINGS_MAX);

  let source = opts.source ? sourceLabelFromScanner(opts.source) : '';
  if (!source) {
    const first = doc.findings.find((f) => f && typeof f === 'object' && typeof f.source === 'string');
    source = sourceLabelFromScanner(first && typeof first === 'object' ? first.source : 'stdin');
  }

  const scannedAt =
    typeof opts.scannedAt === 'string' && opts.scannedAt.trim()
      ? opts.scannedAt.trim()
      : new Date().toISOString();

  let exitCode = opts.exitCode;
  if (!isExitCode(exitCode)) {
    exitCode = deriveExitCode(allMapped, failOn);
  }

  const version = doc.version;
  const scannerVersion =
    typeof version === 'number' && Number.isInteger(version)
      ? version
      : typeof version === 'string' && version.trim()
        ? version.trim()
        : 1;

  const runnerType = RUNNER_TYPES.includes(opts.runnerType ?? '') ? opts.runnerType : 'laptop_script';
  const runnerId =
    typeof opts.runnerId === 'string' && opts.runnerId.trim() ? opts.runnerId.trim().slice(0, 200) : 'watchtower-scan-ingest';

  return {
    ok: true,
    body: {
      probe_type: 'watchtower_scan',
      runner_id: runnerId,
      runner_type: runnerType,
      summary: {
        scanner_version: scannerVersion,
        scanned_at: scannedAt,
        source,
        exit_code: exitCode,
        fail_on: failOn,
        counts_by_severity: countsBySeverity,
        counts_by_analyzer: countsByAnalyzer,
        findings: mapped,
      },
    },
  };
}
