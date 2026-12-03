/**
 * Post-listen check: after the server is up, read the addresses it actually bound to and refuse
 * to keep running on a non-loopback address unless OPENGRIMOIRE_ALLOW_NONLOOPBACK is set.
 *
 * This catches any path the argument parser misses (a future Next flag, an env var Next reads,
 * a config change). It is Linux-only: it reads /proc/net/tcp{,6} and maps LISTEN sockets to the
 * server's process tree through /proc/<pid>/fd. On other platforms it reports `unsupported`.
 */
import fs from 'node:fs';
import { ALLOW_NONLOOPBACK_ENV, isLoopbackHost } from './bind-host.mjs';

const TCP_LISTEN = '0A';

/** Decode a /proc/net/tcp hex IPv4 address (little-endian). */
function decodeIpv4(hex) {
  const n = Number.parseInt(hex, 16);
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255].join('.');
}

/** Decode a /proc/net/tcp6 hex IPv6 address (four little-endian 32-bit words). */
function decodeIpv6(hex) {
  const bytes = [];
  for (let w = 0; w < 4; w += 1) {
    const word = hex.slice(w * 8, w * 8 + 8);
    for (let b = 3; b >= 0; b -= 1) bytes.push(Number.parseInt(word.slice(b * 2, b * 2 + 2), 16));
  }
  // IPv4-mapped (::ffff:a.b.c.d): report the IPv4 address.
  if (bytes.slice(0, 10).every((x) => x === 0) && bytes[10] === 255 && bytes[11] === 255) {
    return bytes.slice(12).join('.');
  }
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  const full = groups.join(':');
  if (full === '0:0:0:0:0:0:0:0') return '::';
  if (full === '0:0:0:0:0:0:0:1') return '::1';
  return full;
}

/**
 * Parse /proc/net/tcp or tcp6 text into LISTEN sockets.
 * @param {string} text
 * @param {4 | 6} family
 * @returns {{ address: string; port: number; inode: string }[]}
 */
export function parseProcNetTcp(text, family) {
  const out = [];
  for (const line of text.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 10 || cols[3] !== TCP_LISTEN) continue;
    const [addrHex, portHex] = cols[1].split(':');
    out.push({
      address: family === 4 ? decodeIpv4(addrHex) : decodeIpv6(addrHex),
      port: Number.parseInt(portHex, 16),
      inode: cols[9],
    });
  }
  return out;
}

/** The pid plus every descendant pid (Next dev runs the server in a child process). */
function processTree(rootPid) {
  const parents = new Map();
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
      const ppid = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1];
      parents.set(entry, ppid);
    } catch {
      /* process exited */
    }
  }
  const tree = new Set([String(rootPid)]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of parents) {
      if (!tree.has(pid) && tree.has(ppid)) {
        tree.add(pid);
        grew = true;
      }
    }
  }
  return tree;
}

function socketInodes(pids) {
  const inodes = new Set();
  for (const pid of pids) {
    let fds = [];
    try {
      fds = fs.readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (m) inodes.add(m[1]);
      } catch {
        /* fd closed */
      }
    }
  }
  return inodes;
}

/**
 * LISTEN addresses owned by a process tree, or null when /proc is not available.
 * @param {number} rootPid
 * @returns {{ address: string; port: number }[] | null}
 */
export function listListeningAddresses(rootPid) {
  if (process.platform !== 'linux' || !fs.existsSync('/proc/net/tcp')) return null;
  const inodes = socketInodes(processTree(rootPid));
  const read = (file, family) => {
    try {
      return parseProcNetTcp(fs.readFileSync(file, 'utf8'), family);
    } catch {
      return [];
    }
  };
  return [...read('/proc/net/tcp', 4), ...read('/proc/net/tcp6', 6)]
    .filter((s) => inodes.has(s.inode))
    .map(({ address, port }) => ({ address, port }));
}

/**
 * @param {{ address: string; port: number }[]} listeners
 * @param {Record<string, string | undefined>} env
 * @returns {{ ok: true } | { ok: false; error: string }}
 */
export function checkBoundAddresses(listeners, env = process.env) {
  const optIn = ['1', 'true'].includes((env[ALLOW_NONLOOPBACK_ENV] ?? '').trim().toLowerCase());
  if (optIn) return { ok: true };
  const bad = listeners.find((l) => !isLoopbackHost(l.address));
  if (!bad) return { ok: true };
  return {
    ok: false,
    error:
      `Server is listening on non-loopback address "${bad.address}" (port ${bad.port}) without ` +
      `${ALLOW_NONLOOPBACK_ENV}=1. Shutting down.`,
  };
}

/**
 * Poll until the process tree is listening, then check the bound addresses. Keeps checking
 * for `watchMs` in case more listeners appear (Next dev starts its server late).
 * @param {{ pid: number; env?: Record<string, string | undefined>; onViolation: (error: string) => void;
 *           onUnsupported?: () => void; intervalMs?: number; watchMs?: number }} opts
 * @returns {() => void} stop function
 */
export function watchBoundAddresses({
  pid,
  env = process.env,
  onViolation,
  onUnsupported,
  intervalMs = 250,
  watchMs = 120_000,
}) {
  const started = Date.now();
  const timer = setInterval(() => {
    const listeners = listListeningAddresses(pid);
    if (listeners === null) {
      clearInterval(timer);
      onUnsupported?.();
      return;
    }
    const result = checkBoundAddresses(listeners, env);
    if (!result.ok) {
      clearInterval(timer);
      onViolation(result.error);
      return;
    }
    if (Date.now() - started > watchMs) clearInterval(timer);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
