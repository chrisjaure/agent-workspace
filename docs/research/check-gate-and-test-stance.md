# Check gate architecture, test stance, and runner prior art

Research record, 2026-12-31. This is a dated snapshot, not maintained as current truth: living contracts stay in [`CONTRIBUTING.md`](../../CONTRIBUTING.md#tests), [`docs/architecture.md`](../architecture.md), and the decision records under [`docs/adr/`](../adr/README.md), notably [ADR-0010](../adr/0010-built-in-runner-derived-selection.md). Nothing here is adopted yet; open decisions are listed at the end.

Question under investigation: the `sources` lists in `mise.toml` looked random and duplicated file sets maintained elsewhere. How should the check gate's selection, caching, execution, and output be restructured so iteration is subsecond in most cases and agent-shaped, what prior art exists, what can be removed, and what test stance should govern admission, tiering, and experiments?

Method: local inspection of `mise.toml`, `tests/`, `scripts/`, and the governing docs; three researcher sweeps (mise best practices, incremental-runner prior art, single-package runner category); an advisor second opinion and an architect review against the canonical documents; end-to-end timing measurements on this machine (n=1 per scenario unless noted); scratch probes in `/tmp` for mise glob/freshness semantics, `tsrs` incremental modes, wireit, go-task, and just. External claims cite official docs or the source repository.

## Summary

- The visible symptom (long, unordered `sources` lists) was not the disease. Selection knowledge existed at three entry points (mise `sources`, `scripts/affected.ts`, `tests/changed-paths.sh` plus `scripts/check-audit.ts` re-deriving the dirty set through a nested mise), and the leaf task list was written three times. Every drift defect found (`tests/check.sh` missing from four leaves, `pi/settings.json` unclaimed by the extension check, `scripts/demo-record` unlinted) is a symptom of that duplication.
- Measured baseline: clean tree 0.60-0.78s; every dirty edit 2.8-33s cold and 1.6-2.1s even on warm repeats, because mise affected selection (~0.59s) and the nested-mise audit (~1.13s) run before any check on every non-empty dirty run.
- Affected detection (select and scope by dirty files) is the impactful mechanism; caching is not. Caches almost never hit during active editing (the key changes every edit), tax every run with a fingerprint floor, and fail silent when wrong. Affected selection fails safe when conservative and is caught by the fail-closed audit when wrong.
- No prior-art tool removes the custom core. Frameworks (Nx, Turborepo, Bazel, moon) require a migration this single-package repo does not need. Single-package incremental runners (wireit, go-task, just) buy a correct content-hash cache but provide no dirty selection, no scoped argv, no unclaimed-file audit, and no structured agent output. Moon alone combines fingerprinting with affected selection and scoped argv, at framework-migration cost. The audit and the report shape stay custom under every option.
- The architect-approved direction is one Node orchestrator (`scripts/check.ts`) behind `mise run check`, with `mise.toml` kept as the leaf registry read via one `mise tasks --json` query, in-process import-graph test selection, in-process fail-closed audit, and scoped argv for file-shaped tools.
- The deeper finding: the repo has no test stance. ADR-0010 explicitly deferred tiering ("the suite is small enough that tiering has not been needed"), and that condition expired. A proposed stance (tiers with admission criteria, an experiment home, deletion rules, honest metrics) is recorded in section 11; its placement is CONTRIBUTING's Tests section, and its trade-off belongs in a new ADR at merge intent.
- Several tests are removal or demotion candidates on evidence: `concept-map-live.test.ts` (10.55s standalone, stub-server timeouts on an experimental surface), the commit-provenance pair (tests a stamping feature with no known consumer), `precommit-hook.sh` (CI `format:check` catches the same output class), `comment-check` (warning-only, exit 0, never gates), and the ADR-form subcheck inside `docs-check.sh`.

## 1. Starting point: `mise.toml` sources and what mise actually does

Verified against mise 2026.12.15 and the [incremental builds docs](https://mise.jdx.dev/tasks/incremental-builds.html):

- The defining config file is automatically a source of every task it defines. Listing `"mise.toml"` in a leaf's `sources` is redundant.
- Scripts invoked through `run = "sh tests/check.sh ..."` are **not** auto-included. Live test: touching `tests/check.sh` selected only `check:audit`, `check:extension`, and `check:shellcheck`, so `check:portability`, `check:commit-provenance`, `check:precommit-hook`, and `check:docs` would not rerun when their dispatcher changed. This was a real gap, since fixed by the design direction below (delete the dispatcher layer rather than list it in five places).
- `sources` without `outputs` defaults to `outputs.auto` marker-based freshness: tasks do skip when unchanged. Freshness is size/mtime based; a scratch experiment confirmed a same-size, same-timestamp content rewrite false-skips. Ordered entries are last-match-wins; `**` matches zero or more directories including root files; hidden files are not implicitly excluded.
- Broad globs do not respect `.gitignore`: `**/*.md` and `**/*.ts` walk and hash `node_modules` on every freshness check. Appending `"!@gitignore"` last prunes ignored trees (verified in a scratch repo: an edit under ignored `node_modules/` then selects nothing, a `src/` edit still selects, `mise tasks validate` passes). A positive entry after `!@gitignore` re-includes ignored paths and disables pruning, so position matters ([excluding gitignored files](https://mise.jdx.dev/tasks/incremental-builds.html#excluding-files-git-ignores)).
- Mise does not expose a changed-file list to task commands (only `MISE_AFFECTED`, `MISE_AFFECTED_BASE`, `MISE_AFFECTED_HEAD` env vars in experimental affected mode). Scoped argv therefore requires a git-derived file list regardless of runner.
- Real projects split declarations via `[task_config]` includes or file tasks when scripts grow; jdx/mise itself uses includes and `outputs = []` to disable freshness skipping for Cargo-driven builds ([task caching](https://mise.jdx.dev/tasks/caching.html)).

Defects in the lists as found: subsumed entries (`oxlint.config.ts` under `**/*.ts`, `tests/tsconfig.json` under `tests/**`), the `tests/check.sh` gap above, `pi/settings.json` read by `tests/extension-check.sh` but claimed by neither `check:extension.sources` nor `FULL_INPUTS` in `scripts/affected.ts` (so a settings edit ran docs-check only), and `BENCH_ENTRY_TESTS` in `affected.ts` duplicating entry files that extension sources already list.

## 2. Requirements added mid-investigation

1. **Iteration subsecond in most cases.** "Most" was never given a denominator (scenario table vs percentage SLO over a measured edit distribution); both definitions are recorded as an open decision in section 12.
2. **Designed for agents.** Usage and output tuned to agent expectations: compact failure-only text by default, structured output opt-in, sane exit codes, per-failure rerun hints. Prior art leans the same way, and no controlled study comparing agent success by output format was found, so format choices rest on convention, not measured evidence.

## 3. Measured baseline (this machine, n=1 per scenario)

End-to-end `mise run check`, single-file comment-only edits:

| Scenario | Dirty run | Warm repeat (same content) | Dominant cost |
| --- | --- | --- | --- |
| Clean tree | 0.78s | 0.60s | Mise startup/selection only; audit not selected on empty dirty set |
| Shell edit (`bin/bench-commands/edit`) | 5.90s | 1.75s | Shellcheck full set + portability, both triggered |
| Markdown edit (`docs/glossary.md`) | 2.76s | 1.70s | Docs-check 1.3s |
| TS source, central lib (`render-text.ts`) | **33.18s** | 1.58s | Affected tests: 5 files including `agent-tools`, `agent-receiver`, `peer-chat` |
| TS test edit (`tests/lib.test.ts`) | 9.19s | 2.10s | One test selected, but fixed costs: tsrs ~1.2s parallel, oxlint 2.09s |
| Settings edit (`pi/settings.json`) | 3.08s | 1.90s | Docs-check only (the known extension-selection gap) |

Component costs measured separately: shellcheck 3.2s on the full file set vs 0.25s for one file; oxlint 2.09s full-tree per TS touch; tsrs root 1.1s and tests 1.2s (parallel, ~1.2s wall); `scripts/check-audit.ts` alone 1.13s (it spawns a nested `mise run --affected-json`); mise `--affected-json` selection alone 0.59s on a clean tree; `scripts/affected.ts` graph selection 0.22s; git dirty discovery ~10ms.

Three structural floors, none of them the checks themselves: the warm-repeat floor (~1.6-2.1s on any dirty tree even when every leaf cache-skips, composed of mise selection plus nested audit), full-tree tool argv (shellcheck, oxlint), and no scoped input contract on any component.

Success output was already token-cheap (504B, 3 lines). Failure output was not: a shellcheck failure via `mise run check` took 7.40s and emitted 45 lines / 2.6KB, including the full replay of portability's passing `ok:` lines. That replay is the agent-facing output problem in miniature.

### Typechecking incremental modes (tsrs 7.1.2, measured)

| Mode (root project) | No change | One-line content change |
| --- | --- | --- |
| `-p` full (current) | 1.14s | ~1.1s |
| `-p --incremental` (+605KB `.tsbuildinfo`) | 0.47-0.60s | 0.95s (leaf file), 1.07s (central lib) |
| `--build` (composite, scratch copy) | 0.22s | 1.23s |
| `--fast` full | 1.29s | n/a |

Incremental/build skipping is per-project, so it pays only when nothing changed: the edit-then-check loop, which dominates agent iteration, is exactly the case it does not accelerate. The version that would help is a project-references split (per-area composite projects), which was not prototyped; whether a leaf-area rebuild lands under ~0.4s is an open measurement, not a claim. An mtime-only `touch` was detected as unchanged content under `--incremental` (0.51s).

## 4. Architecture options considered

**A. Single registry generates mise blocks.** One `checks` registry (name, run, source globs) generates the `check:*` blocks in `mise.toml`, leaves call component scripts directly, mise remains selector and cache. Fixes list drift; inherits mise's 0.59s floor, size/mtime freshness, and no scoped argv.

**B. Single runner owns selection.** One `scripts/check.ts` computes the dirty set from git once, maps paths to components, scopes argv, runs in parallel, owns output. Drops mise's cache; the advisor identified replacing that cache with a custom scoped-input-hash cache as the highest correctness risk (the key must cover component scripts, shared configs, tool versions, env vars, file modes/symlinks, deleted/renamed files, and base commit; omitting any silently skips checks, the ADR-0010 failure class). Git-diff-against-HEAD selection also misses committed branch changes (empty diff after commit/switch/rebase); branch-level selection would need merge-base comparison.

**C. Delete fast selection for non-TS components.** Always run the five cheap shell components (~9s serial, ~3-4s parallel wall measured at the time, before later component timings). Killed by the subsecond requirement on its face: its floor is the slowest always-run component.

**Advisor hybrid (A+).** Registry generating mise `sources` (plus `B`'s dirty-scoped execution and agent-facing output), keeping mise's cache, a fail-closed audit driven by the same registry, and a generated-equals-committed check. The registry must also own `affected.ts`'s second truth (`FULL_INPUTS`, entry maps, `BENCH_ENTRY_TESTS`), because wiring `pi/settings.json` into extension selection without the escalation semantics repeats the drift bug. Advisor caveats that survived into the final design: the latency math was unsupported (the 0.59s clean-tree figure excludes dirty walking/hashing, process spawns, and test durations); "most cases subsecond" needs an edit-distribution denominator; verify mise's hash semantics empirically (done, section 1).

**Architect direction (approved against the seven principles in `docs/architecture.md`).** One orchestrator behind `mise run check`; `mise.toml` stays the leaf registry, read via a single `mise tasks --json` query (tags `["check", "scope:files|full|tests"]` replace the triple leaf list); `scripts/affected.ts` imported in-process; audit predicate in-process over one `git status -z` dirty set (deleted files included, untracked via exclude-standard); scoped argv for file-shaped tools (shellcheck on dirty shell files only); extension execution in-process via the imported selector. The TS-generates-TOML variant was rejected: it needs a serializer dependency and a generated-file drift check, violating the principles on composable primitives and easy-to-delete machinery. Command surface stays backward compatible: `check`, `check:full` (`--all`), `check:full:core` reduced to `depends = ["check:full"]`, every `check:<leaf>`, `check:audit` as `--only audit`. New flags on `check`: positional leaf ids, `--json`, `--explain`, `--all`, `--help`.

Exit and output contract (advisor and architect converged): exit `0` pass including all-skipped with reasons, `1` check or audit failure, `2` usage/infrastructure/runner error; a child exit `2` (tsrs type errors) normalizes to a component failure and runner exit `1`, never propagates raw. `--json` emits exactly one document on stdout on every path (pass, fail, usage, infra) with diagnostics on stderr, per-component failures capped (20) with `output_tail`, `log_path`, and `rerun` fields; `--explain` composes with `--json` without executing anything, showing matched dirty paths, cache hit/miss/no-match, and unclaimed paths. Children get `NO_COLOR=1`, `FORCE_COLOR=0`, and `AGENT_*` env keys scrubbed. Watch mode is not needed for agents. Deleted dirty files must never be passed to scoped tools.

ADR governance (architect): do **not** supersede ADR-0010 (its decisions survive: built-in runner, import-graph selection, fast/full modes, quiet-on-success, full on CI). ADR-0004 and ADR-0001 are immutable snapshots. A new ADR-0023 is drafted only at merge intent, per CONTRIBUTING's ADR rules, with a Provenance line and no file paths, script names, or test names in the body.

Vertical slices (architect), each independently shippable: (1) single-home policy, source-gap fixes, pure selection/scoping/audit core, mise probes; (2) `scripts/check.ts` runner with adapters and human/`--json`/`--explain` output as a shadow entry; (3) cut over `mise.toml` tasks, delete shell wrappers and the nested audit, update CONTRIBUTING; (4) port extension execution into a TS adapter, delete `tests/extension-check.sh`; (5) human-decision-gated options and the merge-intent ADR-0023. Slice 4 is itself an open scope question (section 12).

## 5. Prior art: frameworks and config-level patterns

No framework is worth adopting. Nx and Turborepo select at package level, so in a single-package repo every change selects everything; both are framework migrations regardless. Bazel's action-cache overhead exceeds local work at this scale. Jest/Vitest affected selection was already rejected in ADR-0010 (transform mismatch with production). reviewdog and Super-Linter solve diagnostic filtering, not selection or caching. Mise monorepo mode assumes a workspace graph this repo does not have.

Config-only adoptions (verified where noted):

- Mise single-root `--affected` plus per-task `sources`, with `!@gitignore` appended to broad globs (section 1).
- `oxlint --format=agent`: one line per diagnostic, no summary or excerpts, built explicitly to cut agent tokens ([output formats](https://oxc.rs/docs/guide/usage/linter/output-formats.html#format-agent), [rationale PR](https://github.com/oxc-project/oxc/pull/21955)). Verified on the installed 1.99.0 pin.
- ShellCheck `-f json1` with explicit file args: native argv scoping plus machine-readable failures; no changed-file mode exists ([ShellCheck integration](https://www.shellcheck.net/wiki/Integration)).
- One `--affected-json` consumed in-process for selection and audit (the reasons vocabulary `changed-source`/`task-config`/`no-sources` is already machine-readable per the [CI selection docs](https://mise.jdx.dev/tasks/ci.html)); `scripts/check-audit.ts` already parses this shape, it just spawns it nested.
- `task.output = "summary"` in mise to hold passing output instead of replaying it on failure (the 45-line failure-mode above).

## 6. Problem decomposition (S-type vs E-type)

Applying the decompose-problem skill: "run the right checks fast for an agent" is generic mechanisms plus a small residue of repo policy.

S-type (stable, reuse): set difference (dirty minus claimed, already pure functions in `check-audit.ts`), glob matching (mise natively; Node 26 stdlib `fs.globSync` and `path.matchesGlob`, verified present on the installed Node), graph reachability (the `affected.ts` BFS, with lexical parsing already delegated to `es-module-lexer`), memoization, parallel map with collect-all-failures (hand-rolled twice today: pid files in `tests/check.sh` and a flock job pool in `tests/extension-check.sh`), dirty-set enumeration (hand-rolled three times), diagnostic serialization (tool-native JSON/agent formats), task registry exposure (`mise tasks --json`, verified).

E-type (volatile, stays custom and small): tier policy, claimed-set and exemption semantics, `FULL_INPUTS` escalation rules, component adapters where tools have no scoped mode, the report shape and exit contract, docs-drift rules.

Availability audit: no micromatch/picomatch in the tree; `ignore@7.0.8` exists only as a transitive dependency of pi-coding-agent, so importing it undeclared would be fragile (promotion to devDependency is the bar if gitignore semantics are ever needed in TS). Hashing, sets, and BFS are Node stdlib.

## 7. Wireit (missed by the first sweep, examined after user prompt)

[google/wireit](https://github.com/google/wireit) fell between the sweep's categories: a single-package incremental script runner, not a framework. Its fingerprint is SHA256 **content** hashes of every file matching `files`, plus command, extra CLI args, configured env, package lockfiles, platform/arch, Node version, and transitive dependency fingerprints ([fingerprint reference](https://github.com/google/wireit/blob/main/README.md#fingerprint)). That is the correct content-hash cache mise does not provide, with local and GitHub Actions caching and `output: []` support for checks. Default exclusions cover `.git` and `node_modules`. The quiet logger forwards child stdout/stderr only on failure.

Gaps for this repo: no dirty/affected selection (a matching change reruns the whole command at full argv), no scoped argv, no unclaimed-file audit, no `--json`/`--explain`, no exit-code normalization contract (child failures collapse to a generic nonzero), and the registry moves to `package.json` launched via `npm run`/`node --run`. Parallel deps and failure modes (`no-new` default, `continue`, `kill`) are nice but mise `:::` already parallelizes.

Measured in a scratch probe (2 files, so hashing cost is unrepresentative, only launch overhead): fresh-skip rerun 0.41s via `node --run`, 0.67s via `npm run`, of which wireit itself reported 0.1s. Verdict: wireit solves the cache layer (decision 1) maturely, as an alternative to dropping the cache; it displaces nothing else. Running it in front of the runner (broad `files`, static command, runner scopes internally on miss) is coherent but adds a second registry home.

## 8. Other single-package incremental runners (researcher sweep)

No candidate satisfies all four requirements (subsecond, agent output, fail-closed audit, content-hash correctness) natively. No candidate has a native unclaimed-file audit, and none emits a structured run report with rerun hints.

| Tool | Cache/selection model | Fingerprint | Launch class / measured floor | Verdict here |
| --- | --- | --- | --- | --- |
| go-task ([up-to-date docs](https://taskfile.dev/docs/guide/up-to-date)) | Fingerprint skip over `sources`/`generates` or custom `status`; no dirty selection, no changed-file argv (`.CLI_ARGS` only forwards `--` args) | xxh3 over source names+contents only; command/env/tool versions/lockfiles **not** auto-included, must be listed as sources | Compiled Go binary; **0.15s fresh-skip measured** locally in a 1-file probe (v3.55.0) | Best drop-in cache/runner replacement if the cache is kept. Parallel deps wait for all siblings on failure since v3.46.1 (`failfast` opt-in); `--output-group-error-only` exists; `--json` covers `--list` only. Registry moves to `Taskfile.yml`; not resolvable from this machine's mise registry under the `go-task` name (binary download worked) |
| moon ([affected](https://moonrepo.dev/docs/concepts/affected), [project config](https://moonrepo.dev/docs/config/project)) | Both fingerprint skip and VCS affected selection; native scoped argv via `options.affectedFiles` and `MOON_AFFECTED_FILES` | Command+args, inputs, outputs, env, dep hashes, toolchains, `checks: fingerprint` for arbitrary script output | Rust binary + warm daemon; official figures are graph-building only (100 projects 78ms sync), a third-party synthetic warm run measured 448ms; no cold-start figure found | The only candidate covering selection **and** scoping natively, but requires a `.moon` workspace/project graph: the rejected Nx/Turborepo class. No run-level JSON, no audit |
| just ([cached recipes](https://just.systems/man/en/cached-recipes.html)) | Opt-in `[cache]` on script recipes only (since 1.54, unstable) | BLAKE3 over recipe body, env, executor, inputs with content hashes, args, path, cwd; `extra` can capture tool versions. Strongest lightweight key | Rust binary (`just 1.60.0` installed via mise during probing) | Cache primitive for shell leaves at best: feature unstable ("inherently fragile" per docs), requires `--unstable`, deps run sequentially with no parallel graph, and the probe configuration used did not demonstrate a skip |
| pre-commit | Staged/`--files`/git-range selection with `pass_filenames` scoped argv; no result caching | None | Python; a competitor benchmark (prek) reports 228ms for one no-op hook | Scoped-exec layer only; already effectively known prior art |
| doit | Fingerprint skip via `file_dep` content | MD5 **with an mtime shortcut**: equal mtime skips hashing, recreating the same-size-rewrite class | Python (`pip`); only lightweight runner with a JSON result reporter (`--reporter json`) | Dead end on correctness; Python DSL registry |
| chomp | mtime-based invalidation (content hash only in watch mode) | mtime only on disk | Rust binary via npm/Cargo | Dead end: fails content-hash requirement |
| lint-staged | Staged files only, paths as argv | None | Node | Strict subset of pre-commit for this repo |
| DVC / Snakemake | Pipeline fingerprint/MD5 over declared deps | Content where declared | Python runtimes | Data-pipeline systems, workflow migration; dead ends |
| ninja / make / tup | Timestamp-driven rebuild | mtime (ninja also records command line) | C/C++ binaries | Baselines; no content hash, no JSON, no scoped argv |
| Earthly / Please / Buck2 | Containerized or hermetic build graphs | Hermetic inputs | Heavy runtimes | Framework migrations; dismissed |

The category's lesson for decision 1: the cache is buyable at three floors (drop it: no floor, rerun scoped work; go-task: ~0.15s probe floor, sources-only hash discipline required; wireit: ~0.41s floor, strongest automatic fingerprint). None of the floors was measured on this repo's real glob sets; a repo-scale probe is the missing measurement if the cache option stays alive.

## 9. Caching versus affected detection

Both mechanisms answer different questions (cache: "has this exact input set passed before?"; affected: "given the dirty files, what could possibly be affected?"). They overlap only on no-edit repeats and clean trees. Verdict reached: **affected detection first; cache deferred**, for three reasons:

1. **Hit rate during iteration.** The edit-run-edit loop changes the cache key every iteration, so a leaf-level cache misses continuously and only hits on no-edit reruns. Affected selection narrows work on every run for ~10ms (git dirty set plus glob matching).
2. **Unconditional tax.** Fingerprinting broad globs plus a runner layer costs 0.15-0.59s on hits and misses alike. The git query costs ~10ms.
3. **Failure asymmetry.** Conservative affected selection errs safe (over-select), and under-selection is caught by the fail-closed audit. A cache false-hit errs silent: green result, check never ran (the verified mise same-size-rewrite case).

Quantified against the baseline: affected plus scoped argv moves shell edits 5.90s to ~0.5s and clean runs to effectively free (empty dirty set selects nothing, no 0.59s floor); cache-only leaves first dirty runs at 3.2s (shellcheck full argv) to 33s (central TS) untouched, improving only repeats (1.6-2.1s warm floor to the 0.15-0.6s fingerprint floor). The cache's unique remaining value: no-edit repeats of expensive scoped work (docs 1.3s, typecheck 1.2s, central-test fan-out ~30s on the _second_ identical run) and leaf-level skips in repeated `check:full` across commits/CI pushes where most leaves are unchanged. Recommendation recorded: build affected-only v1; revisit caching only if measurement shows no-edit reruns or repeated full gates dominating wall time, and then as a layer in front of the runner (broad sources, static command), not per-leaf.

## 10. The four open decisions, stated as user impact

All four are the same trade in different clothes: pay seconds now, every iteration, or pay debugging time later when a failure surfaces far from its cause.

1. **Freshness cache:** drop-and-rerun-scoped (every iteration pays the scoped cost, ~0.25s for one shell file; result always reflects current content) vs keep-with-content-hashing (repeat runs near-free after the fingerprint floor, but cache-key completeness is a permanent correctness burden where a miss is a silent skip). Section 9 records the current lean: affected-only, cache deferred.
2. **`pi/settings.json` handling:** adding it to `FULL_INPUTS` escalates every settings tweak (routine during extension pin updates) to docs-check plus the full TS suite (tens of seconds), with maximum correctness. A narrow file-to-test map (concept-map suites) is fast-ish but expands a static-map pattern ADR-0010 rejected, and a future settings-reading test missing from the map fails silently until CI. Settings latency cannot be both subsecond and ADR-0010-conservative; this is a human decision, not a free win.
3. **Typecheck placement:** in-loop pays ~1.2s on every TS edit (TS iterations ~2-4s typical) and surfaces type errors in the causing iteration. Deferred makes small TS edits approach subsecond but lets agents stack edits on a wrongly-typed foundation, with full gate/CI reporting a cascade far from its origin. This decision determines whether "subsecond" applies to the most common edit type at all.
4. **Scoping for docs/portability/oxlint:** full-tree docs (1.3s) is what catches index/link/table drift, the failure class docs-check exists for; scoped per-file checks defer exactly those to CI. Full-tree oxlint costs 2.09s per TS touch; scoping saves ~1.8s but misses cross-file findings locally. Full portability (2.7s) triggered on launcher edits means shell-edit iterations are ~3s regardless of shellcheck scoping. Full-tree everywhere means "green means green, errors surface in-loop" at a 1.3-2.1s floor for md/TS edits.
5. **Definition of "most cases":** a scenario table (explicit per-edit-type promise; clean/shell subsecond, docs ~1.3s, TS seconds, central TS ~30s as named exceptions) vs a percentage SLO (honest only over a measured edit distribution, and gameable by counting clean-tree reruns). The scenario table was the lean.

## 11. Test value audit and the missing test stance

### Inventory and removal candidates

Current gate: 5 shell components (`shellcheck`, `portability` 622 lines, `commit-provenance` 103, `precommit-hook` 76, `docs-check` 143) plus 14 TS test files (~10.5k lines; largest: `agent-tools` 2457, `agent-launcher` 1988, `agent-receiver` 1517, `session-search` 1166, `peer-chat` 993). Deletion test applied: if this test disappeared, what breaks, who notices, when?

| Candidate | Evidence | If removed |
| --- | --- | --- |
| `concept-map-live.test.ts` | 10.55s standalone (slowest file measured, n=1 via `node --test`), mostly deliberate timeouts against a hand-rolled stub MCP server, on an experimental surface; a manual `surfaces/concept-map/verify.mjs` task already exists | Live-overlay users, in manual use. Also inflates every settings-escalated full run by ~10s |
| Commit provenance pair (`tests/commit-provenance.sh` + `tests/session-provenance.test.ts`, 0.47s) | Tests the session-stamp feature (`.githooks` prepare-commit-msg + `scripts/pi-session-provenance` roll-up) itself, ~220 lines combined; no consumer of the stamps found | Nobody, unless something reads the stamps. Owner question: product feature or ceremony? |
| `tests/precommit-hook.sh` | Hermetic test of the formatting hook with a fake formatter; CI `format:check` catches the same output class | Occasional fixup commits; partially-staged-file protection is the only real loss |
| `comment-check` (`scripts/comment-check.ts` + test) | Documented warning-only, exit 0 by design: never fails the gate | Nothing automatically; keep only if warnings demonstrably change agent behavior |
| ADR-form subcheck in `docs-check.sh` | Heading-presence compliance, no behavioral consequence; ~0 marginal runtime since the script runs anyway | Nobody; the drift/link subchecks are the valuable part |
| Broader concept-map estate (4 test files, ~1,300 lines, plus `test-extract.mjs`) | Hinges on one owner question: daily-used surface or experiment? | If experiment: demote whole estate to manual. If used: keep inventory/activations, cut only live |

Keep (core behavior): delegation core (`agent-tools`, `agent-launcher`, `agent-receiver`, `peer-chat`), `session-search`, `bench-agent` (5.5s standalone; runs the real `bin/bench` dispatcher asserting argv/env/exit, distinct from the `agent-launcher` library layer; deliberately excludes PTY testing with rationale in its header), `portability` (launcher substrate; full-only placement is the open question, not removal), cheap guards (`lib.test.ts` deterministic async primitives, `record-research` symlink-escape containment, `oxlint-plugin.test.ts` protecting ADR-0009's dynamic-import ban), docs drift/link subchecks, scoped shellcheck, and the meta-tests `affected.test.ts` / `check-audit.test.ts` while those mechanisms exist.

Caveats: removing a component test does not remove its subject files from the audit (`.githooks/` edits would become unclaimed and need a claim or an exemption). Runtime savings concentrate in the live-file removal (~10s on full/settings-escalated runs); provenance/hook/comment removals save maintenance scope, not time.

Standalone timings measured for orientation (n=1, `node --test`, includes process startup): `concept-map-live` 10.55s, `bench-agent` 5.53s, `concept-map-inventory` 2.92s, `record-research` 2.08s, `session-provenance` 0.47s.

### The broader problem: no test stance

ADR-0010 deferred tiering explicitly ("Splitting slow integration tests into a separate tier: deferred, not rejected... the suite is small enough that tiering has not been needed"). That condition expired; nothing replaced the deferral. There was no written rule for what earns a gate test, what belongs in full-only, where experiments that need no tests live, or when tests should be deleted, so the runner question ("make testing and running tests easier") was downstream of an unasked policy question.

Proposed stance (drafted in discussion, **not adopted**, no file written yet):

- **Canonical home:** CONTRIBUTING's `## Tests` section, expanded in place (one home per fact; AGENTS.md already links there). The component inventory stays out of prose (that is `mise tasks` territory and rots). The tiering trade-off goes to ADR-0023 at merge intent as a snapshot pointing back at the living stance.
- **Tiers with admission criteria:**

| Tier | Admission test | Current candidates |
| --- | --- | --- |
| Gate (fast loop) | Deterministic, hermetic, cheap per file; named user-visible failure class | Scoped shellcheck, typecheck/lint, `lib.test`, delegation-core tests via affected selection, docs drift |
| Full-only | Real behavior but slow, history-dependent, or integration through real binaries | `portability`, `bench-agent` (or gate-conditional on its entry surfaces changing), provenance checks |
| Manual / experiment | No gate claim; not auto-discovered; not imported by gated code (importing escalates selection, which is the enforcement) | `concept-map-live`, `verify.mjs`-style manual scripts |

- **Five admission rules** (mostly latent practice in existing test headers, formalized): (1) named failure class and user-visible consequence in the file header, including deliberate exclusions; (2) deterministic and hermetic (no real-clock deadlines, no ambient env, no network); (3) runtime budget per file in its trigger context (a ~2s line was proposed for the owner to set), sustained overage demoting to full tier; (4) cheapest-layer rule (if CI or a cheaper check catches the same class, the expensive duplicate is removed, not tiered); (5) trigger proportionality (expensive integration tests run when their contract surface changes, not on unrelated escalations).
- **Experiment home:** formalize the existing `surfaces/` pattern. Experimental code lives there with manual verify/test scripts invoked deliberately, claims nothing in the audit and is claimed by nothing, and carries no test obligation. Promotion is explicit: gated code imports it, selection escalates, and admission requires the header justification.
- **Deletion stance:** tests whose class is covered elsewhere, which never gate anything, or which verify stub-environment semantics for experimental surfaces are removed rather than tiered.
- **Manual allocation, named rather than accidental:** PTY/fzf picker behavior (already deliberately excluded in `bench-agent`), concept-map visual verification, live MCP against a real server if that surface is promoted.
- **Metrics replacing coverage theater:** no coverage percentage exists or is proposed (no instrumentation in this repo). Proposed countable signals: defect leakage (CI red after local green), gate wall time p50/p90 by scenario, flake occurrences (ADR-0010's original pain, currently untracked), audit catches (unclaimed-file failures = the gate detecting its own drift).

### Transient QA-lens application (transfect, mode 1)

The [qa-expert subagent definition](https://github.com/VoltAgent/awesome-claude-code-subagents/blob/main/categories/04-quality-security/qa-expert.md) was imported transiently per the transfect skill: fetched in full, screened (no exfiltration, destructive, or permission-override content; foreign context-manager protocols, fabricated metrics templates, nonexistent collaborator agents, and mobile/load-testing bulk stripped), applied in-context to the material above, and discarded without writing any definition. Its durable contributions: the gate-defect pattern framing (selection leakage is the recurring defect class; the gate itself is the highest-risk component under test), risk-based tiering by blast radius × latency-to-notice ÷ run cost, and the leakage/flake/audit-catch metrics. A stable installation was considered and deferred pending a distinct remit from the existing read-only `reviewer`.

## 12. Scope-reducing questions and open decisions

Questions whose answers shrink the work, with the lean recorded during discussion:

1. **Central runner vs self-scoping components under mise.** The incremental alternative (mise stays selector, components git-scope via git, audit matches `mise tasks --json` sources in-process without nested mise) saves perhaps a third of the work but keeps the 0.59s floor and reintroduces two homes for file-list knowledge. The architect rejected it on duplication grounds; it remains the largest fork.
2. **Fast-loop membership.** Moving `portability`, `commit-provenance`, and `precommit-hook` to full-only shrinks the fast registry, audit claimed-set, and scope classifications; cost is no local feedback on launcher/hook edits until full/CI.
3. **Port `tests/extension-check.sh` to a TS adapter in v1 (slice 4)?** Delegating to the existing script as a subprocess saves the largest single chunk; cost is one remaining shell island and passthrough output.
4. ** `--json`/`--explain` in v1?** No programmatic consumer exists today (grep evidence: only `mise run check` locally per AGENTS/CONTRIBUTING and `check:full` in both workflows call the gate; no output parsing anywhere). Failure-only compact text serves agents now (the oxlint `--format=agent` precedent). Cutting both flags removes the dual-format contract and its tests; add when a harness appears.
5. **Dirty-only vs committed-branch detection.** Dirty-only (one `git status`, no base ref) is much simpler; cost: after committing, `mise run check` selects nothing and exits 0. Defining the fast gate explicitly as the pre-commit loop, with `check:full` as the committed-state gate, avoids merge-base plumbing.
6. **Parallel fast loop?** Typical edits touch one or two component types, so parallelism rarely engages in the fast path; sequential execution gives deterministic output order and deletes buffering machinery. Parallelism matters mainly for `--all` (components sum to roughly 9s serial before tests).
7. **Per-leaf backward compatibility and legacy aliases.** No caller invokes individual leaves (evidence in item 4); `check:full:core` has no callers outside `mise.toml`. Keeping thin one-line leaf delegations is cheap once a runner exists, so this saves little either way.

Owner decisions still required: the four items in section 10 (settings handling, typecheck placement, docs/oxlint/portability scoping, subsecond definition), fast-loop membership (item 2), concept-map's status (used surface vs experiment), whether anything consumes commit-provenance stamps, and whether comment-check warnings change behavior. The central-runner fork (item 1) is the architect's rejected-but-recorded alternative.

Proposed sequence if the direction proceeds: (1) stance plus tier assignment (small CONTRIBUTING edit, owner calls above); (2) runner implements tiers mechanically, with several section-10 decisions collapsing into tier criteria; (3) removals executed against the stance; (4) ADR-0023 drafted at merge intent. The CONTRIBUTING stance draft was offered and not yet written at the time of this record.
