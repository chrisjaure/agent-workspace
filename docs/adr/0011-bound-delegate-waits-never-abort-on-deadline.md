# 0011. Bound delegate waits, never abort subagents on a deadline

Status: superseded by 0017 (per-call wait timeout bullet only; remaining bullets accepted) Date: 2026-12-22 (PR #25)

Provenance: 01a29f10-2097-72d8-9f24-7dac1202ae42

## Context

Delegation carried three stacked automatic bounds: a receiver-side job deadline (240s default; the pane environment scrubbing made the default the only reachable value), a caller-side deadline (260s), and the definition turn cap. Dogfooding measured the failure directly: long reviewer/architect runs were frequently aborted mid-response because the receiver deadline fired first and killed the job, then the caller deadline cancelled what remained. The caller had no per-call remedy: the tool offered no timeout setting of its own, so a caller willing to wait longer for one review could not say so. The binding requirement, set by a human decision: an automatic deadline must never abort a subagent while it is responding. Only deliberate interruption may cancel: the caller's own abort, or an explicit stop.

## Decision

Timeouts limit how long the caller waits, not how long the subagent may work.

- There is no deadline on the subagent's work itself. The only automatic limit remaining is the definition's turn cap, which is checked between turns, never while the subagent is writing its reply.
- A caller may set a wait timeout on a single call, in seconds. The clock starts once the subagent has accepted the task. If time runs out first, the call returns saying the task is still running, along with the ids needed to refer to it later. The subagent is not interrupted, and when it eventually finishes, its reply appears as a message in the caller's session. If no timeout is set, the caller waits until the subagent finishes or pauses to ask a question.
- Calls made with `wait: false` return as soon as the subagent accepts the task, and get the same later delivery. A small background watcher follows each such task until it finishes or pauses for input, then delivers the result once. The task's update stream is treated as a hint only: before delivering, the watcher always checks the task's actual state, so a missed update cannot lose a reply and a repeated one cannot deliver it twice.
- A reply still waiting on such a task is remembered across a reload of the caller's session, but stays within that session (see Consequences).
- Interrupting the caller (Ctrl+C) still cancels the call in flight. A separate stop tool cancels a background task on request: it contacts the already-running subagent at the address recorded when it launched (it never starts a new pane just to cancel one) and suppresses the pending reply. If the stop fails, the pending reply is restored and delivered as usual.
- Waiting for the reply remains the default; not waiting is opt-in.

## Alternatives considered

- Thread a per-call deadline through to the server job and abort the job at expiry: rejected, it aborts mid-response by construction and violates the requirement; an expiry before the subagent has accepted the task also strands a task whose id nobody knows.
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
