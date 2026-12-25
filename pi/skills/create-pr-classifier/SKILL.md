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

Derive sensitivity categories from the governing documents and the tree, not from a generic list. Examples of places to look, not default categories: regulated or irreversible areas, public contracts, shared seams many modules import, infrastructure and CI, persistence and migrations, concurrency, billing, auth-adjacent code, and whatever this repo names in its own documents. Name each category with the repo's own vocabulary and record which documents justify it. Categories with no repo evidence stay out.

### 2. Define tiers mapped to real lanes

Write the tiers in the repo's terms (commonly three: trivial/screen, standard, deep/adversarial), each naming:

- the review effort it dispatches (skip, one pass, named specialist lanes, deep multi-lane),
- the exit condition that makes early exit a success at that tier,
- the escalation trigger that raises a tier mid-review (a specialist finding a real invariant violation raises, it does not silently expand its own scope).

Bias every borderline rule toward justify-downgrading: a tier may be lowered only on positive evidence (docs-only, a mechanical change established by named evidence such as rename-only or generated-output paths, or green checks for the exact current head SHA obtained at dispatch time; checks for an older commit never count), never on absence of scary keywords. State floors with the repo's exact tier names or numeric levels, consistently in rules and tests.

### 3. Build the deterministic signal extractor

A pure core over per-file records, with thin adapters for the repo's diff sources (a commit, a range, the working tree including untracked files, a diff file). Prefer deriving record structure (paths, renames, binary, +/- counts) from version-control plumbing output (for git: `diff/show --numstat -z`, `apply --numstat -z` for patch files) zipped by position with split diff sections that supply content lines, rather than hand-parsing diff headers and hunks; plumbing formats are the stable, porcelain-guaranteed surface, and both the extractor and any diff packer then consume the same records. Keep it in the target repo, in the language of the repo's existing automation provided it is available in the review environment; the pure core uses only its standard library, while adapters and callers may use repo and harness APIs. Subjects and PR or commit metadata are not diff text: they enter only through a separate optional adapter input, governed by the author-hints decision above, and are absent (no subject signal, no subject-based floor) in diff-file and working-tree modes unless that adapter supplies them. Adapter invariants: synthesize untracked text files as additions without staging or mutating the worktree; surface untracked or binary content as an explicit signal or stated limitation rather than dropping it; exclude `/dev/null` file headers and handle rename headers carrying both old and new paths; normalize paths repo-relative and state the separator and case rules path-token matching uses. Signals to derive, adapted to step 1's taxonomy:

