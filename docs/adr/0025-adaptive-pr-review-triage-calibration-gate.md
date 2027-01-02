# 0025. Adaptive PR review triage is a self-contained skill, gated on calibration

Status: accepted Date: 2027-01-02 (draft; stamped with the merging PR)

Provenance: 01a2d6e7-bbab-7649-85ad-2f2804c1abba

## Context

Today the maintainer is the classifier: for each review they read the change, judge how much review it warrants, and tell the main agent when to bring in the architect or comment-sicko lanes (the standard reviewer runs by default). That manual call is the problem this decision solves. It costs maintainer attention on every PR, its criteria are implicit (nothing records the signals seen or the tier and lanes chosen), and it cannot run when the maintainer is not looking, which is what routine model-invoked dispatch would need. The goal is to automate that classification, with the maintainer's invocation and force-tier remaining as override, not as the mechanism. An earlier experiment showed a deterministic pass over a diff can emit review signals and a hard tier floor, and a decision model reading the packed diff can raise the tier for structural work the floor under-rates. That experiment closed unmerged: it had no production caller, so its permanent surface bought nothing in use. Its validation was smoke-level: expected tiers assigned by the experimenter, tuning and validation on the same six commits. The standard review lane it would dispatch now exists as a real three-axis reviewer, which removes the original blocker. A sources review added three inputs the experiment lacked: the state of automated gates over the change, per-reviewer focus lists instead of bare lane assignments, and reversibility (one-way-door changes) as a risk dimension. See PR #43.

## Decision

Adaptive triage is owned by a single root-invoked skill in this repo, automating the maintainer's manual tier-and-lane classification. A deterministic sensor emits facts, pattern triggers, lane hints, and a tier floor, never a verdict. A decision model reads the packed diff and may raise the tier. The merged tier is the maximum of floor and model, fail-closed: low model confidence dispatches floor lanes only and waits for human confirmation, a human force-tier beats both, and model lane suggestions may add lanes but never suppress a required one. Automated gate state is an input: a red gate or a failed maintainer-configured block gate blocks review dispatch rather than spending it (block-gate policy, secret scanning included, is an external command configured per repo, never built into the skill), and reviewers are handed focus lists naming files and questions, excluding what a green gate already proved. The skill is user-invoked only until the calibration gate passes; routine, model-invoked use is the prize the gate awards. The gate requires blind independent labels, a temporal tuning/validation split, floor-only and size-only baselines, and per-tier false-low rates. Historical signals (author ownership, per-file defect history) are a designed follow-up for routing, not part of this decision.

The skill is self-contained: sensor, merge rule, taxonomy, tests, and procedure are colocated in the skill for cohesion. Its coupling to this repo's surfaces is deliberate and recorded here, not incidental. The taxonomy is derived from this repo's evidence; a category with no surface here does not exist here.

## Alternatives considered

- Merge the experiment as it stands: rejected because code with no production caller is permanent noise, which is why it closed.
- Prompt-only model triage with no deterministic floor: rejected because nothing fail-closed bounds a model's under-rating, and no calibration path exists.
- Deterministic-only tiering: rejected because the floor alone under-rated structural work in the experiment corpus, while the model reading the diff caught it.
- Canonical scripts with a thin skill caller: rejected because splitting sensor, taxonomy, tests, and procedure across homes loses the cohesion that keeps them evolving together.
- Model-invoked from the start, or shipping only after calibration: rejected in both directions; manual invocation is usable now, and ambient triggering before validation would spend dispatch cost on an unproven router.

## Consequences

Skill-local code is outside the repo's default typecheck, lint, and test discovery, so wiring it into the canonical checks is part of this decision, not follow-up polish; unwired, it silently escapes the gates it exists to complement. The binding error is the false-low: a tier set below the warranted depth. The calibration gate's per-tier false-low rates, against both baselines, are the evidence that decides the flip to model-invoked use; the experiment's smoke result does not discharge it. Reversal trigger: calibration shows the model adds no value over the floor-only or size-only baselines, or false-low rates stay above the agreed threshold, in which case triage reverts to deterministic-only or is retired. Re-deriving the taxonomy is required before this skill is reused in another repo; portability is not claimed.
