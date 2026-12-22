# Agent Workspace

My malleable workspace for human+agent collaboration.

```mermaid
flowchart TD
    human["👷 Human"]

    subgraph surface["🎨 Malleable workspace surface"]
        direction LR
        home["🤖 Collaborator agent"]
        tasks@{ shape: st-rect, label: "🤖 Task agents" }
        harness(("Workspace tools & configuration"))

        home -->|"evolves"| harness
        harness -.->|"equips"| home
        harness -.->|"equips"| tasks
    end

    human -->|"prompts & steers "| surface
    surface -->|"prompts & alerts"| human
```

Read [`docs/philosophy.md`](./docs/philosophy.md) for the rationale; [`docs/architecture.md`](./docs/architecture.md) covers the technical setup. Terms are defined in [`docs/glossary.md`](./docs/glossary.md), and the target user personas and user stories are in [`docs/personas.md`](./docs/personas.md). The skill-versus-power customization map is in [`docs/malleability-slope.md`](./docs/malleability-slope.md).

## Demo

![Demo](./docs/demos/readme-edit.gif)

More demos in [`docs/demos`](./docs/demos/README.md).

## Get started

[`mise.toml`](./mise.toml) pins the tool versions. To use those pinned versions, run `mise trust`, then `mise run setup`: the setup task runs `mise install`, then a clean install of the Node dependencies with `npm ci` (required before launch, since the subagent A2A extensions import `@a2a-js/sdk` and `express` from the root `node_modules`). Then start the workspace with `./agent-workspace`. If you use tools you installed yourself instead, put them on `PATH`, run `npm ci` once, and start with `WORKSPACE_PROVIDER=path ./agent-workspace`; see the [tool resolution guide](./docs/guides/tool-resolution.md) for provider behavior. Formatting uses oxfmt, installed as a devDependency by `npm ci` (see [`.oxfmtrc.json`](./.oxfmtrc.json)): Markdown prose is kept unwrapped (`proseWrap: "never"`), JSON and HTML written by other tools are ignored, and you format or verify the tree with `mise run format` or `mise run format:check`.

## Workspace map

- [`pi/`](./pi/README.md) — Pi agent directory (instructions, settings, extensions); `.pi/` beside it is the project-local counterpart that loads only in trusted sessions rooted here. See the [two-directory table](./pi/README.md#two-pi-directories).
- [`zellij/`](./zellij/README.md) — Zellij configuration, layouts, and helper scripts.
- `bin/` — workspace CLI tools; see the command reference below.
- `scripts/` — standalone helper tools, each documented by its own `--help`.
- `agent-workspace` — sets the workspace environment and starts the `Agent` layout; see [`zellij/`](./zellij/README.md) for layouts and session options.

## Entry points

Two human layers; everything else is implementation invoked by path from them or from CI, not a surface to memorize.

| Layer | Invoke | Purpose |
| --- | --- | --- |
| Enter (L0) | `./agent-workspace` (first run: `mise run setup`) | Start the workspace: Zellij `Agent` layout in the selected agent, pinned tools ready |
| Operate (L1) | `bench …` and the mise tasks (`mise tasks ls` lists them and their purposes) | Day-to-day workspace operations: commands, checks, formatting, updates |
| Implementation | `scripts/`, `tests/*.sh`, library files | Invoked by path from the layers above or from CI; learn these only when changing them |

## Commands

| Command | Description |
| --- | --- |
| `bench` | Pick a command interactively, or list commands when no interactive terminal is available. |
| `bench --help` | List commands and their descriptions. |
| `bench edit [file]` | Open a file in a floating pane, or pick one with `fzf` when no file is given. |
| `bench diff` | Review a Git diff in a floating pane using your configured pager. |
| `bench doctor [command]` | Report tool resolution and per-command requirements. |
| `bench agents [--json]` | List launched subagent instances (observation only). |

Commands are executable files in [`bin/bench-commands/`](./bin/bench-commands/). Add an executable file there to add a command; names start with a letter or digit and use only letters, numbers, `_`, or `-`. Put a one-line description comment on the second line (after the shebang) so the picker and help output can explain the command; see the [bench commands guide](./docs/guides/bench-commands.md) for the per-language comment syntax. The dispatcher passes arguments, standard streams, and exit status through.

See the [Git tools guide](./docs/guides/git-tools.md) for pager configuration and Delta theme details.

## Customize

To change the agent harness (defaults to `pi`), set `$AGENT` to choose the agent command (for example, `AGENT='my-agent --resume' ./agent-workspace`); see [`docs/architecture.md`](./docs/architecture.md) for how the value is parsed. Pi-specific configuration under `pi/` is only used by Pi; another agent can use its own configuration.

For more advanced customizations, use the task-oriented [customization guides](./docs/guides/).

## TODO

Issues or planned tasks are tracked in [`TODO.md`](./TODO.md).
