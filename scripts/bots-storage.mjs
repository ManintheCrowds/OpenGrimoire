#!/usr/bin/env node
/**
 * Local operator commands for Bestiary storage. Never runs automatically.
 *   node scripts/bots-storage.mjs prune
 *   node scripts/bots-storage.mjs seed
 *   node scripts/bots-storage.mjs release-personal <bot_id> --confirm
 */
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const command = process.argv[2];
const releasing =
  command === 'release-personal' && process.argv.length === 5 && process.argv[4] === '--confirm';
if (!releasing && (process.argv.length !== 3 || (command !== 'prune' && command !== 'seed'))) {
  console.error('usage: node scripts/bots-storage.mjs <prune|seed>');
  console.error('   or: node scripts/bots-storage.mjs release-personal <bot_id> --confirm');
  process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveTypeScript(candidate) {
  for (const suffix of ['', '.ts', '/index.ts']) {
    const file = candidate + suffix;
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return pathToFileURL(file).href;
  }
  return null;
}

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { url: 'data:text/javascript,export default {}', shortCircuit: true };
    }
    let candidate = null;
    if (specifier.startsWith('@/')) candidate = path.join(root, 'src', specifier.slice(2));
    else if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file:') &&
      !context.parentURL.includes('/node_modules/')
    ) {
      candidate = fileURLToPath(new URL(specifier, context.parentURL));
    }
    if (candidate) {
      const resolved = resolveTypeScript(candidate);
      if (resolved) return { url: resolved, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.json') && !url.includes('/node_modules/')) {
      const source = fs.readFileSync(fileURLToPath(url), 'utf8');
      return { format: 'module', source: 'export default ' + source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

try {
  const repo = await import(pathToFileURL(path.join(root, 'src/lib/storage/repositories/bot-profiles.ts')).href);
  const { getSqlite } = await import(pathToFileURL(path.join(root, 'src/db/client.ts')).href);
  if (releasing) {
    const { isBotId } = await import(pathToFileURL(path.join(root, 'src/lib/bots/schema.ts')).href);
    const botId = process.argv[3];
    if (!isBotId(botId)) throw new Error('invalid bot id');
    console.log(JSON.stringify({ released: repo.releasePersonalBot(botId) }));
  } else if (command === 'prune') {
    console.log(JSON.stringify({ pruned: repo.pruneExpiredBotProfiles() }));
  } else {
    const entries = JSON.parse(fs.readFileSync(path.join(root, 'docs/examples/bot-profiles.seed.json'), 'utf8'));
    console.log(JSON.stringify({ created: repo.seedBotProfiles(entries) }));
  }
  getSqlite().close();
} catch {
  console.error('bots storage command failed');
  process.exit(1);
}
