# 0019. Session agentId handles for subagent conversations

Status: accepted Date: 2026-12-25 (PR #47)

Provenance: 01a2ad6c-ac59-7570-88e8-7e45ae296931

## Context

Conversation continuity was entirely caller-managed by reusing a canonical context identifier (ADR 0003). Callers also threaded per-job identifiers and endpoint values they never act on. Three costs followed: opaque canonical strings were copied between calls and easily confused; a caller could pair a conversation with the wrong agent name and silently continue the wrong instance; and stopping a background job resolved only the latest dispatched job per conversation, so an earlier still-running job queued ahead of it could no longer be targeted by any caller-reachable input. A lost dispatch acknowledgement also surfaced as a distinct caller-visible status from an ordinary non-blocking dispatch, although both mean the same thing to the caller: the job may already be running and its reply arrives later.

## Decision

The caller-visible surface addresses conversations by a short session-scoped handle returned on a conversation's first call and accepted for continuation, stopping, and delivery naming. Canonical context and job identities stay internal to the extension and the private wire and are omitted from result fields. This partially supersedes ADR 0003's continuity bullet; its remaining shape decisions are unchanged.

- Handles are exact lookups in the owning session: an unknown handle is rejected locally before anything is spawned, and a handle record carries the owning agent name, so continuation may omit the name and a disagreeing name is rejected.
- Stopping a conversation cancels every active background job on it (plus the latest recorded job when none is watched), suppressing their deliveries; a failed cancellation restores delivery for jobs not confirmed cancelled.
- A lost dispatch acknowledgement and an ordinary non-blocking dispatch share one caller-visible running status. The distinction remains internal to the private wire outcome, where the watcher needs it.
- Persisted handle and watcher state carries current shapes only. Earlier shapes are rejected and cleaned up rather than migrated, following the repository's no-backwards-compatibility rule for unshipped formats; upgrading requires closing running subagent panes first (see architecture's known limitations).

## Alternatives considered

- Keep threading canonical context identifiers: rejected; opaque strings invite copy errors and expose internal identity in every result.
- Return full canonical identities in results: rejected; the added schema and noise buy the caller nothing it acts on.
- Address the most recently dispatched conversation implicitly (a follow-up flag): rejected; it limits callers to the last agent of a type and breaks deliberate parallel fan-out.
- Derive the agent name from the handle string: rejected; parsing a display handle is fragile encoding when the stored record can carry the name directly.
- Resolve only the latest job when stopping: rejected; earlier queued jobs on the same conversation become unstoppable while their cost continues.
- Keep a distinct lost-acknowledgement status at the caller surface: rejected; the caller action is identical (never re-dispatch; the reply arrives later), so one status carries less confusion.
- Migrate persisted state across shapes: rejected; the formats are new and unshipped, and partial migration leaves restored jobs without handle or stop mapping. The no-legacy rule binds.

## Consequences

- Passing another valid handle still silently continues that handle's conversation; the handle is copied by the model between calls. Unknown handles are now rejected instead of being treated as new conversations.
- Handles are scoped to the dispatching session: only that session can continue or stop the conversation by handle, and a handle is meaningless after the session ends.
- Canonical identities can still appear inside diagnostic error messages (for example mismatched-identity reports); only result fields omit them.
- Reversal trigger: a caller need arises for cross-session handles or for acting on canonical identities directly.
