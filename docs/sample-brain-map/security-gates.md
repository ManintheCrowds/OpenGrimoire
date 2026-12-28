---
group: core
layer: vault
compass_axis: security
insight_level: validated
trust_score: 0.95
grimoire_tags: [security, auth]
---

# Security gates

Brain-map routes fail closed without `BRAIN_MAP_SECRET`. Static `/brain-map-graph.json` URLs are blocked; clients use the authenticated API. Admin routes need an operator session.

Links: [architecture](architecture.md), [[brain-map]], and [observability](observability.md).
