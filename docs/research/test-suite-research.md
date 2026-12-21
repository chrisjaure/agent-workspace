# Test suite research

Research for TODO [`f266b685`](../../TODO.md) (improve test runner/test suite). Snapshot as of 2026-12-21: counts and timings are measurements from this tree, meant as a dated record, not maintained as current truth. How the suite is invoked today is documented in [`CONTRIBUTING.md`](../../CONTRIBUTING.md); this record covers the options and the decisions behind the changes.

## Verdict

Stay on Node's built-in `node:test` and spend the effort on configuration, not a runner migration. Typecheck with the native TypeScript 7 compiler. Derive test selection from the import graph using `es-module-lexer`. Add a CI workflow that runs the full gate.

## Measured baseline

| Step                                               | Wall time                        |
| -------------------------------------------------- | -------------------------------- |
| Full TS suite (135 tests, 5 files, parallel files) | 9.6s to 13s                      |
| Slowest file (`agent-launcher.test.ts`)            | 8.9s, two tests at 2.5s and 4.6s |
| `tsc --noEmit` on TypeScript 5.9.3                 | 14s to 22s                       |
| `tsc --noEmit` on TypeScript 7.1.2                 | 4.6s                             |
| `tests/check.sh` (shellcheck + shell suite)        | 3.6s                             |
| `tests/portability.sh` alone                       | 3.8s                             |

## Why it was slow

Typechecking dominated, and the cause was the compiler, not the step. TypeScript 5.9.3 is the JavaScript implementation, single-threaded, checking a program of 1,959 files and 336,968 lines of definitions (the Pi SDK plus `@types/node`), with 1,312,810 instantiations and 599 MB peak memory. `skipLibCheck` is already on; it skips checking declaration files but they are still parsed and bound. The native compiler does the same work in 4.6s, so the fix was a dependency bump, not a removal of typechecking from the loop.

## Why it was flaky

Three distinct root causes, all diagnosed from failing runs rather than guessed:

1. **Deadline race in `tests/lib.test.ts`.** The test used a real 15ms deadline against `performance.now()` with a 5ms poll interval; on a cold or loaded run the deadline passed before the first fetch (1 failure in 20 runs). Fix: `pollUntil` accepts an injected clock and the test drives a fake one.
2. **Abort before acknowledgement in `agent-tools.ts`.** Aborting the dispatch fetch could lose the ack, and with it the task id, leaving a running task that could never be canceled. The server had already created and started the task. Fix: dispatch is bounded by the overall deadline only; on caller abort it waits a short grace for the ack and cancels a late-arriving task in the background.
3. **Same-size rewrite in `tests/session-search.test.ts`.** Freshness keys on `(size, mtimeMs)`. The test's second write was one character shorter but had an extra newline, so both versions were exactly 159 bytes; reindexing then depended on the mtime tick changing (1 failure in 30 runs). Fix: make the rewrite differ in size.

A fourth problem was test hygiene, not timing: `tests/agent-tools.test.ts` shares stub state across tests and matched tasks by generic text, so one failure cascaded and a passing assertion could check a stale task. Fix: unique task text per test.

## Runner options considered

| Option           | Fit                                                                            | Verdict                                             |
| ---------------- | ------------------------------------------------------------------------------ | --------------------------------------------------- |
| `node:test`      | Zero dependencies, same TS pipeline as production, integration tests unchanged | Chosen                                              |
| Vitest           | Watch UI, snapshots, module mocking, `related` selection                       | Not now; revisit if those features are wanted       |
| Bun test         | Fast, TS-native                                                                | Rejected: different runtime than the pinned Node 24 |
| AVA / tape / uvu | Alternative APIs                                                               | Rejected: migration for features Node already has   |
| Jest             | Mature                                                                         | Rejected: heaviest ESM+TS setup, no benefit here    |
| tsx / ts-node    | TS execution                                                                   | Redundant on Node 24, which strips types natively   |

## Selection: stable versus evolving parts

Selecting affected tests is reverse dependency graph reachability, a solved problem, with one repository-specific rule: which changed inputs force a full run, and the naming convention that ties an extension to its test file.

- Local inventory: `git diff --name-only` supplies changed paths. No import parser is installed. `typescript` is installed, but 7.1.2 does not expose the classic `ts.preProcessFile` API at the package root, so it is not a drop-in parser.
- The current hardcoded map in `tests/extension-check.sh` already drifts: `pi/extensions/subagents/async.ts` maps to no test file, while its tests live in `tests/lib.test.ts`.
- Candidate parsers: `es-module-lexer` (tiny, no transitive dependencies, handles static and dynamic imports) is the exact fit; `acorn` does not parse TS directly; `madge` and `dependency-cruiser` are whole-graph tools for a five-file problem.

## Decisions

- Keep `node:test`; do not migrate the runner.
- Pin `typescript` to the native 7.x line for typechecking.
- Derive test selection from imports with `es-module-lexer`, replacing the hardcoded extension-to-test map.
- One AI-facing entry point with a fast mode and a full mode.
- No slow/fast tier split for now: selection already avoids running unrelated integration tests, and the whole suite is about 12s.
- CI runs the full gate on GitHub Actions. The launcher tests use an in-process fake surface and the shell suite uses stubs, so CI needs Node, shellcheck, and `npm ci --prefix pi`, not zellij or a real Pi.
- Coverage is deferred; it is not part of the TODO's motivation.

## Plan

1. **Interface:** `mise run check` (fast, change-aware) and `mise run check:full` (everything). Full mode preserves every check that runs today: shellcheck, the portability suite, the docs check, the Pi version-sync check, tsc, and all tests. Fast mode keeps tsc whenever TypeScript inputs change (selecting one test file must not hide cross-file type errors) and selects shell checks from changed shell inputs, including helper scripts. The existing scripts remain the implementation and `CONTRIBUTING.md` is updated in the same change, so there is one selection implementation. Pass signal: on a clean tree fast mode skips cheaply; after touching one extension only its test runs; full mode runs everything listed.
2. **Derived selection:** a small script builds the import graph of `tests/*.test.ts` with `es-module-lexer` and prints the test files affected by changed paths. Imports are not the whole dependency graph, so it falls back to a full run when a changed path is unresolved (deleted, renamed, or unsupported import), is a package or configuration file, is the selector itself or its dependencies, or when a test reaches files it does not import (fixtures, spawned scripts). Validate against all five real test files, plus fixtures for a transitive import, a shared helper, a non-imported fixture, and resolver failure. Pass signal: `async.ts` selects `lib.test.ts`, `agent-tools.ts` selects `agent-tools.test.ts`, an unrelated file selects nothing, and each fallback fixture escalates to full.
3. **AI-shaped output:** one line on success; on failure, failing test names, assertion excerpts, and the log path, with the complete log kept available. Pass signal: a passing run prints one line, a broken assertion prints only the failure detail.
4. **CI:** `.github/workflows/check.yml` on pull requests and pushes, installing Node and shellcheck via mise, running `npm ci --prefix pi` and the full gate, with explicit timeouts. Pass signal: green on a push and a PR in a couple of minutes.

No sharding is planned at the current suite size. If the selector's fallback logic grows beyond a small script, running all tests locally remains the simpler alternative.
