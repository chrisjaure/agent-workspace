# Peer agents over A2A: experiment, precedents, and open decisions

Snapshot as of 2026-12-23. Dated research record, not maintained as current truth: living contracts stay in [`docs/architecture.md`](../architecture.md), terms in [`docs/glossary.md`](../glossary.md), and stories in [`docs/personas.md`](../personas.md).

Question under investigation: what would it look like if every agent in this workspace could speak over the A2A protocol, instead of only the one-way root-to-subagent path? The motivating scenario was an `/invite` command letting a human bring one attended root session into another for live peer conversation.

## Experiment: greenfield peer chat

A deliberately separate MVP was built at `experiments/peer-chat/extension.ts` (single file, loaded with `pi -e`), reusing no shipped subagent code: tmpdir discovery files, a message-mode A2A server with an immediate-ack executor, a `peer_send` tool, `/invite` and `/peers` commands, an 8000-character message cap, and a loop guard. This separation was the maintainer's choice so the experiment could test the interaction model without inheriting the job engine.

Manual two-pane findings (researcher and implementor root sessions):

- Both sessions invited each other and exchanged substantive messages; each model also narrated a one-line summary in its own pane after sending.
- Busy delivery works as designed: a peer message sent while the researcher ran a 45-second sleep was queued and answered only after the running turn finished.
- The loop guard allows six consecutive peer-triggered turns; the seventh is delivered without waking the model. Human input in the receiving pane resets the counter and flushes the queue. Caveat: the `peer-msg` transcript entry is written at delivery time, so the transcript alone cannot prove the model had not silently seen a queued message earlier.
- Local human instructions outrank peer traffic: the researcher withheld a correction from the peer under a human embargo, then released and sent it only after the human said to proceed; the implementor then adopted it.
- Models resisted non-substantive probe traffic (bare PONGs, loop-guard pings) until the human explicitly authorized the test in the pane. Test plans for this surface need a human go-ahead step.
- Two collisions were found and fixed: context IDs and fallback labels derived from session-ID prefixes collide for sessions started seconds apart (IDs are time-ordered UUIDv7), so both now hash/use the full or trailing ID parts.
- A picker UI for bare `/invite` was added (single peer skips the picker; cancel aborts silently; typed form unchanged), but remains untested in a real TUI.

Not ready for promotion as-is: no load gating (it listens whenever loaded, risking depth-1 panes), undecided security posture (loopback token in tmpdir), no in-repo tests, and no ADR reconciling root-to-root invite with ADR-0003.

## Use cases: initiator determines synchrony

Recorded maintainer decisions (2026-12-23): cross-framework interop is an indirect goal under the malleability principles; peer consultation is only the current habit, and more autonomous agent interaction could unlock new capabilities; human-initiated interaction should be async by default while agent-initiated interaction may block; visibility of agent-to-agent communication and spawning is required, including in the stretch persona eventually.

| Initiator | Use cases | Synchrony | Lifecycle |
| --- | --- | --- | --- |
| Agent, mid-task | Blocking delegation; mid-job clarification (`request_input` pause/resume) | Blocking default: the caller needs the result to continue | Caller-owned task, terminal result |
| Agent, not waiting | Background delegation, result delivered later | Async opt-in per call | Caller-owned, exactly-once delivery |
| Human opens a job | Delegation as above, instructed in the calling pane | Follows the agent's call | Caller-owned |
| Human opens a channel | Consultation; ongoing collaboration; human-to-human via agents carrying each side | Async default: no terminal result exists | Humans in both panes; silence is a valid end |

Four maintainer user stories were drafted from this into `docs/personas.md` and confirmed by the maintainer (2026-12-23): reliable delegation results, inviting a running peer agent into an async channel, controlling who may start a peer conversation with explained refusals, and visible agent-to-agent traffic with local override.

## Harvesting: should the job engine stop reading replies from the transcript?

Removing reply harvesting entirely was evaluated. Harvesting currently buys: the result text itself, completion independent of the model calling a tool, attribution under interleaving, and blocking same-turn semantics. The surrounding machinery (serialization, completion watcher, abort handling) is not harvesting and would survive.

