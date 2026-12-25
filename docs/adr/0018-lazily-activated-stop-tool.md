# 0018. Lazily activated stop tool for background subagents

Status: accepted Date: 2026-12-25 (PR #46)

Provenance: 01a2ad6c-ac59-7570-88e8-7e45ae296931

## Context

The manual stop tool for background subagents was declared in every session from the start, at roughly 138 estimated tokens per request. It is only usable once a stoppable task exists in the session: a non-blocking or lost-acknowledgement dispatch, or a pending completion watcher rehydrated after a reload. In the recorded sessions sampled for this decision, those outcomes never occurred, so most sessions paid the schema for a capability with no reachable use. Unlike delegation itself, whose trigger is caller intent, this precondition is mechanically observable by the extension at dispatch and at rehydration.

## Decision

The stop tool registers inactive and is activated by the extension at the first moment a stoppable task exists in the session. Activation is one-way for the life of the session. The stop semantics from ADR 0011 are unchanged: it contacts the already-running subagent, never starts one just to cancel it, and suppresses the pending reply, restoring delivery if the cancellation itself fails.

## Alternatives considered

- Remove the stop tool: rejected; it is the only manual cancel path, and without it the cost of a background task cannot be bounded on request.
- Keep it always declared: rejected; sessions with nothing stoppable pay its schema on every request for no reachable benefit.
- Defer it behind tool search like any rare tool: rejected; the activation moment is extension-observable, so no model search step stands between needing to stop a task and being able to. A stop is also time-sensitive in a way a search step is not.
- Deactivate again when no stoppable tasks remain: rejected; repeated loadout transitions cost more (including possible provider cache invalidation) than carrying the schema for the rest of a session that has already paid one transition.

## Consequences

- Sessions that never dispatch a background or lost-acknowledgement task, and rehydrate none, never carry the stop tool's schema.
- Sessions that do use background tasks pay one mid-session tool-loadout delta at the moment the capability becomes usable. Some providers cannot represent loadout transitions and receive a checkpoint instead, possibly invalidating the cached prefix; that cost is accepted only where the capability is relevant, instead of the schema cost being paid everywhere.
- On hosts without dynamic tool-loadout support, the stop tool simply never activates; background tasks there have no manual stop. This joins the [architecture known-limitations](../architecture.md#known-limitations) surface rather than changing the decision.
- Reversal trigger: observed dogfooding harm from loadout deltas that outweighs the always-loaded saving, or a host constraint showing activation cannot be made reliable.
