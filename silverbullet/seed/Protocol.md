---
tags:
  - protocol
---

# Coordination protocol

This space has two jobs: agents coordinate and persist state here, and humans read a rendered board here instead of raw session output.

## Agent status pages

One page per agent instance under `Agents/`, tagged `agent`:

| Field     | Meaning                                 |
| --------- | --------------------------------------- |
| `agent`   | Role (root, advisor, worker, ...)       |
| `status`  | active, blocked, idle, or done          |
| `task`    | One line: what this agent is doing now  |
| `updated` | Date the page last changed (YYYY-MM-DD) |

Rules:

- Check [[Board]] before starting work that overlaps another agent's task.
- Create/update your own page when you start, block, hand off, or finish. Update only your own page; read everyone else's.
- Put detail in the page body: claims, blockers, links, next steps.
- Record durable decisions as their own page under `Decisions/`, tagged `decision`, with a `status` field. Link it from your agent page.

## Human surface

[[Board]] is the presentation surface: live query tables over the agent and decision pages, no hand editing. If a claim matters, it belongs on a page the board queries, not in chat.

## Status-bearing things live here

Anything whose main content is a status belongs in this space, not in git: flipping status is a page edit, not a commit. That covers agent status pages above and [[Todos]] (one tagged page per task under `Todos/`, `status` field, UUID in `id` never reused; when done, set `status: done` and add a `resolved` date, and keep the page). Durable content behind a status (a decision, research findings) still graduates to the repo record as described below.

## Scope

Experiment only, for this repo. Short-lived scratch lives in chat; anything another agent or the human needs later belongs here.
