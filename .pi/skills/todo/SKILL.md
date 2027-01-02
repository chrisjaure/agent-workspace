---
name: todo
description: "Handles this repo's todo operations. Use when the user hands over a todo by slug, asks to fetch, open, create, claim, or work on a named task in this repo, or asks to record a new task."
disable-model-invocation: false
---

# Todo

Posture: a bare slug is shorthand for the full page path, so locating costs one read, not a traversal. The failure mode suppressed is ceremonial pre-reads (space help, Protocol page, rendered Todos index) that return no task-specific information before the payload page.

This skill is the bucket for todo operations scoped to this repo. Add operations as sections here (claim, record, implementation guidance) instead of creating sibling skills; each section states its own call shape and exit condition. Locate and create are the operations so far.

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

2. On miss, phrase-search the space, then read the best match under `Projects/agent-workspace/Todos/` only (search itself is space-wide; ignore other projects' pages, and confirm the `todo` tag on read as in step 1):

   ```js
   await tools.mcp__memory__search({
   	space: "agent-workspace",
   	text: "<slug>",
   	mode: "phrase",
   });
   ```

3. Last resort only, when both miss (for example a page the search index has not caught up with): read rendered `Projects/agent-workspace/Todos` and follow the candidate link.

Report the page path, `status`, and `opened`. If the space is unreachable, say so and stop; do not invent a page.

## Create by slug

Create only when the user asks to create or record a todo. Never create one on your own initiative for unapproved proposal scope.

1. Exact duplicate check: direct-read the slug page (same call as Locate step 1). A hit whose frontmatter `tags` includes `todo` means it exists: stop and report it. Treat an error or missing page as a miss and continue.
2. Similar-issue check: one SLIQ query over the todo index, scoped to this project and to open statuses, matching the slug's distinctive words (generic verbs such as decide, add, fix, create, update, test dropped; join multiple words with `or`):

   ```js
   await tools.mcp__memory__lua({
   	space: "agent-workspace",
   	code: 'return query[[from p = index.pages("todo") where (p.status == "open" or p.status == "in-progress") and p.name:startsWith("Projects/agent-workspace/Todos/") and (p.name:find("<word1>", 1, true) or p.name:find("<word2>", 1, true)) select {page = p.name, status = p.status, opened = p.opened} limit 10]]',
   });
   ```

   Matching is by slug words only, not body text. Index lag can miss just-created pages; step 1 remains the authoritative same-slug check. If the query returns no rows, continue to step 3 without asking. If candidates exist, stop and present each one (page path, status, opened), then ask the user to choose: create a new todo anyway, or roll this material into one of the existing todos (naming which). Do not create or edit anything until they answer; an instruction given in advance to create regardless counts as their answer, with candidates listed in the final report instead. On a roll-in choice: read the chosen page, append the new material under a `## Additional context (rolled in <YYYY-MM-DD>)` heading using `tools.mcp__memory__edit` anchored on the page's last lines and guarded by its `ifRevision`, keeping its status unchanged, then report the path; a non-error return is the verification, as in step 4.

3. Compose the page. Slug: `<kebab-case-slug>`, lowercase with hyphens, no date prefix; a user-supplied slug is used verbatim, otherwise derive it from the supplied title. Content:

   ```md
   ---
   tags:
     - todo
   status: open
   opened: <YYYY-MM-DD today>
   ---

   # <Title>

   <Problem statement in plain terms, as given.>
   ```

   Add a `parent: "[[Projects/agent-workspace/Todos/<parent-slug>]]"` line (quoted wikilink) only when the todo is nested under a parent. Add Evidence or Open questions sections only when the user supplied that material, labeled as in the recording rules; never invent evidence, and keep any unapproved scope under a `Proposal` heading.

4. Create (no `ifRevision`):

   ```js
   await tools.mcp__memory__write({
   	space: "agent-workspace",
   	page: "Projects/agent-workspace/Todos/<slug>",
   	content: "<composed page>",
   });
   ```

A non-error return is the verification; do not read the page back (it would only echo the composed content, and search lag does not affect the write result). Report the page path, `status`, and `opened` from the composed page. On a write error, report it; if it reports the page already exists, read and report the existing page instead of retrying.
