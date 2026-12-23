# 0005. Subagent questions pause at turn end and resume by taskId

Status: superseded by 0014 Date: 2026-12-21 (PR #13)

Provenance: 01a298ea-82ea-7569-a0f8-4bd3a729d1dd

## Context

Root-to-subagent communication was initiation-one-way: a subagent could only return a final reply or error, never ask its caller anything mid-task. Two shapes were considered: park the turn mid-execution while the host routes the answer back (P1), or end the turn with the task paused in `input-required` and resume it with the answer (P2). The user approved P2 as the MVP vertical slice, accepting an extra turn per question.

## Decision

- A subagent asks by calling `request_input`; the tool records one question on the active job and its result instructs the model to end its turn. No host abort: live trials showed the model ends cleanly on the instruction, and aborting rendered every pause as a generic "Operation aborted" in the pane.
- The task pauses as `input-required`; the caller answers by resuming the same task via `taskId` (`delegate_agent` gains optional `taskId`; results gain `status`/`taskId`, additive). Verified in the SDK: a message carrying a non-terminal task's ID resumes it, while `contextId` alone mints a new task and would orphan the paused one.
- Cancel, timeout, and budget still outrank a pending question, with one refinement from review: a recorded question outranks budget at settle, so asking on the budget-trip turn does not lose the question.
- The hierarchy is unchanged (one owner, depth cap, per-instance token, visible pane). Non-goals: symmetric peer agents, mid-turn parked asks, background delegation notifications, streamed progress updates.

## Alternatives considered

- Parked mid-turn ask (P1): cleaner semantics (executor-routed answers, deadline handling for parked time) but needs a parked process and does not survive idle reap; deferred, not rejected forever.
- Host-side abort with grace period: implemented first, removed after live trials showed clean turn endings without it; reintroduce only if dogfooding shows models ignoring the stop instruction (the abuse bound is then wasted turns until budget abort, with the question still delivered, or job timeout, which still outranks a pending question).

## Consequences

- One extra turn per question; the paused task survives idle reap because the pause lives in task state, not a parked process.
- Callers must thread `taskId` to answer a question; `contextId`-only replies start a new task.
- Accepted limitations are recorded in the [architecture](../architecture.md#known-limitations).
