# Workspace malleability: skill and power

This map explores customization paths across the workspace, inspired by [“A gentle slope from user to creator”](https://www.inkandswitch.com/essay/malleable-software/#a-gentle-slope-from-user-to-creator). It plots the **skill required** for a specific change against the **customization power** that change enables.

The values are qualitative estimates for this workspace, not measured quantities. Treat them as ordinal: a 6 is not twice a 3, and equal scores in different subsystems do not imply equal capabilities. The domain column matters because Pi, Zellij, Git, and the workspace command layer expose different kinds of control.

## Glossary

| Term | Source | Meaning in this workspace |
| --- | --- | --- |
| Skill required | MacLean | Tailoring skill only, not work-domain expertise. By domain skill, MacLean's worker ranks highest. |
| Tailoring power | MacLean | The range and control of changes a technique enables within its own domain. Equal power scores in different domains do not imply equal capability. |
| Slope | MacLean | A progression where each increment of power requires only a small increment of skill. A "gentle slope" is the design goal. |
| Cliff | Ink &amp; Switch usage | A jump in required skill before the next increment of power becomes usable, e.g. a separate build toolchain. |
| Plateau | MacLean Fig. 3 | The flattened top of the slope, where additional skill adds little tailoring power. |
| Technique | MacLean | A specific way of performing a customization. The unit plotted in the map below. |
| Action | This workspace | A concrete customization act labeled on the adapted slope figure (e.g. "Prompt collaborator", "Edit instructions"). Used like "technique" in the figure; whether actions group into distinct bands is open (see below). |
| Action band / level | HyperCard, adapted | Cumulative capability tiers named for actions, as in HyperCard's Browsing to Scripting. Reader-facing band names for this workspace are unresolved and not committed. |
| Folk | MacLean | Community roles by tailoring skill and relationship to others: **worker** (plains, wants work done), **tinkerer** (foothills, explores), **handyman** (foothills and peaks, bridges workers to programmers), **programmer** (peaks, understands the system, often inaccessible). Roles, not identities or species: one actor can occupy several and move between them. |
| Persona | This workspace | A target user profile defined by assumptions such as CLI fluency, programming ability, domain expertise, and motivation. Used to judge whether a cliff is acceptable. Not to be confused with folk: personas describe who we design for; folk describe tailoring roles anyone can occupy. Current target persona: the CLI-fluent workspace maintainer. Stretch persona: a broader knowledge worker, low in CLI fluency, expert in their domain. |
| Surface | This workspace | Where work and tailoring happen. Today: primarily the terminal and TUIs. TODO 5 proposes an additional malleable knowledge surface for persisting and exploring knowledge. |
| Harness | This workspace | The configured agent environment (instructions, tools, permissions, commands, surfaces) that equips agents to act. The collaborator can reshape it; task agents operate within it. |
| Collaborator agent | This workspace | The persistent home agent that converses with the human. It holds the handyman function (translating needs, observing use) and the programmer function (reshaping mechanisms) in one actor. |
| Task agent | This workspace | An ephemeral project/session agent that executes domain work within the equipped harness. Typically an expert worker or tinkerer in the project domain, not the workspace programmer. |

## Personas (target profiles)

Personas describe who we design for; folk describe tailoring roles anyone can occupy. A person in either persona can be a worker, tinkerer, handyman, or programmer in MacLean's sense. The persona only fixes the starting assumptions against which cliffs are judged.

| Persona | Assumptions | Acceptable cliffs | Slope work implied |
| --- | --- | --- | --- |
| Workspace maintainer (current target) | CLI-fluent; can edit files and scripts and learn programming mechanisms when motivated; domain expert in their own workflows; wants control and composability. | Terminal fluency as a disclosed entry gate. Upper cliffs (e.g. creating a Zellij plugin) may remain visible; not everyone needs to reach the top. | Keep the slope and cliffs visible in the map and figure. Smooth a cliff only when the maintainer actually hits it. |
| Broader knowledge worker (stretch) | Domain expert; low CLI fluency; no expectation of programming; wants to get work done, and to persist and explore knowledge, through agents and surfaces. | The terminal entry gate is not acceptable as a requirement. Direct programming is not an expected path. | Bridge the gate rather than require crossing it: the collaborator agent crosses the terminal and programming mechanisms on the worker's behalf through conversation, ideally teaching in layers (TODO 3) so the bridge stays inspectable. A malleable knowledge surface (TODO 5, use cases and constraints to be defined) could remove the gate by providing non-terminal direct manipulation. Both bridges are unexplored; trust, visibility, and what the worker still needs to understand are open questions. |

## Source material

### MacLean et al., "User-Tailorable Systems" (CHI 1990)

Allan MacLean and collaborators at Xerox EuroPARC proposed plotting tailoring techniques by the skill they require against the tailoring power they enable. In their mountain analogy, some systems present a steep incline just to understand the available parameters, followed by a vertical cliff before programming becomes usable. Their design goal for a "gentle slope" is that each increment of power should require only a small increment of learning. Their Buttons system demonstrated this with techniques ranging from moving buttons and changing labels or colors, through editing variable values and building simple user interfaces, to writing Lisp programs only as a last resort.

The same paper populates the mountain with people: the **worker**, who lives on the plains, wants to get work done, and has no expectation of tailoring the system; the **tinkerer**, on the foothills, who enjoys exploring it without fully understanding it; the **handyman**, sure-footed on both foothills and peaks, who works alongside workers and bridges their immediate needs to programmers; and the **programmer**, on the peaks, who understands the system inside out but is often inaccessible. These are roles in a community, not classes of tasks. The paper also warns that the skill axis is tailoring skill only: by work-domain skill, the worker ranks highest. Two routes to a gentler slope follow: make tailoring mechanisms accessible, and treat tailoring as a community effort in which the roles intermix and communicate. The handyman's work included observing how Buttons evolved in use and interviewing the workers using them.

Source: [MacLean et al., CHI 1990](https://dl.acm.org/doi/10.1145/97243.97271).

Recreation of their Figure 3 as SVG (compare the [original scan](https://www.inkandswitch.com/essay/malleable-software/maclean-slope.png)):

![MacLean Figure 3 recreated as SVG: a smooth slope rising to a plateau, techniques labeled along it from Move Around Screen to Lisp Programming, and the folk (Worker, Tinkerer, Handyman, Programmer) stacked at their heights](maclean-slope.svg)

### HyperCard user levels (1987)

HyperCard governed capability through a user-selected level from 1 to 5. Each level included the capabilities below it and revealed additional tools; menus stayed out of sight until the level exposed them. The levels are named for actions: **Browsing** (read-only), **Typing** (text editing), **Painting** (graphic editing), **Authoring** (creating buttons and linking cards), and **Scripting** (programming in HyperTalk). Because levels restrict what can be touched at any time, they act as guardrails that let users explore safely. The names describe available actions and visible tools, not kinds of people.

Sources: [HyperCard Center, "user level"](http://hypercard.center/HelpExtras/Glossary/user-level); [Ink & Switch, "Malleable software"](https://www.inkandswitch.com/essay/malleable-software/#a-gentle-slope-from-user-to-creator).

### Ink & Switch synthesis (2025)

["Malleable software"](https://www.inkandswitch.com/essay/malleable-software/#a-gentle-slope-from-user-to-creator) reproduces MacLean's chart and combines both patterns above: techniques plotted on skill and power axes, where a cliff marks a jump in required skill, and explicit modes like HyperCard's levels. Spreadsheets serve as the positive example, because the full editor is in place and deeper customization (formatting, formulas, new cells) is a smooth continuation of ordinary use. The essay also treats smoothing a cliff as a design task (for example, styling tools, macros, and user scripts between installing a browser extension and building one), notes that not everyone needs to reach the top of a slope, and emphasizes collaboration between people at different skill levels.

## Tentative mapping to this workspace (discussion notes, not decisions)

- **Techniques, not people, are plotted.** Individual customization paths (the map below) correspond to MacLean's techniques. Personas and action levels are overlays with different jobs: personas name who typically acts and who bridges upward; action levels name what surfaces are available to touch.
- **Collaborator agent: handyman and programmer collapsed.** The home collaborator both translates the human's needs into workspace changes and can reshape the mechanisms themselves. The workspace diagram already encodes this asymmetry: the home agent evolves the harness, and the harness equips the home and task agents.
- **Human: worker and occasional tinkerer.** The human is the domain expert and owner, with the lowest expectation of tailoring by default, but may tinker or take the programmer function when learning or writing a mechanism.
- **Project/task agents: expert workers and tinkerers in the domain.** Programming a project's features is domain work, not the workspace programmer role. Task agents operate within the equipped harness rather than reshaping the workspace slope.
- **Roles attach to tasks and sessions, not identities.** The collaborator is a worker when answering, a handyman when translating a need, and a programmer when writing a mechanism. The same flexibility applies to the human.
- **Handyman observation has an analogue here.** Reviewing worker-agent transcripts can surface friction in use, much as MacLean's handyman observed Buttons in use. It complements, rather than replaces, asking the human.
- **Open questions.** The names and distinctness of reader-facing action bands are unresolved. Whether the final visual is a scatter, bands, per-subsystem lanes, or a hybrid is undecided. Restricting harness writes to the collaborator was discussed for security reasons but is not committed.

### Slope sketches (tentative)

Workspace adaptation: MacLean's folk labels and positions are unchanged; only the technique labels along the curve are replaced with workspace actions.

![Cleaned workspace-actions slope: original MacLean folk stack unchanged, workspace actions labeled along the curve from choosing a theme or setting to creating a Zellij plugin](malleability-slope-workspace-actions.svg)

## Score anchors

| Score | Skill required | Customization power |
|---:|---|---|
| 1 | Use a familiar interface or make a straightforward text change. | Choose among existing options. |
| 5 | Understand a subsystem's configuration or scripting conventions. | Substantially tailor an existing workflow. |
| 10 | Use specialized programming APIs or a build toolchain. | Implement new behavior within a subsystem. |

Power describes the range and control of changes a technique enables in its own domain. It does not measure importance, safety, or how much a single change affects someone's daily experience. For example, Pi instructions can influence many interactions but remain soft guidance; permission rules provide narrower, more deterministic controls.

Skill is the knowledge needed to make the particular change intentionally. Some skills are domain-specific, such as knowing another agent's conventions. The scores assume the current target persona (see Glossary): a CLI-fluent workspace maintainer with access to the workspace and its documentation. Terminal fluency (opening a shell, navigating paths, editing text files) is an entry gate before score 1, not plotted as a point. For that persona the gate is an accepted, disclosed prerequisite. For the stretch persona (a broader knowledge worker with low CLI fluency), the same gate is a cliff at the start of the slope (see "Reading the cliff").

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

**Entry cliff: terminal fluency.** Before any plotted point, the workspace assumes comfort with a terminal: opening a shell, navigating paths, and editing text files. Nearly every low-end action, from setting `AGENT` to editing `pi/AGENTS.md`, presupposes it. For the current target persona this is an acceptable, disclosed entry requirement. For the stretch persona it is a cliff at the beginning of the slope. Two bridges are conceivable, neither yet explored in detail: the collaborator agent can cross the terminal on the worker's behalf through conversation (the handyman-plus-programmer access path), and a malleable knowledge surface (TODO 5) could eventually remove the gate by giving direct manipulation a non-terminal surface, whose own slope would then begin.

The Zellij-specific progression is **ZK** (editing built-in configuration) → **PP** (editing the project-picker script) → **ZP** (creating a plugin). The jump from **PP** to **ZP** is the cliff: it requires a separate build toolchain, and plugin changes cannot be applied to existing sessions. The workspace's [philosophy](philosophy.md) identifies this break from modifying the system in context. The plotted points leave that gap visible rather than smoothing it into a gradual progression.

**AA** is an off-trend point: adapting an unfamiliar agent can require substantial agent-specific expertise without increasing the workspace's customization power. Selecting a preconfigured agent (**AG**) is a separate, much lower-skill change.

The Pi extension (**PE**) is another high-skill, high-power point, but it is specific to Pi and is not a prerequisite for creating a Zellij plugin. The chart does not imply a cumulative learning sequence across subsystems.

## Evidence and scope

This map combines the customization paths in the [workspace guides](guides/README.md) with other existing configuration and extension surfaces. Representative sources include [`pi/settings.json`](../pi/settings.json), [`pi/AGENTS.md`](../pi/AGENTS.md), [`pi/extensions/edit.ts`](../pi/extensions/edit.ts), [`zellij/config.kdl`](../zellij/config.kdl), [`zellij/layouts/Agent.kdl`](../zellij/layouts/Agent.kdl), [`zellij/scripts/pick-cwd.sh`](../zellij/scripts/pick-cwd.sh), [`bin/workspace-agent`](../bin/workspace-agent), and [`mise.toml`](../mise.toml).

The map describes this workspace's current customization surfaces. It is not an exhaustive inventory of every capability in Pi, Zellij, Git, or the other bundled tools. Scores are qualitative judgments for comparing these examples, not universal skill ratings.
