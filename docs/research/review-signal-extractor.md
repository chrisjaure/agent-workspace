# Review signal extractor experiment

Research record, 2026-12-24. Dated snapshot, not maintained as current truth: living contracts stay in [`docs/architecture.md`](../architecture.md) and [`scripts/review-signals.ts`](../../scripts/review-signals.ts).

Question: can a deterministic Layer 0 pass over a diff produce signals good enough that a cheap decision model (Jev 1.16 via `opencode-go`, codemode `classify`) picks the right adaptive review tier and lanes, without the reviewer depending on the architect lane?

Context: [`agent-to-agent-use-cases.md`](agent-to-agent-use-cases.md) (mechanism inventory, control-loop framing: sensor / controller / actuator, root as sole orchestrator under ADR-0014 and the depth cap), plus the triage-router blueprint from a peer agent (deterministic pre-pass, tier by blast radius x reversibility, sensitive paths override size, escalation from tier1 instead of defaulting to tier3, human override hatch).

## What was built

`scripts/review-signals.ts`: pure unified-diff parser plus thin git adapters (`--commit`, `--range`, `--worktree` including untracked files as synthetic additions, `--diff-file`). Sensor only: it emits facts, pattern triggers, lane hints, and a `hardTierFloor`. It never emits a final tier.

Signals: subject(s); files, raw and effective (+/-) lines (lockfiles, snapshots, generated paths counted raw, excluded from effective); code/docs/test file counts; tests-removed heuristic; code-only comment lines per extension (markdown excluded); sensitivity tags by path token (auth, billing, permissions, migrations, concurrency, persistence, ci-infra, public-api, shared-core, governing-docs); suppressions, try/catch, error-handling, exported-symbol and dependency changes; breaking markers; hunk header sample (capped).

Hard floor rules (floor, not verdict): tier2 when a sensitive-path code file (auth/billing/permissions/migrations), a breaking marker, removed tests alongside code, or removed exports touching a public API path; tier1 when any code file changed; else tier0.

## Corpus validation against Jev 1.16

Six historical commits from this repo, extractor state fed to `opencode-go/jev-1.16` with three questions (tier choice, needs-architect bool, needs-comment-lane bool). Combined tier = max(floor, Jev). Whole batch: 0.7s, about 900-1100 tokens and $0.00002 catalog cost per call.

| Commit | Floor | Jev tier (prob) | Architect p | Comment p | Reading |
| --- | --- | --- | --- | --- | --- |
| `7c001a5` docs research | tier0 | tier0 (1.00) | 0.05 | 0.01 | agree: skip/light |
| `b144317` settings values | tier0 | tier0 (0.99) | 0.03 | 0.01 | agree: skip/light |
| `7468809` session-search cleanup + tests | tier1 | tier2 (0.87) | 0.21 | 0.97 | Jev raises: persistence tag + try/catch. Possibly over-escalated |
| `7ee86b3` governing-docs consolidation | tier1 | tier2 (0.98) | 0.95 | 0.87 | Jev raises: governing docs across 25 files |
| `c31a4ed` peer-chat extract refactor | tier1 | tier2 (0.99) | 0.99 | 0.99 | Jev raises: large-change + exported-surface-removed |
| `118b625` breaking subagent folders | tier2 | tier2 (1.00) | 0.99 | 0.94 | agree: deep |

Lane bools matched the deterministic lane hints on all six. The floor alone under-rates structural work (large refactors, governing-docs changes); Jev catches those from the trigger list. The open risk is the mirror image: Jev raising borderline tier1 work to tier2 (`7468809`) recreates escalation creep. A merged rule (combined = max, with low-confidence Jev answers surfaced to the human instead of auto-raised) is untested.

## Signal bugs the corpus caught

- Markdown `#` headings counted as code comments (121 phantom comments on a docs commit). Fixed: comment syntax is per code extension; markdown has none.
- Prose `try` in docs and `} catch {` after a closing brace both mishandled. Fixed: error-handling patterns are code-files only and unanchored.
- Deleted files merged into the previous file's counts (26-file commit read as 13). Fixed: file identity comes from `diff --git` headers, `+++ /dev/null` keeps the source path.
- Substring sensitivity matched `session-search` as auth and `package-lock` as a concurrency lock. Fixed: sensitivity matches whole path tokens, with stems only for migrat/concurr/persist prefixes; `session` alone is not an auth signal here.

All four are regression tests in `tests/review-signals.test.ts` (10 tests).

## Open choices (not settled by this experiment)

1. Deterministic-only tiering vs Jev router: the floor rules alone classify the clear cases; Jev adds structural judgment and probabilities at about $0.00002 per PR. Hybrid (rules decide, Jev only when triggers fire) was not measured separately.
2. Author risk hints: the current state is blind to author reasoning except the subject line. Keeping it blind (fresh-context triage from raw signals) matches the anti-self-triage-bias argument; a hint field would need a bias guard.
3. Merge rule for floor vs Jev when they disagree, and the low-confidence threshold that should escalate to a human instead of a tier.
4. Reviewer independence: nothing in the extractor or the Jev questions references an architect verdict. The architect lane is one bool among others, dispatched only when its probability/hint fires.

## Not built here

The tiered reviewer prompt, the Jev questions as a maintained skill or script, lane dispatch/fix loops, and any headless/CI surface (none exists in this workspace; root remains the dispatcher).
