# Architectural principles

The seven malleable software principles are canonical in [`docs/architecture.md`](./docs/architecture.md#design-principles), numbered for citation in direction reviews. Their workspace-specific consequences below stay always loaded here, because they govern everyday changes by root agents:

- Prefer composable primitives over fixed, single-use components. If two entry points need the same behavior (root resolution, surface creation, selection, command metadata), extract a shared primitive with a narrow, documented contract instead of duplicating it. Put sourced libraries in `bin/lib/`; `bin/` is PATH-prepended in workspace sessions, so only bare-name commands (`bench`, `workspace-open`) belong there; repo-maintenance scripts go in `scripts/`, never `bin/`. Migrate existing consumers in the same change.
- Keep tool-specific integrations explicit and localized; add dependencies only when the workflow needs them. Prefer standard interfaces and user configuration (for example, use `$EDITOR` rather than hard-coding an editor).

# Repository guidance

Process rules live with their owning document; this file only names the trigger that sends you there:

- Commits, pull requests, and ADRs: follow [`CONTRIBUTING.md`](./CONTRIBUTING.md) ([commit messages](./CONTRIBUTING.md#commit-messages), [pull request descriptions](./CONTRIBUTING.md#pull-request-descriptions), [architecture decision records](./CONTRIBUTING.md#architecture-decision-records)). When the user signals intent to merge a PR embodying a significant trade-off, draft its ADR in the PR branch before merging.
- Checks: canonical entry points are the mise tasks in `mise.toml` (`mise tasks ls`, `mise tasks info <task>`). Run only `mise run check` locally (it already covers shellcheck when shell inputs change; no separate shellcheck or full-gate runs); CI runs `check:full`. See [`CONTRIBUTING.md`](./CONTRIBUTING.md#tests) for what the gates cover.

# Code comments

- New files start with a comment saying what the file is for and what lives elsewhere; exported functions and types carry a one-line doc comment stating a guarantee the signature cannot express (return range, rejection, ordering, sentinel values). If the only honest one-liner restates the name or signature, delete it and narrow the export or rename instead. Keep both to what code cannot say: intent, invariants, and decided trade-offs.
- Inline comments explain a non-obvious why at a boundary (external dependency, platform, protocol, race, cost, rule being followed), never what the next line does. A why about our own code is reshape debt: keep it short, state the policy once at its canonical boundary (elsewhere, a pointer only), and prefer a rename, extraction, type, test, or lint encoding over longer prose. If a comment restates the code, delete it or rename/restructure the code until it is unnecessary.
- Lint and type suppressions count as comments: keep one only when the rule is faulty, pedantic, or style-only in context, justified in an adjacent comment. If the rule catches real bugs or protects correctness, remove the suppression and fix the flagged code.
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
