# Create a subagent definition

> [!NOTE]
> Experimental. This guide may change!

An [agent definition](../glossary.md) in `agents/<name>/AGENT.md` at the workspace root gives a recurring job its own model, tools, and instructions. Subagents are reached through `talk_to_agent` from a root agent; the launcher (internal to that tool) compiles the definition into Pi flags and runs each delegation as a context-addressed subagent instance in a visible stacked pane. A human can also launch the same definition directly with `bench agent <name>`: it compiles to an attended peer root session in the current terminal, where the definition's model, instructions, and private skills apply but `subagent.tools`/`subagent.mcp` restrictions and the `subagent.max_turns` cap do not (attended sessions are not scoped or turn-capped the way delegations are). There is still no persistent persona pane: a fresh context is a fresh conversation, and passing a returned `agentId` is how a caller opts into continuity. Definitions hold only the portable job shape. Project-specific conventions stay in that project's own `AGENTS.md`, which a launched subagent still reads from its working directory.

## The trigger

Create a subagent definition when you catch yourself setting up the same job for the third time: re-specifying the same tools or model, re-explaining the same background, or re-stating the same constraints (read-only, cite sources, never delegate) in session after session. The definition is where that repeated setup belongs.

First check the alternatives, which often fit better:

| Situation | Put it in |
| --- | --- |
| A one-off task | The prompt for the current session; no definition |
| Instructions the main session should follow | A skill (see [Customize Pi with skills](./pi-skills.md)) |
| A role only one repository needs | That repository's `AGENTS.md` or `.pi/` config; the repo defines its single agent |
| A sensitive change a human must supervise (for example permission policy) | The supervised main session, or a skill; not an unattended subagent |
| A recurring, scoped, checkable job with stable tool and model needs, usable from more than one repository | A new definition in `agents/` (this guide) |

## Criteria

A candidate job should pass all of these before you write a definition. They come from auditing past sessions for recurring work:

1. **Recurrence:** at least 3 distinct sessions contain the same task shape.
2. **Time spread:** those sessions span at least 2 distinct days, so one busy afternoon building a feature does not count as a recurring job.
3. **Repo spread or portability:** the evidence comes from at least 2 repositories, or the job shape is portable and the definition body contains zero conventions from a single repository. Worked example: a notes-vault curator failed this test. The draft and terminology rules it would encode belong to the `notes` repository, so they belong in `notes/AGENTS.md`, not in a workspace-root definition.
4. **Non-duplication:** the rules are not already stated in the global `AGENTS.md` or the target repository's `AGENTS.md`. A "docs writer" job for this workspace failed here: its style rules already live in those files.
5. **Delegation fit:** tasks are scoped, the result can be checked without watching every step, and parallel or unattended execution is welcome. Work you co-design interactively in the main session is that session's job, not a subagent's.

The existing definitions under [`agents/`](../../agents/) show the portable shapes in use.

## Create the definition

