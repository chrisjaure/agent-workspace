# 0016. Per-agent definition folders with agent-scoped skills

Status: accepted Date: 2026-12-24 PR #40

Provenance: 01a2a88e-93b9-701f-8365-00ccf870ab42

## Context

Definitions were single flat files at the workspace root, and skills were only global: every launched subagent received the same discovered skill set unless its definition declared an explicit allowlist. The first skill meant for one agent only (a refactoring workflow owned by the read-only direction reviewer) therefore had no scoped home and merged globally. A flat definition file also gives no container for bundled material, and definition-change respawn coupled a reused pane's lifetime to definition-file edits made mid-conversation.

## Decision

Each agent definition lives in its own folder at the workspace root, with the definition inside it under a fixed name and the definition's name matching the folder. This supersedes only the definition-location bullet of [ADR 0003](0003-agent-primitive-shape.md); its caller-launched, context-addressed, explicit-tools-and-model shape is otherwise unchanged.

- Standard skill folders placed directly inside the agent's own folder are that agent's private skills. They always load for that agent, in addition to whatever the definition's global skill scoping selects; a definition declaring an empty global skill list disables discovered skills but never the private folder.
- Private skill validity and name collisions are the skill loader's concern, not the launcher's: malformed entries are skipped or warned about by the loader, and the loader's existing first-discovered collision rule decides duplicates.
- There is no definition-change invalidation of a reused pane. Definition and private-skill edits take effect at the next fresh launch; reuse identity and environment checks are unchanged.
- Instance registry records carry exactly the current shape; records with unknown keys are rejected rather than tolerated, and no backwards compatibility is maintained for earlier record shapes.

## Alternatives considered

- Explicit frontmatter field naming skill folders, or listing each private skill by path: reusable and visible, but adds a second skill mechanism beside the implicit folder convention.
- Private folder replacing global discovery: makes adding a folder silently revoke skills the agent previously received by default.
- Defined precedence or fail-fast handling for invalid/colliding private skills: duplicates loader behavior the launcher would have to guess at.
- Extending change detection to skill contents, or supporting the flat layout alongside folders: respawn-on-edit was the coupling being removed, and dual layouts keep two catalog and loader paths for one shape.

## Consequences

- Supersedes the location bullet of ADR 0003; there are still no per-project definitions.
- A reused pane keeps its launch-time definition and skill set; the staleness is recorded in [architecture's known-limitations list](../architecture.md#known-limitations), and forcing freshness means starting a new context or ending the pane.
- Rejected pre-upgrade registry records read as empty, so a pane still running from the previous version is orphaned (unreachable by reuse or stop-by-handle) unless panes are closed before updating; the next launch rewrites the record in the current shape.
- The refactoring skill that prompted scoped skills is intentionally withdrawn from root and executor sessions; only its owning agent receives it.
- The catalog is built from agent folders, and a folder missing its definition appears as a broken entry rather than vanishing.
- A skill needed by several agents is duplicated per folder or shared by filesystem means outside the definition shape; no shared-library mechanism is decided here.
- Reversal triggers: a shared private-skill library more than two agents draw from; reused-pane staleness causing a real incident rather than a fresh launch being an acceptable answer; or per-project definitions reopening the single-location decision.
