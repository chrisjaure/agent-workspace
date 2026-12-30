# Concept map: promotion plan

Decision (2026-12-28): the concept map is promoted from experiment to a permanent, generated HTML surface. It is the first permanent HTML artifact in this workspace, so it gets its own surface home instead of being shoehorned into `docs/research/`, `scripts/`, or `bin/`:

- Home: `surfaces/concept-map/` (nested, chosen over a root-level `concept-map/`). Sources live here; generated HTML is output, gitignored, never committed.
- Entry point: a thin `bench map` shim in `bin/bench-commands/map` that delegates into this directory, the way `bench agents` delegates into `pi/extensions/subagents/registry.ts`. Discoverability comes from `bench --help` and the root `README.md` command table (drift-checked against `bench --help` by `tests/docs-check.sh`; there is no `bin/README.md`).
- `bench map` v1 shape: generate `surfaces/concept-map/output/workspace-concept-map.html` (gitignored), `--open` opt-in (default off; automated workers never open a GUI), `--json` emitting the graph to stdout. `graph.json` lands at `surfaces/concept-map/output/graph.json`. No server: the page is a single self-contained file that works from `file://`, and nothing in the current loop needs HTTP. Serve only if manual rebuild-and-refresh starts to hurt.

## Landing rules (set up before delegating, 2026-12-28)

- Branch: `feat/concept-map-promotion`, created from `main` before Checkpoint 1. This plan (PLAN.md + WORKFLOW.md + audit entries) is committed on it first.
- The executing worker commits at the end of each checkpoint, after that checkpoint's review-fix loop passes (see WORKFLOW.md), with a Conventional Commit subject; the repo hooks format and stamp `Pi-Session`. No push without explicit human approval.
- The orchestrator (root agent) verifies the checkpoint pass signal and a clean tree (`git status` shows only gitignored output) before dispatching the next checkpoint. Pause between checkpoints per repo planning rules.
- Checkpoint 2's gate is local `mise run check:full` (what CI runs), not a GitHub CI run: pushing/PR is a separate human-approved step, so no pass signal may require remote CI.

## Checkpoint 1: share the core seams in place

Goal: the pure logic is Node-testable and the graph contract is honest, with no home move yet.

Steps:

- Move MCP-exposed-tool derivation from `build.mjs` into `extract.mjs`, for all servers in `pi/mcp.json`, before counts and endpoint validation run. Today `build.mjs` mutates the graph after `buildGraph` computed counts, so shipped counts can be stale. This step also creates an MCP node for every server in `pi/mcp.json` (not just `parallel-mcp-custom`), which subtask 1.2 depends on.
- Fix the single-server assumption: `client.js` only places `mcp:parallel-mcp-custom`, so a second MCP server's node would silently never render. Placement must be data-driven.
- Extract pure modules (prompt builders, skill-state helpers, `hop2Edges`) so they run in Node tests and are inlined into the HTML by the build (Node type-stripping, no bundler). No layout-geometry extraction: it is DOM-entangled and low return.
- Single-source concept/owner metadata; derive the hardcoded labels (`TODAY`, `BAR_LABELS` says "13 models" against 12 enabled, `instCardContent` literals such as `refactoring`, `muse-ember-1.1`, `MCP · 1 user`) from graph data.
- Drop dead `graph.types`/`LINKS`.

Pass signal: `node --check` clean on all sources; regenerated HTML keeps the same 6 concept IDs and layout positions at rest (text diffs are expected where counts/labels were wrong: the worker enumerates each intended change in its reply); a fixture with a second MCP server places all server nodes; no label in the page contradicts the graph. Verification command: rebuild with `node docs/research/concept-map/build.mjs`, then run the manual headless check `node docs/research/concept-map/verify.mjs` (uses the locally installed `agent-browser`; manual only, never a gate).

Pivot if fails: if inlining pure modules into the single-file HTML proves fragile, keep them as plain `.mjs` imported by the build and string-inlined only at the template boundary; do not add a bundler.

## Checkpoint 2: wire Node tests into CI gates

Goal: CI guards the seams without a browser.

Steps:

- Add fixture-based tests in `tests/concept-map.test.ts` (node:test): extractor contract, prompt builders, skill-state, `hop2Edges`, MCP derivation for multiple servers. Fixtures only: no live-config counts (the current `verify.mjs`/`test-extract.mjs` pin live values like 14 architect links and 13 models, which would fail the build when someone adds a skill).
- Verify test discovery before trusting it: `check:extension` runs `tests/extension-check.sh`, which selects tests from the import graph in `scripts/affected.ts`. The sources are `.mjs`, which that graph may not reach. The worker must prove that touching a concept-map source selects `tests/concept-map.test.ts` (run the check with a touched fixture source, or `--all`); if it does not, add an explicit pair mapping in `scripts/affected.ts` (the `bin/bench-commands/*` pattern) or a leaf task, and confirm `check:audit` claims the new test file (`tests/**` is already in `check:extension` sources).
- `verify.mjs` (headless `agent-browser`) stays a local manual loop tool: the binary is unpinned and absent from `mise.toml`, so it is not CI-ready and must not become a gate. Demote it in `docs/research/concept-map/README.md` (which moves with the sources in Checkpoint 3), not in research docs that archival deletes.

Pass signal: `mise run check` runs the new tests (proven by the discovery check above, not assumed); local `mise run check:full` passes with them; adding a skill to the workspace does not break the suite.

