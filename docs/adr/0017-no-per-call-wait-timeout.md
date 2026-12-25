# 0017. No per-call wait timeout on delegation

Status: accepted Date: 2026-12-25 (PR #46)

Provenance: 01a2ad6c-ac59-7570-88e8-7e45ae296931

## Context

[ADR 0011](0011-bound-delegate-waits-never-abort-on-deadline.md) allowed a caller to bound a single delegation wait: after the timeout the call returned still-running, the subagent kept working, and its reply was delivered later. The parameter's niche was a bounded head start: longer than returning immediately, shorter than an unbounded block, without cancelling anything. Measured against recorded sessions, that niche never occurred: 0 of 51 recorded delegation calls used the parameter, while it was the largest single parameter description in an always-loaded tool schema (roughly 105 estimated tokens on every request). Most delegations are needed for the very next step, where blocking is correct, and fan-out already works by issuing parallel blocking calls in one turn.

## Decision

Delegation waits are unbounded by default, or not waited on at all when the caller opts into later delivery. There is no per-call middle bound.

The rest of ADR 0011 stands unchanged: an automatic expiry never cancels a subagent mid-response, only the caller's own interruption or an explicit stop may cancel, and a lost dispatch acknowledgement still returns a still-running result with the ids needed to refer to the task, with completion delivered later by the watcher.

## Alternatives considered

- Keep the parameter with a trimmed description: rejected; an unused mode still costs schema tokens on every request and invites a call shape evidence shows callers do not use.
- Replace it with a configurable default bound: rejected; ADR 0011 removed stacked automatic bounds precisely because unrequested bounds fired against callers' intent.
- Lengthen the non-waiting mode into a timed head start inside the tool: rejected; that is the same rarely-used middle mode under another name.

## Consequences

- Breaking change: callers passing a wait timeout must instead block or opt into later delivery.
- This ADR supersedes only the per-call wait timeout bullet of ADR 0011; its remaining bullets are accepted as written.
- Accepted cost: the default wait is unbounded. The caller's interruption remains the escape from a blocking call, and the explicit stop tool bounds background tasks.
- Reversal trigger: concrete, repeated need for bounded head-start waits observed in practice (not hypothetical preference), measured the same way the removal was.
