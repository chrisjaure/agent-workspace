# Architectural principles

Consider the [malleable software principles](https://malleable.systems/mission/) when making changes:

1. Software must be as easy to change as it is to use it.
2. All layers, from the user interface through functionality to the data within, must support arbitrary recombination and reuse in new environments.
3. Tools should strive to be easy to begin working with but still have lots of open-ended potential.
4. People of all experience levels must be able to retain ownership and control.
5. Recombined workflows and experiences must be freely sharable with others
6. Modifying a system should happen in the context of use, rather than through some separate development toolchain and skill set.
7. Computing should be a thoughtfully crafted, fun, and empowering experience.

When adding workspace functionality, prefer composable primitives over fixed, single-use components. If two entry points need the same behavior (root resolution, surface creation, selection, command metadata), extract a shared primitive with a narrow, documented contract instead of duplicating it. Put sourced libraries in `bin/lib/`. `bin/` is prepended to `PATH` in every workspace session (`workspace_export_env`), so it is only for commands meant to be invoked by bare name (`bench`, `workspace-open`); path-invoked repo-maintenance scripts go in `scripts/`, never `bin/`. Migrate existing consumers in the same change.

# Repository guidance

- Canonical workspace entry points are the mise tasks in `mise.toml`: run `mise tasks ls` (and `mise tasks info <task>` for usage) before inventing a command sequence; task descriptions there are the source of truth for what each task does.
- Avoid needless coupling to specific tools. Prefer standard interfaces and user configuration (for example, use `$EDITOR` rather than hard-coding an editor).
- Keep tool-specific integrations explicit and localized; add dependencies only when the workflow needs them.
- Use Conventional Commits; see `CONTRIBUTING.md`.
- For pull request descriptions, follow the format and validation-honesty rules in `CONTRIBUTING.md` ("Pull request descriptions").
- When the user signals intent to merge a PR embodying a significant trade-off, draft its ADR in the PR branch before merging: merge intent is the trigger, drafting happens once against the settled decision, never maintained through earlier checkpoints; fill its `Provenance:` line from `scripts/pi-session-provenance` over the PR's commits. See `CONTRIBUTING.md` ("Architecture decision records").
- Run `mise exec -- shellcheck <script>` on shell scripts you change, and resolve findings or document intentional suppressions.
- When the user asks to export or share a session for readers (especially to capture intent or rationale), suggest and use `scripts/session-clean` rather than a raw export; it strips system/tool noise, collapses tool-call runs to summaries, and blocks credential-shaped content.

# Code comments

- New files start with a comment saying what the file is for and what lives elsewhere; exported functions and types carry a one-line doc comment stating what they do or guarantee. Keep both to what code cannot say: intent, invariants, and decided trade-offs.
- Inline comments explain a non-obvious why (cost, race, rule being followed), never what the next line does. If a comment restates the code, delete it or rename/restructure the code until it is unnecessary.
- Keep functions short and single-purpose (a function much past about 40 lines needs a reason); prefer a named helper over a narrating comment block.

# Clone-specific instructions

- If `AGENTS.local.md` exists in the repository root, read it before acting and treat it as a supplement to this file for this clone.

# Documentation

- When the user asks to customize this workspace, first read the guides in `./docs/guides/README.md` for a matching use case.
- Canonical term definitions live in `./docs/glossary.md`: link to terms rather than redefining them, and follow that file's meta comment when extending it.
- Target personas and user stories live in `./docs/personas.md`: persona assumptions and cliff-acceptability verdicts are human decisions recorded there; do not invent or revise them. Agent-drafted user stories stay marked proposed until confirmed.
- The workspace malleability map (skill versus customization power) is `./docs/malleability-slope.md`, a living reference: follow its top-of-file meta comment for update triggers and provenance rules when editing it.
- IMPORTANT: Pi and Zellij config are in this repo. Don't search for global config unless asked.

# Demos

- If the user requests a demo recording, read `./docs/demos/AGENTS.md` and help.