Pivot if fails: if `agent-browser` gets pinned in `mise.toml` with a versioned install, revisit a browser smoke gate; until then, manual verification plus Node tests.

## Checkpoint 3: create the surface home

Goal: `surfaces/concept-map/` is the real home; research-record pointers are updated now, archival deferred to post-merge follow-up.

Steps:

- Move sources from `docs/research/concept-map/` into `surfaces/concept-map/` (extract, build, client, style, concept-data, README; tests stay in `tests/`), migrate every consumer in the same change, and update `NON_COMPONENT_INPUTS` in `scripts/check-audit.ts`. Named consumers: `mise.toml` tasks `map:build`/`map:verify` (update paths, drop "provisional POC tooling" from descriptions; keep the tasks as the dev loop alongside `bench map`), the depth-relative workspace-root resolution in `extract.mjs` (`docs/research/concept-map/` is depth 3, `surfaces/concept-map/` is depth 2, so `../../..` becomes `../..`), and the Checkpoint 2 test wiring: `CONCEPT_MAP_ENTRY_TESTS` keys in `scripts/affected.ts` plus the four `docs/research/concept-map/*.mjs` entries in `mise.toml` `check:extension` sources (both must repoint to `surfaces/concept-map/*.mjs`; the files were pruned from `NON_COMPONENT_INPUTS` when claimed, so missing the repoint leaves them unclaimed and fast-mode selection would run zero tests). Done includes proving touching `surfaces/concept-map/extract.mjs` selects `tests/concept-map.test.ts`.
- Stop committing `docs/research/workspace-concept-map.html`: gitignore the pinned output directory `surfaces/concept-map/output/`, remove the tracked file, and update the script default write paths (`build.mjs` HTML output and the extract CLI `graph.json` output) so both write into `output/` regardless of cwd. Serve nothing; `bench map` writes it.
- Add the thin `bench map` shim (`bin/bench-commands/map`, Node script following the `agents` precedent and `docs/guides/bench-commands.md`) and its root `README.md` table row (line-2 `// bench-description:` must match verbatim, enforced by `tests/docs-check.sh`). The shim is committed executable (`bin/bench` only lists `-x` files), gets a `bin/bench-commands/map` entry in `check:extension` sources in `mise.toml` (Node, so not shellcheck), and accepts `bin/bench`'s default provider validation/activation (like `bench agents`); if activation pollutes `--json` stdout, that is a 3.2 bug to fix, not a reason to bypass.
- Update the research record in place (`docs/research/workspace-concept-map.md` stays in the tree for this PR): point its references at the new home (`surfaces/concept-map/`, `bench map`, pinned output path). Do NOT delete or archive it in this PR: under a squash merge a branch SHA pin (e.g. the Checkpoint 2 commit) is not main-reachable, and the last main commit containing the deleted record would predate the promotion. Archival is a post-merge follow-up (below), matching the existing Archived pins, which are squash commits containing their files.
- Glossary decision (human-owned): extending the canonical Surface term to cover a generated browser surface, and the open Harness gloss tension (`workspace-concept-map.md` §5.4: "Agent loop & environment" vs glossary Harness). Neither is renamed silently by this plan.

Pass signal: `bench map` from any cwd writes the pinned output path (file exists, `--json` parses as valid graph JSON); opening in a browser is confirmed by the human separately, never by a headless worker; `mise run check` passes; `git status` clean with no generated HTML tracked; research record stays in the tree pointing at the new home and the research index row stays Active (archival pending the post-merge follow-up).

Pivot if fails: Checkpoints 1-2 are already committed below Checkpoint 3, so if the move destabilizes imports, revert the Checkpoint 3 commit on the branch, land the move alone as a path-only change, fix imports there, then re-land the rest of Checkpoint 3 on top.

## Post-merge follow-up: archive the research record (not a checkpoint commit)

After this branch squash-merges to `main`:

- Delete `docs/research/workspace-concept-map.md` from the tree and move its row in `docs/research/README.md` from Active to Archived, pinned (blob URL) to the squash-merge commit SHA, which contains the final record.
- Check `TODO.md` for links to the record and update them; confirm no living doc links the deleted file (`tests/docs-check.sh` enforces).
- Drop the now-dead `docs/research/workspace-concept-map.html` entry from `NON_COMPONENT_INPUTS` in `scripts/check-audit.ts` in a follow-up commit (it must stay through the Checkpoint 3 commit: the deletion itself is unclaimed until committed).
- Owner: orchestrator (root agent) or human, as a small direct commit on `main` or a tiny PR. This step is not part of any checkpoint commit above.

## Checkpoint 4: post-promotion reality check

Goal: confirm the surface earns its permanence before more investment.

Steps:

- Entry gate: Checkpoint 4 does not start until the Checkpoint 3 glossary decision (3.6) is decided or explicitly dropped by the human, recorded in Checkpoint 3 below.
- Use `bench map` and the prompt builders in real work for a few cycles; record whether revisit rate justifies maintenance.
- Only then consider the deferred slices: Review tool bounds, Explain this component, fresh-pane launch (Slice 2b), running-instance overlay from `bench agents --json` (Slice 3), or a local server if the manual loop hurts.

Pass signal: at least one real task completed via a copied prompt or a map-driven edit after promotion, recorded here with the date.

Pivot if fails: if the map goes unused, retire it the same way the research record was archived: remove from the tree, link the last commit, keep the extractor contract documented in this file's history.
