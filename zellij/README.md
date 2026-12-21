# Zellij Configuration

From the workspace root, run `./agent-workspace`. The launcher opens the `Agent` layout. To create a separate, named Zellij session instead of using the launcher's default session behavior, run `./agent-workspace --new-session NAME [zellij options...]`. Remaining arguments are passed to `zellij`; creation fails if the name is already in use.

## Layouts

- `layouts/Agent.kdl` is the workspace home base. It opens a shell pane in the workspace root next to the agent pane, which starts suspended: focus it and press Enter to run the agent.
- `layouts/AgentTab.kdl` opens Pi and a shell side by side in a selected project directory; unlike the home agent pane, this one starts immediately.
- `scripts/pick-cwd.sh` lists top-level, non-hidden directories in `$HOME` for new project tabs.

The `Agent` layout's new-tab template uses POSIX `sh` to run the picker and opens `AgentTab` at the selected directory. Pi inherits the workspace's `PI_CODING_AGENT_DIR` setting in those project tabs too.

## Editing

- Change pane commands or split sizes in `layouts/Agent.kdl` and `layouts/AgentTab.kdl`, or settings in `config.kdl`: restart the Zellij session to load layout/configuration changes.
- Change candidate project directories or the preview in `scripts/pick-cwd.sh`: no restart needed; the picker script runs fresh for each new tab, so the next new tab uses the edited version.
