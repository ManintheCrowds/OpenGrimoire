#!/usr/bin/env node
/**
 * Portable brain-map graph builder.
 *
 * Scans markdown under one or more source roots and writes the JSON contract
 * consumed by GET /api/brain-map/graph (see docs/BRAIN_MAP_SCHEMA.md).
 *
 * Zero runtime dependencies: Node.js standard library only.
 *
 * Usage:
 *   node scripts/build-brain-map.mjs
 *   node scripts/build-brain-map.mjs --sample
 *   node scripts/build-brain-map.mjs --source ./notes --out server-data/brain-map/brain-map-graph.local.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');
export const SAMPLE_CORPUS_DIR = path.join(REPO_ROOT, 'docs', 'sample-brain-map');
export const DEFAULT_SAMPLE_OUT = path.join(REPO_ROOT, 'server-data', 'brain-map', 'brain-map-graph.json');
export const DEFAULT_LOCAL_OUT = path.join(REPO_ROOT, 'server-data', 'brain-map', 'brain-map-graph.local.json');

const MAX_FILE_BYTES = 1_000_000;
const MAX_FRONTMATTER_BYTES = 8_192;
const MAX_SCALAR_CHARS = 256;
const MAX_TAG_COUNT = 32;
const MAX_TAG_CHARS = 64;
const VALID_GROUPS = new Set(['core', 'memory', 'publishing', 'tools', 'skills', 'general']);
const VALID_LAYERS = new Set(['state', 'vault']);
const SKIP_DIR_NAMES = new Set(['node_modules', '.git', '.hg', '.svn', '.obsidian', '.next', 'dist', 'coverage']);

const MARKDOWN_LINK_RE = /(?<!!)\[([^\]]*)\]\(([^)]+)\)/g;
const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;

/**
 * @typedef {{
 *   id?: string,
 *   group?: string,
 *   layer?: string,
 *   compass_axis?: string,
 *   insight_level?: string,
 *   trust_score?: number,
 *   grimoire_tags?: string[],
 * }} Frontmatter
 *
 * @typedef {{
 *   absPath: string,
 *   relPosix: string,
 *   sourceIndex: number,
 *   text: string,
 *   frontmatter: Frontmatter,
 * }} ScannedFile
 *
 * @typedef {{
 *   absRoot: string,
 *   publicPath: string,
 *   label: string,
 * }} SourceRoot
 */

export function toPosix(value) {
  return String(value).split(path.sep).join('/');
}

export function isInsideRoot(rootReal, candidateReal) {
  const rel = path.relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function clip(value, max) {
  const text = String(value).trim();
  return text.length > max ? text.slice(0, max) : text;
}

function unquote(value) {
  const text = String(value).trim();
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    return text.slice(1, -1);
  }
  return text;
}

function parseInlineList(raw) {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (!inner.trim()) return [];
  return inner
    .split(',')
    .map((part) => clip(unquote(part), MAX_TAG_CHARS))
    .filter(Boolean)
    .slice(0, MAX_TAG_COUNT);
}

/**
 * Bounded YAML-like frontmatter parser. No eval, no nested objects, no aliases.
 * @param {string} text
 * @returns {{ frontmatter: Frontmatter, body: string }}
 */
