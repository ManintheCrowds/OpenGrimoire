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
/**
 * Other IPv4 spellings that resolvers accept: dotted forms with any hex part (`0xC0.0xA8.0.1`),
 * a single hex integer (`0xC0A80101`), and a 9-10 digit decimal integer up to 2^32-1
 * (`3232235777`). Eight-digit integers (1.0.0.0 to 5.245.224.255) are let through because they
 * collide with YYYYMMDD dates, and short dotted forms like `127.1` read as version numbers.
 */
const IPV4_HEX_DOTTED = /(?<![\w.])(?:(?:0x[0-9a-f]{1,8}|\d{1,10})\.){1,3}(?:0x[0-9a-f]{1,8}|\d{1,10})(?![\w.])/i;
const IPV4_HEX_INT = /(?<![\w.])0x[0-9a-f]{7,8}(?![\w.])/i;
const DECIMAL_INT = /(?<![\w.])\d{9,10}(?![\w.])/g;
function hasIntegerIp(value: string): boolean {
  if (IPV4_HEX_INT.test(value)) return true;
  const dotted = value.match(IPV4_HEX_DOTTED);
  if (dotted && /0x/i.test(dotted[0])) return true;
  for (const m of Array.from(value.matchAll(DECIMAL_INT))) {
    const n = Number(m[0]);
    if (n >= 0x01000000 && n <= 0xffffffff) return true;
  }
  return false;
}

/** Full 8-group form, or any compressed form with `::` (e.g. `::1`, `fe80::1`). */
const IPV6_FULL = /(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])/i;
const IPV6_COMPRESSED =
  /(?<![\w:])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?(?![\w:])/i;

/** Script-capable or local URI schemes, with or without `//`. */
const SCRIPT_URI = /\b(?:javascript|vbscript|livescript|file):|\bdata:[a-z]+\/[a-z0-9.+-]+/i;

/** scheme://anything, plus protocol-relative //host and www.host forms. */
const URL_WITH_HOST = /(?:\b[a-z][a-z0-9+.-]*:\/\/[^\s/]+)|(?:(?<![\w/])\/\/[a-z0-9-]+\.)|(?:\bwww\.[a-z0-9-]+)/i;

/**
 * Known public and private TLDs. Used to refuse file-name-looking names that still embed a host
 * (`acme.com.md`), not to decide what a hostname is.
 */
const KNOWN_TLDS = new Set(
  'com net org io dev app ai co cloud local localdomain internal lan home corp intranet xyz me gov edu mil int info biz us uk de fr eu ca au in jp cn ru br nl ch se no tech site online sh gg ly so to tv fm run page link shop store invalid onion'.split(
    ' ',
  ),
);

/** File extensions that may end a dotted name without it counting as a hostname. */
export const TEAM_TEXT_FILE_EXTENSIONS: ReadonlySet<string> = new Set(
  'ts tsx js jsx mjs cjs md mdx json jsonl yml yaml toml txt csv log py rs go rb java kt swift sh html css scss sql lock png jpg jpeg gif svg pdf'.split(
    ' ',
  ),
);

/**
 * Any dotted name whose last label is two or more letters is treated as a hostname
 * (`acme-client.shop`, `host.example`), unless the last label is a file extension from the
 * allowlist and no earlier label is a known TLD (`route.ts` and `next.js` pass; `acme.com.md`
 * does not). `localhost` is always a hostname.
 */
const DOTTED_NAME = new RegExp(
  String.raw`(?<![\w.-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}])?\.)+\p{L}{2,}(?![\p{L}\p{N}_-])`,
  'gu',
);
function hasHostname(value: string): boolean {
  if (/\blocalhost\b/i.test(value)) return true;
  for (const match of Array.from(value.matchAll(DOTTED_NAME))) {
    const labels = match[0].toLowerCase().split('.');
    const last = labels[labels.length - 1];
    if (!TEAM_TEXT_FILE_EXTENSIONS.has(last)) return true;
    if (labels.slice(1, -1).some((label: string) => KNOWN_TLDS.has(label))) return true;
  }
  return false;
}

