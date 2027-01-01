# 0003. Agent primitive shape: caller-launched, context-addressed, definition at workspace root

Status: superseded by 0016 (definition-location bullet only), partially by 0019 (contextId continuity bullet only; remaining bullets accepted), partially by 0020 (no-manual-launch/picker point), and partially by 0021 (explicit-tools point) Date: 2026-12-20 (PR #4, finalized by PR #9)

Provenance: not recorded

## Context

The agent primitive POC (slices 1-6) experimented with several shapes: a human-facing picker and `bench launch` command, attended persistent persona panes with stop/reap surfaces, per-project definition locations, and a possible `role` field deriving privilege. Slices shipped some of these; dogfooding removed them. The transport substrate is recorded separately in [ADR-0002](0002-subagent-transport-job-engine.md).

## Decision

- Agents are launched only by agent callers, through `delegate_agent`; launching is internal plumbing of that tool (the TypeScript launcher in `pi/extensions/subagents/`, context required, no command surface). There is no manual-launch entry point, picker, or focus management. `bench agents` is an observation-only list; the launcher reaps instances idle over 120s on every invocation.
- Agent definitions live only in workspace-root `agents/<name>.md`; there are no per-project definitions. This does not by itself prevent self-modification (write-capable agents can edit the workspace root); v1 enforcement is the tool allowlist plus depth-1 exclusions, not definition location.
- Definitions carry explicit `tools` and `model`; there is no `role` field and no derived privilege behavior. `harness_override` stays a deliberately raw escape hatch: frequent use is the signal that the schema needs a proper field.
- One lifecycle mechanism for every definition: a fresh instance per A2A context, transient endpoint, isolated conversation, parallel instances of the same definition allowed. No singleton/persona identity, no mode field or override; continuity is entirely caller-managed by reusing a `contextId`. Idle teardown closes pane and process while the stable session ID (`pi --session-id <agent>-<context>`) lets the next message respawn and resume.
- Sandbox/container isolation is deferred until the permission-system TODO ([better-permission-system](https://github.com/chrisjaure/agent-memory/blob/main/Projects/agent-workspace/Todos/better-permission-system.md)) settles; v1 security is the explicit tool allowlist plus the Pi permission system.

## Alternatives considered

- Human picker, bare listing, and attended persistent persona panes (with `bench agents` stop/reap): shipped in early slices, removed when the persona concept was deleted; interface noise with no caller.
- Per-project definitions: rejected, one definition location keeps the catalog, validation, and depth enforcement simple; project-specific conventions already reach launched subagents via each project's `AGENTS.md`.
- `role`-derived privilege: rejected, definitions already state `tools` and `model` explicitly.
- Sandbox profiles now: deferred, blocked on the permission-system decision rather than decided here.

## Consequences

- The model-facing API is one tool (`delegate_agent`); A2A is wire protocol between agents, not exposed to callers.
- Accepted limitations are recorded in the [architecture](../architecture.md#known-limitations).
- Depth-1 enforcement is split between tool exclusion at launch and launcher-side refusal when invoked from a subagent.
