import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(path.join(repoRoot, rel), 'utf8');

describe('security docs match the repo', () => {
  it('NEXT_PUBLIC_AND_SECRETS names the pinned Next.js version', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
    const pinned = pkg.dependencies.next;
    const doc = read('docs/security/NEXT_PUBLIC_AND_SECRETS.md');
    const match = doc.match(/pins `next` and `eslint-config-next` to \*\*([0-9.]+)\*\*/);
    expect(match?.[1]).toBe(pinned);
  });

  it('PUBLIC_SURFACE_AUDIT does not list NEXT_PUBLIC_BRAIN_MAP_SECRET as an open finding', () => {
    const row = read('docs/security/PUBLIC_SURFACE_AUDIT.md')
      .split('\n')
      .find((line) => line.startsWith('| F3 |'));
    expect(row).toMatch(/Remediated/);
  });

  it('the app source no longer reads NEXT_PUBLIC_BRAIN_MAP_SECRET', () => {
    for (const rel of ['src/components/BrainMap/BrainMapGraph.tsx', 'src/lib/brain-map/request-auth.ts']) {
      expect(read(rel)).not.toContain('NEXT_PUBLIC_BRAIN_MAP_SECRET');
    }
  });
});
