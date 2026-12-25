# Review signal extractor experiment

Research record, 2026-12-24. Dated snapshot, not maintained as current truth: living contracts stay in [`docs/architecture.md`](../architecture.md) and [`scripts/review-signals.ts`](../../scripts/review-signals.ts).

Question: can a deterministic Layer 0 pass over a diff produce signals good enough that a cheap decision model (Jev 1.16 via `opencode-go`, codemode `classify`) picks the right adaptive review tier and lanes, without the reviewer depending on the architect lane?

Context: [`agent-to-agent-use-cases.md`](agent-to-agent-use-cases.md) (mechanism inventory, control-loop framing: sensor / controller / actuator, root as sole orchestrator under ADR-0014 and the depth cap), plus the triage-router blueprint from a peer agent (deterministic pre-pass, tier by blast radius x reversibility, sensitive paths override size, escalation from tier1 instead of defaulting to tier3, human override hatch).

## What was built

`scripts/review-signals.ts`: pure predicate/aggregation core over per-file records (`scripts/review-records.ts`), with thin git adapters (`--commit`, `--range`, `--worktree` including untracked files as records, `--diff-file`). Record structure (paths, renames, binary, counts) comes from git plumbing (`--numstat -z`, zipped by position with split sections for content lines); an earlier version hand-parsed diff headers and hunks, replaced after a stable-first decomposition showed the parser was reimplementing git. Sensor only: it emits facts, pattern triggers, lane hints, and a `hardTierFloor`. It never emits a final tier.

Signals: files, raw and effective (+/-) lines (lockfiles, snapshots, generated paths counted raw, excluded from effective); code/docs/test file counts; tests-removed heuristic; code-only comment lines per extension (markdown excluded); sensitivity tags by path token (auth, permissions, migrations, concurrency, persistence, ci-infra, public-api, shared-core, governing-docs); suppressions, try/catch, error-handling, exported-symbol and dependency changes; breaking markers from diff text (`BREAKING CHANGE` on an added line), plus an opt-in adapter-computed subject breaking marker (see below); renames with old and new paths; untracked files that were skipped (binary or unreadable) named explicitly; hunk header sample (capped). No subject or author-reasoning input by default: the pure parser takes diff text only. The one exception is `--subject-breaking-marker`, where a git adapter computes a boolean from commit subjects (the parser never sees the strings) and the output reports it separately as `subjectBreakingMarker`; without the flag the input does not exist. On real history `118b625`'s breaking marker is subject-only, so it appears only with the flag; since the v2 demotion below it is a hint in both cases (code changed, so tier1 by floor, architect lane hinted). Taxonomy evidence in this repo: auth (peer-client auth, launcher `auth.json` credential gate), permissions (receiver permission surfaces), migrations (session-search index schema), concurrency (launcher/registry locks), persistence (sqlite index), ci-infra (`.github/workflows`, `mise.toml`), public-api (`api` path segment), shared-core (`core` modules), governing-docs (architecture/philosophy/glossary/contributing/ADR paths). A `billing` category from the generic seed list was dropped in the conformance pass: this repo has no billing code surface for it to match.

Hard floor rules (floor, not verdict), current version: tier2 only when a primary sensitive-path code file (auth/permissions/migrations) or removed exports touching a public API path; tier1 when any code file changed, unless a skip fact holds it at tier0 (`skipFacts`: rename-only, all-noise, or comment-only diffs); else tier0. The original rules also floored tier2 on a breaking marker and on removed tests alongside code; both were demoted to hints after grounded research (most test deletions are obsolete-test cleanup; breaking markers are voluntary and unreliable) and after the packed-diff rework below showed the model reading the diff does not need them as floors. No corpus commit's floor changed under the demotion.

## Corpus validation against Jev 1.16 (pre-v2, signals-only input)

Six historical commits from this repo, extractor state fed to `opencode-go/jev-1.16` with three questions (tier choice, needs-architect bool, needs-comment-lane bool). Combined tier = max(floor, Jev). Whole batch: 0.7s, about 900-1100 tokens and $0.00002 catalog cost per call.

| Commit | Floor | Jev tier (prob) | Architect p | Comment p | Reading |
| --- | --- | --- | --- | --- | --- |
| `7c001a5` docs research | tier0 | tier0 (1.00) | 0.05 | 0.01 | agree: skip/light |
| `b144317` settings values | tier0 | tier0 (0.99) | 0.03 | 0.01 | agree: skip/light |
| `7468809` session-search cleanup + tests | tier1 | tier2 (0.87) | 0.21 | 0.97 | Jev raises: persistence tag + try/catch. Possibly over-escalated |
| `7ee86b3` governing-docs consolidation | tier1 | tier2 (0.98) | 0.95 | 0.87 | Jev raises: governing docs across 25 files |
| `c31a4ed` peer-chat extract refactor | tier1 | tier2 (0.99) | 0.99 | 0.99 | Jev raises: large-change + exported-surface-removed |
| `118b625` breaking subagent folders | tier2 | tier2 (1.00) | 0.99 | 0.94 | agree: deep |

