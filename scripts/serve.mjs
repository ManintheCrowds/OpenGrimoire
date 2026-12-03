#!/usr/bin/env node
/**
 * Loopback-by-default launcher: `node scripts/serve.mjs <dev|start|standalone> [next args]`.
 * Policy lives in scripts/lib/bind-host.mjs. Next's own default is every interface, so
 * every server entry point goes through here and always passes an explicit host.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { extractHostArg, findLeftoverHostArg, resolveBindHost } from './lib/bind-host.mjs';
import { watchBoundAddresses } from './lib/bound-address.mjs';

const [mode, ...argv] = process.argv.slice(2);
if (!['dev', 'start', 'standalone'].includes(mode ?? '')) {
  console.error('usage: node scripts/serve.mjs <dev|start|standalone> [next args]');
  process.exit(2);
}

const { requestedHost, rest, error: argError } = extractHostArg(argv);
if (argError) {
  console.error(`[opengrimoire] ${argError}`);
  process.exit(1);
}
const leftover = findLeftoverHostArg(rest);
if (leftover) {
  console.error(`[opengrimoire] Refusing unrecognised host argument "${leftover}".`);
  process.exit(1);
}
const bind = resolveBindHost({ requestedHost });
if (!bind.ok) {
  console.error(`[opengrimoire] ${bind.error}`);
  process.exit(1);
}
if (bind.warning) console.warn(`[opengrimoire] ${bind.warning}`);

const onUnsupported = () =>
  console.warn('[opengrimoire] post-listen bind check unavailable on this platform (needs /proc).');

if (mode === 'standalone') {
  // `.next/standalone/server.js` reads HOSTNAME and PORT from the environment.
  process.env.HOSTNAME = bind.host;
  watchBoundAddresses({
    pid: process.pid,
    onUnsupported,
    onViolation: (error) => {
      console.error(`[opengrimoire] ${error}`);
      process.exit(1);
    },
  });
  await import(pathToFileURL(path.resolve(process.cwd(), 'server.js')).href);
} else {
  const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
  const child = spawn(process.execPath, [nextBin, mode, '-H', bind.host, ...rest], {
    stdio: 'inherit',
    env: process.env,
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
  let violated = false;
  watchBoundAddresses({
    pid: child.pid,
    onUnsupported,
    onViolation: (error) => {
      violated = true;
      console.error(`[opengrimoire] ${error}`);
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    },
  });
  child.on('exit', (code, signal) => process.exit(violated ? 1 : (code ?? (signal ? 1 : 0))));
}
