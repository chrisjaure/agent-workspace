# Change how workspace tools are resolved

The workspace scripts run under a **provider** that decides where commands come from. [mise](https://mise.jdx.dev/) is the default and the only provider that pins versions, but it is optional. Each entry point resolves its own script path, so this works from any directory.

| Provider       | Set it with                        | Behavior                                                      |
| -------------- | ---------------------------------- | ------------------------------------------------------------- |
| mise (default) | `WORKSPACE_PROVIDER=mise` or unset | Activates `mise exec` for the pinned environment.             |
| PATH           | `WORKSPACE_PROVIDER=path`          | Never invokes mise. Uses the commands already on your `PATH`. |

## Use tools you installed yourself

1. Install the commands the workspace needs with your package manager, asdf, nix, or by hand. The pinned inventory is in [`mise.toml`](../../mise.toml); individual commands also declare their needs in their header (see [Add a `bench` command](./bench-commands.md)).
2. Start the workspace with the PATH provider:

   ```sh
   WORKSPACE_PROVIDER=path ./agent-workspace
   ```

3. Diagnose what resolved:

   ```sh
   WORKSPACE_PROVIDER=path bench doctor
   WORKSPACE_PROVIDER=path bench doctor diff
   ```

`bench doctor` reports the provider, whether mise is available, and each command's required and optional tools. It never activates the provider, so it always resolves from the current `PATH`; run `mise exec -- bench doctor` to inspect the pinned environment. Unscoped doctor reports only. Scoped doctor exits 127 when that command's required tools are missing.

## Failure behavior

Provider failure behavior (no silent fallback, exit codes) is specified in [`docs/architecture.md`](../architecture.md), which is canonical for provider contracts; this guide covers setting providers up and diagnosing them. `bench doctor` still runs when the mise provider is unavailable or failing, and reports the mise binary if present.

## Environment of running panes

Provider settings are read from the environment of the process that runs the command. Changing them outside a running Zellij session does not change panes that already started. Set them before launching, or export them in the pane.

## Trust and limits

- Root discovery supports paths with spaces and directory symlinks. A symlinked script file is not followed; invoke the real path.

## Malleability scorecard

| Customization                 | Where/how                                             | Takes effect              | Reload/restart?                                    |
| ----------------------------- | ----------------------------------------------------- | ------------------------- | -------------------------------------------------- |
| Use pinned mise tools         | Default, or `WORKSPACE_PROVIDER=mise`                 | Next workspace invocation | New process; existing panes keep their environment |
| Use your own tools            | Install them on `PATH`, set `WORKSPACE_PROVIDER=path` | Next workspace invocation | New process                                        |
| Declare a command requirement | Header comment in the command file                    | Next `bench` dispatch     | No                                                 |
| Diagnose resolution           | `bench doctor [command]`                              | Immediately               | No                                                 |
