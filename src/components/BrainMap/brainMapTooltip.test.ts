import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeAlignmentClaimHubs } from './brainMapEvidence';
import { renderBrainMapTooltip } from './brainMapTooltip';
import type { BrainMapData, BrainMapNode } from './BrainMapGraph';

// Vitest runs in Node. This minimal DOM records only the operations the renderer
// may use; the Playwright tooltip test verifies the same behavior in a real browser.
class FakeNode {
  children: FakeNode[] = [];
  constructor(
    readonly tag: string,
    readonly data: string,
    readonly ownerDocument: FakeDocument,
  ) {}

  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }

  replaceChildren(...children: FakeNode[]): void {
    this.children = children;
  }

  set innerHTML(_value: string) {
    throw new Error('Tooltip must not write HTML');
  }

  set outerHTML(_value: string) {
    throw new Error('Tooltip must not write HTML');
  }

  insertAdjacentHTML(): void {
    throw new Error('Tooltip must not write HTML');
  }

  get textContent(): string {
    return this.tag === '#text' ? this.data : this.children.map((c) => c.textContent).join('');
  }
}

class FakeDocument {
  createElement(tag: string): FakeNode {
    return new FakeNode(tag, '', this);
  }

  createTextNode(data: string): FakeNode {
    return new FakeNode('#text', data, this);
  }
}

function container(): FakeNode {
  return new FakeDocument().createElement('div');
}

function render(n: BrainMapNode, target = container()): FakeNode {
  renderBrainMapTooltip(target as unknown as HTMLElement, n);
  return target;
}

const base: BrainMapData = {
  nodes: [{ id: 'a.md', group: 'memory', accessCount: 2, path: 'a.md', layer: 'state' }],
  edges: [],
  generated: '2026-11-09T00:00:00Z',
  sessionCount: 1,
};

const payloads = [
  '<img src=x onerror=alert(1)>',
  '<svg onload=alert(1)><circle /></svg>',
  '</strong><script>alert(1)<\/script>',
  '"double" \'single\' & < > &amp; &lt;b&gt;',
];

function node(partial: Partial<BrainMapNode> & Pick<BrainMapNode, 'id' | 'path'>): BrainMapNode {
  return { group: 'memory', accessCount: 1, ...partial };
}

function expectLines(rendered: FakeNode, heading: string, lines: string[]): void {
  expect(rendered.tag).toBe('div');
  const [strong, ...rest] = rendered.children;
  expect(strong.tag).toBe('strong');
  expect(strong.children).toHaveLength(1);
  expect(strong.children[0].tag).toBe('#text');
  expect(strong.children[0].data).toBe(heading);
  expect(rest).toHaveLength(lines.length * 2);
  lines.forEach((line, i) => {
    expect(rest[i * 2].tag).toBe('br');
    expect(rest[i * 2].children).toHaveLength(0);
    expect(rest[i * 2 + 1].tag).toBe('#text');
    expect(rest[i * 2 + 1].data).toBe(line);
  });
}

