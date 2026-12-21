# 0001. Subagent transport behind a transport-independent job engine

Status: accepted Date: 2026-12-19 (PR #4, slices 1-6 of the agent primitive POC)

## Context

Subagents needed a launcher, a receiver in a visible pane, and a caller that dispatches work and waits for replies. A synchronous hand-rolled transport could not meet the Ctrl+C requirement: interrupting the root turn had to produce a terminal subagent task state promptly, not leave the job hanging. A full protocol implementation (`pi-a2a`) was the other candidate.

## Decision

Use the A2A SDK (`@a2a-js/sdk`) behind a transport-independent job engine. `job-engine.ts` owns job semantics (per-context serialization, reply attribution, deadlines, abort/settle, turn budget); `executor.ts`, `server.ts`, and `client.ts` are replaceable transport adapters. SDK types must not leak into the engine, launcher, or definitions, and behavior must not need patches to SDK code in `node_modules`.

## Alternatives considered

- Synchronous hand-rolled transport: rejected, cannot meet the Ctrl+C requirement. Hardening its Ctrl+C instead (propagating the client AbortSignal and making receiver disconnect-abort reliable) was considered in the 2026-12-20 review and not taken: the pre-registered reversal criteria framed the SDK as keep-with-conditions, and reverting was rejected.
- Adopt `pi-a2a` wholesale: rejected for now; revisit if a reversal trigger fires.

## Consequences

- Delegation is async-internal only: the root turn stays occupied until the reply lands. Parallelism works only via concurrent calls at distinct contexts. Recorded as a known limitation in the [creating-agents guide](../guides/creating-agents.md#known-limitations).
- Reversal triggers (dogfooding tripwires): Ctrl+C producing no terminal task within 5s or the subagent acting after cancel; replies crossing task/context identity; required behavior needing SDK patches or SDK types leaking inward; an independent stock A2A implementation failing async dispatch/poll/cancel; startup/RSS/CPU regressing past budget. Response is an engine fix or a transport swap behind the engine, not a revert to the sync design.
- A second transport would replace only the executor/server/client adapters and the dispatch policy in `agent-tools.ts`, reusing the job engine and receiver host-session wiring.
