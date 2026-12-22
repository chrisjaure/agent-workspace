# 0011. Bound delegate waits, never abort subagents on a deadline

Status: accepted Date: 2026-12-22 (PR #25)

Provenance: 01a29f10-2097-72d8-9f24-7dac1202ae42

## Context

Delegation carried three stacked automatic bounds: a receiver-side job deadline (240s default; the pane environment scrubbing made the default the only reachable value), a caller-side deadline (260s), and the definition turn cap. Dogfooding measured the failure directly: long reviewer/architect runs were frequently aborted mid-response because the receiver deadline fired first and killed the job, then the caller deadline cancelled what remained. The caller had no per-call remedy: the tool definition surface offers no timeout parameter of its own, so a caller willing to wait longer for one review could not say so. The binding requirement, set by a human decision: an automatic deadline must never abort a subagent while it is responding. Only deliberate interruption may cancel: the caller's own abort, or an explicit stop.

## Decision

Deadlines bound waiting, not work. There is no server-side job deadline; the turn budget, which fires at turn end and never mid-message, is the only automatic bound on a running job. A per-call wait timeout (seconds, optional, unbounded when omitted) starts when the dispatch is acknowledged and bounds only how long the caller waits: on expiry the call returns a still-running result carrying the task handles, the subagent keeps running untouched, and its reply is delivered into the caller's session when it settles. Tasks that outlive their call (`wait: false` dispatches and expired waits) are watched by a background watcher in the caller extension: stream events are hints only, every hint reconciles against authoritative task state, and delivery happens exactly once. Pending delivery survives a reload or same-session restart and is scoped to the owning session. The caller's abort cancels an in-flight blocking call; an explicit stop tool cancels a background task by its registered endpoint (never spawning) and suppresses its delivery, restoring delivery if the stop itself fails. Blocking remains the default; non-blocking dispatch is opt-in.

## Alternatives considered

- Thread a per-call deadline through to the server job and abort the job at expiry: rejected, it aborts mid-response by construction and violates the requirement; an expiry before the dispatch ack also strands an accepted task whose id nobody knows.
- Keep the global env deadlines and tune them longer: rejected, same mid-response abort, and the receiver value was not actually tunable per launch.
- Remove the deadlines with no completion watcher: rejected, timed-out and background replies would be silently stranded.
- Push-notification webhooks for completion delivery: rejected, the root session has no HTTP endpoint to receive them and the agent card advertises no push support.
- Adopt a conversation-based async-by-default subagent model wholesale: rejected for now, it redesigns the agent primitive rather than the deadline policy this decision is scoped to; the blocking default stays until delivery is proven in daily use.
- A polling/check tool for background tasks: rejected, no concrete need; watched delivery covers the cases observed.
- A server-side stall watchdog as a runaway backstop beyond the turn cap: deferred, no concrete hang has been observed; all shipped definitions are turn-capped and panes are visible and killable.

## Consequences

- Automatic expiry never cancels, by any path. Future deadline or watchdog proposals must preserve mid-response protection; only caller abort and explicit stop may cancel a task.
- Breaking change: an omitted wait timeout now waits unbounded (previously 260s), the env deadlines are gone, and delegation results gained still-running statuses that callers must handle without re-dispatching duplicate work.
- Accepted limitations live in the [architecture known-limitations](../architecture.md#known-limitations) list, including delivery scoped to the owning root session: a task finishing after that session ends for good delivers nothing (its reply remains in the pane transcript).
- Deferred follow-ups, each needing its own concrete trigger: flipping to a non-blocking default, named persistent subagents, a stall watchdog, and delivery that survives the owning session ending for good.
- Reversal triggers: observed loss or duplication of background delivery; a genuinely wedged unbounded task (revisit the watchdog); parallel-collaboration demand that the blocking default cannot meet (revisit the default). This decision changes deadline ownership only; the transport/job-engine boundary in [ADR 0002](0002-subagent-transport-job-engine.md) stands.
