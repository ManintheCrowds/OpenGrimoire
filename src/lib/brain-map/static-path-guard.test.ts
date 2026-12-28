import { describe, expect, it } from 'vitest';
import { isBlockedBrainMapStaticPath } from './static-path-guard';

describe('isBlockedBrainMapStaticPath', () => {
  it('blocks canonical graph JSON static paths', () => {
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.json')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local.json')).toBe(true);
  });

  it('blocks backup / renamed copies that would bypass an exact-name allowlist', () => {
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local.json.pre_e2e_backup')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local.json.bak')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.json.bak')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.json.old')).toBe(true);
  });

  it('blocks AE1-class encodings of the canonical basename', () => {
    expect(isBlockedBrainMapStaticPath('/%62rain-map-graph.json')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph%2Ejson')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/%2Fbrain-map-graph.json')).toBe(true);
  });

  it('blocks encoded .local.json and encoded backup suffixes', () => {
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local%2Ejson')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.json%2Ebak')).toBe(true);
  });

  it('blocks non-dot backup suffixes after .json (hyphen / tilde / underscore)', () => {
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local.json-copy')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.json-copy')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local.json~')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.json~')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local.json_backup')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.json_old')).toBe(true);
  });

  it('blocks Finder/VS Code duplicates that insert characters before .json', () => {
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local-copy.json')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph.local copy.json')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph copy.json')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph (1).json')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/brain-map-graph-copy.json')).toBe(true);
  });

  it('blocks locale-prefixed copies Next serves from the original public file', () => {
    expect(isBlockedBrainMapStaticPath('/xx/brain-map-graph.json')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/a/b/brain-map-graph.local.json')).toBe(true);
    expect(isBlockedBrainMapStaticPath('/foo/bar/baz/brain-map-graph.json.bak')).toBe(true);
  });

  it('does not treat fail-closed encodings as suffix hits', () => {
    expect(isBlockedBrainMapStaticPath('/brain-map-graph%.json')).toBe(false);
  });

  it('does not block the authenticated API route or unrelated paths', () => {
    expect(isBlockedBrainMapStaticPath('/api/brain-map/graph')).toBe(false);
    expect(isBlockedBrainMapStaticPath('/api/brain-map/meta')).toBe(false);
    expect(isBlockedBrainMapStaticPath('/brain-map')).toBe(false);
    expect(isBlockedBrainMapStaticPath('/context-atlas')).toBe(false);
    expect(isBlockedBrainMapStaticPath('/branding/logo.svg')).toBe(false);
  });
});

describe('defense-in-depth graph segment matching', () => {
  it.each([
    '/en/brain-map-graph.json',
    '/a/b/c/BRAIN-MAP-GRAPH.LOCAL.JSON',
    '/xx/%252562rain-map-graph.json',
    '/xx%252Fbrain-map-graph.local.json',
    '/xx\\brain-map-graph.json',
    '/xx/%2e%2e/yy/brain-map-graph.json/',
    '/xx//./brain-map-graph.json.bak',
    '/brain-map-graph.json/../branding/logo.svg',
    '/xx/brain-map-graph.local.json/%2e%2e/other',
    '/xx/.brain-map-graph.json',
    '/xx/Copy%20of%20brain-map-graph.json',
    '/xx/brain%E2%80%8B-map-graph.json',
    '/xx/' + encodeURIComponent('ｂｒａｉｎ－ｍａｐ－ｇｒａｐｈ．ｊｓｏｎ'),
    '/xx/brain-map-graph.json/child',
  ])('blocks %s', (path) => {
    expect(isBlockedBrainMapStaticPath(path)).toBe(true);
  });

  it.each([
    '/xx/api/brain-map/graph',
    '/sprites/opengrimoire-agent/animation.json',
    '/xx/brain-map',
    '/brain-map-graph',
    '/docs/graph.json',
  ])('allows unrelated path %s', (path) => {
    expect(isBlockedBrainMapStaticPath(path)).toBe(false);
  });
});
