# 0013. Private local wire for subagent delegation; A2A reserved for external peers

Status: accepted Date: 2026-12-23 PR #32

Provenance: 01a2a10d-cdca-7694-9841-1e35d9fdafd4

## Context

Local delegation between a root session and its own launched subagent panes carried the full external-agent protocol: agent cards, streaming discovery, and task states designed for interoperating with independent implementations. That surface bought nothing locally (both ends are this workspace, launched and versioned together) while coupling local job semantics to protocol states, including a pause state whose resumption rules belonged to the external model. Cross-framework interop remains a goal for real external peers, but it is an indirect one: it does not justify making the private path speak a public protocol.

## Decision

Local subagent delegation runs on a private loopback wire with no compatibility promise beyond this workspace's own peers; A2A is reserved for external agent-to-agent communication and is not stretched to cover local dispatch.

- The transport-independent job engine from [ADR 0002](0002-subagent-transport-job-engine.md) stands (per-context serialization, reply attribution, abort/settle, turn budget) and is unchanged by a transport swap; job-semantics changes land in the engine instead ([ADR 0014](0014-bounded-harvesting-and-question-as-message.md)). [ADR 0011](0011-bound-delegate-waits-never-abort-on-deadline.md) deadline ownership is unchanged: a wait timeout after acceptance never cancels the job, and neither does a dispatch timeout before acceptance. When the acknowledgement is lost to a timeout or mid-flight transport failure, the caller receives a timeout outcome carrying the client-known job id (arming the completion watcher and giving stop a handle) rather than a retryable error; only caller abort cancels before acknowledgement.
- The single delegation tool [ADR 0003](0003-agent-primitive-shape.md) named `delegate_agent` is renamed `talk_to_agent`; its launcher, definition, context, and depth shape are unchanged.
- Submit is acknowledgement-only under a caller-generated job id. A retry of the identical payload is idempotent; reusing the id with a different payload, or under a different conversation, is a conflict. Terminal snapshots are retained and readable non-consumptively for the receiver's lifetime, and an id that was never claimed is distinct from a running job.
- Cancellation delegates to engine settle: a queued job ends at once, a running job reports as still working until its aborted turn really settles, and no terminal state is ever synthesized by the transport.
- Attachments are validated and materialized before acknowledgement, so a rejected submit creates no job. Failures carry structured fields rather than prose to scrape.
- Receiver identity is gated before reuse: a health handshake must match the expected agent, protocol, and instance. A live pane whose listener does not match is closed and respawned, never allocated beside; a pane-less occupied port refuses the launch instead of spawning a duplicate.
- Per-instance credentials and the depth cap are unchanged. The private wire is not an extension point for outside implementations.

## Alternatives considered

- Keep A2A for local delegation: rejected; it conflates private dispatch with external interoperability and drags protocol states (notably the pause state retired by [ADR 0014](0014-bounded-harvesting-and-question-as-message.md)) into local job semantics.
- Unix-domain socket wire: rejected for now; equivalent privacy, but weaker tooling for structured errors and health inspection, and platform path constraints.
- File-based job queue: rejected for now; durability is easy but ordering, acknowledgement, and cancellation need extra machinery the wire gets from request semantics.
- Synchronous hand-rolled transport: rejected in ADR 0002 and stays rejected; interrupt latency was the original reason for the engine-backed design.
- Adopt a ready-made local A2A package wholesale: rejected in ADR 0002; the local asymmetry (launched panes, per-instance credentials, visibility) is workspace-specific.

## Consequences

- Supersedes the transport half of ADR 0002; the engine boundary and its reversal discipline carry over.
- The completion watcher polls retained snapshots with bounded backoff, replacing ADR 0011's update-stream-as-hint mechanism and its pause-for-input ending (the pause itself is retired by [ADR 0014](0014-bounded-harvesting-and-question-as-message.md)); ADR 0011's deadline ownership is unaffected.
- One exception to ADR 0011's restore-on-stop-failure rule: when a stop fails with 404 because the job is already gone receiver-side, the suppressed watcher is not restored, since polling it would only surface a spurious watcher_failed notice.
- The wire protocol may change without regard to outside implementers; the only compatibility obligation is that caller and receiver ship together.
- Retained snapshots cost memory per receiver lifetime; a receiver restart loses them, and polls then report the job as gone rather than resurrecting it.
- Reversal triggers: a local need the private wire cannot express without growing a second public protocol inside it; observed identity, duplicate-suppression, or cancel races; or an external peer requirement arriving through the local path instead of the reserved peer channel, which should reopen the peer design rather than stretch this wire.
