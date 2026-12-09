# Change how workspace tools are resolved

The workspace scripts run under a **provider** that decides where commands come from. [mise](https://mise.jdx.dev/) is the default and the only provider that pins versions, but it is optional. Each entry point resolves its own script path, so this works from any directory.

| Provider | Set it with | Behavior |
|---|---|---|
| mise (default) | `WORKSPACE_PROVIDER=mise` or unset | Activates `mise exec` for the pinned environment. Strict: if mise is unavailable, the workspace exits with a hint instead of falling back. |
| PATH | `WORKSPACE_PROVIDER=path` | Never invokes mise. Uses the commands already on your `PATH`. |

An unknown value exits 2.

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

| Situation | Result |
|---|---|
| `WORKSPACE_PROVIDER=mise`, mise not installed | Exit 127: "Install mise, or run with `WORKSPACE_PROVIDER=path`" |
| `WORKSPACE_PROVIDER=mise`, a required tool is not installed | Exit 127 naming the tool, with a `mise install` hint |
| `WORKSPACE_PROVIDER=path`, a required tool is missing | Exit 127 naming the tool |
| Invalid `WORKSPACE_PROVIDER` | Exit 2 |
| `bench doctor` with the mise provider unavailable or failing | Still runs, reports the mise binary if present, exits 0 unless scoped |

There is no silent fallback between providers. A working `PATH` setup is not used just because mise exists, and a broken mise install does not block `PATH` when you selected it.

## Environment of running panes

Provider and pager settings are read from the environment of the process that runs the command. Changing them outside a running Zellij session does not change panes that already started. Set them before launching, or export them in the pane.

Inside a workspace-launched session, `WORKSPACE_MISE_ACTIVE` marks that the pinned environment is already active. Activation is skipped to prevent a re-exec loop, so changing `PATH` inside that session does not re-activate the provider. Start a fresh invocation, or unset the guard, if you intentionally changed the tools.

## Other knobs

| Setting | Purpose |
|---|---|
| `BENCH_PAGER` | Full command string used to render `bench diff` output, for example `BENCH_PAGER=cat` or `BENCH_PAGER='delta --paging=never'`. Trusted shell fragment. A failing pager is reported; Git's status is returned when it succeeds. |
| `WORKSPACE_SURFACE` | Surface for `workspace-open`. Only `zellij` is implemented; anything else exits 2. |
| `WORKSPACE_MISE_ACTIVE` | Internal re-exec guard. Do not set it yourself. |

## Trust and limits

- Configured command strings (`BENCH_PAGER`, and later the picker) are trusted shell fragments, like `$EDITOR`. File names and selections are passed as arguments, not interpolated.
- Root discovery supports paths with spaces and directory symlinks. A symlinked script file is not followed; invoke the real path.
- The provider code is in [`bin/lib/workspace-env.sh`](../../bin/lib/workspace-env.sh). The surface is [`bin/workspace-open`](../../bin/workspace-open).

Run the regression suite with:

```sh
sh tests/portability.sh
sh tests/check.sh
```

## Malleability scorecard

| Customization | Where/how | Takes effect | Reload/restart? |
|---|---|---|---|
| Use pinned mise tools | Default, or `WORKSPACE_PROVIDER=mise` | Next workspace invocation | New process; existing panes keep their environment |
| Use your own tools | Install them on `PATH`, set `WORKSPACE_PROVIDER=path` | Next workspace invocation | New process |
| Change the diff renderer | `BENCH_PAGER='...'` for one invocation | That `bench diff` call | No |
| Change the surface | `WORKSPACE_SURFACE=zellij` (only supported value) | Next `workspace-open` call | No |
| Declare a command requirement | Header comment in the command file | Next `bench` dispatch | No |
| Diagnose resolution | `bench doctor [command]` | Immediately | No |
