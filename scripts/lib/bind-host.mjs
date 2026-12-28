/**
 * Bind-address policy for every OpenGrimoire server entry point
 * (`npm run dev`, `npm start`, and the Docker standalone server).
 *
 * Default is loopback. A non-loopback bind (0.0.0.0, a LAN address, a hostname) is
 * refused unless OPENGRIMOIRE_ALLOW_NONLOOPBACK is `1` or `true`, and then it logs a warning.
 * The requested host comes from `-H/--hostname` or OPENGRIMOIRE_HOST. The generic HOSTNAME
 * variable is deliberately not read: shells and containers set it to the machine name.
 */

export const DEFAULT_BIND_HOST = '127.0.0.1';
export const ALLOW_NONLOOPBACK_ENV = 'OPENGRIMOIRE_ALLOW_NONLOOPBACK';

/** @param {string} host */
export function isLoopbackHost(host) {
  const h = String(host).trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1') return true;
  // Whole 127.0.0.0/8 block, dotted-quad only (no shorthand like "127.1" or "0x7f.1").
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return Boolean(m) && [m[1], m[2], m[3]].every((o) => Number(o) <= 255);
}

/**
 * @param {{ requestedHost?: string | undefined; env?: Record<string, string | undefined> }} input
 * @returns {{ ok: true; host: string; warning?: string } | { ok: false; error: string }}
 */
export function resolveBindHost({ requestedHost, env = process.env } = {}) {
  const requested = (requestedHost ?? env.OPENGRIMOIRE_HOST ?? '').trim() || DEFAULT_BIND_HOST;
  if (isLoopbackHost(requested)) return { ok: true, host: requested };

  const optIn = ['1', 'true'].includes((env[ALLOW_NONLOOPBACK_ENV] ?? '').trim().toLowerCase());
  if (!optIn) {
    return {
      ok: false,
      error:
        `Refusing to listen on non-loopback address "${requested}". ` +
        `OpenGrimoire binds to ${DEFAULT_BIND_HOST} by default. ` +
        `Set ${ALLOW_NONLOOPBACK_ENV}=1 to expose it on the network deliberately.`,
    };
  }
  return {
    ok: true,
    host: requested,
    warning:
      `WARNING: listening on non-loopback address "${requested}" because ` +
      `${ALLOW_NONLOOPBACK_ENV} is set. Graph and collector routes are reachable from the network; ` +
      `keep every gate secret configured and put the server behind TLS.`,
  };
}

/**
 * Pulls the host out of a CLI arg list. Recognised forms: `-H x`, `-Hx`, `-H=x`,
 * `--hostname x` and `--hostname=x`.
 *
 * Fails closed: any other argument that starts with `-H` or `--host` (for example
 * `--hostname0.0.0.0` or `--host=0.0.0.0`), a host flag with no value, or more than one host flag
 * is an error, so no host value can slip through to Next in `rest`.
 *
 * @param {string[]} args
 * @returns {{ requestedHost: string | undefined; rest: string[]; error?: string }}
 */
export function extractHostArg(args) {
  const rest = [];
  const hosts = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = String(args[i]);
    if (a === '-H' || a === '--hostname') {
      const value = args[i + 1];
      if (value === undefined || String(value).startsWith('-')) {
        return { requestedHost: undefined, rest: [], error: `${a} needs a value` };
      }
      hosts.push(String(value));
      i += 1;
    } else if (a.startsWith('--hostname=') || a.startsWith('-H=')) {
      hosts.push(a.slice(a.indexOf('=') + 1));
    } else if (a.startsWith('-H') && a.length > 2) {
      hosts.push(a.slice(2));
    } else if (a.startsWith('--host')) {
      return {
        requestedHost: undefined,
        rest: [],
        error: `Unrecognised host argument "${a}". Use -H <host> or --hostname=<host>.`,
      };
    } else {
      rest.push(a);
    }
  }
  if (hosts.length > 1) {
    return { requestedHost: undefined, rest: [], error: 'More than one host argument given; pass -H once.' };
  }
  if (hosts.length === 1 && !hosts[0].trim()) {
    return { requestedHost: undefined, rest: [], error: 'Empty host argument.' };
  }
  return { requestedHost: hosts[0], rest };
}

/**
 * Last line of defence after argument parsing: any leftover argument that still looks like a host
 * flag means the parser missed a form, so refuse rather than let Next pick it up.
 * @param {string[]} rest
 * @returns {string | null} the offending argument, or null
 */
export function findLeftoverHostArg(rest) {
  return rest.find((a) => /^(-H|--host)/.test(String(a))) ?? null;
}
