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

[`mise.toml`](./mise.toml) pins the tool versions. To use those pinned versions, run `mise trust`, then `mise run setup`: the setup task runs `mise install`, then a clean install of the Pi extension dependencies with `npm ci --prefix pi` (required before launch, since the subagent A2A extensions import `@a2a-js/sdk` and `express` from `pi/node_modules`). Then start the workspace with `./agent-workspace` (add `--new-session NAME` to create a separately named Zellij session; see [`zellij/README.md`](./zellij/README.md)). If you use tools you installed yourself instead, put them on `PATH`, run `npm ci --prefix pi` once, and start with `WORKSPACE_PROVIDER=path ./agent-workspace`. There is no silent fallback between the two providers; see the [tool resolution guide](./docs/guides/tool-resolution.md). Markdown is kept unwrapped by dprint (see [`dprint.json`](./dprint.json)); dprint is a lazy tool, so install it with `mise install --include-lazy`, then format with `mise exec -- dprint fmt` or verify with `mise exec -- dprint check`.

## Workspace map

- [`pi/`](./pi/README.md) — Pi agent directory, instructions, settings, and extensions.
- [`zellij/`](./zellij/README.md) — Zellij configuration, layouts, and helper scripts.
- `bin/` — workspace CLI tools; see the command reference below.
- `scripts/` — standalone helper tools (`session-clean`, `demo-record`); see [Scripts](#scripts) below.
- `agent-workspace` — sets the workspace environment and starts the `Agent` layout (the home agent pane starts suspended; press Enter in it to run the agent).

## Commands

| Command                  | Description                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| `bench`                  | Pick a command interactively, or list commands when no interactive terminal is available. |
| `bench --help`           | List commands and their descriptions.                                                     |
| `bench edit [file]`      | Open a file in a floating pane, or pick one with `fzf` when no file is given.             |
| `bench diff`             | Review a Git diff in a floating pane using your configured pager.                         |
| `bench doctor [command]` | Report tool resolution and per-command requirements.                                      |
| `bench agents [--json]`  | List launched subagent instances (observation only).                                      |

Commands are executable files in [`bin/bench-commands/`](./bin/bench-commands/). Add an executable file there to add a command; names start with a letter or digit and use only letters, numbers, `_`, or `-`. Put a one-line description comment on the second line (after the shebang) so the picker and help output can explain the command: `# bench-description: ...` for shell commands, `// bench-description: ...` for Node commands. The dispatcher passes arguments, standard streams, and exit status through.

See the [Git tools guide](./docs/guides/git-tools.md) for pager configuration and Delta theme details.

## Scripts

- `scripts/session-clean INPUT.jsonl [OUTPUT.html]` — clean a Pi session export for sharing, then export it to HTML via Pi. The cleaner is fail-closed and blocks credential-shaped content; use it instead of a raw `/export` when the session contains decisions a reader should follow. Run `scripts/session-clean --help` for the full contract. (Committed examples live in [`sessions/`](./sessions/).)
- `scripts/demo-record` — record an interactive workspace session and render it as a GIF for inline sharing (for example, the demo above). See the [demo recording guide](./docs/demos/AGENTS.md); recorded output lands in [`docs/demos/`](./docs/demos/README.md).

## Customize

To change the agent harness (defaults to `pi`), set `$AGENT` to choose the agent command; it may include whitespace-separated arguments (for example, `AGENT='my-agent --resume' ./agent-workspace`). It is not evaluated as shell syntax; use a wrapper script if your agent needs complex arguments. Pi-specific configuration under `pi/` is only used by Pi; another agent can use its own configuration.

For more advanced customizations, use the task-oriented [customization guides](./docs/guides/).

## TODO

Issues or planned tasks are tracked in [`TODO.md`](./TODO.md).
