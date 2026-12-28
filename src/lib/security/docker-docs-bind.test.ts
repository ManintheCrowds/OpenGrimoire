import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '..', '..', '..');

function markdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...markdownFiles(full));
    else if (name.endsWith('.md')) out.push(full);
  }
  return out;
}

const docs = [
  ...markdownFiles(path.join(repoRoot, 'docs')),
  ...['README.md', 'DEPLOYMENT.md', 'CLAUDE.md', 'TROUBLESHOOTING.md'].map((f) => path.join(repoRoot, f)),
];

describe('docs never tell people to publish on every interface', () => {
  it('docker run examples publish on 127.0.0.1 (no bare -p <port>:<port>)', () => {
    const offenders: string[] = [];
    for (const file of docs) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/docker run\b.*\s-p\s+\d+:\d+/.test(line)) offenders.push(`${path.relative(repoRoot, file)}:${i + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it('no Dockerfile example sets HOSTNAME or OPENGRIMOIRE_HOST to 0.0.0.0 without the opt-in nearby', () => {
    const offenders: string[] = [];
    for (const file of docs) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!/^\s*ENV\s+(HOSTNAME|OPENGRIMOIRE_HOST)\s+"?0\.0\.0\.0/.test(line)) return;
        const window = lines.slice(Math.max(0, i - 3), i + 4).join('\n');
        if (/^\s*ENV\s+HOSTNAME/.test(line) || !/OPENGRIMOIRE_ALLOW_NONLOOPBACK/.test(window)) {
          offenders.push(`${path.relative(repoRoot, file)}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
