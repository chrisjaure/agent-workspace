---
name: todo
description: "Handles this repo's todo operations. Use when the user hands over a todo by slug, asks to fetch or open a named task in this repo, or moves to claim or work on one."
disable-model-invocation: false
---

# Todo

Posture: a bare slug is shorthand for the full page path, so locating costs one read, not a traversal. The failure mode suppressed is ceremonial pre-reads (space help, Protocol page, rendered Todos index) that return no task-specific information before the payload page.

This skill is the bucket for todo operations scoped to this repo. Add operations as sections here (claim, record, implementation guidance) instead of creating sibling skills; each section states its own call shape and exit condition.

## Locate by slug

Read-only. Do not claim, edit, or record while locating; recording rules apply at the first writing act.

1. Direct read:

   ```js
   await tools.mcp__memory__read({
   	space: "agent-workspace",
   	page: "Projects/agent-workspace/Todos/<slug>",
   });
   ```

   Confirm frontmatter `tags` includes `todo`; otherwise treat as a miss.

2. On miss, phrase-search the space, then read the best match:

   ```js
   await tools.mcp__memory__search({
   	space: "agent-workspace",
   	text: "<slug>",
   	mode: "phrase",
   });
   ```

3. Last resort only, when both miss (for example a page the search index has not caught up with): read rendered `Projects/agent-workspace/Todos` and follow the candidate link.

Report the page path, `status`, and `opened`. If the space is unreachable, say so and stop; do not invent a page.
