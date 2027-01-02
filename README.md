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

[`mise.toml`](./mise.toml) pins the tool versions. To use those pinned versions, run `mise trust`, then `mise run setup`: the setup task runs `mise install`, then a clean install of the Node dependencies with `npm ci` (required before launch, since the shipped Pi extensions import `@a2a-js/sdk` and `express` from the root `node_modules`). Then start the workspace with `./agent-workspace`. If you use tools you installed yourself instead, put them on `PATH`, run `npm ci` once, and start with `WORKSPACE_PROVIDER=path ./agent-workspace`; see the [tool resolution guide](./docs/guides/tool-resolution.md) for provider behavior. Formatting uses oxfmt: format or verify the tree with `mise run format` or `mise run format:check` (configuration in [`.oxfmtrc.json`](./.oxfmtrc.json)).

## Entry points

Two human layers; everything else is implementation invoked by path from them or from CI, not a surface to memorize.

| Layer | Invoke | Purpose |
| --- | --- | --- |
| Enter | `./agent-workspace` (first run: `mise run setup`) | Start the workspace: Zellij `Agent` layout in the selected agent, pinned tools ready |
| Operate | `bench …` and the mise tasks (`mise tasks ls` lists them and their purposes) | Day-to-day workspace operations: commands, checks, formatting, updates |
| Implementation | `scripts/`, `tests/*.sh`, library files | Invoked by path from the layers above or from CI; learn these only when changing them |

## Workspace map

- [`pi/`](./pi/README.md) — Pi agent directory (instructions, settings, extensions); `.pi/` beside it is the project-local counterpart that loads only in trusted sessions rooted here. See the [two-directory table](./pi/README.md#two-pi-directories).
- [`zellij/`](./zellij/README.md) — Zellij configuration, layouts, and helper scripts.
- [`surfaces/`](./surfaces/README.md) — standalone malleable workspace surfaces; see [Surfaces](#surfaces) below.
- `bin/` — workspace CLI tools; see the command reference below.
- `scripts/` — standalone helper tools, each documented by its own `--help`.
- `agent-workspace` — sets the workspace environment and starts the `Agent` layout; see [`zellij/`](./zellij/README.md) for layouts and session options.

## Surfaces

Standalone surfaces live under [`surfaces/`](./surfaces/README.md), one per subdirectory, each with its own README:

### [Concept map](./surfaces/concept-map/README.md) — interactive HTML map of workspace concepts and their configuration. Regenerate it with `bench map` (see [Commands](#commands)); the generated HTML is gitignored output.

![Concept map with the architect agent selected, its dependency links drawn, and its definition in the inspector](./surfaces/concept-map/architect-selected.png)

### [SilverBullet](./surfaces/silverbullet/README.md) — highly malleable surface for human+agent collaboration. In this configuration, it's a [separate repo](https://github.com/chrisjaure/agent-memory/) for storing and presenting knowledge.

![TODO visualization](./surfaces/silverbullet/todos.png)

## Commands

| Command | Description |
| --- | --- |
| `bench` | Pick a command interactively, or list commands when no interactive terminal is available. |
| `bench --help` | List commands and their descriptions. |
| `bench edit [file]` | Edit a file in a floating pane, or choose one with fzf. |
| `bench diff` | Review the working-tree diff in a floating pane. |
| `bench doctor [command]` | Report tool resolution and per-command requirements. |
| `bench agents [--json]` | List launched subagent instances (observation only). |
| `bench agent <name> [pi args...]` | Launch a defined agent as a peer root session in this terminal. |
| `bench map [--out PATH] [--open] [--json]` | Generate the workspace concept map HTML, or print its graph as JSON. |

Commands are executable files in [`bin/bench-commands/`](./bin/bench-commands/); header mechanics are specified in [`docs/architecture.md`](./docs/architecture.md#components). To add one, follow the [bench commands guide](./docs/guides/bench-commands.md). Descriptions above mirror `bench --help` and are drift-checked against it in `tests/docs-check.sh`.

See the [Git tools guide](./docs/guides/git-tools.md) for pager configuration and Delta theme details.

## Customize

To change the agent harness (defaults to `pi`), set `$AGENT` to choose the agent command (for example, `AGENT='my-agent --resume' ./agent-workspace`); see [`docs/architecture.md`](./docs/architecture.md) for how the value is parsed. Pi-specific configuration under `pi/` is only used by Pi; another agent can use its own configuration.

For more advanced customizations, use the task-oriented [customization guides](./docs/guides/).

## TODO

Issues or planned tasks are tracked in the repo-local SilverBullet coordination space; [`TODO.md`](./TODO.md) is the pointer to that home.