describe('renderBrainMapTooltip', () => {
  it('keeps the benign tooltip structure', () => {
    const rendered = render(
      node({
        id: 'n1',
        path: 'vault/notes/OpenGrimoire.md',
        group: 'core',
        accessCount: 4,
        layer: 'vault',
        affect_overlay: { concern_level: 0.5 },
      }),
    );
    expectLines(rendered, 'vault/notes/OpenGrimoire.md', [
      'Group: core',
      'Access count: 4',
      'Layer: vault',
      'Concern: 0.5',
    ]);
  });

  it('renders every metadata field in order, including zero values', () => {
    const rendered = render(
      node({
        id: 'full',
        path: 'full.md',
        layer: 'state',
        constraint: 'limit',
        provenance: 'handoff',
        risk_tier: 'low',
        review_status: 'reviewed',
        trust_score: 0,
        compass_axis: 'north',
        grimoire_tags: ['one', 'two'],
        insight_level: 'claim',
        affect_overlay: {
          concern_level: 0,
          need_urgency: 0.1,
          accomplishment_momentum: 0.2,
          unresolved_question_count: 0,
          confidence_drift: 0.3,
        },
      }),
    );
    expectLines(rendered, 'full.md', [
      'Group: memory',
      'Access count: 1',
      'Layer: state',
      'Constraint: limit',
      'Provenance: handoff',
      'Risk: low',
      'Review: reviewed',
      'Trust: 0',
      'Axis: north',
      'Tags: one, two',
      'Insight: claim',
      'Concern: 0',
      'Urgency: 0.1',
      'Momentum: 0.2',
      'Unresolved Q: 0',
      'Confidence drift: 0.3',
    ]);
  });

  it.each(payloads)('renders untrusted graph fields strictly as text: %s', (payload) => {
    const untrusted = {
      ...node({ id: 'n2', path: payload }),
      group: payload,
      constraint: payload,
      layer: payload,
      provenance: payload,
      risk_tier: payload,
      review_status: payload,
      compass_axis: payload,
      grimoire_tags: [payload, payload],
      insight_level: payload,
    } as BrainMapNode;
    expectLines(render(untrusted), payload, [
      `Group: ${payload}`,
      'Access count: 1',
      `Layer: ${payload}`,
      `Constraint: ${payload}`,
      `Provenance: ${payload}`,
      `Risk: ${payload}`,
      `Review: ${payload}`,
      `Axis: ${payload}`,
      `Tags: ${payload}, ${payload}`,
      `Insight: ${payload}`,
    ]);
  });

  const overlays = payloads.flatMap((payload) => [
    { source: 'title', payload },
    { source: 'body', payload },
  ]);

  it.each(overlays)('renders evidence overlay $source and linked paths as text: $payload', ({ source, payload }) => {
    const merged = mergeAlignmentClaimHubs(base, [
      {
        id: 'row1',
        title: source === 'title' ? payload : null,
        body: source === 'body' ? payload : null,
        linked_node_id: payload,
      },
    ]);
    const hub = merged.nodes.find((n) => n.id === 'claim:alignment:row1');
    const target = merged.nodes.find((n) => n.id === payload);
    expect(hub).toBeDefined();
    expect(target).toBeDefined();

    expectLines(render(hub!), 'claim:alignment:row1', [
      'Group: memory',
      'Access count: 1',
      'Layer: state',
      `Constraint: ${payload}`,
      'Provenance: handoff',
      'Insight: claim',
    ]);
    expectLines(render(target!), payload, [
      'Group: general',
      'Access count: 1',
      'Layer: state',
      'Provenance: handoff',
    ]);
  });

  it('replaces previous tooltip content when hovering another node', () => {
    const target = container();
    render(node({ id: 'first', path: payloads[0], constraint: 'old', grimoire_tags: ['old'] }), target);
    render(node({ id: 'second', path: 'second.md' }), target);
    expectLines(target, 'second.md', ['Group: memory', 'Access count: 1']);
  });

  it('keeps BrainMap components and libraries free of HTML rendering sinks', () => {
    const sink = /\.html\s*\(|\b(?:innerHTML|outerHTML|dangerouslySetInnerHTML|insertAdjacentHTML|createContextualFragment)\b|document\s*\.\s*write(?:ln)?\s*\(/;
    for (const dir of ['src/components/BrainMap', 'src/lib/brain-map']) {
      for (const file of readdirSync(path.join(process.cwd(), dir))) {
        if (!/\.tsx?$/.test(file) || file.endsWith('.test.ts')) continue;
        const source = readFileSync(path.join(process.cwd(), dir, file), 'utf8');
        expect(source, `${dir}/${file}`).not.toMatch(sink);
      }
    }
    const graph = readFileSync(path.join(process.cwd(), 'src/components/BrainMap/BrainMapGraph.tsx'), 'utf8');
    expect(graph).toContain('renderBrainMapTooltip(tooltipElement, d)');
  });
});
