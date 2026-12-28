import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildGraph,
  extractLinks,
  parseFrontmatter,
  resolveLinkTarget,
} from '../../../scripts/build-brain-map.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..', '..', '..');
const script = path.join(repoRoot, 'scripts', 'build-brain-map.mjs');
const committedGraph = path.join(repoRoot, 'server-data', 'brain-map', 'brain-map-graph.json');
const sampleCorpus = path.join(repoRoot, 'docs', 'sample-brain-map');

const VALID_GROUPS = new Set(['core', 'memory', 'publishing', 'tools', 'skills', 'general']);

type GraphNode = {
  id: string;
  group: string;
  accessCount: number;
  path: string;
  layer?: string;
};

type GraphEdge = {
  source: string;
  target: string;
  weight: number;
  sessionType: string;
  sessions: string[];
};

type GraphDoc = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  generated: string;
  sessionCount: number;
  sourceRoots?: Array<{ path: string; label: string }>;
};

const tempDirs: string[] = [];

function makeTempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(root: string, rel: string, contents: string) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents, 'utf8');
}

function assertPortableGraph(graph: GraphDoc) {
  const serialized = JSON.stringify(graph);
  expect(serialized).not.toMatch(/[A-Za-z]:\\/);
  expect(serialized).not.toContain(repoRoot);
  expect(serialized).not.toMatch(/\/(?:home|Users|root|tmp|var|opt)\//);
  for (const node of graph.nodes) {
    expect(node.id).not.toMatch(/^[A-Za-z]:/);
    expect(node.path).not.toMatch(/^[A-Za-z]:/);
    expect(node.id.includes('\\')).toBe(false);
    expect(node.path.includes('\\')).toBe(false);
  }
  for (const root of graph.sourceRoots ?? []) {
    expect(root.path).not.toMatch(/^[A-Za-z]:/);
    expect(path.isAbsolute(root.path)).toBe(false);
    expect(root.path.includes('\\')).toBe(false);
  }
}

function assertSchema(graph: GraphDoc) {
  expect(Array.isArray(graph.nodes)).toBe(true);
  expect(Array.isArray(graph.edges)).toBe(true);
  expect(typeof graph.generated).toBe('string');
  expect(Number.isNaN(Date.parse(graph.generated))).toBe(false);
  expect(typeof graph.sessionCount).toBe('number');
  const ids = new Set(graph.nodes.map((node) => node.id));
  for (const node of graph.nodes) {
    expect(typeof node.id).toBe('string');
    expect(VALID_GROUPS.has(node.group)).toBe(true);
    expect(typeof node.accessCount).toBe('number');
    expect(typeof node.path).toBe('string');
  }
  for (const edge of graph.edges) {
    expect(ids.has(edge.source)).toBe(true);
    expect(ids.has(edge.target)).toBe(true);
    expect(typeof edge.weight).toBe('number');
    expect(typeof edge.sessionType).toBe('string');
    expect(Array.isArray(edge.sessions)).toBe(true);
  }
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('build-brain-map frontmatter and links', () => {
  it('parses bounded YAML-like frontmatter fields', () => {
    const { frontmatter, body } = parseFrontmatter(`---
id: custom-id
group: tools
layer: vault
compass_axis: alignment
insight_level: curated
trust_score: 0.85
grimoire_tags: [alpha, beta]
---
# Title
See [[other]]
`);
    expect(frontmatter).toEqual({
      id: 'custom-id',
      group: 'tools',
      layer: 'vault',
      compass_axis: 'alignment',
      insight_level: 'curated',
      trust_score: 0.85,
      grimoire_tags: ['alpha', 'beta'],
    });
    expect(body).toContain('# Title');
  });

  it('accepts tags as an alias and a YAML list', () => {
    const { frontmatter } = parseFrontmatter(`---
tags:
  - fixture
  - opengrimoire
---
body
`);
    expect(frontmatter.grimoire_tags).toEqual(['fixture', 'opengrimoire']);
  });

  it('ignores unsafe frontmatter ids and unknown groups', () => {
    const { frontmatter } = parseFrontmatter(`---
id: ../../etc/passwd
group: not-a-real-group
trust_score: nope
---
body
`);
    expect(frontmatter.id).toBeUndefined();
    expect(frontmatter.group).toBeUndefined();
    expect(frontmatter.trust_score).toBeUndefined();
  });

  it('extracts markdown links and wikilinks, skipping fenced code', () => {
    const links = extractLinks(`
See [Brain map](brain-map.md) and [[architecture|Architecture]].
\`\`\`
[hidden](secret.md)
[[secret]]
\`\`\`
`);
    expect(links.markdown).toEqual(['brain-map.md']);
    expect(links.wiki).toEqual(['architecture']);
  });
});

describe('build-brain-map graph assembly', () => {
  it('builds deterministic nodes and edges from markdown and wikilinks', () => {
    const root = makeTempDir('og-brain-map-corpus-');
    writeFile(
      root,
      'alpha.md',
      `---
group: core
---
Link to [Beta](beta.md) and [[gamma]].
`,
    );
    writeFile(root, 'beta.md', 'Back to [[alpha]] and [Gamma](./gamma.md).\n');
    writeFile(root, 'nested/gamma.md', 'Points at [Alpha](../alpha.md).\n');

    const first = buildGraph({
      sources: [{ dir: root, label: 'fixture' }],
      generated: '2026-12-23T15:00:00Z',
    });
    const second = buildGraph({
      sources: [{ dir: root, label: 'fixture' }],
      generated: '2026-12-23T15:00:00Z',
    });

    expect(first).toEqual(second);
    expect(first.generated).toBe('2026-12-23T15:00:00Z');
    expect(first.sessionCount).toBe(3);
    expect(first.nodes.map((node: GraphNode) => node.id)).toEqual(['alpha.md', 'beta.md', 'nested/gamma.md']);
    expect(first.edges.length).toBeGreaterThanOrEqual(2);
    const pair = first.edges.find(
      (edge: GraphEdge) =>
        (edge.source === 'alpha.md' && edge.target === 'beta.md') ||
        (edge.source === 'beta.md' && edge.target === 'alpha.md'),
    );
    expect(pair?.weight).toBeGreaterThanOrEqual(2);
    assertSchema(first);
    assertPortableGraph(first);
  });

  it('returns an empty graph for an empty directory', () => {
    const root = makeTempDir('og-brain-map-empty-');
    const graph = buildGraph({
      sources: [{ dir: root, label: 'empty' }],
      generated: '2026-12-23T15:00:00Z',
    });
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
    expect(graph.sessionCount).toBe(0);
    expect(graph.sourceRoots).toEqual([{ path: path.basename(root), label: 'empty' }]);
  });

  it('skips hidden files, vendor dirs, and markdown links that escape the source root', () => {
    const parent = makeTempDir('og-brain-map-escape-');
    const root = path.join(parent, 'corpus');
    fs.mkdirSync(root);
    writeFile(parent, 'outside.md', '# outside\n');
    writeFile(root, '.hidden.md', '# hidden\nSee [outside](../outside.md)\n');
    writeFile(root, 'node_modules/pkg.md', '# vendor\n');
    writeFile(
      root,
      'inside.md',
      'Safe note linking [outside](../outside.md) and [hidden](.hidden.md).\n',
    );

    const graph = buildGraph({
      sources: [{ dir: root, label: 'corpus' }],
      generated: '2026-12-23T15:00:00Z',
    });
    expect(graph.nodes.map((node: GraphNode) => node.id)).toEqual(['inside.md']);
    expect(graph.edges).toEqual([]);
  });

  it('skips symlinks whose resolved target escapes the source root', () => {
    const parent = makeTempDir('og-brain-map-symlink-');
    const root = path.join(parent, 'corpus');
    fs.mkdirSync(root);
    writeFile(parent, 'secret.md', '# secret\n');
    writeFile(root, 'ok.md', 'See [[secret]] and [secret](secret.md).\n');
    fs.symlinkSync(path.join(parent, 'secret.md'), path.join(root, 'secret.md'));

    const graph = buildGraph({
      sources: [{ dir: root, label: 'corpus' }],
      generated: '2026-12-23T15:00:00Z',
    });
    expect(graph.nodes.map((node: GraphNode) => node.id)).toEqual(['ok.md']);
    expect(graph.edges).toEqual([]);
  });

  it('does not resolve traversal targets even when the path string is relative', () => {
    const parent = makeTempDir('og-brain-map-resolve-');
    const root = path.join(parent, 'corpus');
    fs.mkdirSync(root);
    writeFile(root, 'from.md', 'x\n');
    writeFile(parent, 'outside.md', 'y\n');
    const fromFile = {
      absPath: path.join(root, 'from.md'),
      relPosix: 'from.md',
      sourceIndex: 0,
      text: '',
      frontmatter: {},
    };
    const source = { absRoot: root, publicPath: 'corpus', label: 'corpus' };
    const byRel = new Map([['0:from.md', fromFile]]);
    const byBase = new Map([['0:from.md', [fromFile]]]);
    expect(resolveLinkTarget('../outside.md', fromFile, source, byRel, byBase)).toBeNull();
  });
});

describe('committed sample graph and CLI', () => {
  it('validates the committed server-data/brain-map/brain-map-graph.json schema and sample corpus', () => {
    const raw = fs.readFileSync(committedGraph, 'utf8');
    const graph = JSON.parse(raw) as GraphDoc;
    assertSchema(graph);
    assertPortableGraph(graph);
    expect(graph.nodes.length).toBeGreaterThan(0);
    expect(graph.edges.length).toBeGreaterThan(0);
    expect(graph.sessionCount).toBe(graph.nodes.length);
    expect(graph.sourceRoots?.[0]?.path).toBe('docs/sample-brain-map');
    expect(raw).not.toContain('portfolio-harness');
    expect(raw).not.toContain('D:\\');

    const rebuilt = buildGraph({
      sources: [{ dir: sampleCorpus, label: 'sample-vault' }],
      generated: graph.generated,
    });
    expect(rebuilt.nodes.map((node: GraphNode) => node.id)).toEqual(graph.nodes.map((node) => node.id));
    expect(rebuilt.edges).toEqual(graph.edges);
  });

  it('runs npm-equivalent CLI against the sample corpus', () => {
    const outDir = makeTempDir('og-brain-map-cli-');
    const outFile = path.join(outDir, 'graph.json');
    const result = spawnSync(
      process.execPath,
      [script, '--sample', '--out', outFile, '--generated', '2026-12-23T15:00:00Z'],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Wrote \d+ nodes/);
    const graph = JSON.parse(fs.readFileSync(outFile, 'utf8')) as GraphDoc;
    assertSchema(graph);
    assertPortableGraph(graph);
    expect(graph.nodes.length).toBeGreaterThan(0);
  });
});