- size: files changed; raw and effective added/removed lines, where lockfiles, snapshots, and generated paths count raw but not effective;
- shape: code, documentation, and test files changed; tests removed while code changes;
- comments: comment-only lines changed, counted per code extension's comment syntax. Prose formats have no comment syntax: headings and paragraphs must never count as comments;
- pattern triggers: new suppressions, error-handling changes, exported-surface changes, dependency changes, large-change thresholds, and breaking-change markers (in diff text, or in subject metadata only when the adapter and the author's-hints decision allow it);
- sensitivity tags: matched on whole path tokens split on separators, never substrings. Substring matching tags lockfiles as locks and session stores as auth. Stems are allowed only where the repo's own naming justifies them (for example a migrations directory);
- deleted and renamed files counted under their own paths, taken from diff file headers, not merged into the previous file.

Emit facts, triggers, lane hints, skip facts, and a hard floor per tier. The floor encodes policy, not prediction: only the repo's primary sensitive paths (step 1 categories whose documents demand a human or specialist look regardless of judged risk) and removed exports at a public API floor the deep tier, regardless of diff size. Everything else is a hint: triggers and lane hints inform the model (step 4) and lane dispatch but never floor a tier by themselves. In particular, removed tests and breaking markers are hints, not floors: empirically most test deletions are obsolete-test cleanup and breaking markers are voluntary and unreliable, so flooring on either recreates escalation creep. Skip facts record mechanical shapes (rename-only, all-noise/generated-only, comment-only, docs-only) that justify holding the trivial tier despite code files being touched. A subject-derived marker is likewise a hint unless the user approved subject floors under the hints decision. Small diff is not low risk; a one-line permission or cache-key change must floor by path, never by line count. The extractor never emits a final tier.

### 4. Add a decision model only where rules run out

If the catalog probe found a decision model, ask it typed questions: one choice for tier, one bool per optional lane, optionally one score for blast radius, each with criteria written in the tier definitions from step 2. Feed the model the actual diff as primary state, packed under a token budget, with the extractor's summary (floor, skip facts, sensitive tags) as labelled context: a model reading the diff sees semantics that trigger words hide, while signals-only input over-escalates on scary tags without seeing the change was comment cleanup (observed live). Packing rules: low-context diff (`-U0` where the VCS allows), split per file, include whole files greedy by priority (non-noise first, smallest first), deprioritize lockfiles/generated/binary paths, and name every omitted file with a one-line omission note plus a summary trailer instead of silently truncating; if the whole diff fits the budget, send it unchanged. State the deterministic floor inside the tier criteria as a hard lower bound the model may never choose below. Author reasoning stays out unless the user chose hints in the inputs above, and then as a separate, labelled field the merge rule can discount.

Combine model and floor explicitly and record the rule where future maintainers will find it. The recorded merge rule must specify: the ordinal mapping of tier names to levels; the exact low-confidence outcome, including whether anything dispatches automatically or a human decides first; which lanes are required versus optional, with model lane booleans only ever adding optional lanes, never suppressing a required or hinted lane; and, for a forced tier, that lanes are recomputed from that tier. A common shape is final tier = max(floor, model) with low-confidence answers escalated to a human decision instead of auto-raised. Whatever the shape, probabilities near 0 or 1 are claims, not proof, and a split probability is itself the signal to escalate or ask. State what confidence means for each question type (choice, bool, score); do not assume they share a measure.

If no decision model is available, ship the deterministic variant: floors and lane hints alone decide. That is a legitimate endpoint, not a degraded one.

### 5. Calibrate on the repo's own history

Sample historical PRs or commits spanning the expected tiers, including adversarial cases: tiny diffs on sensitive paths, huge mechanical diffs, docs-only changes, generated-output churn. Labels need provenance: prefer historical review evidence (what review the change actually received); otherwise maintainer- or user-confirmed labels assigned blind to model output, before running the classifier. Keep a tuning sample separate from a validation sample, and report per-tier results including the high-tier false-low (under-tiered) rate, sample sizes, and label source; overall accuracy alone hides the expensive error. If history is insufficient, say the result is a smoke calibration on synthetic or curated cases, not measured production accuracy. Run extractor plus model, tabulate expected vs actual with probabilities, latency, and token or cost usage per PR where the model API exposes them (N/A for the deterministic variant), and iterate on the _signals_, the packing, or the criteria wording when they misclassify, whichever the evidence indicts. Classifier cost does not demonstrate review savings; measure downstream review effort separately before claiming any. Recurring signal defects to test for: prose counted as comments, deleted files merged into neighbours, substring sensitivity false positives, lockfile noise swamping size, subject lines leaking the answer so the corpus flatters the model.

### 6. Pin the behavior with tests

Synthetic diffs for each defect class above, plus: empty diff, docs-only, a one-line sensitive-path change flooring at the deep tier, removed tests carrying a trigger hint but no floor, a rename-only diff holding the trivial tier via its skip fact, lockfile-only churn flooring at the trivial tier, a rename with modifications, a path containing spaces, untracked-file synthesis without mutating the worktree, and a test proving that author hints the user disallowed affect neither floors nor model input. Tests run under the repo's existing test selection so the canonical check exercises them.

### 7. Integrate and leave the override hatch

Place the extractor, its tests, and the caller (a repo-local skill, prompt, or script glue in the repo's own conventions) so a reviewer-facing workflow can: compute signals, classify, dispatch only the lanes the tier names, and after fixes recompute signals on the updated diff and re-run the selected lanes (rerunning only affected lanes requires each lane to declare the paths or signals that invalidate it; do not imply tier definitions already provide that). Always leave a human override: an explicit force-tier ask that beats every rule and model answer. Run the repo's canonical check before calling the classifier done.

## Output contract

Report, for the delivered classifier:

- the tier definitions and which governing documents or repo evidence each sensitivity category rests on;
- expected-vs-actual calibration table with label provenance, sample sizes, and per-tier results including false-low rates for high tiers, plus per-PR probabilities, latency, and cost where exposed, including cases it got wrong;
- the floor/model merge rule (ordinal tiers, low-confidence outcome, required vs optional lanes, forced-tier lane recomputation), confidence thresholds per question type, and the user decisions taken (author hints, override form);
- known blind spots: signal classes the extractor does not see (for example untracked-binary content, semantic risk invisible to path and pattern signals) stated as limitations, not silently absent.

## Standing rules

- Derive taxonomies locally; an imported category needs repo evidence or it is removed.
- Deterministic first: rules decide what they provably can, the model judges the residue, the human overrides both.
- Escalate ambiguous diffs one step with a named trigger; do not default straight to the deepest tier, or the token savings the classifier exists for evaporate.
- Keep the extractor a sensor: facts and floors in, no dispatch, no tier verdict baked into signal code.
- Re-calibrate when the repo's surfaces change (new regulated area, new language, new lane); a classifier is maintained or it rots into confidently wrong.
