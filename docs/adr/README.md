# Architecture decision records

Permanent records of significant decisions: the ones a future change could plausibly re-litigate, or whose constraints bound future work. ADRs are immutable once merged; a superseding ADR replaces one, the old file is never rewritten except to mark it superseded.

When an ADR is created, and which changes take the PR lane, is defined in [`CONTRIBUTING.md`](../../CONTRIBUTING.md#architecture-decision-records).

## Template

```markdown
# NNNN. <Decision title>

Status: accepted | superseded by NNNN Date: YYYY-MM-DD (the merge date of the PR that made the decision)

Provenance: <space-separated pi session ids from `scripts/pi-session-provenance` over the PR's commits, or `not recorded` for pre-stamping decisions>

## Context

What forced a decision, with the measured evidence that mattered. Link the PR.

## Decision

What was chosen, in present tense.

## Alternatives considered

Rejected options and the one-line reason each lost.

## Consequences

What this binds or costs: accepted limitations, follow-ups graduated to a TODO or architecture's known-limitations list, and any reversal trigger.
```

Write at decision level. An ADR records what was decided, why alternatives lost, and what it binds; it does not document the implementation. Describe mechanisms generically ("a project-local extension", "the form check") and do not name files, scripts, hooks, or tests: layout changes without the decision changing, and an implementation detail frozen into an immutable record misleads once it rots. Link the PR and architecture's known-limitations instead of restating mechanism detail.
