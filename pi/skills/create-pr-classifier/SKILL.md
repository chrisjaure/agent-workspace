---
name: create-pr-classifier
disable-model-invocation: true
description: "Builds a repo-specific PR review classifier: deterministic diff signals plus tier and lane routing so review effort scales with risk. Use when a repo's reviews take the same effort on a typo fix and a migration, or when asked to set up review triage, tiering, or routing for a codebase, even if the user never says the word classifier."
---

# Create a PR classifier

Posture: the failure mode being suppressed is an imported one-size-fits-all rubric: another repo's risk taxonomy, file patterns, and lane names pasted into a codebase whose governing documents, languages, and review roles differ. A classifier copied instead of derived mis-tiers confidently, and a wrong tier is worse than no classifier because it spends (or withholds) review effort with false authority. Every taxonomy decision below must be traceable to the target repo itself.

## Inputs to gather first

Read before designing anything; do not guess these from a generic template:

- The target repo's governing documents, reached by following pointers from its top-level agent instructions and README: principles, ownership boundaries, settled terminology, and any stated risk areas.
- Languages and file realities: code extensions and their comment syntax, test layout and naming, documentation formats, generated output, lockfiles and snapshots.
- Existing review capacity: what lanes, roles, subagents, checklists, or CI jobs already exist that tiers can dispatch to. A tier mapped to nothing is decoration.
- The canonical check command and how this repo runs its own scripts and tests (language, test runner, formatting), so the classifier is built from in-repo primitives.
- Whether the harness exposes a decision/classifier model (typed choice, bool, or score questions over JSON state, with probabilities). Probe the model catalog through the harness's script or extension API; never assume a provider or model id, and never block the design on one existing.
- Two user decisions to surface explicitly, never invent: (a) author hints allowed or triage blind to author reasoning, and (b) when deterministic floors and a model disagree, the merge rule and the low-confidence threshold that escalates to a human.

## Procedure

### 1. Inventory risk surfaces in repo terms

Derive sensitivity categories from the governing documents and the tree, not from a generic list: regulated or irreversible areas, public contracts, shared seams many modules import, infrastructure and CI, persistence and migrations, concurrency, billing, auth-adjacent code, and whatever this repo names in its own documents. Name each category with the repo's own vocabulary and record which documents justify it. Categories with no repo evidence stay out.

### 2. Define tiers mapped to real lanes

Write the tiers in the repo's terms (commonly three: trivial/screen, standard, deep/adversarial), each naming:

- the review effort it dispatches (skip, one pass, named specialist lanes, deep multi-lane),
- the exit condition that makes early exit a success at that tier,
- the escalation trigger that raises a tier mid-review (a specialist finding a real invariant violation raises, it does not silently expand its own scope).

Bias every borderline rule toward justify-downgrading: a tier may be lowered only on positive evidence (docs-only, mechanical change, green checks), never on absence of scary keywords.

### 3. Build the deterministic signal extractor

A pure parser over unified diff text, with thin adapters for the repo's diff sources (a commit, a range, the working tree including untracked files, a diff file). Keep it in the target repo, in its dominant script language, using only its standard library. Signals to derive, adapted to step 1's taxonomy:

- size: files changed; raw and effective added/removed lines, where lockfiles, snapshots, and generated paths count raw but not effective;
- shape: code, documentation, and test files changed; tests removed while code changes;
- comments: comment-only lines changed, counted per code extension's comment syntax. Prose formats have no comment syntax: headings and paragraphs must never count as comments;
- pattern triggers: new suppressions, error-handling changes, exported-surface changes, dependency changes, breaking-change markers in subjects, large-change thresholds;
- sensitivity tags: matched on whole path tokens split on separators, never substrings. Substring matching tags lockfiles as locks and session stores as auth. Stems are allowed only where the repo's own naming justifies them (for example a migrations directory);
- deleted and renamed files counted under their own paths, taken from diff file headers, not merged into the previous file.

Emit facts, triggers, lane hints, and a hard floor per tier. The floor encodes the repo's non-negotiables: a sensitive-path code change, a breaking marker, or removed tests alongside code floors above trivial regardless of diff size. Small diff is not low risk; a one-line permission or cache-key change must floor by path and pattern, never by line count. The extractor never emits a final tier.

### 4. Add a decision model only where rules run out

If the catalog probe found a decision model, ask it typed questions over the extractor's JSON state: one choice for tier, one bool per optional lane, optionally one score for blast radius, each with criteria written in the tier definitions from step 2. Feed signals only. Author reasoning stays out unless the user chose hints in the inputs above, and then as a separate, labelled field the merge rule can discount.

Combine model and floor explicitly and record the rule where future maintainers will find it: a common shape is final tier = max(floor, model) with low-confidence answers surfaced to a human instead of auto-raised. Whatever the shape, probabilities near 0 or 1 are claims, not proof, and a split probability is itself the signal to escalate or ask.

If no decision model is available, ship the deterministic variant: floors and lane hints alone decide. That is a legitimate endpoint, not a degraded one.

### 5. Calibrate on the repo's own history

Sample historical PRs or commits spanning the expected tiers, including adversarial cases: tiny diffs on sensitive paths, huge mechanical diffs, docs-only changes, generated-output churn. Assign expected tiers before running the classifier. Run extractor plus model, tabulate expected vs actual with probabilities, latency, and token or cost usage per PR, and iterate on the _signals_ when they misclassify, not on the criteria wording alone. Recurring signal defects to test for: prose counted as comments, deleted files merged into neighbours, substring sensitivity false positives, lockfile noise swamping size, subject lines leaking the answer so the corpus flatters the model.

### 6. Pin the behavior with tests

Synthetic diffs for each defect class above, plus: empty diff, docs-only, a one-line sensitive-path change flooring high, removed tests flooring high, lockfile-only churn flooring low. Tests run under the repo's existing test selection so the canonical check exercises them.

### 7. Integrate and leave the override hatch

Place the extractor, its tests, and the caller (a repo-local skill, prompt, or script glue in the repo's own conventions) so a reviewer-facing workflow can: compute signals, classify, dispatch only the lanes the tier names, and re-run only affected lanes after fixes. Always leave a human override: an explicit force-tier ask that beats every rule and model answer. Run the repo's canonical check before calling the classifier done.

## Output contract

Report, for the delivered classifier:

- the tier definitions and which governing documents or repo evidence each sensitivity category rests on;
- expected-vs-actual calibration table with per-PR probabilities, latency, and cost, including cases it got wrong;
- the floor/model merge rule, confidence thresholds, and the user decisions taken (author hints, override form);
- known blind spots: signal classes the extractor does not see (for example untracked-binary content, semantic risk invisible to path and pattern signals) stated as limitations, not silently absent.

## Standing rules

- Derive taxonomies locally; an imported category needs repo evidence or it is removed.
- Deterministic first: rules decide what they provably can, the model judges the residue, the human overrides both.
- Escalate ambiguous diffs one step with a named trigger; do not default straight to the deepest tier, or the token savings the classifier exists for evaporate.
- Keep the extractor a sensor: facts and floors in, no dispatch, no tier verdict baked into signal code.
- Re-calibrate when the repo's surfaces change (new regulated area, new language, new lane); a classifier is maintained or it rots into confidently wrong.