export function parseFrontmatter(text) {
  const source = String(text ?? '');
  if (!source.startsWith('---')) {
    return { frontmatter: {}, body: source };
  }
  const afterOpen = source.startsWith('---\r\n') ? 5 : source.startsWith('---\n') ? 4 : -1;
  if (afterOpen < 0) {
    return { frontmatter: {}, body: source };
  }
  const closeMatch = source.slice(afterOpen).match(/\r?\n---\r?\n/);
  if (!closeMatch || closeMatch.index === undefined) {
    return { frontmatter: {}, body: source };
  }
  const rawBlock = source.slice(afterOpen, afterOpen + closeMatch.index);
  if (Buffer.byteLength(rawBlock, 'utf8') > MAX_FRONTMATTER_BYTES) {
    return { frontmatter: {}, body: source };
  }
  const body = source.slice(afterOpen + closeMatch.index + closeMatch[0].length);
  /** @type {Frontmatter} */
  const frontmatter = {};
  const lines = rawBlock.split(/\r?\n/);
  /** @type {string | null} */
  let listKey = null;
  /** @type {string[]} */
  let listItems = [];

  const flushList = () => {
    if (!listKey) return;
    if (listKey === 'grimoire_tags' || listKey === 'tags') {
      const tags = listItems.map((item) => clip(item, MAX_TAG_CHARS)).filter(Boolean).slice(0, MAX_TAG_COUNT);
      if (tags.length) frontmatter.grimoire_tags = tags;
    }
    listKey = null;
    listItems = [];
  };

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const listMatch = line.match(/^\s*-\s+(.+)$/);
    if (listMatch && listKey) {
      listItems.push(unquote(listMatch[1]));
      continue;
    }
    flushList();
    const kv = line.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const rawValue = kv[2].trim();
    if ((key === 'grimoire_tags' || key === 'tags') && rawValue === '') {
      listKey = key;
      listItems = [];
      continue;
    }
    if (key === 'id' && rawValue) {
      const id = clip(unquote(rawValue), MAX_SCALAR_CHARS).replace(/\\/g, '/');
      if (id && !id.includes('..') && !path.isAbsolute(id) && !/^[A-Za-z]:/.test(id)) {
        frontmatter.id = id.replace(/^\/+/, '');
      }
      continue;
    }
    if (key === 'group' && rawValue) {
      const group = clip(unquote(rawValue), MAX_SCALAR_CHARS).toLowerCase();
      if (VALID_GROUPS.has(group)) frontmatter.group = group;
      continue;
    }
    if (key === 'layer' && rawValue) {
      const layer = clip(unquote(rawValue), MAX_SCALAR_CHARS).toLowerCase();
      if (VALID_LAYERS.has(layer)) frontmatter.layer = layer;
      continue;
    }
    if (key === 'compass_axis' && rawValue) {
      frontmatter.compass_axis = clip(unquote(rawValue), MAX_SCALAR_CHARS);
      continue;
    }
    if (key === 'insight_level' && rawValue) {
      frontmatter.insight_level = clip(unquote(rawValue), MAX_SCALAR_CHARS);
      continue;
    }
    if (key === 'trust_score' && rawValue) {
      const score = Number(unquote(rawValue));
      if (Number.isFinite(score)) frontmatter.trust_score = score;
      continue;
    }
    if ((key === 'grimoire_tags' || key === 'tags') && rawValue) {
      const tags = rawValue.startsWith('[')
        ? parseInlineList(rawValue)
        : [clip(unquote(rawValue), MAX_TAG_CHARS)].filter(Boolean);
      if (tags.length) frontmatter.grimoire_tags = tags;
    }
  }
  flushList();
  return { frontmatter, body };
}

export function stripCodeFences(text) {
  return String(text ?? '').replace(/```[\s\S]*?```/g, '\n');
}

/**
 * @param {string} text
 * @returns {{ markdown: string[], wiki: string[] }}
 */
export function extractLinks(text) {
  const body = stripCodeFences(text);
  /** @type {string[]} */
  const markdown = [];
  /** @type {string[]} */
  const wiki = [];
  for (const match of body.matchAll(MARKDOWN_LINK_RE)) {
    const href = match[2].trim().replace(/^<|>$/g, '');
    if (href) markdown.push(href);
  }
  for (const match of body.matchAll(WIKILINK_RE)) {
    const target = match[1].trim();
    if (target) wiki.push(target);
  }
  return { markdown, wiki };
}

export function classifyGroup(relPosix) {
  const p = relPosix.toLowerCase();
  const base = p.split('/').pop() ?? p;
  if (['agents.md', 'soul.md', 'memory.md', 'user.md', 'identity.md', 'tools.md'].includes(base)) {
    return 'core';
  }
  if (p.includes('org-intent') || p.includes('org_intent')) return 'core';
  if (p.includes('.cursor/state') || p.includes('handoff') || p.includes('daily') || p.includes('decision-log') || p.includes('state/')) {
    return 'memory';
  }
  if (p.includes('skills') || p.includes('.cursor/skills')) return 'skills';
  if (p.includes('scripts') || p.includes('tools') || p.includes('workflows')) return 'tools';
  if (p.includes('docs') || p.includes('plans') || p.includes('drafts')) return 'publishing';
  return 'general';
}

export function classifySessionType(text) {
  const t = String(text ?? '').toLowerCase();
  if (/\b(strategy|roadmap|planning|product|business)\b/.test(t)) return 'strategy';
  if (/\b(memory|identity|voice|self)\b/.test(t)) return 'memory';
  if (/\b(publish|article|draft|content)\b/.test(t)) return 'publishing';
  if (/\b(deploy|build|api|route|server|cron)\b/.test(t)) return 'infrastructure';
  if (/\b(research|analysis|audit|skill)\b/.test(t)) return 'research';
  return 'general';
}

function shouldSkipName(name) {
  if (!name || name === '.' || name === '..') return true;
  if (name.startsWith('.')) return true;
  if (SKIP_DIR_NAMES.has(name)) return true;
  if (name.startsWith('.env')) return true;
  return false;
}

function safeRealpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

/**
 * Recursively collect markdown files under a source root.
 * Skips hidden names, well-known vendor dirs, and symlinks that escape the root.
 * @param {string} absRoot
 * @returns {string[]}
 */
export function listMarkdownFiles(absRoot) {
  const rootReal = safeRealpath(absRoot);
  if (!rootReal) return [];
  /** @type {string[]} */
  const files = [];
  /** @type {Set<string>} */
  const visitedDirs = new Set();

  /**
   * @param {string} dirAbs
   */
  const walk = (dirAbs) => {
    const dirReal = safeRealpath(dirAbs);
    if (!dirReal || !isInsideRoot(rootReal, dirReal)) return;
    if (visitedDirs.has(dirReal)) return;
    visitedDirs.add(dirReal);

    /** @type {fs.Dirent[]} */
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (shouldSkipName(entry.name)) continue;
      const childAbs = path.join(dirAbs, entry.name);
      let stat;
      try {
        stat = fs.lstatSync(childAbs);
      } catch {
        continue;
      }

      if (stat.isSymbolicLink()) {
        const resolved = safeRealpath(childAbs);
        if (!resolved || !isInsideRoot(rootReal, resolved)) continue;
        let resolvedStat;
        try {
          resolvedStat = fs.statSync(resolved);
        } catch {
          continue;
        }
        if (resolvedStat.isDirectory()) {
          walk(resolved);
        } else if (resolvedStat.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          files.push(resolved);
        }
        continue;
      }

      if (stat.isDirectory()) {
        walk(childAbs);
        continue;
      }
      if (stat.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const fileReal = safeRealpath(childAbs);
        if (fileReal && isInsideRoot(rootReal, fileReal)) files.push(fileReal);
      }
    }
  };

  walk(rootReal);
  return files.sort((a, b) => toPosix(a).localeCompare(toPosix(b)));
}

function publicSourcePath(absRoot) {
  const resolved = path.resolve(absRoot);
  const rel = path.relative(REPO_ROOT, resolved);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return toPosix(rel);
  }
  if (rel === '') return '.';
  return path.basename(resolved) || 'source';
}

function defaultLabel(absRoot, explicit) {
  if (explicit) return clip(explicit, MAX_SCALAR_CHARS);
  return path.basename(path.resolve(absRoot)) || 'source';
}

function readMarkdownFile(absPath) {
  const stat = fs.statSync(absPath);
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
  return fs.readFileSync(absPath, 'utf8');
}

function ensureMd(target) {
  const trimmed = target.replace(/\\/g, '/').split('#')[0].split('?')[0].trim();
  if (!trimmed) return '';
  return trimmed.toLowerCase().endsWith('.md') ? trimmed : `${trimmed}.md`;
}

function looksLikeExternalHref(href) {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) || href.startsWith('//') || href.startsWith('/');
}

/**
 * Resolve a relative markdown href or wikilink to a scanned file, staying inside the source root.
 * @param {string} rawTarget
 * @param {ScannedFile} fromFile
 * @param {SourceRoot} source
 * @param {Map<string, ScannedFile>} byRel
 * @param {Map<string, ScannedFile[]>} byBase
 */
export function resolveLinkTarget(rawTarget, fromFile, source, byRel, byBase) {
  let target = String(rawTarget ?? '').trim();
  if (!target || looksLikeExternalHref(target)) return null;
  try {
    target = decodeURIComponent(target);
  } catch {
    // keep raw target when it is not valid URI encoding
  }
  target = ensureMd(target);
  if (!target || target.includes('\0')) return null;

  const rootReal = safeRealpath(source.absRoot);
  if (!rootReal) return null;

  const candidates = [];
  if (target.includes('/') || target.startsWith('.')) {
    candidates.push(path.resolve(path.dirname(fromFile.absPath), target));
    candidates.push(path.resolve(source.absRoot, target));
  } else {
    candidates.push(path.resolve(path.dirname(fromFile.absPath), target));
    candidates.push(path.resolve(source.absRoot, target));
  }

  for (const candidate of candidates) {
    const resolved = safeRealpath(candidate) ?? path.resolve(candidate);
    if (!isInsideRoot(rootReal, resolved)) continue;
    const rel = toPosix(path.relative(rootReal, resolved));
    if (!rel || rel.startsWith('..')) continue;
    const hit = byRel.get(`${fromFile.sourceIndex}:${rel}`);
    if (hit) return hit;
  }

  const base = path.posix.basename(target).toLowerCase();
  const matches = (byBase.get(`${fromFile.sourceIndex}:${base}`) ?? []).filter(Boolean);
  if (matches.length === 1) return matches[0];
  return null;
}

