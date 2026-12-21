# Architecture decision records

Permanent records of significant decisions: the ones a future change could plausibly re-litigate, or whose constraints bound future work. ADRs are immutable once merged; a superseding ADR replaces one, the old file is never rewritten except to mark it superseded.

When an ADR is created, and which changes take the PR lane, is defined in [`CONTRIBUTING.md`](../../CONTRIBUTING.md#architecture-decision-records).

Numbers are chronological by decision date. There is deliberately no index here: the directory listing already indexes the files in this tree, unlike the [research index](../research/README.md), whose entries are deleted files no listing can show.

## Template

```markdown
# NNNN. <Decision title>

Status: accepted | superseded by NNNN Date: YYYY-MM-DD (the merge date of the PR that made the decision)

## Context

What forced a decision, with the measured evidence that mattered. Link the PR.

## Decision

What was chosen, in present tense.

## Alternatives considered

Rejected options and the one-line reason each lost.

## Consequences

What this binds or costs: accepted limitations, follow-ups graduated to a TODO or a guide's known-limitations list, and any reversal trigger.
```
