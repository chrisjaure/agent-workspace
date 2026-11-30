# Workspace malleability: skill and power

This map explores customization paths across the workspace, inspired by [“A gentle slope from user to creator”](https://www.inkandswitch.com/essay/malleable-software/#a-gentle-slope-from-user-to-creator). It plots the **skill required** for a specific change against the **customization power** that change enables.

The values are qualitative estimates for this workspace, not measured quantities. Treat them as ordinal: a 6 is not twice a 3, and equal scores in different subsystems do not imply equal capabilities. The domain column matters because Pi, Zellij, Git, and the workspace command layer expose different kinds of control.

## Score anchors

| Score | Skill required | Customization power |
|---:|---|---|
| 1 | Use a familiar interface or make a straightforward text change. | Choose among existing options. |
| 5 | Understand a subsystem's configuration or scripting conventions. | Substantially tailor an existing workflow. |
| 10 | Use specialized programming APIs or a build toolchain. | Implement new behavior within a subsystem. |

Power describes the range and control of changes a technique enables in its own domain. It does not measure importance, safety, or how much a single change affects someone's daily experience. For example, Pi instructions can influence many interactions but remain soft guidance; permission rules provide narrower, more deterministic controls.

Skill is the knowledge needed to make the particular change intentionally. Some skills are domain-specific, such as knowing another agent's conventions. The scores assume the user has access to the workspace and its documentation.

## Current workspace map

The chart uses a shared coordinate system. Points from different subsystems are labeled rather than treated as rungs in one cumulative course. The placements are hypotheses to review.

```text
Skill required
10 |  .   .   .   .   .   .   .   .   .  ZP
 9 |  .   .   .   .   .   .   .   .   .   .
 8 |  .   .   .   AA   .   .   .  PE   .   .
 7 |  .   .   .   .   .   .   .   .   .   .
 6 |  .   .   .   .  PP  BC   .   .   .   .
 5 |  .   .  CT   .   .   .  PR   .   .   .
 4 |  .   .  MV  GC  ZK  SK   .   .   .   .
 3 |  .   .  PS   .   .   .   .   .   .   .
 2 |  . GO/AG .  PI   .   .   .   .   .   .
 1 |  TH   .   .   .   .   .   .   .   .   .
    +------------------------------------------
      1   2   3   4   5   6   7   8   9  10  Customization power
```

| ID | Domain | Customization | Skill required | Skill | Customization power | Power |
|---|---|---|---|---:|---|---:|
| TH | Pi | Choose an available theme in `/settings` | Navigate Pi's settings and recognize the available theme choices. | 1 | Choose among existing appearance presets. | 1 |
| GO | Git | Try a pager for one Git invocation | Run a shell command and understand that `git -c` applies the override to that invocation. | 2 | Change how one Git command presents its output. | 2 |
| AG | Workspace | Select an already-configured alternate agent | Set `AGENT` and know the alternate command is installed and executable. | 2 | Select which existing agent command the launcher runs. | 2 |
| PI | Pi | Edit `pi/AGENTS.md` | Write clear Markdown instructions and examples; understand that instructions steer behavior but do not enforce tool permissions. | 2 | Steer Pi's behavior through natural-language guidance. | 4 |
| PS | Pi | Change a Pi setting, such as the default model | Edit valid JSON and understand the effect of the particular setting. | 3 | Tune exposed Pi defaults without adding new mechanisms. | 3 |
| MV | Toolchain | Change a pinned tool in `mise.toml` | Understand tool/version declarations, installation, and compatibility with the workspace. | 4 | Choose which tool versions and optional tools the workspace provides. | 3 |
| GC | Git | Configure the pager or theme for a clone or user | Use `git config`, distinguish local from global scope, and understand how to restore or verify a setting. | 4 | Set pager and theme behavior for Git invocations at a chosen scope. | 4 |
| ZK | Zellij | Change a theme, layout, keybinding, or built-in interaction setting | Read KDL and understand themes, panes, tabs, keybinding modes, and relevant reload or restart behavior. | 4 | Reshape appearance and session behavior using Zellij's existing configuration controls. | 5 |
| SK | Pi | Create a reusable Pi skill | Write valid skill frontmatter and task instructions; understand discovery and how to test or reload a skill. | 4 | Add reusable, task-triggered guidance to Pi. | 6 |
| CT | Pi | Add a custom Pi theme | Edit JSON that follows Pi's theme format and understand theme discovery and activation. | 5 | Define appearance within Pi without changing its behavior. | 3 |
| PR | Pi permissions | Change permission rules | Understand the `allow`, `ask`, and `deny` decisions, rule scope, project trust, and reload behavior. | 5 | Define deterministic tool-action boundaries for the configured scope. | 7 |
| PP | Zellij | Customize the project picker | Read POSIX shell and the `fzf` pipeline; understand path filtering, quoting, previews, and cancellation. | 6 | Change how projects are discovered and selected for new tabs. | 5 |
| BC | Workspace commands | Add a `bench` command | Write a shell script, handle arguments and exit status, follow the command conventions, and review executable code before running it. | 6 | Compose existing tools into a reusable workspace command. | 6 |
| AA | Workspace / agent | Adapt the workspace to an unfamiliar agent | Learn that agent's invocation, configuration, tools, and working-directory conventions; decide how workspace instructions and controls translate. The exact prerequisites depend on the agent. | 8 | Primarily port existing workflows to another agent; this may restore baseline capability without adding new workspace capabilities. | 4 |
| PE | Pi | Write a custom Pi extension command | Know TypeScript and Pi's extension API, including command registration, callbacks, session/UI context, and error handling. | 8 | Add custom commands or interactions within Pi. | 8 |
| ZP | Zellij | Create a custom Zellij plugin | Learn the plugin API and its separate build toolchain; understand how Zellij loads plugins and the limits on applying changes to existing sessions. | 10 | Implement behavior beyond Zellij's built-in configuration and layouts. | 10 |

### Reading the cliff

The Zellij-specific progression is **ZK** (editing built-in configuration) → **PP** (editing the project-picker script) → **ZP** (creating a plugin). The jump from **PP** to **ZP** is the cliff: it requires a separate build toolchain, and plugin changes cannot be applied to existing sessions. The workspace's [philosophy](philosophy.md) identifies this break from modifying the system in context. The plotted points leave that gap visible rather than smoothing it into a gradual progression.

**AA** is an off-trend point: adapting an unfamiliar agent can require substantial agent-specific expertise without increasing the workspace's customization power. Selecting a preconfigured agent (**AG**) is a separate, much lower-skill change.

The Pi extension (**PE**) is another high-skill, high-power point, but it is specific to Pi and is not a prerequisite for creating a Zellij plugin. The chart does not imply a cumulative learning sequence across subsystems.

## Evidence and scope

This map combines the customization paths in the [workspace guides](guides/README.md) with other existing configuration and extension surfaces. Representative sources include [`pi/settings.json`](../pi/settings.json), [`pi/AGENTS.md`](../pi/AGENTS.md), [`pi/extensions/edit.ts`](../pi/extensions/edit.ts), [`zellij/config.kdl`](../zellij/config.kdl), [`zellij/layouts/Agent.kdl`](../zellij/layouts/Agent.kdl), [`zellij/scripts/pick-cwd.sh`](../zellij/scripts/pick-cwd.sh), [`bin/workspace-agent`](../bin/workspace-agent), and [`mise.toml`](../mise.toml).

The map describes this workspace's current customization surfaces. It is not an exhaustive inventory of every capability in Pi, Zellij, Git, or the other bundled tools. Scores are qualitative judgments for comparing these examples, not universal skill ratings.
