# Zellij Configuration

From the workspace root, run `./agent-workspace`. The launcher opens the `Agent` layout unless the arguments already pick a layout. Arguments before `--` are passed to `zellij`; arguments after `--` go to every `workspace-agent` pane (see [architecture](../docs/architecture.md#components)). To create a separate, named session, run `./agent-workspace --session NAME --new-session-with-layout Agent [-- agent arguments...]`; if the name is already in use, `zellij` reports the collision.

## Layouts

- `layouts/Agent.kdl` is the workspace home base. It opens a shell pane in the workspace root next to the agent pane, which starts suspended: focus it and press Enter to run the agent.
- `layouts/AgentTab.kdl` opens Pi and a shell side by side in a selected project directory; unlike the home agent pane, this one starts immediately.
- `scripts/pick-cwd.sh` lists top-level, non-hidden directories in `$HOME` for new project tabs.

The `Agent` layout's new-tab template uses POSIX `sh` to run the picker and opens `AgentTab` at the selected directory. Pi uses the workspace agent directory in those project tabs too (see the [two-directory table](../pi/README.md#two-pi-directories)).

## Editing

- Change pane commands or split sizes in `layouts/Agent.kdl` and `layouts/AgentTab.kdl`, or settings in `config.kdl`: restart the Zellij session to load layout/configuration changes.
- Change candidate project directories or the preview in `scripts/pick-cwd.sh`: no restart needed; the picker script runs fresh for each new tab, so the next new tab uses the edited version.