Precedents from established frameworks: [OpenAI Agents SDK](https://github.com/openai/openai-agents-python/blob/main/src/agents/agent.py) `as_tool()` harvests final output with a fallback to the latest nonempty message; [Claude Code](https://code.claude.com/docs/en/sub-agents) returns only the subagent's final message (background mode notifies asynchronously with a provenance header); [LangGraph](https://docs.langchain.com/oss/python/langchain/multi-agent/subagents) harvests the last message and documents the empty-final-message failure mode; [CrewAI](https://docs.crewai.com/en/concepts/tasks) auto-relays task output; AutoGen uses message-driven routing. Explicit submit-tool-only delivery has one vendor-blog result (12/12 tool deliveries vs 72% text delivery, small self-reported sample): mechanism plausible, evidence thin.

Architect verdict: explicit reply tool primary, harvesting demoted to a bounded, instrumented fallback with a measured retirement trigger; reject immediate removal and reject full peer convergence (the latter conflicts with ADR-0011's rejected async-by-default model and ADR-0005's binding of `request_input` to persisted task state). The architect also found current harvesting misattributes: it scans to end-of-branch, so a human interjection in the worker pane can become the job result. Any retained fallback must be bounded between dispatch and the next non-job user entry. Design precedences proposed: cancelled > input-required > recorded reply > budget-exceeded > bounded fallback > empty.

## Prior art in the same product family: Pi Roam agent-to-agent

Source examined directly: the built-in `pi.agent-to-agent` plugin in `@earendil-works/pi-roam@1.11.0` (installed via the maintainer's `agent-catalog` plugin in `~/pi-roam-plugins`; upstream [earendil-works/pi `apps/roam`](https://github.com/earendil-works/pi/tree/main/apps/roam)). The maintainer's prior hands-on use: inviting agents from other sessions into a session.

How it works:

- Humans shape the substrate: an agent network (a thing in effect at a place) groups sessions; each session has an inbox, `open` or `replies` (Private sessions default to `replies`). Share/invite surfaces explain who can reach whom.
- Tools (`send`, `answer`, `stop`, `list`, `inbox`) go to the main agent only, never subagents. Caller identity comes from the server principal, never from input, and the server decides each call against live facts with named refusals.
- `send` is async and one-way: the message waits for the receiver's run to end (`followUp`) or steers it (`steer: true`), carries a sender block, and returns `{as: "message" | "reply"}` at once. The receiver's final answer is not sent back automatically; replying is a separate explicit send, prompted as "only when useful or asked; never acknowledgements or thanks."
- Loop control is a grant economy: each starting message mints one reply grant; a reply spends the oldest and mints none. Continuing requires a fresh start, which re-checks network and inbox. Beyond that: prompt norms, plus human Stop withdrawing queued peer messages. No mechanical turn counter.
- `answer` reads another session's newest final answers within an entries window, each with author provenance: bounded harvesting as an explicit pull.
- Visibility is product surface: per-tool switches and inbox in Settings, Share notes, sender lines in transcripts, tool steps in plain words.
- The broker is in-process within one Roam server. It validates the interaction model, not the wire protocol; cross-framework interop remains the case for A2A-the-protocol at peer boundaries.

## Prior art: Pi Roam subagents

Source examined directly: the built-in `pi.subagents` plugin in the same `@earendil-works/pi-roam@1.11.0` package (`plugins/subagents/`, README plus `tool.ts`, `tasks.ts`, `outcome.ts`). Roam subagents are durable conversations on one server worker; ours are separate Pi processes in Zellij panes, so this is a reference for semantics and API shape, not code or transport.

- Tools are one per action behind code mode: `spawn`, `send`, `answer`, `stop`, `list`, `update`. Spawn/update/stop are main-agent only; a subagent keeps `send`/`answer`/`list` in every allowlist and may message main (`to: "main"`) or siblings. Names address subagents; archiving replaces pane reaping, and a main-agent send restores an archived subagent.
- Default is async: without `wait`, a spawn/send answers at once and the subagent's answer arrives later as a `<sender kind="subagent">` message mid-turn, with no polling. `wait: true` resolves the call with the answer instead; `once: true` archives after answering. Ours blocks by default (`wait: false` opts into async), so the default is an open divergence below.
- Outcomes are computed from the settled submission record: the answer entry belonging to that submission anchors attribution, and a structured `reply` value is read only from tool results immediately after that answer entry, bounded by the number of calls. This is the architect's bounded harvesting implemented as the normal path, not a fallback.
- A `reply` tool exists only when spawn supplies a JSON `schema` (structured one-shot fan-out). The general contract is "final answer is the report"; there is no general explicit-reply requirement. This cuts against making a reply tool primary for harvesting, and for keeping bounded harvesting as the designed mechanism with `reply` scoped to structured results.
- No `request_input` pause state: a subagent's question is a `send` message, and the answer is a `send` back. Our persisted input-required pause (ADR-0005) is a deliberate difference Roam neither validates nor refutes.
- Delivery is durable and exactly-once per sender: carrier tasks report in the commit that ends them, pending deliveries resume after restart and arrive even if the tools are later switched off, a person's Stop is reported to each sender once, and archiving withdraws queued input. No effort cap: subagents share the session budget.
- Visibility is a product surface: a subagent bar, a Failed/Running/Done list with name, model, and elapsed time, and a per-subagent tab whose transcript has its own composer so a person can write to the subagent directly.

## Aligned direction: A2A only at the peer boundary

Confirmed maintainer direction (2026-12-23, worked through one-by-one): stop using A2A for local subagent delegation; use A2A only where a real external peer needs the protocol. Local delegation keeps a single model-facing tool (renamed `talk_to_agent` to imply back-and-forth exchange) but moves to a private local transport; ADR-0002's transport decision is superseded, not stretched. This reverses the earlier convergence premise of one shared A2A transport.

API sketch:

| Surface | Local delegation (private wire) | Peer channel (A2A) |
| --- | --- | --- |
| Agent tools | `talk_to_agent` (start-or-continue, blocking default, `wait: false` for async) and `stop_agent` at root; subagents get one upward channel to their caller (questions as messages, fire-and-continue) and no sideways or downward messaging; Roam-style action split rejected | `peer_send` returns `{as: start\|reply}` or a named refusal; add a `peer_list` tool form; `peer_answer` out of v1 |
| Human commands | `/agents` optional (`bench agents` covers it today) | `/invite [label\|url] [message...]` opens the channel and mints the first grant; `/peers` shows origin/inbox/grants; `/peer-inbox open\|replies` (default `replies`) |
| Listener | Receiver tooling only in launched panes | A2A server only in the peer extension, default-inert until explicit opt-in; Agent Card advertises message mode and a security scheme, no delegation skills |
| Delivery into a session | Job result as tool result or completion message (unchanged) | Framed `peer-msg` custom message, never the user role |

Gating: root attended panes get delegation and peer tools; launched subagent panes get neither peer tools nor a peer listener; external A2A peers reach only the peer server, subject to inbox and grant rules.

## Convergence boundaries for this workspace

With A2A removed from local delegation, the mechanisms share only generic primitives: atomic discovery-file read/write for the peer roster, and the grant-ledger pattern. Must stay separate: discovery record schema and lifecycle (subagent-scoped state dir is not shareable), client flow control (private job channel vs send-and-await-ack), executor (job engine vs message-mode ack), delivery channel (peer content must never enter a session under the user role; it is framed as not from the human), registration gating and permission policy, model-facing tools, and attachments. The peer roster must bind routing to session identity, not self-asserted labels. A promoted peer extension must be default-inert (no sockets, files, or tools until explicit human opt-in), since Pi auto-loads top-level extension files.

## Decision: peer turn bound is a grant economy (2026-12-23)

Chosen over the experiment's silent 6-turn counter, because Roam provides a reference implementation of the rules, ledger, and refusal texts. Confirmed by the maintainer (2026-12-23), alongside the user stories.

| Criterion | Silent counter (experiment) | Grant economy (Roam) |
| --- | --- | --- |
| Loop safety | Stops waking the model after 6 consecutive peer turns | A reply spends a finite grant; an unsolicited exchange cannot sustain itself |
| Collaboration autonomy | Stalls until a human types in the receiving pane | Continues indefinitely through permitted new starts, each re-checked against inbox permission |
| Failure visibility | Seventh message queues silently; discoverable only in the transcript | Refusal returns to the sender's tool result naming the rule (`replies-only`, and equivalents) |
| Implementation cost | Already built | New per-pair ledger plus inbox modes |

Adaptation needed: Roam's broker is one server holding the ledger for both sides. Here the peers are independent processes, and only our side is built: the workspace extension keeps a local per-pair ledger derived from its own observed traffic (an outbound send is a reply when we hold a grant for that peer, otherwise a start; an inbound message spends a grant owed to the sender when one exists, otherwise it is a start minting a reverse grant). No counterpart cooperation or protocol extension is required. The sending tool enforces locally so the refusal is visible to our model; the receiver enforces as backstop, dropping unpermitted messages with a pane notice instead of queueing silently. A foreign peer that ignores the economy is simply refused or dropped by our side. The existing counter survives only as a backstop. Inbox modes ride on top: `replies` (only introduced peers and grant-holders may send) and `open` (any roster peer may start); the startup default is `off`, so the listener stays inert until a human or config enables it. A human `/invite` is the first start and mints the first grant.

Implemented in the experiment (2026-12-23) with a two-instance harness: cold model start to a replies-default peer refused locally; invite-minted reply delivered; second send refused visibly; re-invite re-enables; open mode admits a cold start; a raw foreign start is dropped by the receiver backstop with a pane notice and a refusal ack. The six-turn counter remains only as a wake limiter behind the grants.

Alignment check against Roam's rules (source re-read): the mint/spend skeleton matches, with two recorded deviations. First, admission: Roam's `replies` mode admits only grant-spending replies (a start is never admitted), while the experiment admits starts from already-introduced peers, per the maintainer's decision (2026-12-23) against re-inviting per round; the compensating brake is `/kick <label>`, the symmetric counterpart of `/invite`: it cuts both directions (local refusal plus receiver backstop, even against a spoofed invite), delivers one notice into the kicked pane, and only a fresh `/invite` from the kicking pane restores the chat. Second, authority: Roam's single server store is authoritative and durable with idempotent spends; the experiment keeps two in-memory mirror ledgers derived from observed traffic (only our side is built), so a lost ack can refund a spend and a restart zeroes the ledger. Inbox here is an admission policy per pane (`open`: any live peer may start; `replies`: introduced peers only), not a message store.

## Local wire research (2026-12-23)

Candidates for the private local delegation transport, scored against this workspace's constraints: separate Pi processes in Zellij panes, single user, Linux, ephemeral panes, in-memory tasks today, launcher already allocates loopback ports under a lock and scans the registry, registry files are mode 0600 with a per-instance bearer token, delegation client polls every 200 ms.

| Criterion | Loopback HTTP, private JSON | Unix domain socket | File-based job queue |
| --- | --- | --- | --- |
| Reuse of existing lifecycle | Full: port allocation, registry `{port, token}`, bearer auth, readiness poll, and poll/cancel client logic survive; only the A2A SDK handler and task shapes are replaced | Partial: registry and locking survive, but port scan is replaced by socket-path allocation | Partial: registry and atomic-write primitives survive, but dispatch/result correlation is new |
| Client machinery in Node | Global `fetch`, already used | Global `fetch` cannot use Unix sockets; needs an undici `Agent` dispatcher with `connect.socketPath` (undici is currently only a transitive dependency) or hand-rolled `node:http` with `socketPath` | New inbox watcher in the receiver (poll or `fs.watch`), new result-file convention |
| Path limits | None | Linux `sun_path` holds 107 usable bytes; the state dir plus `<name>--<uuid>.sock` measures about 132 bytes here, so socket files need hashed short names and still break under longer home or XDG paths | None |
| Auth | Bearer token in the mode-0600 registry (already built) | Filesystem permissions, plus `SO_PEERCRED` peer credentials; both moot at single-user scope, where every local process is the same uid | Filesystem permissions on the queue directory |
| Durability | None (same as today: tasks die with the receiver process) | None, plus stale-socket cleanup after crashes | Dispatch survives receiver restart, at the cost of orphan semantics when a caller dies mid-job |
| Latency | Existing 200 ms poll, unchanged | Same poll unless long-lived connections replace it | Poll-interval bound unless `fs.watch` (unreliable across filesystems) is added |

Decision (confirmed 2026-12-23): loopback HTTP with a private JSON protocol (submit/cancel/result endpoints) as the first private wire. It isolates the transport swap to the server app, client construction, and executor interface, keeps every lifecycle guarantee the launcher already provides, and defers socket or queue machinery until a measured need (port scarcity, cross-user peers, restart durability) appears. The ADR superseding ADR-0002 is drafted at merge intent, per the ADR timing rule in CONTRIBUTING.

## Private wire contract constraints (peer consultation, 2026-12-23)

Produced by dogfooding the peer experiment itself: a second attended session (`wire-reviewer`, read-only consultant) reviewed the current transport code and returned ranked findings with file/line evidence. Accepted as design constraints for the private wire:

- Submit stays ack-only (202 immediately after validation and engine submit); the caller generates the `jobId` so an abort-before-ack is recoverable and retries dedupe, instead of today's invisible orphan past the 2 s ack grace.
- A private result store replaces the SDK task store's retention role: terminal outcomes retained for the receiver's lifetime, reads non-consumptive (blocking poll, watcher reconcile, and stop-confirm all read), and `404 unknown` distinct from `working` and mapped to a receiver-restarted error so watchers fail boundedly instead of polling forever. Exactly-once delivery stays client-side (delivered flag plus persisted watcher state).
- Cancel delegates to engine settle and never synthesizes a terminal state in the store; queued jobs cancel immediately, running jobs return `working` until the host actually settles. Fresh-signal abort for cancel calls is preserved (never the caller's signal).
- `GET /health` (unauthenticated, no secrets) carries `{name, protocol: "local-wire/1", instanceId}`; the launcher's reuse/readiness gate compares name and protocol, and a mismatch takes the close-and-respawn path rather than allocating a second port.
- Structured errors survive field-for-field: result/error payloads carry `{state, reply?, errorKind?, detail?, turns?}` so caller-visible outcome kinds (cancelled, budget-exceeded, empty-reply, unauthorized, timeout) do not degrade to a generic failure. New outcome precedence after dropping `input_required`: cancelled > budget-exceeded > completed/empty-reply.
- Attachments are validated and materialized before the ack (rejection creates no job, no watcher), chosen over today's after-ack terminal-failure parity because in `wait: false`/timeout flows a synchronous rejection reaches the turn that can still fix it. File references only (no upload endpoint), with the existing path-policy and size/file-count caps producing the same error kinds.

Endpoint surface: `GET /health`, `POST /jobs` (202 `{jobId, contextId, state}`; an identical-payload duplicate jobId returns the current snapshot idempotently; 409 on jobId reuse across contexts or with a divergent payload), `GET /jobs/{jobId}` (non-consumptive snapshot; a pre-ack in-flight submit reads `working`), `POST /jobs/{jobId}/cancel` (idempotent snapshot: `cancelled` / `working` / terminal state). Client-side wait expiry is not a server outcome: the job keeps running under the completion watcher. Port/token allocation risks are pre-existing and unchanged by the wire; recorded, not solved here.

## Resolved decisions (2026-12-23, one-by-one)

- Stories and grant economy confirmed (above).
- Local wire: private loopback HTTP/JSON (research above). Socket and file-queue machinery are deferred until a measured need appears.
- Harvesting: bounded, submission-anchored harvesting is the designed path (fixing the current end-of-branch scan); any explicit `reply` tool is scoped to structured results via a schema parameter, not a general replacement. This revisits the architect's option (b).
- Synchrony: blocking remains the delegation default; `wait: false` is the async opt-in. Roam's async-by-default is not adopted.
- Clarification: question-as-message, fire-and-continue variant. A subagent sends questions to its caller as ordinary messages and proceeds; the answer arrives as a follow-up message. The persisted `input_required` pause (ADR-0005) is superseded, and harvesting needs no awaiting-input signal under this variant because an intermediate send is a tool call, not harvested prose.
- Subagent messaging: upward to caller only. No sideways or downward spawning messaging; the ADR-0003 root hierarchy stands.
- Tool surface: one delegation tool, renamed `talk_to_agent` so the name implies back-and-forth exchange. Roam's `spawn`/`send`/`answer` split is rejected for caller-owned jobs.
- Peer listener: default-inert. Startup default comes from `--peer-inbox` flag, else `.pi/peer-chat.json` `peerInbox`, else `off` (values `open|replies|off`, trusted projects only for the file); `/peer-inbox` and `/invite` enable listening for the session and override the startup default without writing back. `peer_send` starts inactive and activates on enable or first inbound delivery. `peer_answer` is out of v1 (message-mode peers have no final answer to pull).
- Shipped since the decisions above: the private local wire for subagent delegation, and the peer experiment's hardening checkpoints (load gating off in subagent panes, sessionId-bound roster, discovery-file posture, in-repo tests), verified in a live two-pane TUI test.
- Cross-machine discovery: deferred until an external peer exists; the `/invite <url>` form is the escape hatch.

## Remaining open work

1. Peer promotion: the experiment lands first; promotion to a shipped extension is a separate slice (move out of `experiments/`, promotion ADR scoping root-to-root peer chat with harvesting policy as a separable ADR, same-change doc updates in architecture, glossary, creating-agents guide, and the malleability map).
2. Upward caller channel for subagents (the fire-and-continue half of the clarification decision): not yet built. Current interim semantics, recorded in the architecture doc, are question-in-reply-text ending the job. The channel needs its own named slice; until it lands, the interim semantics are the shipped ones and must not silently become permanent without that slice deciding so.