function nodeIdFor(file, source, sourceCount) {
  if (file.frontmatter.id) {
    return sourceCount > 1 ? `${source.label}/${file.frontmatter.id}` : file.frontmatter.id;
  }
  return sourceCount > 1 ? `${source.label}/${file.relPosix}` : file.relPosix;
}

function sessionIdFor(file, source) {
  const stem = file.relPosix.replace(/\.md$/i, '');
  return `${source.label}:${stem}`;
}

/**
 * @param {{
 *   sources: Array<{ dir: string, label?: string }>,
 *   generated?: string,
 * }} options
 */
export function buildGraph(options) {
  const generated = options.generated || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  /** @type {SourceRoot[]} */
  const sources = options.sources.map((entry) => {
    const absRoot = path.resolve(entry.dir);
    if (!fs.existsSync(absRoot) || !fs.statSync(absRoot).isDirectory()) {
      throw new Error(`Source directory not found: ${publicSourcePath(absRoot)}`);
    }
    return {
      absRoot,
      publicPath: publicSourcePath(absRoot),
      label: defaultLabel(absRoot, entry.label),
    };
  });

  /** @type {ScannedFile[]} */
  const scanned = [];
  sources.forEach((source, sourceIndex) => {
    const rootReal = safeRealpath(source.absRoot);
    if (!rootReal) return;
    for (const absPath of listMarkdownFiles(source.absRoot)) {
      const text = readMarkdownFile(absPath);
      if (text == null) continue;
      const relPosix = toPosix(path.relative(rootReal, absPath));
      if (!relPosix || relPosix.startsWith('..')) continue;
      const { frontmatter } = parseFrontmatter(text);
      scanned.push({ absPath, relPosix, sourceIndex, text, frontmatter });
    }
  });

  /** @type {Map<string, ScannedFile>} */
  const byRel = new Map();
  /** @type {Map<string, ScannedFile[]>} */
  const byBase = new Map();
  for (const file of scanned) {
    byRel.set(`${file.sourceIndex}:${file.relPosix}`, file);
    const baseKey = `${file.sourceIndex}:${path.posix.basename(file.relPosix).toLowerCase()}`;
    const list = byBase.get(baseKey) ?? [];
    list.push(file);
    byBase.set(baseKey, list);
  }

  const sourceCount = sources.length;
  /** @type {Map<string, Record<string, unknown>>} */
  const nodes = new Map();
  /** @type {Map<string, { source: string, target: string, weight: number, sessionType: string, sessions: Set<string>, layer: string, provenance: string }>} */
  const edges = new Map();

  for (const file of scanned) {
    const source = sources[file.sourceIndex];
    const id = nodeIdFor(file, source, sourceCount);
    const layer = file.frontmatter.layer || 'vault';
    const group = file.frontmatter.group || classifyGroup(file.relPosix);
    /** @type {Record<string, unknown>} */
    const node = {
      id,
      group,
      accessCount: 1,
      path: id,
      layer,
      provenance: layer === 'state' ? 'handoff' : 'vault',
    };
    if (typeof file.frontmatter.trust_score === 'number') node.trust_score = file.frontmatter.trust_score;
    if (file.frontmatter.compass_axis) node.compass_axis = file.frontmatter.compass_axis;
    if (file.frontmatter.grimoire_tags) node.grimoire_tags = file.frontmatter.grimoire_tags;
    if (file.frontmatter.insight_level) node.insight_level = file.frontmatter.insight_level;
    nodes.set(id, node);
    file.nodeId = id;
  }

  for (const file of scanned) {
    const source = sources[file.sourceIndex];
    const fromId = file.nodeId;
    const sessionId = sessionIdFor(file, source);
    const { body } = parseFrontmatter(file.text);
    const links = extractLinks(body);
    const targets = [...links.markdown, ...links.wiki];
    const sessionType = classifySessionType(file.text);

    for (const raw of targets) {
      const hit = resolveLinkTarget(raw, file, source, byRel, byBase);
      if (!hit || !hit.nodeId || hit.nodeId === fromId) continue;
      const targetNode = nodes.get(hit.nodeId);
      if (targetNode) {
        targetNode.accessCount = Number(targetNode.accessCount) + 1;
      }
      const left = fromId < hit.nodeId ? fromId : hit.nodeId;
      const right = fromId < hit.nodeId ? hit.nodeId : fromId;
      const key = `${left}\0${right}`;
      const existing = edges.get(key);
      if (existing) {
        existing.weight += 1;
        existing.sessions.add(sessionId);
      } else {
        edges.set(key, {
          source: left,
          target: right,
          weight: 1,
          sessionType,
          sessions: new Set([sessionId]),
          layer: 'vault',
          provenance: 'vault',
        });
      }
    }
  }

  const sortedNodes = [...nodes.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const sortedEdges = [...edges.values()]
    .map((edge) => ({
      source: edge.source,
      target: edge.target,
      weight: edge.weight,
      sessionType: edge.sessionType,
      sessions: [...edge.sessions].sort((a, b) => a.localeCompare(b)),
      layer: edge.layer,
      provenance: edge.provenance,
    }))
    .sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));

  return {
    nodes: sortedNodes,
    edges: sortedEdges,
    generated,
    sessionCount: scanned.length,
    sourceRoots: sources.map((source) => ({
      path: source.publicPath,
      label: source.label,
    })),
  };
}

