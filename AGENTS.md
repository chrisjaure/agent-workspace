# Architectural principles

Consider the [malleable software principles](https://malleable.systems/mission/) when making changes:

1. Software must be as easy to change as it is to use it.
2. All layers, from the user interface through functionality to the data within, must support arbitrary recombination and reuse in new environments.
3. Tools should strive to be easy to begin working with but still have lots of open-ended potential.
4. People of all experience levels must be able to retain ownership and control.
5. Recombined workflows and experiences must be freely sharable with others
6. Modifying a system should happen in the context of use, rather than through some separate development toolchain and skill set.
7. Computing should be a thoughtfully crafted, fun, and empowering experience.

Workspace-specific consequences:

- Prefer composable primitives over fixed, single-use components. If two entry points need the same behavior (root resolution, surface creation, selection, command metadata), extract a shared primitive with a narrow, documented contract instead of duplicating it. Put sourced libraries in `bin/lib/`. `bin/` is prepended to `PATH` in every workspace session (`workspace_export_env`), so it is only for commands meant to be invoked by bare name (`bench`, `workspace-open`); path-invoked repo-maintenance scripts go in `scripts/`, never `bin/`. Migrate existing consumers in the same change.
- Keep tool-specific integrations explicit and localized; add dependencies only when the workflow needs them. Prefer standard interfaces and user configuration (for example, use `$EDITOR` rather than hard-coding an editor).

# Repository guidance

Process rules live with their owning document; this file only names the trigger that sends you there:

- Commits, pull requests, and ADRs: follow [`CONTRIBUTING.md`](./CONTRIBUTING.md) ([commit messages](./CONTRIBUTING.md#commit-messages), [pull request descriptions](./CONTRIBUTING.md#pull-request-descriptions), [architecture decision records](./CONTRIBUTING.md#architecture-decision-records)). In particular, when the user signals intent to merge a PR embodying a significant trade-off, draft its ADR in the PR branch before merging (the trigger and timing are defined there).
- Checks and shell scripts: canonical entry points are the mise tasks in `mise.toml` (`mise tasks ls`, `mise tasks info <task>`); see [`CONTRIBUTING.md`](./CONTRIBUTING.md#tests) for shellcheck expectations on changed scripts.

# Code comments

- New files start with a comment saying what the file is for and what lives elsewhere; exported functions and types carry a one-line doc comment stating what they do or guarantee. Keep both to what code cannot say: intent, invariants, and decided trade-offs.
- Inline comments explain a non-obvious why (cost, race, rule being followed), never what the next line does. If a comment restates the code, delete it or rename/restructure the code until it is unnecessary.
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
- Target personas and user stories live in `./docs/personas.md`: persona assumptions and cliff-acceptability verdicts are human decisions recorded there; do not invent or revise them. Agent-drafted user stories stay marked proposed until confirmed.
- The workspace malleability map (skill versus customization power) is `./docs/malleability-slope.md`, a living reference: follow its top-of-file meta comment for update triggers and provenance rules when editing it.
- IMPORTANT: Pi and Zellij config are in this repo. Don't search for global config unless asked.
