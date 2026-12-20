# Create an agent

> [!NOTE]
> Experimental. This guide may change!

An agent definition in `agents/<name>.md` at the workspace root gives a recurring job its own model, tools, mode, and instructions. The launcher (`bench launch`) compiles the definition into Pi flags and runs it in a visible stacked pane; other agents reach it through `delegate_agent`. Definitions hold only the portable job shape. Project-specific conventions stay in that project's own `AGENTS.md`, which a launched agent still reads from its working directory.

## The trigger

Create an agent when you catch yourself setting up the same job for the third time: re-specifying the same tools or model, re-explaining the same background, or re-stating the same constraints (read-only, cite sources, never delegate) in session after session. The definition is where that repeated setup belongs.

First check the alternatives, which often fit better:

| Situation                                                                                                 | Put it in                                                                         |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A one-off task                                                                                            | The prompt for the current session; no definition                                 |
| Instructions the main session should follow                                                               | A skill (see [Customize Pi with skills](./pi-skills.md))                          |
| A role only one repository needs                                                                          | That repository's `AGENTS.md` or `.pi/` config; the repo defines its single agent |
| A sensitive change a human must supervise (for example permission policy)                                 | The supervised main session, or a skill; not an unattended agent                  |
| A recurring, scoped, checkable job with stable tool and model needs, usable from more than one repository | A new definition in `agents/` (this guide)                                        |

## Criteria

A candidate persona should pass all of these before you write a definition. They come from auditing past sessions for recurring work:

1. **Recurrence:** at least 3 distinct sessions contain the same task shape.
2. **Time spread:** those sessions span at least 2 distinct days, so one busy afternoon building a feature does not count as a recurring job.
3. **Repo spread or portability:** the evidence comes from at least 2 repositories, or the job shape is portable and the definition body contains zero conventions from a single repository. Worked example: a notes-vault curator failed this test. The draft and terminology rules it would encode belong to the `notes` repository, so they belong in `notes/AGENTS.md`, not in a workspace-root definition.
4. **Non-duplication:** the rules are not already stated in the global `AGENTS.md` or the target repository's `AGENTS.md`. A "docs writer" persona for this workspace failed here: its style rules already live in those files.
5. **Delegation fit:** tasks are scoped, the result can be checked without watching every step, and parallel or unattended execution is welcome. Work you co-design interactively in the main session is that session's job, not a persona's.

The existing definitions show the portable shapes: [`reviewer`](../../agents/reviewer.md) is persistent and read-only for code and document review; [`architect`](../../agents/architect.md) is ephemeral, read-only, and high-thinking, judging direction against whichever repository it is launched in.

## Create the definition

Create `agents/<name>.md`. The `name` must match the filename, and `model` is required; everything else has a default (`mode` defaults to `persistent`, and omitting `tools` gives the agent Pi's default tools).

```markdown
---
name: my-agent
description: One line the picker and calling agents see.
model: provider/model-id
mode: ephemeral
tools: [read, grep, find, ls]
---

Instructions appended to the agent's system prompt.
```

Optional fields: `thinking` (Pi thinking level), `skills` and `mcp` (declare the field, even empty, to scope what loads; undeclared means everything loads), `harness_override` (extra Pi CLI flags), and `max_turns` (a per-job turn budget; prefer thinking levels for effort control, since a hard turn cap the agent cannot see wastes completed work). See [`pi-permissions.md`](./pi-permissions.md) before granting `bash`: a declared tool is pre-approved in that agent's pane, and `bash` makes the depth-1 no-delegation boundary porous, because shell access can call the delegation endpoint directly.

## Check that it works

1. Run `bench launch my-agent --json --no-focus` from a trusted session. Unknown skills or MCP servers, a missing model, and invalid field values fail here with a specific message.
2. Open the pane and confirm the footer model and available tools match the definition.
3. List and stop instances with `bench agents` and `bench agents stop my-agent`. A definition edit is picked up on the next launch: the launcher detects the change and respawns the pane, resuming its previous transcript. [`delegate_agent`](../../pi/extensions/agent-tools.ts) callers see a new or renamed agent only after `/reload` or a new session, because the agent catalog is built when the extension loads.

For contract details and known limitations, see the [agent primitive POC notes](../agent-primitive-poc.md).

## Malleability scorecard

| Customization                              | Where/how                                                                   | Takes effect                                                                                 | Reload/restart?                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Create an agent                            | Add `agents/<name>.md`                                                      | Next `bench launch`; the picker and launcher read definitions at launch time                 | No reload for `bench launch`; `/reload` or a new session before `delegate_agent` callers see it in their catalog |
| Change an agent's model, tools, or prompts | Edit `agents/<name>.md`                                                     | Next launch detects the change (checksum) and respawns the pane, resuming the old transcript | Same catalog caveat if the name or description changes                                                           |
| Override the mode for one human launch     | `bench launch <name> --mode ephemeral`                                      | That launch only; the definition default is unchanged, and agents cannot override it         | No                                                                                                               |
| Remove an agent                            | Delete `agents/<name>.md`; `bench agents stop <name>` closes a running pane | The picker stops offering it at the next launch                                              | `/reload` or a new session for `delegate_agent` catalogs                                                         |