/** Windows drive paths (C:\ or C:/), UNC shares (\\server\share), and home-relative ~/ paths. */
const WINDOWS_PATH = /(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\[^\\\s]+\\/;
const HOME_PATH = /(?:^|[\s"'(=:,])~[\\/]/;
/**
 * Relative and variable-based home or parent paths: `~user/`, `$HOME/`, `${HOME}/`,
 * `%USERPROFILE%`, `../x`, `./x/y`, and `home/<name>` or `Users/<name>` without a leading slash.
 */
const RELATIVE_HOME_PATH =
  /(?:^|[\s"'(=:,])(?:~[A-Za-z0-9._-]+[\\/]|\$\{?HOME\}?(?:[\\/]|$)|%(?:USERPROFILE|HOMEPATH|HOMEDRIVE|APPDATA|LOCALAPPDATA)%|\.\.[\\/]|\.[\\/][A-Za-z0-9._-]+[\\/])|(?:^|[^\w/\\])(?:home|Users)[\\/][A-Za-z0-9._-]+/i;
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
  { errorClass: 'contains_url', test: (v) => URL_WITH_HOST.test(v) || SCRIPT_URI.test(v) },
  {
    errorClass: 'contains_ip',
    test: (v) => IPV4.test(v) || IPV6_FULL.test(v) || IPV6_COMPRESSED.test(v) || hasIntegerIp(v),
  },
  {
    errorClass: 'contains_path',
    test: (v) =>
      WINDOWS_PATH.test(v) ||
      HOME_PATH.test(v) ||
      RELATIVE_HOME_PATH.test(v) ||
      POSIX_MULTI.test(v) ||
      POSIX_ROOT.test(v),
  },
  { errorClass: 'contains_hostname', test: (v) => hasHostname(v) },
];

/** Control and line-separator characters are never allowed in a one-line status label. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Invisible format characters (zero-width joiners, bidi overrides, soft hyphen, BOM, tags...). */
const FORMAT_CHARS = new RegExp(String.raw`\p{Cf}`, 'u');

/**
 * Latin look-alikes that NFKC leaves alone: Cyrillic and Greek letters that render like ASCII,
 * plus dot and at-sign stand-ins and bracketed "[at]" / "(dot)" / "[.]" / "[@]" (defanged). Folding them lets the
 * scanners see `аcme.com` (Cyrillic а) or `name [at] host [dot] shop` as what they are.
 */
const HOMOGLYPHS: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y',
  х: 'x', ѕ: 's', і: 'i', ї: 'i', ј: 'j', ԁ: 'd', ӏ: 'l', ԛ: 'q', ԝ: 'w', ɡ: 'g',
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', У: 'Y', Х: 'X',
  Ѕ: 'S', І: 'I', Ј: 'J',
  α: 'a', ο: 'o', ν: 'v', ρ: 'p', τ: 't', υ: 'u', ι: 'i', κ: 'k', ε: 'e',
  Α: 'A', Β: 'B', Ε: 'E', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Χ: 'X',
  Υ: 'Y', Ζ: 'Z',
  '。': '.', '｡': '.', '․': '.', '‧': '.', '·': '.', '∙': '.', '⋅': '.', '•': '.',
  '﹫': '@', '＠': '@',
};
const HOMOGLYPH_RE = new RegExp(`[${Object.keys(HOMOGLYPHS).join('')}]`, 'gu');

function foldLookalikes(value: string): string {
  return value
    .replace(HOMOGLYPH_RE, (ch) => HOMOGLYPHS[ch] ?? ch)
    .replace(/\s*[[({<]\s*(?:at|@)\s*[\])}>]\s*/gi, '@')
    .replace(/\s*[[({<]\s*(?:dot|\.)\s*[\])}>]\s*/gi, '.');
}

/**
 * The forms of a value that every scanner checks: the raw text, its NFKC normalization
 * (fullwidth `＠`/`．`, ligatures, compatibility digits) and the look-alike fold of that.
 */
export function teamTextVariants(value: string): string[] {
  const nfkc = value.normalize('NFKC');
  return Array.from(new Set([value, nfkc, foldLookalikes(nfkc)]));
}

/**
 * Run the scanners over one value. `skipEntropy` is private to `scanTeamAgentId`: it drops only the
 * high-entropy test and keeps the credential-prefix test, so a canonical UUID agent_id can pass
 * while every other scanner still runs. Free text never reaches this with `skipEntropy` set.
 */
function scanValue(value: string, skipEntropy: boolean): TeamErrorClass | null {
  if (Array.from(value).length > TEAM_TEXT_MAX_CHARS) return 'field_too_long';
  const nfkc = value.normalize('NFKC');
  if (Array.from(nfkc).length > TEAM_TEXT_MAX_CHARS * 2) return 'field_too_long';
  if (CONTROL_CHARS.test(value) || CONTROL_CHARS.test(nfkc)) return 'invalid_characters';
  if (FORMAT_CHARS.test(value) || FORMAT_CHARS.test(nfkc)) return 'invalid_characters';
  const variants = teamTextVariants(value);
  for (const scanner of TEAM_TEXT_SCANNERS) {
    const test =
      skipEntropy && scanner.errorClass === 'contains_secret' ? (v: string) => SECRET_PREFIX.test(v) : scanner.test;
    if (variants.some((v) => test(v))) return scanner.errorClass;
  }
  return null;
}

/**
 * Check one free-text value. Returns the first matching error class, or null when the value is
 * acceptable. The value itself is never returned or logged.
 */
export function scanTeamText(value: string): TeamErrorClass | null {
  return scanValue(value, false);
}

/** agent_id spells IPs with hyphens (`ip-10-0-0-1`); its own regex already rules out `.`, `@`, `/`. */
const HYPHEN_IPV4 = /(?<![\d])(?:\d{1,3}-){3}\d{1,3}(?![\d])/;

/**
 * The one exemption from the entropy check, for `agent_id` only: a canonical lowercase 8-4-4-4-12
 * hex UUID, matched as the whole string. Deliberately narrow:
 * - anchored `^...$` with no `m` flag (JS `$` does not match before a trailing newline), so a
 *   UUID with a suffix, prefix, newline, braces, `urn:uuid:` or no dashes is not exempt;
 * - lowercase only (no `i` flag), matching the lowercase-only AGENT_ID format in schema.ts. An
 *   uppercase UUID is refused there as invalid_agent_id and is never exempted here;
 * - not exported and not wired into scanTeamText, so free text (topic, task, blocker, ask, name)
 *   always gets the full entropy check.
 */
const CANONICAL_UUID_AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Scan an agent_id that already matched its format regex. It goes through the same scanners as
 * free text (secrets, decimal IPs, ...) plus a hyphenated-IPv4 check. A canonical UUID skips only
 * the high-entropy test (a random UUID looks like a token to it); the credential-prefix, IP, path,
 * URL and hostname checks still run.
 */
export function scanTeamAgentId(value: string): TeamErrorClass | null {
  if (HYPHEN_IPV4.test(value)) return 'contains_ip';
  return scanValue(value, CANONICAL_UUID_AGENT_ID.test(value));
}