Create `agents/<name>/AGENT.md`. The `name` must match the folder name, and `model` is required; everything else has a default (omitting `subagent.tools` gives the subagent Pi's default tools). There is no `mode` field: subagent lifecycle is always per-context, and `bench agent`'s root launch is a compile-time choice by that command, not a frontmatter field. The `subagent:` block is likewise a namespace for delegation-only guardrails, not a mode selector.

```markdown
---
name: my-agent
description: One line root agents see.
model: provider/model-id
subagent:
  tools: [read, grep, find, ls]
---

Instructions appended to the subagent's system prompt.
```

The frontmatter is YAML, so block lists and multiline scalars work as written. Top-level fields apply to both launch forms (delegation and `bench agent` root launch): `thinking` (Pi thinking level), `skills` (undeclared means discovered skills load), and `harness_override` (extra Pi CLI flags). The `subagent:` block holds delegation-only guardrails, applied only when another agent delegates via `talk_to_agent`: `tools`, `mcp`, and `max_turns` (a per-job turn budget; prefer thinking levels for effort control, since a hard turn cap the subagent cannot see wastes completed work). For `skills` and `subagent.tools` the rule is uniform: absent means default, `[]` means none (subject to the private-folder carve-outs below), and a list means only those. `subagent.mcp` is the exception: absent or `[]` both mean no MCP servers at all in a delegation, so listing `codemode` in `subagent.tools` alone grants no server; name each granted server in the list, and a list means only those servers. See [`pi-permissions.md`](./pi-permissions.md) before granting `bash`: a declared tool is pre-approved in that subagent's pane, and `bash` makes the depth-1 no-delegation boundary porous, because shell access can call the delegation endpoint directly. `codemode` is excluded unless listed in `subagent.tools`; listing it lets the subagent's scripts reach servers granted via `subagent.mcp:` whose tools use codemode exposure, while the delegation and tool-discovery exclusions stay unconditional. Exact `mcp__<server>__<tool>` entries in `subagent.tools` take precedence over the server grant for that server: no wildcard is appended for it, so only the listed tools are offered.

Agent-scoped skills live in the same folder: put standard skill definitions at `agents/<name>/skills/<skill>/SKILL.md`. Direct-child folders there always load for this agent, in addition to whatever the `skills` field scopes globally; even `skills: []` only turns off discovered skills, not the private folder. Pi validates each entry and decides name collisions itself. The [`architect`](../../agents/architect/AGENT.md) folder carries this pattern's first real example, its read-only `refactoring` survey skill.

Agent-scoped tools live beside them at `agents/<name>/tools/<tool_name>.ts`: each direct-child `.ts` file is a Pi extension module for this agent only, and its filename stem must be the exact tool name it registers (plain lowercase `[a-z][a-z0-9_]*`; built-in, excluded, retired, and `mcp__` names are rejected at launch). Scoped tools always load in both launch forms, in addition to whatever `subagent.tools` selects; even `subagent.tools: []` only turns off non-private tools, not the folder. They are executable code from the definition folder, so treat adding one like adding an extension: the tool itself must enforce any containment it promises, names must be unique against built-ins and global extensions, and `harness_override` should not repeat the same `-e` path or override `--tools`. The [`researcher`](../../agents/researcher/AGENT.md) folder carries the first example, `record_research`, which saves Markdown reports under `docs/research/` in the session's current project (the delegated pane's cwd or selected worktree, or the terminal cwd at root launch) without granting broad `write`.

## Check that it works

1. Delegate a trivial task to it from a root session (for example, ask the root agent to delegate “Reply with exactly: OK” to `my-agent`). There is no launch command to run by hand: the launcher inside `talk_to_agent` compiles the definition on first use. Unknown skills or MCP servers, a missing model, and invalid field values fail that first delegation with a specific message.
2. Open the pane and confirm the footer model and available tools match the definition.
3. Observe subagent instances with `bench agents` (list only; subagents reap themselves after an idle interval, and closing the pane stops one sooner). A definition, private-skill, or scoped-tool edit is picked up only by the next fresh pane launch for a context (a new context, or after the pane reaps or is closed by hand); a reused pane keeps the definition it launched with. When updating the subagents extension, close running panes first: registry records written by the previous version are not carried over. [`talk_to_agent`](../../pi/extensions/subagents/agent-tools.ts) callers see a new or renamed subagent only after `/reload` or a new session, because the agent catalog is built when the extension loads.

Contract details (attachments, result and error shapes, peer boundary) are in [architecture](../architecture.md#agent-delegation); the decisions and rejected alternatives behind this design are in the [decision records](../adr/README.md).

## Reading `talk_to_agent` results

Result and error shapes, late-delivery semantics, and retryability per error `kind` are specified in [architecture's caller-visible results](../architecture.md#caller-visible-results). Caller procedure: when a subagent asks for input in its reply, answer by delegating again with the same `agentId` (from the first result, e.g. `worker-1`; `name` may be omitted then); to cancel a background task, use `stop_agent` by `agentId` alone, which suppresses its delivery.

## Malleability scorecard

| Customization | Where/how | Takes effect | Reload/restart? |
| --- | --- | --- | --- |
| Create a subagent definition | Add `agents/<name>/AGENT.md` | Next launcher invocation reads the definition; `talk_to_agent` catalogs are built at extension load | `/reload` or a new session before `talk_to_agent` callers see it in their catalog |
| Change a subagent definition's model, tools, prompts, private skills, or scoped tools | Edit `agents/<name>/AGENT.md` or a file under `agents/<name>/skills/` or `agents/<name>/tools/` | Next fresh pane launch for a context; a reused pane keeps its launch-time definition | Same catalog caveat if the name or description changes |
| Remove a subagent definition | Delete `agents/<name>/` | The next `talk_to_agent` launch fails for that name; a running pane reaps or can be closed by hand | `/reload` or a new session for `talk_to_agent` catalogs |
