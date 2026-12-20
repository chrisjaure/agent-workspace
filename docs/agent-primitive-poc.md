# Agent primitive: POC plan

POC for [TODO 4](../TODO.md): an agent primitive where invoking an agent is the same operation for a human and for another agent. The only difference is the caller. Communication uses the [A2A protocol](https://a2a-protocol.org/latest/specification/). The POC tested the [@bacnh85/pi-a2a](https://pi.dev/packages/@bacnh85/pi-a2a) Pi extension ([source](https://github.com/bacnh85/pi-extensions/tree/main/pi-a2a)); slice 1 ships workspace-owned minimal equivalents instead (see Slice 1 results and the Reversal trigger section).

## Model

```
Human ──bench launch──► A (root, visible Zellij tab, A2A server auto-started)
A ──delegate_agent (HTTP SendMessage)──► B (stacked pane in A's tab, lazy-spawned on first task)
```

- "Parent" is relative: A is B's parent only because A invoked B. The human-launched agent is the root.
- Every agent runs visibly in a stacked pane sharing its parent's tab (`zellij action new-pane --stacked`), so the human can watch every tool call, interject, and flip between parent and subagent panes in place.
- Depth is capped at 1: a subagent (B) cannot spawn its own subagents. Enforcement method is open (see POC questions).
- A follow-up call in the same A2A context continues the same B pane and session.
- B inherits A's working directory. A human-launched root inherits its pane's working directory.

## Decisions

- Invocation: same primitive for human and agent callers. Human entry point is `bench launch <name>`. Bare `bench launch` currently lists definitions and exits 2; an interactive picker is deferred to slice 5.
- Agent definitions live only in workspace-root `agents/<name>.md`. No per-project definitions. This does not by itself prevent self-modification: definitions live in the workspace root, which write-capable agents can edit. V1 enforcement is the tool allowlist plus depth-1 exclusions, not definition location.
- Definition contract (v1):
  - `name`: stable identifier, matches the filename. Also used as the pane name (`new-pane --name`), even if two instances of the same agent exist.
  - `description`: one-line summary for pickers and help output.
  - `model`: concrete Pi model ID per agent (for example `opencode-go/muse-ember-1.1`). Logical model tiers are deferred until a second harness exists.
- `thinking`: optional Pi thinking level (`off|minimal|low|medium|high|xhigh`), passed as `--thinking` at launch; omit for the Pi default. Added in slice 2 as the first effort knob (see Known follow-ups).
  - `mode`: `persistent` or `ephemeral` lifecycle default (see lifecycle decisions below).
  - `tools`: explicit Pi tool allowlist per agent, enforced at launch. If omitted, Pi defaults are inherited.
  - `skills`: skill names (or workspace-relative paths) to load, scoped: declaring the field (even empty) disables skill discovery and loads only the named skills. Bare names resolve under `pi/skills/`; unknown skills fail the launch. If omitted, Pi discovery defaults apply. Added in slice 3.
  - `mcp`: MCP server names from `pi/mcp.json` to keep reachable, scoped: declaring the field (even empty) restricts MCP to the named servers (empty disables MCP). Unknown servers fail the launch. If omitted, Pi defaults apply. Tool filtering only: servers still connect and may be listed in the prompt's MCP section (see slice 3 results). Added in slice 3.
  - Body: the agent's instructions, appended to the system prompt (`--append-system-prompt` semantics). Harness instructions and `AGENTS.md` discovery still apply.
  - `harness_override`: list of extra CLI parameters for the harness, kept deliberately raw. Frequent use is the signal that the schema needs a new proper field.
- No `role` field. Definitions carry explicit `tools` and `model`, so there is no derived privilege behavior. Launch directory comes from launch context, not the definition.
- `sandbox` deferred until TODO 1 (permission plugin vs container/sandbox) settles. V1 security is the explicit `tools` allowlist plus the Pi permission system.
- Lifecycle modes are a launcher policy over the same definition and receiver, not different agent kinds:
  - `persistent`: one singleton instance per definition, stable endpoint, one shared conversation across all callers (the POC's tested shape). Cross-caller history sharing is intended coworker memory, not a leak.
  - `ephemeral`: a fresh instance per A2A context, transient endpoint, isolated conversation, parallel instances of the same definition allowed.
- Mode selection: the definition sets the default and the launcher honors it. Only humans may override (at `bench launch`); agent callers cannot override via A2A. An agent that needs isolation calls a definition whose default is ephemeral.
- Ephemeral idle teardown: broker-spawned ephemeral instances close after 2 minutes without a message. Teardown is cheap because the launcher assigns a stable Pi session ID per context (`pi --session-id <id>`, verified in Pi 1.10.0 CLI): the pane and process can die while the session file persists, and the next message for that context respawns the pane resuming the same session. The 2-minute value is a tuning knob (respawn latency vs idle processes in the stack), not an architectural choice. Human-launched instances are exempt from idle teardown.
- Persistent instances likewise get a stable session ID per agent name, so singleton identity and conversation survive process restarts.
- The receiver extension (`pi/extensions/agent-receiver.ts`) auto-loads in every session but stays inert unless the launcher sets `AGENT_A2A_PORT`; when active it is an in-process Node stdlib HTTP server (no extra process, localhost bind), so idle cost is one listening socket. The earlier pi-a2a POC server had the same shape. Exact CPU/RSS numbers are unmeasured; measuring them is a POC check.
- Inbound A2A tasks run in the receiving agent's visible TUI session itself, not in a hidden child session.
- Default call mode for the POC is sync (caller waits for the reply). Async dispatch (ack plus polling) is revisited if parallel fan-out becomes a real use.
- POC runs in this workspace's real Pi config (`pi/`) so results are directly observable.

- Wake via launcher tool: a Pi tool exposed to root agents invokes the launcher CLI before the first A2A call, so no receiving broker needs to exist while B is down. The tool does not expose a mode parameter: mode comes from the definition (agents cannot override; humans may, via the CLI). Depth-1 enforcement uses both tool exclusion at subagent launch and a launcher-side refusal when invoked from a subagent.
- Model-facing API simplification (preferred product direction): hide pi-a2a's client tools (`a2a_call` and friends) from root agents and expose one workspace tool that ensures the agent is running and delivers the task, returning the reply and a context handle. A2A remains the wire protocol between agents; it is not part of the model-facing API. The POC tests the two-step form first (ensure tool, then `a2a_call`), then the one-step form.

## POC checks

1. Inbound task runs visibly in the receiving pane's own session: every tool call is watchable in the TUI and the human can interject.
2. Follow-up in the same A2A context continues the same session (no new pane, conversation retained).
3. Idle resource use measured before/after starting the A2A server (process RSS/CPU delta).
4. Depth-1 behavior observed: what the receiving agent can and cannot call out to, and which enforcement point works (removing outbound calling from the subagent vs refusing at spawn time).

## POC questions to answer

- Wake mechanism: decided direction (to POC): no standing broker in v1. A Pi tool available to root agents calls the launcher (`bench` command) to ensure the target agent is running (spawn stacked pane if needed, wait until ready, return endpoint). The caller then sends the task over A2A HTTP. The same launcher command serves human invocation, except humans get the interactive pane.
- Endpoint discovery: how does A learn B's endpoint before B runs? Candidates: static peer config (name to port) vs the extension's runtime local registry / `a2a_peers` discovery.
- Visible dispatch: pi-a2a also supports dispatched child sessions. Confirm inbound tasks can run in the host TUI session as decided above; if the extension cannot do this natively, the POC must say so plainly.
- Skills sourcing: shared `pi/skills/` allowlist per agent vs skills defined in the agent's own directory (for example `agents/<name>/skills/`), noting Pi `--skill <path>` supports explicit per-launch paths.
- MCP layering: per-agent nested `mcp.json` is not a native Pi location (Pi reads the agent-dir file and a trusted project `.pi/mcp.json`). Evaluate materializing a scoped agent dir at launch, layered over the global `pi/mcp.json`.
- Sync vs async defaults under real tasks, including timeout behavior when B runs long.

## POC results (manual run, launcher framing)

The stock pi-a2a inbound server spawns an isolated hidden SDK child session per task (its source states this explicitly: "not the live TUI session"). That conflicts with the visible-session decision above. The POC therefore simulated the launcher owning B: a throwaway prototype receiver extension (kept outside the repo) was loaded into a manually opened `poc-b` pane running Pi (a tab was used for the manual run; the decided surface is a stacked pane), and it injected HTTP tasks into that host session via `sendUserMessage`, waiting on `agent_settled` for the reply. pi-a2a was installed into `pi/settings.json` for the outbound/protocol side.

1. Visible host-session execution: **pass**. Each HTTP task appeared in the `poc-b` pane as a user message, the reply rendered in the same session, and the sync HTTP response returned the reply text.
2. Same-session follow-up: **pass, with a caveat**. A follow-up correctly recalled the previous phrase from the same host session. Caveat: one host session means multiple A2A contexts would all merge into one conversation; per-context isolation is unresolved.
3. Idle resource use: one Pi process total (RSS roughly 198-244 MB across runs, dominated by the session and its extensions), listening on `127.0.0.1:9921` in-process, no extra server process. No controlled baseline (same session without the receiver) was measured, so the marginal cost claim rests on structure, not an A/B measurement.
4. Depth-1 behavior: B's declared tools did not include `a2a_call`, but `tool_search` was available, so pi-a2a tools are likely discoverable by the model. Hiding tools by default is therefore not enforcement; a subagent launch needs explicit exclusion (for example `--exclude-tools` patterns) or `tool_search` removal. This was observed from B's declared tool list, not exercised by making B call out.

A second manual run tested the decided surface directly: B was started launcher-style in a stacked pane (`new-pane --stacked --name poc-b`) in the parent agent's own tab, and the parent agent itself sent the HTTP tasks. B read `TODO.md` visibly in its pane (tool call rendered in the pane) and returned the exact titles of tasks 1 and 3 across a follow-up. Agent-to-agent over HTTP into a visible stacked pane: **pass**.

A third run used the real pi-a2a client: after installing the extension and reloading the parent session, the parent's `a2a_call` tool reached the prototype receiver by URL, the task ran visibly in B's pane, and the exact reply returned through the tool. Client compatibility with the minimal JSON-RPC shape: **pass** for sync `SendMessage`, including a follow-up carrying the returned `context_id`, which correctly continued B's same session.

A clean rerun (B closed first, no curl anywhere in the A-to-B path) repeated the result end to end: B started launcher-style in a stacked pane, discovery and both calls went through the pi-a2a tools only, B visibly read `TODO.md`, and the sync replies plus same-context follow-up returned the exact task titles.

A wake POC then tested the decided mechanism with throwaway prototypes kept outside the repo: a launcher script that ensures a persistent-style B pane is running (per-name lock, `new-pane --stacked`, readiness polling, endpoint as JSON) and an extension exposing two tools to a root test agent. Two-step form (`ensure_agent`, then `a2a_call` on the returned endpoint): **pass**. With B closed, the spawned pane appeared in the root agent's tab, the task ran visibly there, and the exact reply returned. One-step form (`delegate_agent`: ensure plus A2A `SendMessage` inside the tool, no `a2a_call` involved): **pass** on the same terms after B was closed again, proving respawn.

The first wake run failed in an instructive way: the launcher inherited the calling agent's receiver port from its environment, found its own Agent Card ready, and returned the caller's endpoint, so the root agent called itself (and wedged its receiver, which then needed `deliverAs: "followUp"` queueing). Lesson recorded as a launcher rule: port allocation and readiness checks are launcher-owned and must ignore caller environment.

Risk (non-blocking for the remaining POCs; throwaway POC panes can pass `--auto-approve`, which still honors denies): tool approvals were observed on the caller side during the wake POC: the workspace permission config defaults unlisted tools to `ask`, so `ensure_agent`, `delegate_agent`, and `a2a_call` each prompted in the root agent's pane and blocked the sync flow until a human approved. This creates two distinct approval points to design for: caller-side approval of the delegation tool itself, and agent-side approval when an inbound task uses an ask-gated tool inside the receiving pane (blocking the caller's sync reply, and hanging indefinitely if nobody is watching that pane). Candidate policy: the human standing-approves the delegation tools in the root permission config, while each agent definition's tool allowlist plus its permission config bound what the receiving agent may do without prompting; ask-gated actions in a receiving pane still need a defined timeout/error path back to the caller.

An ephemeral-resume POC then tested the teardown premise directly: B was started with `--session-id poc-eph-1`, stored a codeword over A2A, was killed outright (pane and process), and was respawned with the identical command. A follow-up in the same context correctly recalled the codeword, and the respawned pane's transcript showed the full pre-kill conversation: **pass**. Spawn-to-ready (Agent Card responding) was about 4 seconds on both the cold start and the resume, with the Pi process at roughly 186 MB RSS. This validates the ephemeral lifecycle assumption: idle teardown loses only the process and pane, because the launcher can re-derive the session from a stable per-context session ID.

A concurrency POC fired two different-context tasks at one persistent B in parallel. First run **failed in the receiver, not in B**: B executed both tasks correctly and sequentially in its transcript, but the prototype's single `settledResolve` slot was overwritten by the second request, orphaning the first HTTP handler until its 240-second timeout returned an error despite the correct reply sitting in B's transcript. The fix serializes inbound jobs in the receiver (promise chain, one active settle-waiter per agent session); on retest both parallel calls returned their correct replies: **pass**. Design rule: a persistent (single-session) agent serializes inbound tasks, so concurrency means queueing latency; parallel throughput comes from ephemeral instances in separate processes. Reply correlation must be per-job, never a single shared waiter. (Reviewer follow-up: ordering is per-job, but reply text is still taken as the latest assistant text at settle, not bound to job identity; see Known follow-ups.)

A launch-flags POC compiled a definition by hand (`--model opencode-go/muse-ember-1.1`, `--tools read,bash,edit,write`, `--append-system-prompt` with a codename instruction) and verified each field against ground truth: the pane footer showed the declared model, the agent replied with its codename (`hazel-7`), and the session record's tool list was exactly `read,bash,edit,write`. The allowlist filters extension tools too: despite loaded workspace extensions, no `a2a_*`, `tool_search`, `codemode`, or advisor tools were available, and an explicit delegation attempt inside B returned `BLOCKED`. Two caveats recorded: `--tools` keeps MCP tools unless an `mcp__` entry says otherwise (Pi `--help`), so MCP layering per definition still needs explicit handling; and the allowlist is a model-facing boundary, not a shell boundary: with `bash` granted, B reached the agent endpoint via `curl` from the shell, so depth-1 is hard only for definitions that withhold `bash` (or constrain it via permission config). Granting `bash` means granting trusted code execution.

Still not tested: ephemeral mode as launched by the tool, and receiving-pane permission prompts during inbound tasks.

## Slice 1 results (persistent launcher MVP)

Implemented in-repo: `agents/reviewer.md` (read-only demo definition), `bin/bench launch` (frontmatter parsing, launcher-owned port allocation with per-agent registry and lock under `~/.local/state/agent-workspace/agents/`, stacked-pane spawn, readiness polling, idempotent reuse, `--json`/`--no-focus` for agent callers, human `--mode` override recognized with ephemeral deferred to slice 2, `AGENT_DEPTH=1` refusal), `pi/extensions/agent-receiver.ts` (inert unless the launcher sets `AGENT_A2A_PORT`; serialized jobs as proven in the concurrency POC), and `pi/extensions/agent-tools.ts` (`ensure_agent`/`delegate_agent` with the definition catalog in their descriptions; registration skipped at depth 1). The launcher also always passes a depth-1 `--exclude-tools` list (agent-calling and tool-discovery tools) to launched agents. pi-a2a was removed from `pi/settings.json` packages, hiding `a2a_call` from root agents in new sessions per the simplified-API decision. `shellcheck` clean on the launcher script.

End-to-end verification: `bench launch` lists definitions; `bench launch reviewer --json --no-focus` spawned the reviewer pane and returned its endpoint; a second launch returned `reused: true` with the same pane; the depth refusal fired under `AGENT_DEPTH=1`; the reviewer session record's tool list was exactly `read,grep,find,ls`; and a root test session's `delegate_agent` call both reused the running reviewer and, after the reviewer was closed, spawned it fresh (resuming its `agent-reviewer` session) and returned the exact task titles. Caller-side permission approvals for the new tools remain the noted slice-4 item.

## Slice 2 results (ephemeral mode, port race fix, thinking knob)

`bench launch --context <id>` ensures an ephemeral instance keyed by agent + context: per-instance registry and lock (`<name>--<context>.env`), session ID `agent-<name>-<context>`, and pane label `<name>-<context>`. Persistent launches are unchanged (singleton keyed by name, context ignored). The launcher reaps ephemeral registries idle over 120s on every invocation (registry mtime; the receiver touches it on each task and heartbeats every 30s while a task runs, so active instances are never reaped), closing the pane and deleting the registry; the next launch for that context respawns on the same session ID and resumes. Port allocation now runs under a global allocation lock and reserves the port in the instance registry before spawning, readiness and reuse verify the Agent Card name matches the definition, and the receiver reports `listen` errors instead of hanging; a failed readiness check closes the pane and removes the reservation. `delegate_agent` generates a contextId (`ctx-<ts>-<rand>`) when none is supplied and passes it to the launcher as `--context`, so for ephemeral definitions each new delegation is an isolated instance and a follow-up with the returned contextId resumes it; `ensure_agent` gained an optional contextId. There is still no caller-facing mode parameter. New demo definition `agents/asker.md` (ephemeral, read-only, `thinking: low`) exercises the path and proves the new `thinking` definition field compiles to `--thinking` (session record shows `thinkingLevel: low`).

End-to-end verification: two concurrent launches of different ephemeral contexts received distinct ports (9923/9924) with no collision; parallel stores of different codewords in two instances recalled correctly on follow-up (`alpha-731` vs `beta-284`); after backdating one registry past the idle window, the next launch reaped its pane and registry, and relaunching that context resumed the session and recalled its codeword; a throwaway driver pane using the real `delegate_agent` tool created an ephemeral instance whose registry name matched the returned contextId and recalled its codeword (`gamma-555`) on a follow-up call. Persistent reviewer reuse still returns `reused: true` on the same pane.

## Slice 3 results (definition completeness: skills, MCP, harness_override)

Definitions can now declare `skills:` and `mcp:` alongside the existing slice 1 `tools:` and raw `harness_override:` tokens. Declaring `skills:` (even empty) passes `--no-skills` and one `--skill <path>` per entry (bare names resolve under `pi/skills/`, values containing `/` resolve from the workspace root); unknown skills fail fast. Declaring `mcp:` (even empty) validates server names against `pi/mcp.json` and restricts reachability: with a tools allowlist, each selected server is appended as `mcp__<server>__*` (hyphens normalized to underscores, matching Pi tool naming), which per Pi's documented semantics also filters MCP tools to the selected servers; without a tools allowlist, unselected servers are excluded by pattern instead. An empty `mcp:` passes `--no-mcp`. `agents/asker.md` now declares `skills: [mode-trace]` and `mcp: [parallel-mcp-custom]` as the demo.

End-to-end verification: unknown skill and unknown MCP server definitions failed at launch with exit 1 before spawning; a scoped asker session contained `mode-trace` and no other workspace skill names, and its prompt MCP section listed `mcp__parallel_mcp_custom`; a temporary definition with `skills: []` and `mcp: []` produced a session with no workspace skills and no MCP server listings, and its `harness_override: [--thinking, high]` overrode the definition's `thinking: low` (session record `thinkingLevel: high`), confirming raw overrides compile after definition-derived flags. Limitation found: with a temporarily added dummy MCP server and a tools-less definition selecting only `parallel-mcp-custom`, the dummy (`mcp__dummy_scope`) still appeared in the prompt's codemode/MCP section. Pattern exclusion filters callable tools (the documented Pi behavior), but it does not unregister servers, stop connection attempts, or hide them from that section; for codemode-exposure servers this is mostly moot for subagents (codemode itself is excluded at depth 1), so true server-level isolation (a materialized per-instance agent dir with a scoped `mcp.json`) stays a follow-up. Persistent reviewer launch still reuses its pane unchanged (omitted fields keep Pi defaults).

## Reversal trigger: adopt pi-a2a for full protocol support

Slice 1 deliberately does not ship pi-a2a: our receiver (`pi/extensions/agent-receiver.ts`) and the `delegate_agent` tool's internal client implement only Agent Card plus sync `SendMessage`, and pi-a2a was removed from `pi/settings.json` packages (one-line revert; package files remain under `pi/npm/`). Revisit and adopt pi-a2a (keeping it out of launched agents, or vendoring it with host-session dispatch) when any of these triggers fires:

- A real need to delegate to an external, non-workspace A2A agent, or to accept inbound tasks from external clients, beyond minimal sync `SendMessage`.
- A need for protocol features we excluded: streaming, push notifications, task polling/cancellation, authentication, or cross-machine capability discovery.
- Interop failure in either direction (our client against a stock pi-a2a server is untested; stock client against our receiver is proven only for sync `SendMessage`).
- Our receiver/client grow a second hand-written copy of a feature pi-a2a already provides (the signal to stop maintaining the subset).

## Known follow-ups (from reviewer review of slice 1)

Fixed immediately: the registered-port skip list in `bin/bench-commands/launch` (newline-separated ports never matched the space-padded `case` pattern) and the documentation drift noted above. Queued for hardening (slice 6 unless pulled earlier):

- Cross-agent port race: fixed in slice 2 (global allocation lock, reservation before spawn, Agent Card identity on readiness/reuse, receiver `listen` error handler).
- Reply correlation bound to job identity, including aborted settles, instead of latest-assistant-text at settle.
- Timeout and cancellation semantics: queue wait counts toward the deadline, and disconnects cancel queued jobs before they run tools.
- Partial-launch cleanup: fixed in slice 2 (empty-PANE_ID reservations are never reused, and readiness failure closes the pane and removes the registry).
- Registry keyed by workspace and cwd, not agent name alone.
- Stale-lock recovery (ownership/TTL metadata) and a true wall-clock lock deadline.
- Client response validation (IDs, status, shape) and receiver error responses echoing the request ID.
- Receiver authentication and request-body size limits; reuse should detect definition changes (model, tools, instructions).
- Effort and turn budgets per agent/job. Evidence: the first real reviewer delegation (review of commit `39fdc83`, prompted by a plan to replace the pi-advisor plugin with this primitive) ran 17 assistant turns and 57 tool calls (81 messages, 615,889 tokens, $0.51) where the advisor spends one turn. Slice 2 added the definition-level `thinking` knob; a receiver-enforced per-job turn/tool budget is still queued, since task-prompt scoping alone did not bound it.
- MCP server-level isolation: scoped `mcp:` filters callable tools only. Unselected servers still connect and appear in the prompt's MCP/codemode section, and the shared MCP resource tools (`list_mcp_resources` etc.) are not scoped per server. True isolation needs a materialized per-instance agent dir with a scoped `mcp.json` (see slice 3 results).
- Per-agent permission pre-approval for declared tools. Evidence: the read-only reviewer still prompted for tool approvals in its pane (for example `find`), because the workspace permission config defaults unlisted tools to `ask` and the launcher does not compile the definition's declared `tools` into an allow entry. A definition's declared tools should run unattended within that agent's pane (slice 4 policy work), instead of requiring a human watching the pane to approve routine read-only calls.

## Out of scope for the POC

- Slice 1 shipped the `bench launch` implementation (stacked-pane spawning, lazy wake via `delegate_agent`); the interactive picker is deferred to slice 5.
- Model tiers, `role`, sandbox profiles, root `skills/` and `mcp/` catalogs.
