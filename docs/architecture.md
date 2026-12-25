# Architecture

This workspace combines a pinned CLI toolchain, Pi agent configuration, workspace commands, and a Zellij session layout. `./agent-workspace` connects them so the tools and configuration are available from both the workspace home and project tabs.

## Design principles

The [malleable software principles](https://malleable.systems/mission/) bind changes to this workspace; the contracts below must satisfy them. They are numbered for citation: a direction review cites the principle number whenever a verdict engages one. Everyday operational consequences live in [`AGENTS.md`](../AGENTS.md#architectural-principles), which is always loaded for root sessions.

1. Software must be as easy to change as it is to use it.
2. All layers, from the user interface through functionality to the data within, must support arbitrary recombination and reuse in new environments.
3. Tools should strive to be easy to begin working with but still have lots of open-ended potential.
4. People of all experience levels must be able to retain ownership and control.
5. Recombined workflows and experiences must be freely sharable with others
6. Modifying a system should happen in the context of use, rather than through some separate development toolchain and skill set.
7. Computing should be a thoughtfully crafted, fun, and empowering experience.

## Components

- **Workspace launcher and toolchain**: `agent-workspace` resolves the workspace root and a tool provider. `WORKSPACE_PROVIDER=mise` (the default) activates the pinned environment with `mise exec`; `WORKSPACE_PROVIDER=path` uses commands already on `PATH`. There is no silent fallback: an unavailable mise or a missing required tool exits 127 naming the problem (an invalid provider exits 2). The launcher exports the workspace environment used by Pi, Zellij, and the workspace commands. Arguments before `--` pass to `zellij` unchanged; the launcher adds `--layout Agent` only when no layout selector was given. Arguments after `--` are agent arguments (next-but-one bullet). For setting up PATH tools and diagnosing resolution, see the [tool resolution guide](guides/tool-resolution.md).
- **Workspace primitives**: Entry points compose shared primitives instead of reimplementing their behavior. `bin/lib/workspace-env.sh` centralizes root discovery, provider resolution, and guarded activation; the guard records the workspace root and the activated `PATH`, is internal, and must not be set by users. `bin/lib/bench-meta.sh` parses declarative command-header metadata; the dispatcher enforces required tools, while commands keep runtime checks because direct invocation bypasses it. `bin/workspace-open` owns floating-pane creation and pane lifetime: it requires a supported surface (only `zellij` is implemented in `WORKSPACE_SURFACE`) and a running Zellij session. Panes stay open by default; `--close-on-exit` is opt-in.
- **Agent command and Pi agent home** — the Zellij layouts call `bin/workspace-agent`, which runs the command in `AGENT` (default `pi`). `AGENT` may include whitespace-separated arguments but is not evaluated as shell syntax. `bin/workspace-agent` also appends `WORKSPACE_AGENT_ARGS` after any layout-supplied arguments: the launcher packs arguments given after its `--` separator into that variable, one per line, and splitting is on newlines only (an empty argument is dropped), so values containing spaces survive. The launcher clears the variable when no separator arguments are given, and subagent pane spawns scrub it; only `workspace-agent` panes read it. When using Pi, `PI_CODING_AGENT_DIR` points it to `pi/`, which remains the same even when Pi's working directory changes. Other agents can use their own configuration. See [`pi/README.md`](../pi/README.md) for Pi-specific details.
- **Zellij configuration** — `zellij/` contains the session configuration, layouts, and project-directory picker. `ZELLIJ_CONFIG_DIR` points Zellij here. See [`zellij/README.md`](../zellij/README.md) for layout details.
- **Workspace commands**: `bin/` contains repo-level CLI commands. The launcher adds `bin/` to `PATH` for Zellij panes. The `bench` dispatcher runs executable files from `bin/bench-commands/`: the command name is the filename (names start with a letter or digit and use only letters, numbers, `_`, or `-`), and the dispatcher passes remaining arguments, standard streams, and exit status through. Header mechanics: the header is the run of comment and blank lines after the shebang, ending at the first line of code, with leading whitespace allowed. A one-line description comment belongs on the second line (`# bench-description:` for shell, `//` for Node) so the picker and help output can explain the command; commands without one still appear with a fallback label. `bench-requires:` declares tools dispatch refuses without (exit 127 naming the missing tool); `bench-requires-optional:` makes `bench doctor` report degraded. Tokens are command names matching `[A-Za-z0-9._+-]+`; repeated lines are unioned, non-matching tokens are ignored and reported by `bench doctor`. Metadata is declarative: direct invocation bypasses the dispatcher, so commands keep runtime checks. File editing and Git diff review open in floating panes through `workspace-open`, and `bench diff` maps `BENCH_PAGER` to `GIT_PAGER` (taking precedence over `pager.diff` and `core.pager`), otherwise letting Git own pager selection. See [`README.md`](../README.md#commands) for the command reference, the [bench commands guide](guides/bench-commands.md) for adding a command, and the [Git tools guide](guides/git-tools.md) for pager configuration examples.

## Agent delegation

`talk_to_agent` in `pi/extensions/subagents/` launches subagents through an internal launcher and talks to the receiver in the subagent's pane over a private loopback HTTP/JSON wire (A2A is reserved for peer chat between attended root sessions; see [Peer chat](#peer-chat)). File-level ownership inside that directory is code structure, not contract; the seams below are the contract.

- **Job engine, transport-independent:** per-context serialization, reply attribution, abort/settle handling, turn budget, heartbeat. There is deliberately no job deadline: how long a caller waits is client-side polling policy, no timer aborts a job mid-response, and the turn budget is the only automatic bound. Job-semantics changes land in the engine; transport swaps touch only the wire adapters, dispatch policy, and watcher polling.
- **Submit is ack-only** with a caller-generated job id: identical-payload retry is idempotent, cross-context or divergent-payload reuse is a 409. An abort before ack cancels by known id; an ack lost to dispatch timeout or transport failure returns a timeout outcome carrying the job id (never an automatic cancel), so the watcher and `stop_agent` can still reach the job.
- **Cancel delegates to engine settle** and never synthesizes a terminal state: a queued job is decided cancelled at once, a running job reports `working` until its aborted turn really settles. Cancel races under a fresh signal; callers confirm through the retained snapshot.
- **Snapshots are retained** by the receiver for its lifetime and read non-consumptively by blocking polls, watcher reconciliation, and stop confirmation. The wire surface is an unauthenticated `/health` identity (`{name, protocol, instanceId}`, used by readiness/reuse checks) plus bearer-gated `POST /jobs`, `GET /jobs/{id}`, and `POST /jobs/{id}/cancel`. The watcher polls with bounded backoff (repeated fetch failures surface as `watcher_failed`) and injects the result exactly once into the owning root session for jobs that outlive their call (`wait:false` dispatches and lost dispatch acks); `stop_agent` cancels by registry-resolved endpoint (never spawning) and suppresses delivery; it registers inactive and is activated only once a stoppable task exists in the session (a `wait:false`/lost-ack dispatch, or a rehydrated watcher entry), so sessions without background tasks never carry its schema.
- **Launch:** definition compilation and validation, per-context registry and locks, port allocation, unfocused close-on-exit stacked-pane spawn (launching never steals focus; a pane whose Pi exits does not linger), readiness, and lazy idle reaping (interval defined in the launcher). Pane spawn pins `PI_CODING_AGENT_DIR` to the workspace `pi/` and fails clearly when that directory has no `auth.json`; the effective agent dir is recorded in the registry and validated on reuse, so a pane never silently serves under a foreign checkout's receiver or permission policy. An optional `worktree` selector on `talk_to_agent` (worktree directory basename or exact listed path) runs the pane in another worktree of the caller's repo: the launcher resolves it against `git worktree list` (bounded to listed worktrees, never a free path), and only the pane cwd changes (definitions, agent dir, and registry state stay with the caller's workspace). The pane cwd is recorded in the registry like the agent dir and binds the context: an omitted selector on a follow-up reuses the bound cwd, while a live pane in a different cwd rejects an explicitly mismatched follow-up instead of being silently replaced.
- **Attachments:** callers pass local file paths; the client sends `file://` refs without reading bytes, and the receiver realpath-resolves each path, checks it against the directional permission surfaces (`path_read` in-workspace, `external_directory_read` outside), rejects before ack (no job created), and delivers contents into the subagent's first prompt, failing closed on deny/ask. Attachment paths resolve against the caller's cwd, so files under a selected target worktree are passed absolute (in-workspace for that pane). Permission ownership: the global scope owns broad allows such as `/tmp/*`; project scope adds only workspace-specific allows.
- **Questions are reply text:** there is no pause state and no ask tool. A subagent that cannot proceed asks in its reply and ends the turn; the caller answers by delegating again with the same `contextId`. Reply harvesting is bounded to the job's own submission window (its user entry to the next user entry), so a human interjection answered before settle cannot be misattributed as the job result.

### Caller-visible results

Successes return `{status: "completed", reply, contextId, taskId, endpoint}`. `wait: false` returns `{status: "working", ...}` right after dispatch, with the reply delivered later as a message; a dispatch ack lost to a timeout or transport failure likewise returns `{status: "timeout", contextId, taskId, endpoint}` (not an error) while the job may already be running receiver-side, and its reply is delivered later the same way. Failures return `{error: {kind, message, retryable}, contextId, endpoint}` (endpoint present once launched). Reacting to `kind` beats retrying blindly:

| `kind` | Meaning | Retryable |
| --- | --- | --- |
| `budget_exceeded` | Job hit the definition's `max_turns` | Yes: fresh context or a smaller task |
| `timeout` | A delegate request timed out before completion | Yes |
| `empty_reply` | Subagent settled with no reply text | Yes |
| `launcher_error` | Transient spawn failure, or a permanent launch rejection (invalid definition, identity mismatch, unknown/ambiguous worktree, live cwd mismatch; message says which) | Yes for spawn; no for permanent rejections |
| `transport_error` | Endpoint refused the connection (stale subagent); re-ensuring respawns it | Yes |
| `unauthorized` | Subagent instance token rejected (HTTP 401) | No: configuration problem |
| `malformed_response` | Returned `contextId`/`taskId` did not match what was sent | No |
| `aborted` | The root agent was interrupted; the subagent job was cancelled | No (deliberate cancel) |
| `agent_error` | Any other subagent-side failure, including mid-request resets where the job may already have run | No: retry could duplicate work |

The decisions behind this design, with rejected alternatives and reversal triggers, are recorded in [decision records](adr/README.md); accepted limitations of the shipped mechanism are listed below.

### Known limitations

Accepted current constraints of the shipped delegation mechanism. An item leaves this list when it is fixed or graduated to a TODO; the decision history behind each is in the [decision records](adr/README.md).

- Delegation is blocking by default: the root turn stays occupied until the reply lands. With `wait:false`, results are injected as messages, so one turn can run many background tasks across distinct contexts (blocking calls in one turn also execute in parallel, but the turn still waits for all of them). Ctrl+C cancels only a blocking call in flight; background tasks stop via `stop_agent`, which activates only once a stoppable task exists in the session (see [ADR-0018](adr/0018-lazily-activated-stop-tool.md)) and never activates on hosts without dynamic tool loadouts. One caveat: delivery is scoped to the owning root session: pending watchers persist (handles only, no endpoint/token) under the state dir keyed by session id and rehydrate on `/reload` or same-session restart (entries whose instance cannot be resolved yet retry on later starts and drop only after a bounded number of failed attempts, so a transient registry failure at one start does not lose the result), but a task finishing after that session ends for good (quit, or switching to a different session) delivers nothing (its reply remains in the pane transcript); other sessions' stale entries are pruned once stale.
- `contextId` plumbing is manual: the model copies the ID between calls, and a wrong ID silently continues the wrong conversation.
- No per-call effort override: model, `thinking`, and `max_turns` come only from the definition, and the turn cap is a poor proxy for spend (TODO `996319e6`).
- Reused contexts accumulate transcripts with no rotation or pruning; definition and private-skill edits do not reach a reused pane, only the next fresh launch (forcing freshness means a new context or closing the pane). Registry records from a previous version are rejected rather than carried over, so close running subagent panes before updating the extension.
- Session transcripts are never garbage-collected: idle reap closes the pane and process, but files persist on disk; `bench agents` is list-only with no purge.
- The receiver queue is unbounded: no depth cap and no shed-load response.
- Zellij is the only shipped surface; there is no headless or print-mode path for scripts or CI.
- MCP `mcp:` selection filters callable tools only: unselected servers still connect and appear in the prompt, and shared MCP resource tools are not scoped per instance.
- Attachments: image delivery works mechanically but acceptance is per-model, and per-agent permission resolution does not read workspace-root `agents/` definitions.
- Live-model behaviour is uncovered by tests by design; dogfooding in real sessions is the live check.
- Hook activation (pre-commit formatting, `Pi-Session` commit stamping) is injected per pi session via `GIT_CONFIG_*` env by the project-local `.pi/extensions/session-provenance.ts` extension; commits outside pi sessions rooted in this repo are unformatted and unstamped, and during such a session a commit in a foreign repo bypasses that repo's own hooks (ours no-op via self-scope). See [ADR-0008](adr/0008-commit-session-provenance.md).

## Peer chat

`peer_send` (`pi/extensions/peer-chat/index.ts`) lets attended root sessions talk to each other over A2A message-mode on loopback, by explicit human invitation. It is the peer channel ADR-0013 reserves A2A for; local subagent dispatch stays on the private wire above, and the peer extension imports nothing from `pi/extensions/subagents/`.

Boundary contract:

- Roots only: the factory registers nothing in a launched subagent pane (local-wire env present, or depth 1). Subagents never peer sideways or down, and peer chat does not implement the deferred upward subagent-to-caller channel (subagent questions stay reply text per ADR-0014).
- Default inert in root sessions: no listener socket, no own discovery record, and `peer_send` registered inactive until a human opts in (`/peer-inbox`, `/invite`, or the startup default: `--peer-inbox` flag over settings `peerChat.inbox` over off). The slash commands themselves are registered either way.
- Human-gated starts: a mirror grant ledger per pair bounds who may start a conversation. `/invite` mints the first grant; replies-mode peers refuse starts from unknown sessions with a visible reason; `/kick` cuts both directions until a human re-invites. A loop guard behind the grants caps consecutive peer-woken turns.
- SessionId-keyed identity: ledgers and kicks key on sessionId, display labels resolve from live discovery records (a claimed label is only a fallback when no live entry resolves), and messages without a sessionId are refused. Labels are the session's `/name` verbatim (cwd-tail fallback), rewritten live on rename; ambiguous labels are refused by the typed human commands and by `peer_send`, while the picker resolves by position.
- Local discovery only: live sessions announce themselves as 0600 JSON files in a 0700 machine-wide state dir (`agent-workspace/peers` under the XDG state base); readers prune dead-pid entries. There is no cross-machine discovery and no URL invite form.

### Known limitations

Accepted current constraints of the peer channel:

- Same-uid trust boundary: discovery files carry each session's bearer token, so any same-uid process can read tokens and claim any sessionId. SessionId binding stops label spoofing and ledger splitting; it is not authentication.
- The AgentCard is unauthenticated (it reveals only the label) and declares no security schemes, although RPC requires the bearer token; external-framework interop is out of scope until advertised honestly.
- Mirror ledgers are per-session memory: a restart, or a `/reload` that builds a fresh extension instance, resets grants, kicks, and any in-session opt-in back to the startup default (the settings file is the durable opt-in).
- A send ack confirms queuing only, not delivery or reading; the peer model may reply later, or never.
- Raw notice traffic bypasses ledger and kick admission by design (it is how a kick reaches the kicked pane).

## How a session starts

1. Set up once following [Get started](../README.md#get-started) (`mise trust`/`mise install` for pinned versions, or tools already on `PATH` via `WORKSPACE_PROVIDER=path`, then `npm ci` before first launch). Provider failure behavior is specified under Components above; the setup and diagnosis procedure is in the [tool resolution guide](guides/tool-resolution.md).
2. The launcher adds `bin/` to `PATH`, points Zellij to `zellij/` for configuration, and (under the mise provider) re-execs itself through `mise exec` so panes resolve the pinned tools.
3. The home layout opens the selected agent pane (next to a shell pane) in the workspace root; new project tabs open it in a selected project directory. With the default `AGENT=pi`, Pi uses the shared `pi/` agent home. Layout start behavior and session options are in [`zellij/README.md`](../zellij/README.md).

For setup instructions, see [`README.md`](../README.md). For contribution conventions, see [`CONTRIBUTING.md`](../CONTRIBUTING.md).
