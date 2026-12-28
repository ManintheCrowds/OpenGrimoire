/**
 * Hover tooltip for the context atlas. Node fields come from graph JSON and, when the
 * evidence overlay is on, from alignment titles, bodies, and linked_node_id.
 * All values are rendered as text nodes; only fixed formatting elements are created.
 */

import type { BrainMapNode } from './BrainMapGraph';

/** Replace the tooltip contents with a heading and metadata, preserving its container. */
export function renderBrainMapTooltip(container: HTMLElement, node: BrainMapNode): void {
  const lines: string[] = [
    `Group: ${node.group}`,
    `Access count: ${node.accessCount}`,
  ];
  if (node.layer) lines.push(`Layer: ${node.layer}`);
  if (node.constraint) lines.push(`Constraint: ${node.constraint}`);
  if (node.provenance) lines.push(`Provenance: ${node.provenance}`);
  if (node.risk_tier) lines.push(`Risk: ${node.risk_tier}`);
  if (node.review_status) lines.push(`Review: ${node.review_status}`);
  if (typeof node.trust_score === 'number') lines.push(`Trust: ${node.trust_score}`);
  if (node.compass_axis) lines.push(`Axis: ${node.compass_axis}`);
  if (node.grimoire_tags?.length) lines.push(`Tags: ${node.grimoire_tags.join(', ')}`);
  if (node.insight_level) lines.push(`Insight: ${node.insight_level}`);
  const affect = node.affect_overlay;
  if (affect) {
    if (typeof affect.concern_level === 'number') lines.push(`Concern: ${affect.concern_level}`);
    if (typeof affect.need_urgency === 'number') lines.push(`Urgency: ${affect.need_urgency}`);
    if (typeof affect.accomplishment_momentum === 'number') {
      lines.push(`Momentum: ${affect.accomplishment_momentum}`);
    }
    if (typeof affect.unresolved_question_count === 'number') {
      lines.push(`Unresolved Q: ${affect.unresolved_question_count}`);
    }
    if (typeof affect.confidence_drift === 'number') {
      lines.push(`Confidence drift: ${affect.confidence_drift}`);
    }
  }

  const doc = container.ownerDocument;
  const heading = doc.createElement('strong');
  heading.appendChild(doc.createTextNode(String(node.path)));
  const children: Node[] = [heading];
  for (const line of lines) {
    children.push(doc.createElement('br'), doc.createTextNode(line));
  }
  container.replaceChildren(...children);
}
