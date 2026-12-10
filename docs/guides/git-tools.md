# Git diff review

Use this guide to customize the diff view used by `bench diff`—for example, to use Delta's TUI with a different theme or collapse files on launch, without changing settings for every repository. It covers clone-local setup and one-off or user-global alternatives.

## Configure this clone

The Delta theme collection is at [`delta/themes.gitconfig`](../../delta/themes.gitconfig). Run this from the repository to include it and configure Chameleon (or other themes), the local diff pager, and folded TUI files:

```sh
git config --local --replace-all include.path ../delta/themes.gitconfig '^\.\./delta/themes\.gitconfig$'
git config --local delta.features chameleon
git config --local pager.diff 'delta --tui'
git config --local delta.start-folded true
```

The include path is relative to `.git/config`; the pattern makes this safe to rerun without duplicating the entry or replacing other includes. These settings live in this clone's uncommitted `.git/config` and take effect on the next Git/Delta invocation. In Delta TUI, press `T` to cycle themes. Chameleon enables side-by-side diffs, line numbers, and Nord syntax highlighting. The TUI can also stage and perform other Git operations; it is not read-only.

## Other scopes

To try Delta TUI for one diff without saving a pager setting:

```sh
git -c pager.diff='delta --tui' diff HEAD
```

To use it as the pager across all repositories for your user:

```sh
git config --global pager.diff 'delta --tui'
```

A global pager setting does not make this clone's theme include or Chameleon selection global; configure those globally too if you want them in other repositories. Restore any previous global pager value to undo the change.

## Use the workspace Delta theme in every repository

The Delta theme collection and feature selection in this workspace live in this clone's `.git/config`, so they do not travel to other repositories on their own. Delta reads `~/.gitconfig` and the current repository's `.git/config`; it ignores `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_COUNT` overrides.

To apply the workspace theme everywhere, include the theme file and activate the feature in your global config:

```sh
git config --global include.path "$PWD/delta/themes.gitconfig"
git config --global delta.features chameleon
```

The include stores an absolute path, so update it if the workspace moves. If you already have global Delta features, add `chameleon` to the existing value instead of replacing it. Remove the entries from `~/.gitconfig` to undo.

## `bench diff` rendering

`bench diff` delegates rendering to Git. It runs `git diff HEAD`, or a diff against the empty tree when `HEAD` is unborn, and lets Git select the pager. `BENCH_PAGER` is exported as `GIT_PAGER`, so it takes precedence over `pager.diff` and `core.pager`. When there is nothing to show, it prints `No changes.`

Git applies its normal pager rules: a pager only on a terminal, `LESS=FRX` when `LESS` is unset, and the configured pager from `GIT_PAGER`, `pager.diff`, or `core.pager`. `workspace-open` keeps the pane open by default, so the diff remains after the pager exits; `LESS` containing `X` keeps the content on screen.

```sh
BENCH_PAGER=cat bench diff
BENCH_PAGER='delta --paging=never' bench diff
```

`BENCH_PAGER` and configured pagers are trusted shell fragments, like `$EDITOR`.

## Malleability scorecard

| Customization | Where/how | Takes effect | Reload/restart? |
|---|---|---|---|
| Configure this clone's theme, pager, and folded TUI | Local `.git/config`; use the setup block above. | Subsequent Git/Delta invocations in this clone. | No |
| Try Delta TUI for one diff | One-off Git pager override above, or the workspace command reference in [`README.md`](../../README.md#commands). | That invocation only; no persistent change for the one-off form. | No |
| Use Delta TUI across repositories | User-global `pager.diff` setting above; add theme settings globally too if desired. | `git diff` in repositories for your user. | No; restore previous global values to undo. |
| Change the active theme | Press `T` in Delta TUI. | Current TUI session. | No |
| Use the workspace Delta theme everywhere | Global `include.path` plus `delta.features` | All Delta invocations | No |
| Choose the `bench diff` renderer | `BENCH_PAGER='...'` for one invocation | That `bench diff` call | No |
