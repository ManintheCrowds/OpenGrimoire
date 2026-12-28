import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '..', '..', '..');

function ignored(file: string): boolean {
  // Exit 0 = ignored, 1 = not ignored, 128 = not a git checkout.
  const r = spawnSync('git', ['check-ignore', '-q', '--no-index', file], { cwd: repoRoot });
  if (r.status === 128 || r.error) throw new Error('git check-ignore is unavailable here');
  return r.status === 0;
}

describe('.gitignore keeps local key and env files out of the repo', () => {
  it.each([
    '.env',
    '.env.local',
    '.env.production',
    '.env.production.local',
    '.envrc',
    '.graph-key',
    'graph-key.txt',
    'brain-map.key',
    'server.pem',
    'secrets/graph.txt',
    '.vault/token',
  ])('ignores %s', (file) => {
    expect(ignored(file)).toBe(true);
  });

  it('still tracks .env.example', () => {
    expect(ignored('.env.example')).toBe(false);
  });
});