export function parseArgs(argv) {
  /** @type {string[]} */
  const sources = [];
  /** @type {string | undefined} */
  let out;
  /** @type {string | undefined} */
  let label;
  /** @type {string | undefined} */
  let generated;
  let sample = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--sample') {
      sample = true;
      continue;
    }
    if (arg === '--source') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--source requires a directory');
      sources.push(value);
      i += 1;
      continue;
    }
    if (arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--out requires a file path');
      out = value;
      i += 1;
      continue;
    }
    if (arg === '--label') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--label requires a name');
      label = value;
      i += 1;
      continue;
    }
    if (arg === '--generated') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--generated requires an ISO timestamp');
      generated = value;
      i += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return { sources, out, label, generated, sample, help };
}

function printHelp() {
  console.log(`Build OpenGrimoire brain-map graph JSON from markdown.

Usage:
  node scripts/build-brain-map.mjs [--sample] [--source <dir>]... [--out <file>] [--label <name>] [--generated <iso>]

Defaults:
  no --source     scan docs/sample-brain-map and write server-data/brain-map/brain-map-graph.json
  --source <dir>  write server-data/brain-map/brain-map-graph.local.json unless --out is set
  --sample        rebuild the committed sample graph
`);
}

export function resolveCliPlan(parsed) {
  const customSources = parsed.sources.length > 0;
  const sourceDirs = customSources ? parsed.sources : [SAMPLE_CORPUS_DIR];
  const out = parsed.out
    ? path.resolve(parsed.out)
    : customSources && !parsed.sample
      ? DEFAULT_LOCAL_OUT
      : DEFAULT_SAMPLE_OUT;
  const defaultSampleLabel = !customSources || parsed.sample ? 'sample-vault' : undefined;
  return {
    sources: sourceDirs.map((dir) => ({
      dir: path.resolve(dir),
      label: parsed.label || defaultSampleLabel,
    })),
    out,
    generated: parsed.generated,
  };
}

/** Resolve existing ancestors so a symlinked directory cannot redirect output into public/. */
function canonicalOutputPath(target) {
  const absolute = path.resolve(target);
  try {
    return fs.realpathSync(absolute);
  } catch (error) {
    if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error;
  }
  // A dangling symlink is still a symlink; do not write through it.
  try {
    if (fs.lstatSync(absolute).isSymbolicLink()) {
      throw new Error('Refusing to write graph through an unresolved symbolic link.');
    }
  } catch (error) {
    if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error;
  }
  const parent = path.dirname(absolute);
  if (parent === absolute) return absolute;
  return path.join(canonicalOutputPath(parent), path.basename(absolute));
}

export function writeGraph(graph, outFile) {
  const publicDir = path.join(REPO_ROOT, 'public');
  const absolute = path.resolve(outFile);
  const normalize = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
  const inside = (base, candidate) => {
    const rel = path.relative(normalize(base), normalize(candidate));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  if (
    inside(publicDir, absolute) ||
    inside(canonicalOutputPath(publicDir), canonicalOutputPath(absolute))
  ) {
    throw new Error('Refusing to write brain map graph JSON under public/. Use server-data/brain-map/.');
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(graph, null, 2)}\n`, 'utf8');
}

export function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.help) {
    printHelp();
    return 0;
  }
  const plan = resolveCliPlan(parsed);
  const graph = buildGraph({ sources: plan.sources, generated: plan.generated });
  writeGraph(graph, plan.out);
  const relOut = toPosix(path.relative(process.cwd(), plan.out) || plan.out);
  console.log(`Wrote ${graph.nodes.length} nodes, ${graph.edges.length} edges to ${relOut}`);
  return 0;
}

const invokedDirectly =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  try {
    process.exitCode = main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}
