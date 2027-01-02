---
name: review-triage
description: "Routes a PR, branch, commit, or worktree to proportional review depth: runs the deterministic signal floor and packed-diff decision model bundled in this skill, merges them fail-closed, and dispatches reviewer, architect, and comment lanes with per-lane focus lists. Use when asked to triage a change, size review effort, or decide how deep a review should go before reviewing, even if the user never says triage."
disable-model-invocation: true
---

# Review triage

Posture: spend cheap deterministic effort first so expensive review runs only at the depth the change warrants. The failure modes suppressed are uniform review depth (a typo fix gets a migration's review), a model verdict lowering the deterministic floor, and dispatching reviewers onto red gates or exposed secrets. This skill is user-invoked only until the calibration gate in ADR-0025 passes; every run until then is a manual smoke run, not measured accuracy.

Commands below are repo-relative. Bundled scripts: `scripts/review-signals.ts` (sensor), `scripts/review-merge.ts` (fail-closed merge), `scripts/review-pack.ts` (packed diff for the model), `scripts/review-records.ts` (shared git-plumbing substrate under sensor and packer). Tests colocated in `tests/` cover each script and run under the repo's canonical check. Scratch files under `/tmp/review-triage/` are run-local state, never committed.

## Inputs

A target in one of these forms, plus an optional human force-tier in the invocation text (for example `force tier1`):

- PR number: resolve base and head SHAs with `gh pr view <n> --json baseRefOid,headRefOid,title,body`.
- Branch or range: two refs, or one branch against the repo default branch.
- Single commit: `--commit <rev>`.
- Worktree: dirty tree against `HEAD`, for pre-PR local triage.

## Procedure

### 1. Pin the fixed point and commit list

For a PR or branch, compute the merge-base explicitly; never diff a two-dot range against a branch that may be behind its base.

```sh
mb=$(git merge-base <base> <head>)
git log --oneline $mb..<head>
git diff --find-renames $mb <head> > /tmp/review-triage/diff.patch
```

An empty diff stops here: report tier0, nothing to review. Record the fixed-point label (`<base>..<head>`, merge-base SHA) and commit list; lane briefs carry both.

### 2. Gates inventory, before any model call

Review spend follows gate state, and packed-diff content must not reach a model before the secret check:

- PR: `gh pr checks <n>`; record each check as pass, fail, pending, or missing. A gate that exists but did not run counts as missing, not green.
- Local target: state whether the canonical check ran and its outcome; do not run a full check solely for triage, record `not run`.
- Secret scan over added lines only: `git diff $mb <head> | grep '^+' | grep -iE '(api[_-]?key|secret|token|password)\s*[:=]\s*\S+|-----BEGIN .*PRIVATE KEY-----'`. A hit is blocking: report file and pattern with the value redacted, dispatch nothing.

**BLOCK:** a red gate or a secret hit stops the procedure here. Report the blocking gate or redacted finding. Missing or pending gates do not block; they are recorded and carried into the verdict as unverified coverage.

### 3. Sensor floor

```sh
# PR / branch range (merge-base first ref, so diff and log agree):
node pi/skills/review-triage/scripts/review-signals.ts --range $mb..<head>
# single commit: --commit <rev>   |   local dirty tree: --worktree
```

The sensor emits facts, pattern triggers, lane hints, and `hardTierFloor`. It never emits a final tier. Keep the full JSON; the merge and the focus lists read it.

### 4. Decision model over the packed diff

Pack the diff within a token budget, omissions named:

```sh
git diff --find-renames $mb <head> | node pi/skills/review-triage/scripts/review-pack.ts > /tmp/review-triage/packed.patch
```

The model reads the packed diff plus the sensor JSON (floor stated as a floor fact) and returns a verdict JSON: `tier` (one of the sensor tier names), `confidence` (0 to 1), `needsArchitect`, `needsCommentLane`, and a one-line `why` naming the concrete files or patterns behind the tier. Use the harness stateless classifier when available; otherwise reason over the packed diff yourself and state confidence honestly. Signals JSON alone over-escalates on trigger words; the packed diff is the model's primary input. If pack omissions include code files, the verdict says coverage is partial.

### 5. Merge, fail-closed

```sh
node pi/skills/review-triage/scripts/review-merge.ts /tmp/review-triage/merge-input.json
```

Input is `{signals, model?, forceTier?}`; `forceTier` comes only from the invocation text. Final tier is `max(floor, model)`; confidence below the merge threshold (or non-finite) dispatches floor lanes only and sets `needsHumanConfirmation`. If the merge CLI rejects its input, stop and report the error; do not guess a tier.

### 6. Dispatch lanes with focus lists

Write one scratch diff file with a header (fixed-point label, commit list), then the full diff from step 1. Attach that file to every lane. Build each lane's focus list from the sensor JSON: one concrete question per sensitive file or trigger (for example `sensitivityTags` paths, breaking markers, removed exports), and exclude anything a green gate already proved.

| Lane | Dispatch when | Brief beyond the diff |
| --- | --- | --- |
| `reviewer` | tier1_standard or tier2_high_risk | Focus list; spec = PR body or linked issue/todo text if supplied, else state no spec |
| `architect` | lane selected by merge | Direction vs canonical docs; name the one fact the change's safety depends on and whether it is proven; reversibility (one-way-door?) verdict |
| `comment` | lane selected by merge | Comment lines changed, per sensor counts |

Dispatch all selected lanes in parallel in one turn. Tier0 with no hinted lanes dispatches nothing: report skip and why. Tier0 with hinted lanes dispatches only those lanes; the reviewer is skipped by name, not by omission.

When `needsHumanConfirmation` is set, dispatch only floor-earned lanes (reviewer at the floor tier, hinted lanes) and ask the human whether to raise to the model's tier before dispatching model-added lanes. Do not present the raised tier as decided.

### 7. Report

```
Depth: tier0_trivial | tier1_standard | tier2_high_risk (source: floor | model | force | floor-low-confidence)
Why: <one or two sentences tied to specific files/triggers>
Gates: <gate: pass | fail | pending | missing | not run>  (or BLOCK reason)
Lanes: <lane: focus question>  (or "none: skip fact <name>")
Already covered by gates: <list or none>
Pack omissions: <files omitted, or none>
Not verified: <anything unconfirmed, e.g. coverage partial, gate missing>
```

## Boundaries

- The sensor never sees author reasoning by default; commit subjects enter only through its opt-in breaking-marker boolean. Do not add subject or PR-body text to the model input beyond the packed diff and sensor JSON.
- Lane hints and model lane booleans may add lanes, never suppress a required or hinted lane. Only a human force-tier recomputes lanes downward.
- One triage run per diff state: if the head moves, rerun steps 1 to 5; never reuse a verdict across heads.
- Calibration status lives in ADR-0025. Until its gate passes, present runs as manual smoke runs and make no accuracy claims.
