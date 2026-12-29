# Architectural principles

The seven malleable software principles are canonical in [`docs/architecture.md`](./docs/architecture.md#design-principles), numbered for citation in direction reviews. Their workspace-specific consequences below stay always loaded here, because they govern everyday changes by root agents:

- Prefer composable primitives over fixed, single-use components. If two entry points need the same behavior (root resolution, surface creation, selection, command metadata), extract a shared primitive with a narrow, documented contract instead of duplicating it. Put sourced libraries in `bin/lib/`; `bin/` is PATH-prepended in workspace sessions, so only bare-name commands (`bench`, `workspace-open`) belong there; repo-maintenance scripts go in `scripts/`, never `bin/`. Migrate existing consumers in the same change.
- Keep tool-specific integrations explicit and localized; add dependencies only when the workflow needs them. Prefer standard interfaces and user configuration (for example, use `$EDITOR` rather than hard-coding an editor).

# Repository guidance

Process rules live with their owning document; this file only names the trigger that sends you there:

- Commits, pull requests, and ADRs: follow [`CONTRIBUTING.md`](./CONTRIBUTING.md) ([commit messages](./CONTRIBUTING.md#commit-messages), [pull request descriptions](./CONTRIBUTING.md#pull-request-descriptions), [architecture decision records](./CONTRIBUTING.md#architecture-decision-records)). When the user signals intent to merge a PR embodying a significant trade-off, draft its ADR in the PR branch before merging.
- Checks: canonical entry points are the mise tasks in `mise.toml` (`mise tasks ls`, `mise tasks info <task>`). Run only `mise run check` locally (it already covers shellcheck when shell inputs change; no separate shellcheck or full-gate runs); CI runs `check:full`. See [`CONTRIBUTING.md`](./CONTRIBUTING.md#tests) for what the gates cover.
- Backwards compatibility and legacy behaviors should not be accounted for in code or tests unless specifically asked.
- TypeScript dialect: all workspace TS (extensions, scripts, tests, surfaces) is erasable-syntax only, enforced by `erasableSyntaxOnly` in root `tsconfig.json`; use union types and const objects instead of enums, namespaces, parameter properties, or legacy decorators. Node loads most `.ts` by type stripping (and the concept-map build inlines pure modules via `stripTypeScriptTypes`, which throws on non-erasable syntax), so the dialect is uniform rather than per-surface.

# Code comments

- New files start with purpose and what lives elsewhere; exported functions/types carry a one-line doc only for a guarantee the signature cannot express (range, rejection, ordering, sentinel), else delete and narrow or rename. Keep both to intent, invariants, and trade-offs code cannot say.
- Inline: boundary why only (external, platform, protocol, race, cost), never a restatement of the next line. Own-code why is reshape debt: short, stated once at its canonical boundary, encoded by rename/extract/type/test/lint where possible.
- Suppressions count as comments: keep only faulty, pedantic, or style-only rules, justified adjacent; correctness rules get fixed code, not suppressions.
- Keep functions short and single-purpose (a function much past about 40 lines needs a reason); prefer a named helper over a narrating comment block.

# Instruction map

What loads, when, and where the canonical text lives. Later rows do not silently override earlier ones; on conflict, surface it rather than picking a winner.

| Layer | Loads when | Canonical home |
| --- | --- | --- |
| Global agent behavior | Every Pi session (`PI_CODING_AGENT_DIR=pi/`) | [`pi/AGENTS.md`](./pi/AGENTS.md) |
| Repo guidance | Sessions rooted in this repo | This file |
| Clone-specific | Only in clones that have the file | `AGENTS.local.md` (if present, read before acting) |
| Skills | When the request matches a skill description | [`pi/skills/`](./pi/skills/) (one `SKILL.md` per skill) |
| Subagent definitions | When a subagent is launched by name | [`agents/`](./agents/) |
| Human process | On demand, via the triggers above | [`CONTRIBUTING.md`](./CONTRIBUTING.md) |
| Demos | Only for demo recording requests | [`docs/demos/AGENTS.md`](./docs/demos/AGENTS.md) |

# Documentation

- When the user asks to customize this workspace, first read the guides in `./docs/guides/README.md` for a matching use case.
- Canonical term definitions live in `./docs/glossary.md`: link to terms rather than redefining them, and follow that file's meta comment when extending it.
- Target personas and user stories live in `./docs/personas.md`: assumptions and cliff-acceptability verdicts there are human decisions; do not invent or revise them. Agent-drafted stories stay proposed until confirmed.
- The workspace malleability map (skill versus customization power) is `./docs/malleability-slope.md`, a living reference: follow its top-of-file meta comment for update triggers and provenance rules when editing it.
- IMPORTANT: Pi and Zellij config are in this repo. Don't search for global config unless asked.
