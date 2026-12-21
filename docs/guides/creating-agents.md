# Create a subagent definition

> [!NOTE]
> Experimental. This guide may change!

An [agent definition](../glossary.md) in `agents/<name>.md` at the workspace root gives a recurring job its own model, tools, and instructions. Subagents are reached only through `delegate_agent` from a root agent; the launcher (internal to that tool) compiles the definition into Pi flags and runs each delegation as a context-addressed subagent instance in a visible stacked pane. There is no manual-launch entry point and no persistent persona pane: a fresh context is a fresh conversation, and reusing a returned `contextId` is how a caller opts into continuity. Definitions hold only the portable job shape. Project-specific conventions stay in that project's own `AGENTS.md`, which a launched subagent still reads from its working directory.

## The trigger

Create a subagent definition when you catch yourself setting up the same job for the third time: re-specifying the same tools or model, re-explaining the same background, or re-stating the same constraints (read-only, cite sources, never delegate) in session after session. The definition is where that repeated setup belongs.

First check the alternatives, which often fit better:

| Situation                                                                                                 | Put it in                                                                         |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A one-off task                                                                                            | The prompt for the current session; no definition                                 |
| Instructions the main session should follow                                                               | A skill (see [Customize Pi with skills](./pi-skills.md))                          |
| A role only one repository needs                                                                          | That repository's `AGENTS.md` or `.pi/` config; the repo defines its single agent |
| A sensitive change a human must supervise (for example permission policy)                                 | The supervised main session, or a skill; not an unattended subagent               |
| A recurring, scoped, checkable job with stable tool and model needs, usable from more than one repository | A new definition in `agents/` (this guide)                                        |

## Criteria

A candidate job should pass all of these before you write a definition. They come from auditing past sessions for recurring work:

1. **Recurrence:** at least 3 distinct sessions contain the same task shape.
2. **Time spread:** those sessions span at least 2 distinct days, so one busy afternoon building a feature does not count as a recurring job.
3. **Repo spread or portability:** the evidence comes from at least 2 repositories, or the job shape is portable and the definition body contains zero conventions from a single repository. Worked example: a notes-vault curator failed this test. The draft and terminology rules it would encode belong to the `notes` repository, so they belong in `notes/AGENTS.md`, not in a workspace-root definition.
4. **Non-duplication:** the rules are not already stated in the global `AGENTS.md` or the target repository's `AGENTS.md`. A "docs writer" job for this workspace failed here: its style rules already live in those files.
5. **Delegation fit:** tasks are scoped, the result can be checked without watching every step, and parallel or unattended execution is welcome. Work you co-design interactively in the main session is that session's job, not a subagent's.

The existing definitions show the portable shapes: [`reviewer`](../../agents/reviewer.md) is read-only for code and document review; [`architect`](../../agents/architect.md) is read-only and high-thinking, judging direction against whichever repository it is launched in.

## Create the definition

