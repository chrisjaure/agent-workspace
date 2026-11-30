# Pending Tasks

## 1: Better permission system -- 2026-11-27

After using it for a couple days, I found the current pi permission plugin to be more annoying than safe, with too many prompts and speed bumps. Probably a container would be the safest method as explained in [Run Pi in an isolated environment](https://docs.pi.dev/latest/containerization).

## 2: `bench` commands are not portable -- 2026-11-28

`bench` commands work only in the workspace directory with a `mise` install. Need to figure out how to use the workspace dependencies in any directory. I want to avoid a global install, but right now the temporary workaround I've used is `mise use -g <dep>`. Without it, I get an error from `mise` that a global version isn't set. 

## 3: Default `git diff` pager doesn't work with `bench diff` -- 2026-11-28

`git diff` exits when the diff is small, so opening it in a Zellij pane just closes right away because it uses `--close-on-exit`. Perhaps I should not rely on the configured `git diff` pager. The workspace pager also does not travel to other directories because it's locally configured. Need to find a way to set a sensible, self-contained default that can be overridden easily by the user.

## 4: Visualize customizations on a gentle slope of malleability -- 2026-11-29

Try to the different types of customizations that can be achieved with this workspace in a similar ways as [A gentle slope from user to creator](https://www.inkandswitch.com/essay/malleable-software/#a-gentle-slope-from-user-to-creator).

## 5: Teach in layers -- 2026-11-29

I want to expose the user to each layer successively so they can see why each layer is necessary for themselves and only proceed when they're ready. This will help them gain intellectual control over the system. I know this is vague. Needs more thought.
