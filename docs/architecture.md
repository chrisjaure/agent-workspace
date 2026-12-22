# Architecture

This workspace combines a pinned CLI toolchain, Pi agent configuration, workspace commands, and a Zellij session layout. `./agent-workspace` connects them so the tools and configuration are available from both the workspace home and project tabs.

## Design principles

The [malleable software principles](https://malleable.systems/mission/) bind changes to this workspace; the contracts below must satisfy them. They are numbered for citation: a direction review cites the principle number whenever a verdict engages one. Everyday operational consequences live in [`AGENTS.md`](../AGENTS.md#architectural-principles), which is always loaded for root sessions.

1. Software must be as easy to change as it is to use it.
2. All layers, from the user interface through functionality to the data within, must support arbitrary recombination and reuse in new environments.
3. Tools should strive to be easy to begin working with but still have lots of open-ended potential.
4. People of all experience levels must be able to retain ownership and control.
5. Recombined workflows and experiences must be freely sharable with others
6. Modifying a system should happen in the context of use, rather than through some separate development toolchain and skill set.
7. Computing should be a thoughtfully crafted, fun, and empowering experience.

## Components

- **Workspace launcher and toolchain**: `agent-workspace` resolves the workspace root and a tool provider. `WORKSPACE_PROVIDER=mise` (the default) activates the pinned environment with `mise exec`; `WORKSPACE_PROVIDER=path` uses commands already on `PATH`. There is no silent fallback: an unavailable mise or a missing required tool exits 127 naming the problem (an invalid provider exits 2). The launcher exports the workspace environment used by Pi, Zellij, and the workspace commands. For setting up PATH tools and diagnosing resolution, see the [tool resolution guide](guides/tool-resolution.md).
- **Workspace primitives**: Entry points compose shared primitives instead of reimplementing their behavior. `bin/lib/workspace-env.sh` centralizes root discovery, provider resolution, and guarded activation; the guard records the workspace root and the activated `PATH`, is internal, and must not be set by users. `bin/lib/bench-meta.sh` parses declarative command-header metadata; the dispatcher enforces required tools, while commands keep runtime checks because direct invocation bypasses it. `bin/workspace-open` owns floating-pane creation and pane lifetime: it requires a supported surface (only `zellij` is implemented in `WORKSPACE_SURFACE`) and a running Zellij session. Panes stay open by default; `--close-on-exit` is opt-in.
- **Agent command and Pi agent home** — the Zellij layouts call `bin/workspace-agent`, which runs the command in `AGENT` (default `pi`). `AGENT` may include whitespace-separated arguments but is not evaluated as shell syntax. When using Pi, `PI_CODING_AGENT_DIR` points it to `pi/`, which remains the same even when Pi's working directory changes. Other agents can use their own configuration. See [`pi/README.md`](../pi/README.md) for Pi-specific details.
- **Zellij configuration** — `zellij/` contains the session configuration, layouts, and project-directory picker. `ZELLIJ_CONFIG_DIR` points Zellij here. See [`zellij/README.md`](../zellij/README.md) for layout details.
- **Workspace commands**: `bin/` contains repo-level CLI commands. The launcher adds `bin/` to `PATH` for Zellij panes. The `bench` dispatcher runs executable command files from `bin/bench-commands/`, honoring their header requirements (`# bench-description:`/`bench-requires:` for shell commands, `//` for Node; dispatch is refused with exit 127 naming the missing tool); file editing and Git diff review open in floating panes through `workspace-open`, and `bench diff` maps `BENCH_PAGER` to `GIT_PAGER` (taking precedence over `pager.diff` and `core.pager`), otherwise letting Git own pager selection. See [`README.md`](../README.md#commands) for the command reference, the [bench commands guide](guides/bench-commands.md) for adding a command, and the [Git tools guide](guides/git-tools.md) for pager configuration examples.

## Agent delegation

`delegate_agent` (`pi/extensions/subagents/agent-tools.ts`) launches subagents through the internal TypeScript launcher and talks A2A to the receiver running in the subagent's pane. Ownership inside `pi/extensions/subagents/`:

- `job-engine.ts` owns job semantics and is transport-independent: per-context serialization, reply attribution, queue/run deadlines, abort/settle handling, turn budget, and heartbeat touch. It exposes `submit`/`cancel` plus `turn_end`/`agent_settled` seams.
- `launcher.ts` and `definition.ts` own subagent launch: definition compilation and validation (frontmatter parsed with the `yaml` package, the same parser Pi uses for skill frontmatter), per-context registry and filesystem locks (shared via `registry.ts` with the receiver heartbeat and the `bench agents` node entry), port allocation, stacked-pane spawn through the surface seam, readiness, and lazy idle reaping. `agent-tools.ts` calls `ensureSubagent` and maps typed `LauncherError`s (permanent vs retryable) to delegate errors.
- Pane spawn pins `PI_CODING_AGENT_DIR` to the workspace `pi/` (the agent home) and fails clearly when that directory has no `auth.json`; the effective agent dir is recorded in the registry and validated on reuse, so a pane never silently serves under a foreign checkout's receiver or permission policy.
- `executor.ts` adapts the engine to the SDK `AgentExecutor`: publishes task, artifact, and status events; failures carry a structured `data` part (`errorKind`, timeout stage) beside detail text. A job that recorded a `request_input` call publishes `TASK_STATE_INPUT_REQUIRED` instead (question in the status message); the SDK persists that task, and the caller's answer message carrying the same `taskId` resumes it (the executor then announces `working` by status update, not a fresh task event, so stored history survives). Cancelling a paused task publishes the terminal canceled status directly from the executor, since no live job remains to publish it. A recorded question outranks the turn budget at settle (budget may trip on the asking turn itself); cancel and timeout still outrank it.
- `server.ts` is the Express app: bearer auth, Agent Card, and the JSON-RPC handler over the in-memory task store.
- `client.ts` holds SDK client helpers (card fetch, text message building, reply/failure/input-request extraction). Dispatch, polling, cancel-on-abort, the overall deadline, and error-kind mapping policy live in `agent-tools.ts`.
- Attachments: `delegate_agent` callers pass local file paths; the client sends them as `file://` url parts without reading bytes, and the receiver (`agent-receiver.ts`) realpath-resolves each path, checks it against the directional permission surfaces (`path_read` in-workspace, `external_directory_read` outside the workspace), and delivers the contents into the subagent's first prompt, failing closed on deny/ask. Permission ownership: the global scope owns broad allows such as `/tmp/*`; project scope adds only workspace-specific allows.
- Subagent-to-caller questions: every launched subagent gets a `request_input` tool (registered by `agent-receiver.ts` in launched panes only; the launcher appends it to any explicit definition allowlist). Calling it records one question on the active job and its tool result instructs the model to end its turn (no host abort: aborting rendered every pause as a generic "Operation aborted" in the pane); when the turn settles, the job finishes as `input_required`, so `delegate_agent` returns `{status: "input_required", question, contextId, taskId}` (a result, not an error). The caller answers by delegating again with that `contextId` and `taskId`, resuming the same task in the same session; `contextId` alone starts a new task in the same conversation instead. Depth cap, per-instance tokens, and tool allowlists are unchanged: asking grants no new privileges, and at most one question is pending per job.

Two SDK behaviors shape the client: the `cancelTask` RPC blocks until the task reaches a terminal state (the client races it with a 5s timeout under a fresh signal), and the SDK's generated request types require `tenant`/`metadata` fields. A second transport would replace the executor/server/client adapters and the dispatch policy in `agent-tools.ts`, reusing the job engine and the receiver's host-session wiring.

The decisions behind this design, with rejected alternatives and reversal triggers, are recorded in [decision records](adr/README.md); accepted limitations of the shipped mechanism are listed below.

### Known limitations

Accepted current constraints of the shipped delegation mechanism. An item leaves this list when it is fixed or graduated to a TODO; the decision history behind each is in the [decision records](adr/README.md).

- Delegation is async-internal only: the root turn stays occupied until the reply lands, and parallelism works only by firing concurrent calls at distinct contexts. Ctrl+C or the delegate deadline cancels the subagent task.
- `contextId` plumbing is manual: the model copies the ID between calls, and a wrong ID silently continues the wrong conversation.
- No per-call effort override: model, `thinking`, and `max_turns` come only from the definition, and the turn cap is a poor proxy for spend (TODO `996319e6`).
- Reused contexts accumulate transcripts with no rotation or pruning; a definition-change respawn resumes the old transcript under the new instructions.
- Session transcripts are never garbage-collected: idle reap closes the pane and process, but files persist on disk; `bench agents` is list-only with no purge.
- The receiver queue is unbounded: no depth cap and no shed-load response.
- Zellij is the only shipped surface; there is no headless or print-mode path for scripts or CI.
- MCP `mcp:` selection filters callable tools only: unselected servers still connect and appear in the prompt, and shared MCP resource tools are not scoped per instance.
- Attachments: image delivery works mechanically but acceptance is per-model, and per-agent permission resolution does not read workspace-root `agents/` definitions.
- Live-model behaviour is uncovered by tests by design; dogfooding in real sessions is the live check.
- Hook activation (pre-commit formatting, `Pi-Session` commit stamping) is injected per pi session via `GIT_CONFIG_*` env by the project-local `.pi/extensions/session-provenance.ts` extension; commits outside pi sessions rooted in this repo are unformatted and unstamped, and during such a session a commit in a foreign repo bypasses that repo's own hooks (ours no-op via self-scope). See [ADR-0008](adr/0008-commit-session-provenance.md).

## How a session starts

1. Optionally run `mise trust` and `mise install` to use the pinned tool versions, or use tools already on `PATH` via `WORKSPACE_PROVIDER=path`; provider behavior is in the [tool resolution guide](guides/tool-resolution.md). Either way, run `npm ci` once before first launch: the subagent A2A extensions import from the root `node_modules`, so launching without it leaves them failing to load (see [Get started](../README.md#get-started)).
2. The launcher adds `bin/` to `PATH`, points Zellij to `zellij/` for configuration, and (under the mise provider) re-execs itself through `mise exec` so panes resolve the pinned tools.
3. The home layout opens the selected agent pane (next to a shell pane) in the workspace root; new project tabs open it in a selected project directory. With the default `AGENT=pi`, Pi uses the shared `pi/` agent home. Layout start behavior and session options are in [`zellij/README.md`](../zellij/README.md).

For setup instructions, see [`README.md`](../README.md). For contribution conventions, see [`CONTRIBUTING.md`](../CONTRIBUTING.md).
