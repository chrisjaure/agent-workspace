# Create a subagent definition

> [!NOTE]
> Experimental. This guide may change!

An [agent definition](../glossary.md) in `agents/<name>/AGENT.md` at the workspace root gives a recurring job its own model, tools, and instructions. Subagents are reached only through `talk_to_agent` from a root agent; the launcher (internal to that tool) compiles the definition into Pi flags and runs each delegation as a context-addressed subagent instance in a visible stacked pane. There is no manual-launch entry point and no persistent persona pane: a fresh context is a fresh conversation, and reusing a returned `contextId` is how a caller opts into continuity. Definitions hold only the portable job shape. Project-specific conventions stay in that project's own `AGENTS.md`, which a launched subagent still reads from its working directory.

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

The existing definitions show the portable shapes: [`reviewer`](../../agents/reviewer/AGENT.md) is read-only for code and document review; [`architect`](../../agents/architect/AGENT.md) is read-only and high-thinking, judging direction against whichever repository it is launched in.

## Create the definition

Create `agents/<name>/AGENT.md`. The `name` must match the folder name, and `model` is required; everything else has a default (omitting `tools` gives the subagent Pi's default tools). There is no `mode` field: lifecycle is always per-context.

```markdown
---
name: my-agent
description: One line root agents see.
model: provider/model-id
tools: [read, grep, find, ls]
---

Instructions appended to the subagent's system prompt.
```

There is no ask tool and no pause state: when a subagent cannot proceed without caller information, it asks in its reply text and ends the turn, and the calling root agent answers by delegating again with the same `contextId` (a follow-up job in the same conversation).

The frontmatter is YAML, so block lists and multiline scalars work as written. Optional fields: `thinking` (Pi thinking level), `skills` and `mcp` (declare the field, even as `[]`, to scope what loads; for `skills`, undeclared means discovered skills load), `harness_override` (extra Pi CLI flags), and `max_turns` (a per-job turn budget; prefer thinking levels for effort control, since a hard turn cap the subagent cannot see wastes completed work). See [`pi-permissions.md`](./pi-permissions.md) before granting `bash`: a declared tool is pre-approved in that subagent's pane, and `bash` makes the depth-1 no-delegation boundary porous, because shell access can call the delegation endpoint directly. `codemode` is excluded unless listed in `tools`; listing it lets the subagent's scripts reach servers granted via `mcp:` whose tools use codemode exposure, while the delegation and tool-discovery exclusions stay unconditional.

Agent-scoped skills live in the same folder: put standard skill definitions at `agents/<name>/skills/<skill>/SKILL.md`. Direct-child folders there always load for this agent, in addition to whatever the `skills` field scopes globally; even `skills: []` only turns off discovered skills, not the private folder. Pi validates each entry and decides name collisions itself. The [`architect`](../../agents/architect/AGENT.md) folder carries this pattern's first real example, its read-only `refactoring` survey skill.

## Check that it works

1. Delegate a trivial task to it from a root session (for example, ask the root agent to delegate “Reply with exactly: OK” to `my-agent`). There is no launch command to run by hand: the launcher inside `talk_to_agent` compiles the definition on first use. Unknown skills or MCP servers, a missing model, and invalid field values fail that first delegation with a specific message.
2. Open the pane and confirm the footer model and available tools match the definition.
3. Observe subagent instances with `bench agents` (list only; subagents reap themselves after 2 minutes idle, and closing the pane stops one sooner). A definition or private-skill edit is picked up only by the next fresh pane launch for a context (a new context, or after the pane reaps or is closed by hand); a reused pane keeps the definition it launched with. When updating the subagents extension, close running panes first: registry records written by the previous version are not carried over. [`talk_to_agent`](../../pi/extensions/subagents/agent-tools.ts) callers see a new or renamed subagent only after `/reload` or a new session, because the agent catalog is built when the extension loads.

Callers can pass `attachments` (local file paths) so a context file lands in the subagent's first prompt without entering the caller's context; the receiver permission-checks each path and fails closed. Peer chat is separate: attended root sessions inviting each other (`peer_send`, `/invite`), and subagents never participate; see [Peer chat](../architecture.md#peer-chat). Contract details are in [architecture](../architecture.md#agent-delegation); the decisions and rejected alternatives behind this design are in the [decision records](../adr/README.md).

## Reading `talk_to_agent` results

Successes come back as `{ "status": "completed", "reply", "contextId", "taskId", "endpoint" }`. A subagent that needs caller input asks in its reply text; answer by delegating again with that `contextId`, which starts a follow-up job in the same conversation. The optional `timeout` (seconds) bounds only the post-dispatch wait (its clock starts at the dispatch ack; pane launch and dispatch are not counted): on expiry it returns `{ "status": "timeout", "contextId", "taskId", "endpoint" }` (not an error, not retryable) while the subagent keeps running, and its reply is delivered later as a message in the caller's session. `wait: false` returns `{ "status": "working", ... }` right after dispatch with the same later delivery; `stop_agent` (by `name`/`contextId`/`taskId`) cancels such a background task and suppresses its delivery. Failures come back as `{ "error": { "kind", "message", "retryable" }, "contextId", "endpoint" }` (endpoint present once the subagent launched). Reacting to `kind` beats retrying blindly:

| `kind` | Meaning | Retryable |
| --- | --- | --- |
| `budget_exceeded` | Job hit the definition's `max_turns` | Yes: fresh context or a smaller task |
| `timeout` | A delegate request timed out (distinct from the per-call wait `timeout`, which is a status, not this error) | Yes |
| `empty_reply` | Subagent settled with no reply text | Yes |
| `launcher_error` | Transient spawn failure (retryable), or definition invalid / identity mismatch (message says which; fix the definition) | Yes for spawn; no for invalid definition |
| `transport_error` | Endpoint refused the connection (stale subagent); re-ensuring respawns it | Yes |
| `unauthorized` | Subagent instance token rejected (HTTP 401) | No: configuration problem |
| `malformed_response` | Returned `contextId`/`taskId` did not match what was sent | No |
| `aborted` | The root agent was interrupted; the subagent job was cancelled | No (deliberate cancel) |
| `agent_error` | Any other subagent-side failure, including mid-request resets where the job may already have run | No: retry could duplicate work |

## Malleability scorecard

| Customization | Where/how | Takes effect | Reload/restart? |
| --- | --- | --- | --- |
| Create a subagent definition | Add `agents/<name>/AGENT.md` | Next launcher invocation reads the definition; `talk_to_agent` catalogs are built at extension load | `/reload` or a new session before `talk_to_agent` callers see it in their catalog |
| Change a subagent definition's model, tools, prompts, or private skills | Edit `agents/<name>/AGENT.md` or a file under `agents/<name>/skills/` | Next fresh pane launch for a context; a reused pane keeps its launch-time definition | Same catalog caveat if the name or description changes |
| Remove a subagent definition | Delete `agents/<name>/` | The next `talk_to_agent` launch fails for that name; a running pane reaps or can be closed by hand | `/reload` or a new session for `talk_to_agent` catalogs |
