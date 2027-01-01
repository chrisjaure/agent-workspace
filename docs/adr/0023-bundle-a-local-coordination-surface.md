# 0023. Bundle a local coordination surface in the workspace

Status: accepted Date: 2026-12-31 (PR #66)

Provenance: 01a2ce07-e3ca-74b0-a1b4-818c3649f395

## Context

Agents need somewhere to publish ephemeral status that other agents can check before overlapping work, and the maintainer needs that state presented in a richer form than static documents: live tables filtered by status and charts computed from the underlying records, editable in place without a rebuild. An earlier evaluation rejected bundling a server in the workspace as too fiddly to set up, leaving an opt-in connector to a user-run server as the supported pattern. New evidence revisits that: first-boot setup and seeding are scripted and were proven to reproduce a working surface from tracked artifacts alone on a clean rebuild (the canonical shape of the seeded space is deliberately not yet fixed); live query views and a computed chart are tailored in place; page history is backed by version control with a demonstrated revert; and every agent kind can be granted access through its definition. See [PR #66](https://github.com/chrisjaure/agent-workspace/pull/66).

## Decision

The workspace bundles its own local server-backed coordination space as the canonical surface for ephemeral agent and task status and for human-facing live views over that state. Adoption is opt-in: when the server is unavailable, agents note that and proceed without it. Durable decisions and concluded research findings still graduate into the repository's own records; this surface holds working state, not the permanent record. Adopting a cross-project knowledge corpus is explicitly not part of this decision and remains a separate, longer proof.

## Alternatives considered

- Plain repository Markdown: rejected because hand-kept status tables go stale immediately, generated ones need a rebuild and drift check, and every status flip costs a commit.
- Opt-in connector to a user-run server only: rejected because per-adopter manual setup is exactly the cost the earlier evaluation balked at, and the workspace-specific protocol and views would not travel with the workspace.
- Hosted external service: rejected because it puts working state behind an account and a network dependency for no capability gain over the local server.

## Consequences

The lifecycle is manual (no autostart) and the accepted limitations, including that unattended headless sessions cannot use the tools, belong in the architecture known-limitations list. No canonical seed shape is tracked yet, so a fresh start currently gets only minimal stub pages until the structure is decided; local runtime state and credentials are never committed. Reversal trigger: a fresh start stops reproducing a working surface from tracked artifacts, or the surface goes unused for coordination over a sustained period.
