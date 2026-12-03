import type { TeamErrorClass } from './errors';

/** Hard cap for every free-text field (topic, task, blocker, ask, name). */
export const TEAM_TEXT_MAX_CHARS = 80;

/**
 * Free text must not carry contact details, network locations, filesystem paths or credentials.
 * Each scanner maps to one fixed error class. The scanners are intentionally conservative: a
 * status line is a short label ("reviewing topic-one"), so a false positive costs a rephrase,
 * while a false negative would put private data on a shared dashboard.
 */
type Scanner = { errorClass: TeamErrorClass; test: (value: string) => boolean };

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.]*\d)/;
/** Full 8-group form, or any compressed form with `::` (e.g. `::1`, `fe80::1`). */
const IPV6_FULL = /(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])/i;
const IPV6_COMPRESSED =
  /(?<![\w:])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?(?![\w:])/i;

/** scheme://anything, plus protocol-relative //host and www.host forms. */
const URL_WITH_HOST = /(?:\b[a-z][a-z0-9+.-]*:\/\/[^\s/]+)|(?:(?<![\w/])\/\/[a-z0-9-]+\.)|(?:\bwww\.[a-z0-9-]+)/i;

/** Bare hostnames: dotted names ending in a common public or private TLD, or `localhost`. */
const HOSTNAME =
  /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|dev|app|ai|co|cloud|local|localdomain|internal|lan|home|corp|intranet|xyz|me|gov|edu|mil|int|info|biz|us|uk|de|fr|eu|ca|au|in|jp|cn|ru|br|nl|ch|se|no|tech|site|online|sh|gg|ly|so|to|tv|fm|run|page|link)\b|\blocalhost\b/i;

/** Windows drive paths (C:\ or C:/), UNC shares (\\server\share), and home-relative ~/ paths. */
const WINDOWS_PATH = /(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\[^\\\s]+\\/;
const HOME_PATH = /(?:^|[\s"'(=:,])~[\\/]/;
/**
 * POSIX absolute paths: a token that starts with `/` and has two or more segments
 * (`/srv/app`), or one segment naming a common root directory (`/home`, `/etc`, ...).
 */
const POSIX_MULTI = /(?:^|[\s"'(=:,[])\/[A-Za-z0-9._@-]+\/[A-Za-z0-9._@-]+/;
const POSIX_ROOT =
  /(?:^|[\s"'(=:,[])\/(?:home|Users|root|etc|var|tmp|opt|mnt|srv|usr|bin|sbin|private|Volumes|workspace|proc|dev|sys|media|cursor)(?![A-Za-z0-9._-])/;

/** Common credential prefixes (GitHub, Slack, AWS, Google, OpenAI-style, Stripe, GitLab, npm, HF, JWT, PEM). */
const SECRET_PREFIX =
  /\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[abprs]-[A-Za-z0-9-]{6,}|xapp-[A-Za-z0-9-]{6,}|(?:AKIA|ASIA)[A-Z0-9]{12,}|AIza[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{12,}|(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}|glpat-[A-Za-z0-9_-]{8,}|npm_[A-Za-z0-9]{12,}|hf_[A-Za-z0-9]{12,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,})|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{8,}/;

function shannonEntropy(token: string): number {
  const counts = new Map<string, number>();
  for (const ch of token) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of Array.from(counts.values())) {
    const p = n / token.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * High-entropy tokens: 20+ characters from a key/base64/hex alphabet, mixing at least two
 * character classes, with Shannon entropy of 3.5 bits/char or more. Normal words and kebab-case
 * labels ("topic-one", "agent-alpha") stay well under that.
 */
function hasHighEntropyToken(value: string): boolean {
  const tokens = value.match(/[A-Za-z0-9+/=_-]{20,}/g) ?? [];
  return tokens.some((token) => {
    const classes =
      Number(/[a-z]/.test(token)) + Number(/[A-Z]/.test(token)) + Number(/[0-9]/.test(token));
    return classes >= 2 && shannonEntropy(token) >= 3.5;
  });
}

export const TEAM_TEXT_SCANNERS: readonly Scanner[] = [
  { errorClass: 'contains_secret', test: (v) => SECRET_PREFIX.test(v) || hasHighEntropyToken(v) },
  { errorClass: 'contains_email', test: (v) => EMAIL.test(v) },
  { errorClass: 'contains_url', test: (v) => URL_WITH_HOST.test(v) },
  { errorClass: 'contains_ip', test: (v) => IPV4.test(v) || IPV6_FULL.test(v) || IPV6_COMPRESSED.test(v) },
  {
    errorClass: 'contains_path',
    test: (v) => WINDOWS_PATH.test(v) || HOME_PATH.test(v) || POSIX_MULTI.test(v) || POSIX_ROOT.test(v),
  },
  { errorClass: 'contains_hostname', test: (v) => HOSTNAME.test(v) },
];

/** Control and line-separator characters are never allowed in a one-line status label. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * Check one free-text value. Returns the first matching error class, or null when the value is
 * acceptable. The value itself is never returned or logged.
 */
export function scanTeamText(value: string): TeamErrorClass | null {
  if (Array.from(value).length > TEAM_TEXT_MAX_CHARS) return 'field_too_long';
  if (CONTROL_CHARS.test(value)) return 'invalid_characters';
  for (const scanner of TEAM_TEXT_SCANNERS) {
    if (scanner.test(value)) return scanner.errorClass;
  }
  return null;
}
