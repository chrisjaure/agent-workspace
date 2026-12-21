# Architecture

This workspace combines a pinned CLI toolchain, Pi agent configuration, workspace commands, and a Zellij session layout. `./agent-workspace` connects them so the tools and configuration are available from both the workspace home and project tabs.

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
- `executor.ts` adapts the engine to the SDK `AgentExecutor`: publishes task, artifact, and status events; failures carry a structured `data` part (`errorKind`, timeout stage) beside detail text.
- `server.ts` is the Express app: bearer auth, Agent Card, and the JSON-RPC handler over the in-memory task store.
- `client.ts` holds SDK client helpers (card fetch, text message building, reply/failure extraction). Dispatch, polling, cancel-on-abort, the overall deadline, and error-kind mapping policy live in `agent-tools.ts`.

Two SDK behaviors shape the client: the `cancelTask` RPC blocks until the task reaches a terminal state (the client races it with a 5s timeout under a fresh signal), and the SDK's generated request types require `tenant`/`metadata` fields. A second transport would replace the executor/server/client adapters and the dispatch policy in `agent-tools.ts`, reusing the job engine and the receiver's host-session wiring.

## How a session starts

1. Optionally run `mise trust` and `mise install` to use the pinned tool versions, or use tools already on `PATH` via `WORKSPACE_PROVIDER=path`; provider behavior is in the [tool resolution guide](guides/tool-resolution.md).
2. The launcher adds `bin/` to `PATH`, points Zellij to `zellij/` for configuration, and (under the mise provider) re-execs itself through `mise exec` so panes resolve the pinned tools.
3. The home layout opens the selected agent pane (next to a shell pane) in the workspace root; new project tabs open it in a selected project directory. With the default `AGENT=pi`, Pi uses the shared `pi/` agent home. Layout start behavior and session options are in [`zellij/README.md`](../zellij/README.md).

For setup instructions, see [`README.md`](../README.md). For contribution conventions, see [`CONTRIBUTING.md`](../CONTRIBUTING.md).
