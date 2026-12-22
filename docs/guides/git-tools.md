# Git diff review

`bench diff` uses your Git pager, so the default diff view is whatever `git diff` uses: `less` unless you configure another pager. This guide explains the default and shows how to change it to another pager, Delta's TUI for example.

## Default diff view

`bench diff` delegates rendering to Git. It runs `git diff HEAD` and lets Git select the pager. When there is nothing to show, it prints `No changes.`

Git applies its normal pager rules: a pager only on a terminal, `LESS=FRX` when `LESS` is unset, and the configured pager from `GIT_PAGER`, `pager.diff`, or `core.pager`. `workspace-open` keeps the pane open by default, so the diff remains after the pager exits; `LESS` containing `X` keeps the content on screen.

`BENCH_PAGER` overrides the pager for one call (the `GIT_PAGER` mapping and its precedence are specified in [`docs/architecture.md`](../architecture.md)):

```sh
BENCH_PAGER=cat bench diff
BENCH_PAGER='less -R' bench diff
```

`BENCH_PAGER` and configured pagers are trusted shell fragments, like `$EDITOR`.

## Change the diff view globally

[Delta](https://github.com/dandavison/delta) is a common replacement for `less`. Install it, then fetch its theme definitions into your own Git config directory and configure your global Git config:

```sh
mkdir -p ~/.config/git
curl -fsSL https://raw.githubusercontent.com/dandavison/delta/master/themes.gitconfig -o ~/.config/git/delta-themes.gitconfig
git config --global include.path "$HOME/.config/git/delta-themes.gitconfig"
git config --global pager.diff 'delta --tui'
git config --global delta.features chameleon  # optional
git config --global delta.start-folded true   # optional
```

Re-running the `curl` line refreshes the themes file to the current upstream version. This changes `git diff` for every repository, not just `bench diff`. The themes file lives in your home Git config directory rather than this checkout, so moving or deleting the workspace does not break the include. To undo, restore or remove these keys from `~/.gitconfig`, and optionally delete `~/.config/git/delta-themes.gitconfig`.

Notes:

- Delta reads `~/.gitconfig` and the current repository's `.git/config`; it ignores `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_COUNT` overrides.
- In Delta TUI, press `T` to cycle themes. Chameleon enables side-by-side diffs, line numbers, and Nord syntax highlighting.
- The TUI can stage and perform other Git operations; it is not read-only.

## Malleability scorecard

| Customization | Where/how | Takes effect | Reload/restart? |
| --- | --- | --- | --- |
| Change the diff view globally | Global `pager.diff`, `include.path`, and `delta.features` | `git diff` and `bench diff` in all repositories | No |
| Change the theme in a session | Press `T` in Delta TUI | Current TUI session | No |
| Override the pager for one command | `BENCH_PAGER='...' bench diff` | That `bench diff` call | No |