Create `agents/<name>.md`. The `name` must match the filename, and `model` is required; everything else has a default (omitting `tools` gives the subagent Pi's default tools). There is no `mode` field: lifecycle is always per-context.

```markdown
---
name: my-agent
description: One line root agents see.
model: provider/model-id
tools: [read, grep, find, ls]
---

Instructions appended to the subagent's system prompt.
```

Every launched subagent also gets a `request_input` tool automatically (appended to an explicit `tools` list at launch; with no `tools` field it comes from Pi's defaults): when the subagent cannot proceed without caller information, it asks one question, its task pauses (`input-required`), and the calling root agent answers by delegating again with the returned `contextId` and `taskId`. Definitions do not need to declare it, and it cannot be removed by omission.

The frontmatter is YAML, so block lists and multiline scalars work as written. Optional fields: `thinking` (Pi thinking level), `skills` and `mcp` (declare the field, even as `[]`, to scope what loads; undeclared means everything loads), `harness_override` (extra Pi CLI flags), and `max_turns` (a per-job turn budget; prefer thinking levels for effort control, since a hard turn cap the subagent cannot see wastes completed work). See [`pi-permissions.md`](./pi-permissions.md) before granting `bash`: a declared tool is pre-approved in that subagent's pane, and `bash` makes the depth-1 no-delegation boundary porous, because shell access can call the delegation endpoint directly.

## Check that it works

1. Delegate a trivial task to it from a root session (for example, ask the root agent to delegate “Reply with exactly: OK” to `my-agent`). There is no launch command to run by hand: the launcher inside `delegate_agent` compiles the definition on first use. Unknown skills or MCP servers, a missing model, and invalid field values fail that first delegation with a specific message.
2. Open the pane and confirm the footer model and available tools match the definition.
3. Observe subagent instances with `bench agents` (list only; subagents reap themselves after 2 minutes idle, and closing the pane stops one sooner). A definition edit is picked up on the next launch for a context: the launcher detects the change and respawns the pane, resuming that context's previous transcript. [`delegate_agent`](../../pi/extensions/subagents/agent-tools.ts) callers see a new or renamed subagent only after `/reload` or a new session, because the agent catalog is built when the extension loads.

Callers can pass `attachments` (local file paths) so a context file lands in the subagent's first prompt without entering the caller's context; the receiver permission-checks each path and fails closed. Contract details are in [architecture](../architecture.md#agent-delegation); the decisions and rejected alternatives behind this design are in the [decision records](../adr/README.md).

## Reading `delegate_agent` results

Successes come back as `{ "reply", "contextId", "taskId", "endpoint" }`. A subagent that needs caller input instead returns `{ "status": "input_required", "question", "contextId", "taskId", "endpoint" }` (not an error): answer `question` by delegating again with that `contextId` and `taskId`, which resumes the same paused task; the `contextId` alone would start a new task in the same conversation. Failures come back as `{ "error": { "kind", "message", "retryable" }, "contextId", "endpoint" }` (endpoint present once the subagent launched). Reacting to `kind` beats retrying blindly:

| `kind`               | Meaning                                                                                                                 | Retryable                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `budget_exceeded`    | Job hit the definition's `max_turns`                                                                                    | Yes: fresh context or a smaller task     |
| `timeout`            | Job or request exceeded its deadline                                                                                    | Yes                                      |
| `empty_reply`        | Subagent settled with no reply text                                                                                     | Yes                                      |
| `launcher_error`     | Transient spawn failure (retryable), or definition invalid / identity mismatch (message says which; fix the definition) | Yes for spawn; no for invalid definition |
| `transport_error`    | Endpoint refused the connection (stale subagent); re-ensuring respawns it                                               | Yes                                      |
| `unauthorized`       | Subagent instance token rejected (HTTP 401)                                                                             | No: configuration problem                |
| `malformed_response` | Returned `contextId`/`taskId` did not match what was sent, or an input-required task carried no question                | No                                       |
| `aborted`            | The root agent was interrupted; the subagent job was cancelled                                                          | No (deliberate cancel)                   |
| `agent_error`        | Any other subagent-side failure, including mid-request resets where the job may already have run                        | No: retry could duplicate work           |

## Known limitations

Accepted current constraints of the shipped mechanism. An item leaves this list when it is fixed or graduated to a TODO; the decision history behind each is in the [decision records](../adr/README.md).

- Delegation is async-internal only: the root turn stays occupied until the reply lands, and parallelism works only by firing concurrent calls at distinct contexts. Ctrl+C or the delegate deadline cancels the subagent task.
- `contextId` plumbing is manual: the model copies the ID between calls, and a wrong ID silently continues the wrong conversation.
- No per-call effort override: model, `thinking`, and `max_turns` come only from the definition, and the turn cap is a poor proxy for spend (TODO `996319e6`).
- Reused contexts accumulate transcripts with no rotation or pruning; a definition-change respawn resumes the old transcript under the new instructions.
- Session transcripts are never garbage-collected: idle reap closes the pane and process, but files persist on disk; `bench agents` is list-only with no purge.
- The receiver queue is unbounded: no depth cap and no shed-load response.
- Zellij is the only shipped surface; there is no headless or print-mode path for scripts or CI.
- MCP `mcp:` selection filters callable tools only: unselected servers still connect and appear in the prompt, and shared MCP resource tools are not scoped per instance.
- Attachments: image delivery works mechanically but acceptance is per-model, and per-agent permission resolution does not read workspace-root `agents/` definitions.
- Live-model behaviour is uncovered by tests by design; dogfooding in real sessions is the live check.

## Malleability scorecard

| Customization                                           | Where/how                 | Takes effect                                                                                         | Reload/restart?                                                                    |
| ------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Create a subagent definition                            | Add `agents/<name>.md`    | Next launcher invocation reads the definition; `delegate_agent` catalogs are built at extension load | `/reload` or a new session before `delegate_agent` callers see it in their catalog |
| Change a subagent definition's model, tools, or prompts | Edit `agents/<name>.md`   | Next launch detects the change (checksum) and respawns the pane, resuming the old transcript         | Same catalog caveat if the name or description changes                             |
| Remove a subagent definition                            | Delete `agents/<name>.md` | The next `delegate_agent` launch fails for that name; a running pane reaps or can be closed by hand  | `/reload` or a new session for `delegate_agent` catalogs                           |
