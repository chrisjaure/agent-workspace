---
name: review-triage
description: "Routes a PR, branch, commit, or worktree to proportional review depth: runs the deterministic signal floor and a classifier decision model (called from the codemode snippet in this skill, never by agent reasoning over the diff), merges them fail-closed, and dispatches reviewer, architect, and comment lanes with per-lane focus lists. Use when asked to triage a change, size review effort, or decide how deep a review should go before reviewing, even if the user never says triage."
disable-model-invocation: true
---

# Review triage

Posture: spend cheap deterministic effort first so expensive review runs only at the depth the change warrants. The failure modes suppressed are uniform review depth (a typo fix gets a migration's review), a model verdict lowering the deterministic floor, and dispatching reviewers onto red gates or a failed block gate. This skill is user-invoked only until the calibration gate in ADR-0025 passes; every run until then is a manual smoke run, not measured accuracy.

Commands below are repo-relative. Bundled scripts: `scripts/review-prep.ts` (deterministic prep: pin, gates, block-gate hook), `scripts/review-signals.ts` (sensor), `scripts/review-merge.ts` (fail-closed merge), `scripts/review-pack.ts` (packed diff for the model), `scripts/review-records.ts` (shared git-plumbing substrate under sensor and packer). Tests colocated in `tests/` cover each script and run under the repo's canonical check. Scratch files under `/tmp/review-triage/` are run-local state, never committed.

## Inputs

A target in one prep form (step 1), plus an optional human force-tier in the invocation text (for example `force tier1`): PR number (`--pr`), two refs or one branch (`--range` / `--branch`), single commit (`--commit`), or worktree (`--worktree`, dirty tree against `HEAD` for pre-PR local triage).

## Procedure

### 1. Prep: pin and gates (one script, before any model call)

```sh
node pi/skills/review-triage/scripts/review-prep.ts --pr <n> > /tmp/review-triage/prep.json
# or: --range <base>..<head> | --branch <ref> | --commit <rev> | --worktree
# local targets: add --check-status pass|fail only when the canonical
# check outcome is already known; the script never runs it for you.
# block gates (repeatable, maintainer-configured):
#   --gate-cmd '<tool> "$REVIEW_TRIAGE_DIFF_PATH"'
```

The script resolves the merge-base explicitly (never a two-dot diff against a branch that may be behind its base), lists commits, writes the lane diff file (default `/tmp/review-triage/diff.patch`), and inventories gates (PR checks via `gh`; a gate that exists but did not run is absent here, never green). Its JSON carries `target` (copy verbatim into step 2), `label`, `mergeBase`, `commits`, `gates`, and `blocked`.

Block-gate policy is outsourced, not built in: pass repeatable `--gate-cmd '<command>'` for whatever a maintainer wants to block on (a secret scanner is the canonical example; choose the tool and invocation per repo practice). Prep runs each command via `sh` in the repo root after writing the diff file, with `REVIEW_TRIAGE_DIFF_PATH`, `REVIEW_TRIAGE_LABEL`, and `REVIEW_TRIAGE_REPO` in the environment; a non-zero exit records a failed gate with the first output line as detail. The skill ships no scanner of its own.

**BLOCK:** when `blocked` is true (red gate or failed block gate), stop here: report `blockReasons`, dispatch nothing, and make no model call, so packed-diff content cannot reach a model ahead of a blocking gate. Missing or pending gates do not block; they ride along as unverified coverage. An `empty` diff also stops here: report tier0, nothing to review.

### 2. Decision model: classifier call, never agent reasoning

The decision model is a classifier (Jev), called through the harness codemode tool because its input tokens cost far less than agent tokens. Do not read the packed diff yourself and do not substitute your own tier judgment: the snippet below calls the bundled sensor and packer scripts directly via `tools.bash` inside the codemode sandbox, so no temp files are needed and the packed diff never enters your context; only the verdict, the sensor JSON, and pack omission paths come back. Set `REPO` to the repo root you ran prep in and copy `TARGET` verbatim from prep's `target` field (its range base is already the merge-base). The sensor runs in this same snippet and its JSON returns with the verdict, feeding step 3 and the focus lists in step 4:

```js
const REPO = "<repo root from step 1>";
const TARGET = { kind: "range", base: "<mb>", head: "<head>" }; // copy from prep target
const SIGNALS = "pi/skills/review-triage/scripts/review-signals.ts";
const PACK = "pi/skills/review-triage/scripts/review-pack.ts";
const signalsCmd =
	TARGET.kind === "range"
		? `node ${SIGNALS} --range ${TARGET.base}..${TARGET.head}`
		: TARGET.kind === "commit"
			? `node ${SIGNALS} --commit ${TARGET.rev}`
			: `node ${SIGNALS} --worktree`;
const packCmd =
	TARGET.kind === "range"
		? `git diff --find-renames ${TARGET.base} ${TARGET.head} | node ${PACK}`
		: TARGET.kind === "commit"
			? `git show ${TARGET.rev} --format= --unified=0 | node ${PACK}`
			: `git diff --find-renames HEAD | node ${PACK}`;
const signals = JSON.parse(
	(await tools.bash({ command: `cd ${REPO} && ${signalsCmd}` })).output,
);
const packedDiff = (await tools.bash({ command: `cd ${REPO} && ${packCmd}` }))
	.output;
const pack = {
	omittedFiles: [...packedDiff.matchAll(/\.\.\.\[file omitted: ([^;]+);/g)].map(
		(m) => m[1],
	),
	omittedCount: Number(packedDiff.match(/omitted_files=(\d+)/)?.[1] ?? 0),
};
let result;
try {
	const jev = await models.getModelOfType(
		"classifier",
		"opencode-go",
		"jev-1.16",
	);
	result = await models.classify(jev, {
		state: {
			tierFloor: signals.hardTierFloor,
			filesChanged: signals.filesChanged,
			effectiveAdditions: signals.effectiveAdditions,
			effectiveDeletions: signals.effectiveDeletions,
			skipFacts: signals.skipFacts,
			sensitiveTags: signals.sensitiveTags,
			sensitivityTags: signals.sensitivityTags,
			packedDiff,
		},
		questions: {
			tier: {
				type: "choice",
				instructions:
					"Judge the minimum review tier this diff needs. Never choose below state.tierFloor. Judge what the diff does, not its size alone.",
				criteria: {
					tier0_trivial:
						"Mechanical or documentation-only change with no behavior change: docs, comments, pure renames, formatting, generated files. Safe to skip human review.",
					tier1_standard:
						"Ordinary behavior change with contained blast radius, covered by existing tests or easily verified. One standard review pass suffices.",
					tier2_high_risk:
						"Change that could break production, security posture, data, or public contracts: auth/permissions, migrations, secrets, exported API removal, sensitive paths, or wide cross-cutting change. Needs deep or specialist review.",
				},
			},
			needs_architect: {
				type: "bool",
				instructions:
					"Does this diff need an architecture review lane (contracts, structure, governing docs, cross-cutting design)?",
				criteria: {
					true: "Touches public contracts, architecture, governing docs, or cross-cutting structure",
					false: "Contained change with no architectural consequence",
				},
			},
			needs_comment: {
				type: "bool",
				instructions:
					"Is comment/documentation quality a primary review concern for this diff?",
				criteria: {
					true: "Large comment or docs changes whose accuracy matters",
					false: "Comments are incidental to this diff",
				},
			},
		},
	});
} catch (e) {
	return { error: String(e), signals, pack };
}
if (result.stopReason !== "stop") {
	return { error: result.errorMessage ?? result.stopReason, signals, pack };
}
const a = result.answers;
return {
	provider: result.provider,
	model: result.model,
	verdict: {
		tier: a.tier.choice,
		confidence: a.tier.confidence,
		needsArchitect: (a.needs_architect?.probability ?? 0) >= 0.5,
		needsCommentLane: (a.needs_comment?.probability ?? 0) >= 0.5,
	},
	signals,
	pack,
};
```

Signals JSON alone over-escalates on trigger words; the packed diff is the classifier's primary input, and the pack budget (28k tokens by default) stays inside the classifier's context window. On classifier failure (model unavailable, `stopReason` not `stop`), the snippet still returns `signals` and `pack`: proceed to step 3 with no model block (floor only) and record the decision model as unavailable with the reason. Never replace a failed classifier call with your own reasoning over the diff. A sensor or pack failure inside the snippet aborts the run instead: without a floor there is nothing safe to merge, so report the error and dispatch nothing. The merge input in step 3 carries the returned `signals` and `verdict` as `model`; do not edit the verdict's fields.

### 3. Merge, fail-closed

```sh
node pi/skills/review-triage/scripts/review-merge.ts /tmp/review-triage/merge-input.json
```

Input is `{signals, model?, forceTier?}`; `forceTier` comes only from the invocation text. Final tier is `max(floor, model)`; confidence below the merge threshold (or non-finite) dispatches floor lanes only and sets `needsHumanConfirmation`. If the merge CLI rejects its input, stop and report the error; do not guess a tier.

### 4. Dispatch lanes with focus lists

Prep already wrote the diff file (step 1, `diffPath`). Prepend a header (prep's `label`, `mergeBase`, and `commits`) to a scratch copy and attach that file to every lane. Build each lane's focus list from the sensor JSON: one concrete question per sensitive file or trigger (for example `sensitivityTags` paths, breaking markers, removed exports), and exclude anything a green gate already proved.

| Lane | Dispatch when | Brief beyond the diff |
| --- | --- | --- |
| `reviewer` | tier1_standard or tier2_high_risk | Focus list; spec = PR body or linked issue/todo text if supplied, else state no spec |
| `architect` | lane selected by merge | Direction vs canonical docs; name the one fact the change's safety depends on and whether it is proven; reversibility (one-way-door?) verdict |
| `comment` | lane selected by merge | Comment lines changed, per sensor counts |

Dispatch all selected lanes in parallel in one turn. Tier0 with no hinted lanes dispatches nothing: report skip and why. Tier0 with hinted lanes dispatches only those lanes; the reviewer is skipped by name, not by omission.

When `needsHumanConfirmation` is set, dispatch only floor-earned lanes (reviewer at the floor tier, hinted lanes) and ask the human whether to raise to the model's tier before dispatching model-added lanes. Do not present the raised tier as decided.

### 5. Report

```
Depth: tier0_trivial | tier1_standard | tier2_high_risk (source: floor | model | force | floor-low-confidence)
Why: <one or two sentences tied to specific files/triggers>
Gates: <gate: pass | fail | pending | missing | not run>  (or BLOCK reason)
Decision model: <provider/id from the classifier call, or unavailable: <reason>>
Lanes: <lane: focus question>  (or "none: skip fact <name>")
Already covered by gates: <list or none>
Pack omissions: <files omitted, or none>
Not verified: <anything unconfirmed, e.g. coverage partial, gate missing>
```

## Boundaries

- The sensor never sees author reasoning by default; commit subjects enter only through its opt-in breaking-marker boolean. Do not add subject or PR-body text to the model input beyond the packed diff and sensor JSON.
- Lane hints and model lane booleans may add lanes, never suppress a required or hinted lane. Only a human force-tier recomputes lanes downward.
- The deciding agent never sees the packed diff (built and consumed inside the codemode call) and never supplies its own tier; the classifier is the decision model, chosen because its tokens cost far less than agent tokens.
- One triage run per diff state: if the head moves, rerun steps 1 to 3; never reuse a verdict across heads.
- Calibration status lives in ADR-0025. Until its gate passes, present runs as manual smoke runs and make no accuracy claims.
