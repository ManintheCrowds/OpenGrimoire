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
import { extractHostArg, resolveBindHost } from './lib/bind-host.mjs';

const [mode, ...argv] = process.argv.slice(2);
if (!['dev', 'start', 'standalone'].includes(mode ?? '')) {
  console.error('usage: node scripts/serve.mjs <dev|start|standalone> [next args]');
  process.exit(2);
}

const { requestedHost, rest } = extractHostArg(argv);
const bind = resolveBindHost({ requestedHost });
if (!bind.ok) {
  console.error(`[opengrimoire] ${bind.error}`);
  process.exit(1);
}
if (bind.warning) console.warn(`[opengrimoire] ${bind.warning}`);

if (mode === 'standalone') {
  // `.next/standalone/server.js` reads HOSTNAME and PORT from the environment.
  process.env.HOSTNAME = bind.host;
  await import(pathToFileURL(path.resolve(process.cwd(), 'server.js')).href);
} else {
  const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
  const child = spawn(process.execPath, [nextBin, mode, '-H', bind.host, ...rest], {
    stdio: 'inherit',
    env: process.env,
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}