Lane bools matched the deterministic lane hints on all six. The floor alone under-rates structural work (large refactors, governing-docs changes) in 3 of 6 cases; Jev catches those from the trigger list. The open risk is the mirror image: Jev raising borderline tier1 work to tier2 (`7468809`) recreates escalation creep.

Update: this signals-only feeding was superseded. Feeding Jev only the signals JSON over-escalates on trigger words (the `7468809` tier2 above fired on `sensitive-path:persistence` and `try-catch-added` without seeing comment cleanup); feeding the noise-excluded, per-file packed diff (`scripts/review-pack.ts`, `-U0`, omission notes) plus the floor as labelled context returns tier1 for `7468809` and is the maintained caller (`scripts/review-e2e.codemode.js`). See the [end-to-end run log](review-triage-e2e-run.md).

Calibration status: smoke calibration, not measured production accuracy. Expected tiers were assigned by the experimenter before running Jev (no independent reviewer), tuning and validation used the same six commits, and no separate validation sample exists. Report it as bug-finding evidence (the four signal defects below), not as an accuracy figure.

## Signal bugs the corpus caught

- Markdown `#` headings counted as code comments (121 phantom comments on a docs commit). Fixed: comment syntax is per code extension; markdown has none.
- Prose `try` in docs and `} catch {` after a closing brace both mishandled. Fixed: error-handling patterns are code-files only and unanchored.
- Deleted files merged into the previous file's counts (26-file commit read as 13). Fixed: file identity comes from `diff --git` headers, `+++ /dev/null` keeps the source path.
- Substring sensitivity matched `session-search` as auth and `package-lock` as a concurrency lock. Fixed: sensitivity matches whole path tokens, with stems only for migrat/concurr/persist prefixes; `session` alone is not an auth signal here.

All four are regression tests in `tests/review-signals.test.ts`.

Conformance pass (against `pi/skills/create-pr-classifier` after its advisor audit): subject strings removed from the pure parser (breaking markers come from diff text, or from the opt-in adapter boolean above); rename-with-edits counting fixed (file identity from the `diff --git` header, so old/new paths no longer split counts; renames reported); untracked binary/unreadable files reported in `untrackedSkippedFiles` instead of silently dropped; evidence-free `billing` category dropped; tests added for rename, spaced untracked paths, and skipped files; merge/override contract above implemented as `scripts/review-merge.ts` with its own tests.

## Merge rule (adopted after the experiment, implemented in `scripts/review-merge.ts`)

Final tier = max(floor, model) over ordinal tiers (tier0 < tier1 < tier2), with two overrides:

- Low confidence is a dispatch boundary, not a tier: when model confidence is below 0.60, the floor tier and floor lanes dispatch and the raise waits for human confirmation (`needsHumanConfirmation`). Probabilities near 0/1 or split are claims; the threshold is a recorded default, not a measured optimum.
- A human force-tier beats both, and lanes are recomputed from the forced tier.

Lanes: `reviewer` required at tier1+; `comment` required when code comment lines changed, and a model bool may only add it (never suppress a hinted lane); `architect` optional, added by hint or by a confident model bool. The merge helper is covered by `tests/review-merge.test.ts`; the maintained caller is `scripts/review-e2e.codemode.js` (extractor -> packed diff -> Jev -> merge -> dispatch decision), run through the codemode tool. Rerun-on-updated-diff remains the caller's responsibility.

## Open choices (not settled)

1. Deterministic-only tiering vs Jev router: the floor rules alone classify the clear cases; Jev adds structural judgment and probabilities at about $0.00006-$0.00045 per PR on the packed-diff input. Hybrid (rules decide, Jev only when triggers fire) was not measured separately.
2. Author risk hints: settled blind by default. The only subject-derived input is the opt-in breaking-marker boolean; any broader hint field would be a deliberate, labelled addition with a bias guard, not a silent input.
3. Reviewer independence: nothing in the extractor or the Jev questions references an architect verdict. The architect lane is one bool among others, dispatched only when its probability/hint fires.

## Not built here

The tiered reviewer prompt, lane dispatch/fix loops as a maintained caller, and any headless/CI surface (none exists in this workspace; root remains the dispatcher).
