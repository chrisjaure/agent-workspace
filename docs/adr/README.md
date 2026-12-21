# Architecture decision records

Permanent records of significant decisions: the ones a future change could plausibly re-litigate, or whose constraints bound future work. ADRs are immutable once merged; a superseding ADR replaces one, the old file is never rewritten except to mark it superseded.

When an ADR is created, and which changes take the PR lane, is defined in [`CONTRIBUTING.md`](../../CONTRIBUTING.md#architecture-decision-records). In short: a decision is made when its PR merges, so the ADR is drafted in the PR branch only once merge is intended, and lands accepted with that merge.

## Index

- [0001. Subagent transport behind a transport-independent job engine](0001-subagent-transport-job-engine.md)
- [0002. Replace the advisor plugin with an advisor subagent](0002-replace-advisor-plugin.md)
- [0003. Attachments by receiver-reads-by-path](0003-subagent-attachments.md)
- [0004. Agent primitive shape: caller-launched, context-addressed, definitions at workspace root](0004-agent-primitive-shape.md)
- [0005. Subagent questions pause at turn end and resume by taskId](0005-request-input-pause.md)
- [0006. Portability: explicit tool provider, one root resolver, surface as its own primitive](0006-portability-model.md)
- [0007. Documentation: one canonical home per fact, lists pinned by drift checks](0007-documentation-single-source.md)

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
