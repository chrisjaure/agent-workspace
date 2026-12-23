# 0014. Bounded harvesting; subagents ask in reply text

Status: accepted Date: 2026-12-23 PR #32

Provenance: 01a2a10d-cdca-7694-9841-1e35d9fdafd4

## Context

Two defects shared one root: job results and questions were harvested from the wrong place. Reply attribution scanned to the end of the conversation branch, so a human interjection answered before a job settled could be returned as that job's result. Separately, asking the caller anything required a dedicated pause tool and a persisted paused state, resumed by threading a task handle through the caller; the mechanism was transport-coupled and added a tool the subagent had to choose to call at exactly the moment it was stuck. The trained default for a model finishing a turn is to write its reply as text, questions included.

## Decision

- There is no pause state and no ask tool. A subagent that needs caller input asks in its reply text and ends the turn; the job completes with the question as its reply. The caller answers by delegating again in the same conversation, which starts a follow-up job there. Naming the retired tool in a delegation allowlist is a definition error, not a silently dead entry.
- Reply harvesting is bounded and submission-anchored: a job's result is assistant text produced between its own dispatch entry and the next user entry, never text from later in the branch. When no such text exists the result is empty, surfaced to the caller as an `empty_reply` failure rather than a completed empty reply; the engine would rather report emptiness than borrow the wrong words.
- The hierarchy is unchanged: questions travel upward to the caller only. No sideways subagent-to-subagent or downward spawning messages.
- Deadline, cancel, and budget precedence from [ADR 0011](0011-bound-delegate-waits-never-abort-on-deadline.md) are unchanged; the retired paused outcome no longer participates in that ordering.
- An explicit structured reply mechanism remains a future, schema-scoped option for fan-out results; it is not part of this decision and nothing here depends on it.

## Alternatives considered

- Keep the persisted pause-and-resume-by-task-handle design: rejected; it couples clarification to transport task state, burdens callers with handle threading, and depends on the model electing a special tool when stuck.
- Park the turn mid-execution while the caller answers: deferred, not rejected forever; it needs a parked process and a live answer channel, which is a larger build than this decision.
- Explicit reply tool as the primary result path, with bounded harvesting as fallback: rejected for now; it rests on the assumption that models end turns via a tool as reliably as they write text, which local trials have not supported. Revisit when a structured-result need actually arrives.
- Unbounded end-of-branch harvesting: rejected; it misattributes human interjections as job results, the defect that forced this decision.
- Remove harvesting entirely (async-only delivery): rejected; completed work would be silently lost when a caller waits for its reply, trading a bounded attribution risk for certain loss.

## Consequences

- Supersedes [ADR 0005](0005-request-input-pause.md) in full.
- A question costs one follow-up delegation in the same conversation (the same extra turn the pause design charged), and the caller must reuse the conversation handle; a fresh conversation orphans the question's context.
- A job that ends without attributable text returns empty rather than another speaker's words; callers that see frequent empties have a measured signal, not silent corruption.
- The fire-and-continue upward channel (ask mid-job, keep working, receive the answer as a follow-up message) is deferred named follow-up work. Until that slice lands, question-as-terminal-reply is the shipped semantics and must not be mistaken for it; building the channel should supersede the relevant part of this decision explicitly.
- Reversal triggers: measured empty-reply or question-termination friction in daily delegation; a structured-result requirement arriving on its own; or the upward-channel slice being built, at which point clarification semantics are redecided rather than patched onto this record.
