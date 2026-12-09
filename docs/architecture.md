# Architecture

This workspace combines a pinned CLI toolchain, Pi agent configuration, workspace commands, and a Zellij session layout. `./agent-workspace` connects them so the tools and configuration are available from both the workspace home and project tabs.

## Components

- **Workspace launcher and toolchain**: `agent-workspace` resolves the workspace root and a tool provider. `WORKSPACE_PROVIDER=mise` (the default) activates the pinned environment with `mise exec`; `WORKSPACE_PROVIDER=path` uses commands already on `PATH`. There is no silent fallback between providers. The launcher exports the workspace environment used by Pi, Zellij, and the workspace commands.
- **Workspace primitives**: `bin/lib/workspace-env.sh` centralizes root discovery, provider resolution, and guarded activation. `bin/lib/bench-meta.sh` parses command header metadata. `bin/workspace-open` owns floating-pane creation and pane lifetime.
- **Agent command and Pi agent home** — the Zellij layouts call `bin/workspace-agent`, which runs the command in `AGENT` (default `pi`). `AGENT` may include whitespace-separated arguments but is not evaluated as shell syntax. When using Pi, `PI_CODING_AGENT_DIR` points it to `pi/`, which remains the same even when Pi's working directory changes. Other agents can use their own configuration. See [`pi/README.md`](../pi/README.md) for Pi-specific details.
- **Zellij configuration** — `zellij/` contains the session configuration, layouts, and project-directory picker. `ZELLIJ_CONFIG_DIR` points Zellij here. See [`zellij/README.md`](../zellij/README.md) for layout details.
- **Workspace commands**: `bin/` contains repo-level CLI commands. The launcher adds `bin/` to `PATH` for Zellij panes. The `bench` dispatcher runs executable command files from `bin/bench-commands/`, honoring their header requirements; file editing and Git diff review open in floating panes through `workspace-open`, and `bench diff` renders with its own pager instead of inheriting Git's. See [`README.md`](../README.md#commands) for the command reference.

## How a session starts

1. Optionally run `mise trust` and `mise install` to use the pinned tool versions; `./agent-workspace` also works without mise if the required commands are on `PATH`.
2. The launcher adds `bin/` to `PATH`, points Zellij to `zellij/` for configuration, and uses the mise-managed tool paths when all pinned tools are installed.
3. The home layout starts the selected agent in the workspace root. New project tabs start it in a selected project directory. With the default `AGENT=pi`, Pi uses the shared `pi/` agent home.

For setup instructions, see [`README.md`](../README.md). For contribution conventions, see [`CONTRIBUTING.md`](../CONTRIBUTING.md).
