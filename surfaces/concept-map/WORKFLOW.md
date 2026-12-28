# Concept map promotion: team and workflow plan

Produced by following the `agent-organizer` prompt from [VoltAgent/awesome-claude-code-subagents](https://github.com/VoltAgent/awesome-claude-code-subagents/blob/main/categories/09-meta-orchestration/agent-organizer.md) (experiment, 2026-12-28). The organizer prompt's rules applied here: agents are matched only on capabilities stated in their own definition files, counts come from files actually read, and unmatched subtasks are flagged as gaps rather than force-assigned. Coordination is through shared files and the invoking orchestrator (the root agent / human running this plan); there is no message bus.

## Task summary

Promote the concept map in `docs/research/concept-map/` from experiment to a permanent generated HTML surface at `surfaces/concept-map/`, per [PLAN.md](./PLAN.md): honest graph contract, Node-tested pure logic, durable home with a `bench map` entry point, then a post-promotion reality check. Deliverables per checkpoint are defined in PLAN.md; this file only breaks that work into agent-sized subtasks with handoffs between them.

## Available agents (inventoried from `agents/*/AGENT.md`, 6 files)

| Agent | Stated capability used for matching | Tools (from its definition) |
| --- | --- | --- |
| worker | "General-purpose worker with full coding tools, for bounded tasks the caller can specify and verify"; stay in scope, stop and ask on missing choices | read, grep, find, ls, bash, edit, write |
| architect | Direction reviewer: judges plans/changes against canonical documents; read-only, does not look for bugs | read, grep, find, ls, codemode |
| reviewer | Read-only reviewer for workspace code and documents; cite file paths, concise | read, grep, find, ls |
| advisor | Independent second opinion on a plan/draft; brief, max 4 turns, read-only, cannot run commands | read |
| researcher | Long-context research over local files and the web, with cited findings | read, grep, find, ls, codemode + parallel-mcp-custom |
| comment-sicko | Read-only comment auditor hunting bad comments; reports only, caller implements | read, grep, find, ls, codemode (`skills: []`) |

## Subtasks

Checkpoints 1-3 from PLAN.md, decomposed. "Owner" is the executing agent; review-only agents never edit.

| # | Subtask | Owner (capability basis) | Depends on |
| --- | --- | --- | --- |
| 1.1 | Move MCP-exposed-tool derivation for all servers into `extract.mjs`, before counts/validation; create an MCP node per server in `pi/mcp.json` | worker (bash/edit/write; bounded, verifiable) | — |
| 1.2 | Make MCP placement in `client.js` data-driven (kill hardcoded `parallel-mcp-custom`) | worker | 1.1 (needs all-server nodes in graph data) |
| 1.3 | Extract pure modules: prompt builders, skill-state helpers, `hop2Edges`; inline at build time | worker | — (different files from 1.1, but shared generated HTML, so sequenced in practice) |
| 1.4 | Single-source concept/owner metadata; derive `TODAY`/`BAR_LABELS`/card literals from graph; drop dead `graph.types`/`LINKS` | worker | 1.1, 1.3 |
| 1.5 | Direction review of the Checkpoint 1 diff (`git diff` from the pre-Checkpoint-1 base commit) against canonical docs | architect (read-only direction review) | 1.1-1.4 |
| 1.6 | Code/document review of the same diff | reviewer (read-only, cites paths) | 1.1-1.4 |
| 1.7 | Comment audit of the diff (scratch diff file attached) | comment-sicko (read-only auditor) | 1.1-1.4 |
| 2.1 | Fixture tests in `tests/concept-map.test.ts` (extractor contract, prompts, skill-state, hop2, multi-server MCP); no live counts; prove `extension-check.sh`/`affected.ts` discovery selects them (pair mapping or leaf if not) and audit claims the file | worker | Checkpoint 1 committed |
| 2.2 | Demote `verify.mjs` in `docs/research/concept-map/README.md` (moves with sources in 3.1): local manual only, unpinned, not a CI gate | worker (doc edit) | 2.1 |
| 2.3 | Second opinion on checkpoint boundary: fixture-only tests, discovery proven, CI-safe? | advisor (brief, read-only, attach PLAN.md + test file) | 2.1, 2.2 |
| 3.1 | Move sources to `surfaces/concept-map/`; update named consumers (`map:build`/`map:verify` paths, `CONCEPT_MAP_ENTRY_TESTS` keys in `scripts/affected.ts`, `check:extension` sources in `mise.toml`, depth-relative root in `extract.mjs`, `NON_COMPONENT_INPUTS`); prove touching `surfaces/concept-map/extract.mjs` selects `tests/concept-map.test.ts` | worker | Checkpoint 2 committed (its SHA pins archival in 3.4) |
| 3.2 | `bench map` shim (Node, agents precedent; executable, `check:extension` sources entry, default `bin/bench` activation accepted, `--json` stdout clean, `--open` opt-in, pinned output path) + root `README.md` table row | worker | 3.1 |
| 3.3 | Gitignore pinned `surfaces/concept-map/output/`; remove tracked HTML; repoint `build.mjs`/extract-CLI default writes into `output/` cwd-independently | worker | 3.1 |
| 3.4 | Update research record in place: pointers to `surfaces/concept-map/` home, `bench map`, output path; record stays in tree (archival deferred post-merge, see 3.4b) | worker | 3.1 |
| 3.4b | Post-merge: delete the record, move its README row to Archived pinned to the squash-merge SHA, update TODO links | orchestrator (root agent/human; after squash merge, not a checkpoint commit) | squash SHA known |
| 3.5 | Direction review of the move: surface home, bench shim, record pointers + deferred archival conform? | architect | 3.1-3.4 |
| 4.1 | Reality check: log real uses (copied prompts, map-driven edits) with dates in PLAN.md Checkpoint 4 | **gap: no agent match** — the human/root agent records actual use; no definition covers self-reported usage logging, and inventing entries would violate the honesty rule | 3.5 + 3.6 resolved/dropped |
| 3.6 | Glossary Surface extension + Harness gloss wording: decide, or human explicitly drops, recorded in PLAN.md | **gap: human decision** — canonical terms are human-owned; architect may advise (3.5) but no agent decides; gates 4.1 | 3.5 |

Completion criteria (per subtask, beyond PLAN.md checkpoint pass signals): 1.1 two-server fixture yields two MCP nodes with counts after derivation; 1.2 placement has no server-ID literal; 1.3 pure modules import in Node and manual verify still passes; 1.4 no label contradicts graph data and no dropped field is referenced; 1.5-1.7 written verdicts, accepted findings fixed and pass signal re-run before commit; 2.1 touched-source run selects the test; 2.2 README states manual-only; 2.3 verdict recorded; 3.1 build/verify run from any cwd with no old-path references; 3.2 `bench --help` lists `map`, `--json` parses, docs-check passes; 3.3 both outputs exist under `output/`, are gitignored, tree clean after generation; 3.4 record points at the new home, no pointer targets the old HTML path; 3.4b (post-merge) Archived row pins the squash SHA, no living doc links the deleted record; 3.5 verdict recorded; 3.6 decision or explicit drop recorded; 4.1 one dated real-use entry or the retire pivot triggers.

Optional, only if a question actually arises: researcher to check whether `agent-browser` has a pinnable distribution for `mise.toml` (cited web/local findings), which would reopen the browser-gate pivot in PLAN.md Checkpoint 2. Not assigned by default: no current subtask needs web research.

## Execution order

Sequential pipeline, checkpoint by checkpoint, matching PLAN.md's pause-after-each-checkpoint rule, on branch `feat/concept-map-promotion` (created before Checkpoint 1; PLAN.md landing rules are normative). Within a checkpoint: worker subtasks one at a time (1.1 → 1.2, then 1.3 → 1.4; parallel workers would collide on regenerated HTML). Review-fix loop: read-only reviews run in parallel against `git diff <previous checkpoint commit>` (base named in each dispatch); accepted findings become a follow-up worker fix subtask that re-runs the checkpoint pass signal. The executing worker then commits the checkpoint; the orchestrator (root agent) verifies pass signal + clean tree before dispatching the next. No push without explicit human approval; Checkpoint 2's gate is local `mise run check:full`. Checkpoint 3: 3.1, then 3.2/3.3/3.4, then 3.5; 3.6 is a human gate before 4.1.

## Handoff points

All coordination is through files the next agent reads:

- `surfaces/concept-map/PLAN.md`: the contract every subtask reads first; worker subtasks record pass signals (commands run, outputs) by replying to the orchestrator, which appends accepted findings here.
- `graph.json` from the extract CLI: beside the sources before Checkpoint 3, pinned at `surfaces/concept-map/output/graph.json` after 3.3. 1.1 writes it, 1.2/1.4 read it as the data contract.
- Scratch diff files under `/tmp/` (e.g. `/tmp/cp1-diff.patch`): the orchestrator attaches these to architect (1.5), reviewer (1.6), and comment-sicko (1.7), who are read-only and cannot run `git diff`.
- `tests/concept-map.test.ts`: 2.1 writes it; advisor (2.3) reads it plus PLAN.md as attached context.
- Reports-in-reply: architect/reviewer/comment-sicko findings return as reply text; the orchestrator decides what becomes a follow-up worker subtask. Review agents do not edit, per their definitions.

## Open questions / risks

- Glossary Surface extension and Harness wording are human decisions (subtask 3.6, gap): PLAN.md Checkpoint 3 already flags both; no agent assignment should paper over them.
- Checkpoint 4 usage logging has no agent owner (4.1, gap). If nobody logs real use, the retire pivot in PLAN.md cannot trigger on evidence.
- Parallel review (1.5-1.7) is safe only because all three are read-only; worker subtasks must stay sequential where they share the generated HTML.
- The `agent-browser` pinning question is open research, not a subtask, until Checkpoint 2's pivot actually triggers.
- `bench map` description wording is constrained by `tests/docs-check.sh` (verbatim match with root `README.md` table); 3.2 fails that check loudly if wrong, which is the desired failure mode.
- Landing hazards pinned in PLAN.md (consumers, shellcheck sources, activation vs `--json`, output/`--open`, archival SHA): if a pin proves wrong mid-execution, stop and amend PLAN.md through the orchestrator instead of improvising.

Counts actually taken from files: 6 agent definitions scanned (`agents/*/AGENT.md`); 18 subtasks above (1.1-1.7, 2.1-2.3, 3.1-3.6, 3.4b, 4.1), of which 16 assigned (incl. post-merge orchestrator step 3.4b) and 2 flagged gaps (3.6, 4.1). No completion rates, response times, or utilization figures are claimed: none were measured.
