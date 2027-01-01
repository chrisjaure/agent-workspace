# Agent-to-agent use cases, patterns, and control loops in this workspace

Research record, 2026-12-24. This is a dated snapshot, not maintained as current truth: living contracts stay in [`docs/architecture.md`](../architecture.md), [`docs/guides/creating-agents.md`](../guides/creating-agents.md), [`docs/glossary.md`](../glossary.md), and the decision records under [`docs/adr/`](../adr/README.md).

Question under investigation: what concrete agent-to-agent workflows do the mechanisms in this workspace enable today, what external multi-agent patterns do they map to, and what would a HumanLayer-style context-engineering and control-loop design add?

Method: local document and code inspection plus web search/fetch of primary external sources. No tests, live delegation, or peer-chat sessions were executed during this research. External sources were read through search/fetch excerpts; paper citations are based on abstracts and excerpts, not full-text reads.

## Summary

- The workspace has a real but deliberately small agent-to-agent (A2A) substrate: root-to-subagent delegation (`talk_to_agent`, `stop_agent`), root-to-root peer chat (`peer_send` over A2A), cross-session memory search (`session_search`), layered instructions and skills, shared git/filesystem state, and a change-aware check gate.
- The best enabled patterns are root-mediated specialist workflows: parallel review boards, generator-critic loops, async research fan-out, spec interviews, multi-model judge panels, documentation/ADR gates, and cross-session decision archaeology. Peer chat adds true symmetric collaboration between attended root sessions.
- Not supported today: subagent meshes or swarms, mid-job clarification, unattended peer loops, headless or CI orchestration, cross-directory subagent launches, and shared memory beyond the filesystem.
- HumanLayer's strongest fit is its context-engineering and control-loop framing: subagents as context firewalls, frequent intentional compaction, and loops with an explicit set point, sensor, controller, actuator, disturbances, flow control, dampener, and memory. This repo has most parts for local, human-launched loops; it lacks scheduling, PR bounding, and a headless surface.

## 1. Mechanism inventory in this workspace

### 1.1 Subagent delegation (`talk_to_agent`, `stop_agent`)

**Definitions.** Each agent is a folder at `agents/<name>/AGENT.md`; the folder name must match the frontmatter `name` (`pi/extensions/subagents/definition.ts:283-292`; [creating-agents guide](../guides/creating-agents.md)). Frontmatter supports `name`, `description`, `model`, `thinking`, `tools`, `skills`, `mcp`, `harness_override`, and `max_turns` (`definition.ts:132-245`). Private skills live under `agents/<name>/skills/<skill>/SKILL.md` and always load for that agent ([ADR-0016](../adr/0016-per-agent-definition-folders.md)).

| Definition | Model / thinking | Tools | Scope and bounds |
| --- | --- | --- | --- |
| `advisor` (`agents/advisor/AGENT.md:1-10`) | `opencode-go/kimi-k3.2-flash`, medium | `read` | Read-only independent second opinion; `max_turns: 4`; no MCP; must receive context files via attachments because it cannot run git, tests, or shell |
| `architect` (`agents/architect/AGENT.md:1-12`) | `opencode-go/kimi-k3.2-flash`, high | `read, grep, find, ls` | Direction reviewer against governing documents; `max_turns: 40`; private `refactoring` skill in `agents/architect/skills/refactoring/SKILL.md` |
| `comment-sicko` (`agents/comment-sicko/AGENT.md:1-12`) | `opencode-go/kimi-k3.2-flash`, high | `read, grep, find, ls, codemode` | Report-only comment auditor; `max_turns: 40`; `mcp: []` |
| `researcher` (`agents/researcher/AGENT.md:1-12`) | `opencode-go/subq-savant-1.5`, high | `read, grep, find, ls, codemode` | Long-context local and web research; `max_turns: 40`; `mcp: [parallel-mcp-custom]` |
| `reviewer` (`agents/reviewer/AGENT.md:1-10`) | `opencode-go/kimi-k3.2-flash` | `read, grep, find, ls` | Read-only code/document reviewer; `max_turns: 40` |
| `worker` (`agents/worker/AGENT.md:1-12`) | `opencode-go/muse-ember-1.1`, medium | `read, grep, find, ls, bash, edit, write` | General scoped worker; the only shipped definition with write and shell access; `max_turns: 25` |

**Launch path.** There is no manual launch CLI or `pi subagents` command. `pi/extensions/subagents/index.ts` registers the root-side tools (`agent-tools.ts`) and the pane-side receiver (`agent-receiver.ts`). `talk_to_agent` calls `ensureSubagent` in `launcher.ts`, which compiles the definition into a `pi --session-id agent-<name>-<context>` command and spawns a Zellij stacked, unfocused, close-on-exit pane (default surface in `launcher.ts`; [architecture](../architecture.md) "Agent delegation"). Subagent panes run with `PI_CODING_AGENT_DIR` pinned to this workspace's `pi/`, require `pi/auth.json`, and receive `AGENT_DEPTH=1`. Ports are allocated from 9921-9999 under a filesystem lock (`launcher.ts:128-129`, `launcher.ts:585-625`), and idle instances are reaped after 120 seconds (`launcher.ts:124`). `bench agents [--json]` is observation-only (`bin/bench-commands/agents`).

**Tools and result contract.**

- `talk_to_agent({ name, task, contextId?, attachments?, timeout?, wait? })` is registered at `pi/extensions/subagents/agent-tools.ts:463-560`. Success returns `{ status: "completed", reply, contextId, taskId, endpoint }`. A `timeout` or `wait: false` returns `{ status: "timeout" | "working", contextId, taskId, endpoint }`. Failures return `{ error: { kind, message, retryable }, contextId, endpoint? }`. Error kinds are `aborted`, `budget_exceeded`, `timeout`, `unauthorized`, `empty_reply`, `launcher_error`, `malformed_response`, `transport_error`, `agent_error` (`delegate-errors.ts`; [creating-agents guide](../guides/creating-agents.md)).
- `stop_agent({ name, contextId, taskId })` is registered at `agent-tools.ts:563`. It resolves an already-running instance from the registry, never spawns a pane, cancels via the private wire, and suppresses pending delivery. It returns `cancelled`, `cancel_requested`, or `already_finished`, or a classified error. If stop fails and the receiver reports 404 (job already gone), the suppressed watcher is not restored; otherwise it is resumed (`agent-tools.ts` `executeStopAgent`; [ADR-0013](../adr/0013-private-local-wire-for-subagent-delegation.md)).

**Context isolation and parallel-safe instances.** One instance exists per `(name, contextId)` pair: a fresh conversation on a fresh context, or the same conversation when `contextId` is reused (`docs/architecture.md` "Known limitations"; [creating-agents guide](../guides/creating-agents.md)). `contextId` accepts `[A-Za-z0-9_-]` and is limited to 64 characters (`launcher.ts:126`, `launcher.ts:817-824`). The same definition can run in multiple contexts in parallel; within one instance the job engine serializes jobs (`job-engine.ts`). Root can call several `talk_to_agent` tools in one turn: blocking calls execute in parallel but the turn waits for all of them, and `wait: false` lets them run as background tasks across distinct contexts ([architecture](../architecture.md) "Known limitations"). Depth is capped at 1: subagents cannot call `talk_to_agent` or `a2a_*` tools (`definition.ts:245-249`, `agent-tools.ts:410-413`, `launcher.ts:809-814`).

**Async delivery.** Delegation is blocking by default. A per-call `timeout` bounds only the post-ack wait; on expiry the subagent keeps running and returns `status: "timeout"` ([ADR-0011](../adr/0011-bound-delegate-waits-never-abort-on-deadline.md)). `wait: false` returns right after dispatch. Both arms start a completion watcher (`completion-watcher.ts`) that polls the receiver's retained snapshot with bounded backoff and injects a `subagent-result` custom message exactly once into the owning root session, using `deliverAs: "steer"` and `triggerTurn: true` (`agent-tools.ts:171-187`). Pending watcher handles persist under the state dir keyed by root session ID and rehydrate on `/reload` or same-session restart, but delivery is scoped to that root session: a job finishing after the root session ends for good delivers nothing ([architecture](../architecture.md) "Known limitations").

**Attachments.** Callers pass local file paths; the client sends `file://` references without reading bytes, and the receiver resolves the realpath, checks it against `path_read` (in workspace) or `external_directory_read` (outside), and prepends the contents to the subagent's first prompt (`delegate-attachments.ts`; `agent-receiver.ts:286-365`; [ADR-0007](../adr/0007-subagent-attachments.md)). Limits are 8 files, 512 KiB per file, and 1 MiB total (`delegate-attachments.ts:25`; `agent-receiver.ts:286-288`). The global permission config allows `/tmp/*` as an external directory and denies `*.env` files (`pi/extensions/pi-permission-system/config.json`).

**Job semantics.** `pi/extensions/subagents/job-engine.ts` is transport-independent: per-context serialization, a snapshot index before dispatch, reply harvesting bounded to the job's own submission window (its user entry to the next user entry), cancel/settle ordering, heartbeat, and the per-definition turn budget (`max_turns`). There is deliberately no job deadline: only the turn budget fires automatically, at `turn_end`. `job-service.ts` validates submit bodies, materializes attachments before acknowledgement, and retains terminal snapshots non-consumptively for the receiver's lifetime. `server.ts` exposes `/health`, `POST /jobs`, `GET /jobs/{id}`, and `POST /jobs/{id}/cancel`; `wire.ts`, `client.ts`, `delegate-client.ts`, and `delegate-errors.ts` hold the wire primitives, polling, dispatch/abort policy, and error classification. The client polls every 200 ms, uses a 30-second dispatch timeout, and a 5-second cancel bound (`delegate-client.ts:19-24`).

**Asking questions.** There is no pause state and no ask tool. A subagent that needs caller input asks in its reply text and ends the turn; the caller answers by calling `talk_to_agent` again with the same `contextId`, which starts a follow-up job in the same conversation ([ADR-0014](../adr/0014-bounded-harvesting-and-question-as-message.md)). An empty harvested reply is surfaced as `empty_reply` rather than borrowing another speaker's text.

**Test coverage.** `tests/agent-launcher.test.ts` covers definition parsing/compilation, launcher lifecycle, port allocation, reuse, and surface behavior; `tests/agent-receiver.test.ts` covers the SDK surface, question-as-message, turn budget, no job deadline, abort/settle races, the authorizer link, attachments, and snapshot retention; `tests/agent-tools.test.ts` covers the tool, local-wire client, and TUI rendering. Live model behavior is explicitly not covered by tests ([architecture](../architecture.md) "Known limitations").

### 1.2 Peer chat between attended root sessions

`pi/extensions/peer-chat/` is the symmetric root-to-root A2A channel ([ADR-0015](../adr/0015-peer-chat-between-attended-root-sessions.md)).

- **Tool and commands:** `peer_send({ peer, text })` is registered inactive and activates after peer opt-in or first inbound delivery (`peer-chat/index.ts:379-466`). `/peers`, `/peer-inbox [open|replies|off]`, `/invite [label|message...]`, and `/kick [label]` are registered by `peer-chat/commands.ts`.
- **Default inert and roots only:** the extension registers nothing in launched subagent panes (`AGENT_LOCAL_PORT`, `AGENT_INSTANCE_ID`, or `AGENT_DEPTH=1`, `peer-chat/index.ts:94-101`). It holds no socket, writes no discovery record, and keeps `peer_send` inactive until a human enables it (`peer-chat/index.ts:303-342`).
- **Transport:** A2A message-mode over loopback JSON-RPC (`peer-app.ts`, `peer-client.ts`), with ports 10021-10120 by default (`peer-app.ts:28-40`), a 1 MiB JSON body limit, and an 8000-character message cap (`peer-app.ts:31`, `peer-app.ts:380-388`).
- **Discovery and identity:** live sessions write 0600 JSON records into a 0700 machine-wide state directory under the XDG state base (`peer-chat/discovery.ts`). Identity is keyed on `sessionId`; labels are the session `/name` verbatim with cwd-tail fallback; ambiguous labels are refused by typed commands and `peer_send`.
- **Grants and loop control:** a mirror grant ledger bounds starts. `replies` mode (default) admits replies and already-introduced peers; `/invite` mints the first grant; `/kick` cuts both directions until re-invited. A loop guard caps consecutive peer-woken turns at 6 (`peer-chat/index.ts:38`, `index.ts:184`); the next message is queued without waking the model. Incoming messages are injected as `peer-msg` custom messages with `deliverAs: "followUp"` (`peer-chat/index.ts:173-216`).
- **Known limits:** same-uid trust boundary (discovery files carry bearer tokens); unauthenticated AgentCard; ledgers reset on restart or `/reload`; send acknowledgement means queued only, not delivery or reading; raw notice traffic bypasses ledger admission; no cross-machine discovery or URL invite form (`docs/architecture.md` "Peer chat" known limitations; `docs/research/peer-agents-a2a.md`).

Prior art recorded by the peer-chat research includes Pi Roam's `pi.agent-to-agent` and `pi.subagents` plugins in `@earendil-works/pi-roam@1.11.0`, whose source was examined in [`peer-agents-a2a.md`](peer-agents-a2a.md) (upstream [earendil-works/pi Roam](https://github.com/earendil-works/pi/tree/main/apps/roam)). Its grant-economy rules and bounded `answer` pull informed this repo's ledger design.

### 1.3 Supporting primitives

**Cross-session memory: `session_search`.** `pi/extensions/session-search.ts` registers `session_search({ query, scope?, limit? })`, searching previous Pi sessions' distilled memory (blackhole observations, reflections, compaction summaries) through an FTS5 SQLite index (`pi/extensions/session-search/sqlite-index.ts`, index filename `session-search.sqlite`). Quoted queries match phrases; unquoted queries match all keywords, with any-word relaxation and no match falling back to unranked raw user/assistant text search. Scope is `project` by default or `all`; the current session is excluded, and the tool description points to `vcc_recall` for the current session (`session-search.ts:23-40`). Hits include session file and entry ID so a caller can `rg` or `read` the original session file.

**Codemode.** Pi's `codemode` tool runs a JavaScript script that calls other Pi tools in parallel and returns only selected output; the Pi docs are at `/home/chrisjaure/.local/share/mise/installs/pi/1.11.0/pi/docs/codemode.md`. In this repo it is scoped by definition: `researcher` and `comment-sicko` declare it, and all other subagents have it excluded (`definition.ts:405-410`). Root sessions do not enable `codemode` in `pi/settings.json` (no `defaultTools` entry; Pi's default tools are `read`, `bash`, `edit`, `write`, per `/home/chrisjaure/.local/share/mise/installs/pi/1.11.0/pi/docs/settings.md`). It is an in-agent batching/filtering primitive, not an inter-agent transport.

**Layered instructions and skills.** `pi/AGENTS.md` is the global behavior layer; `AGENTS.md` carries repo guidance and an instruction map; `AGENTS.local.md` is clone-specific and gitignored; skills add task procedures. Global skills are `context-audit`, `decompose-problem`, `documentation`, `mode-challenge`, `mode-clarify`, `mode-trace`, and `skill-writing`. Agent-private skills live beside the definition (ADR-0016).

**Shared filesystem, git, and provenance.** Every agent launched by a root runs in that root's `process.cwd()` and shares the git working tree. Durable artifacts (markdown plans, diffs, ADRs, reports, tests) are the built-in shared memory. `.pi/extensions/session-provenance.ts` activates the repo hooks through `GIT_CONFIG_*`; `.githooks/prepare-commit-msg` appends a `Pi-Session:` trailer; `scripts/pi-session-provenance` rolls those trailers up for ADR Provenance lines.

**Checks and gates.** `mise.toml` defines `mise run check` (affected selection over leaf tasks: `check:shellcheck`, `check:portability`, `check:commit-provenance`, `check:precommit-hook`, `check:docs`, `check:extension`, `check:audit`) and `mise run check:full` (CI mirror). `tests/check.sh` runs static/behavioral components concurrently; `tests/extension-check.sh` selects affected TS tests from the import graph via `scripts/affected.ts` (ADR-0010); `scripts/check-audit.ts` fails closed on dirty files no check component claims. `tests/check-report.sh` is a quiet wrapper: one `check ok: ...` line on success, or `check FAILED: ...`, a short excerpt, and `full log: <path>` on failure.

**Observation and human surface.** `bench agents [--json]` lists live subagent instances (`bin/bench-commands/agents`); `bench edit`, `bench diff`, and `bench doctor` are the human commands (`README.md`). Zellij is the only shipped execution surface; there is no headless or print-mode path ([architecture](../architecture.md) "Known limitations"). `zellij/layouts/Agent.kdl` defines the workspace tab and new-tab template.

### 1.4 Present today, underused, and adjacent

**Present today (a):** all mechanisms above are implemented and described in the repo, with unit/integration tests for the extensions.

**Present but underused (b):**

| Capability | Evidence | Why underused / what unlocks it |
| --- | --- | --- |
| `wait: false` background fan-out with exactly-once result delivery | `agent-tools.ts:171-187`, `completion-watcher.ts`, `docs/architecture.md` "Known limitations" | Default examples remain blocking; async is opt-in per call |
| `contextId` follow-up conversations | `agent-tools.ts`, ADR-0014, known limitations | Manual ID plumbing; no structured conversation handle |
| `timeout` plus later delivery | `delegate-client.ts`, `completion-watcher.ts` | No built-in prompt template showing "dispatch, continue, collect" |
| `stop_agent` cancellation with delivery suppression | `agent-tools.ts:563`, `executeStopAgent` | Not mentioned in everyday workflows |
| Attachments for diffs/logs | `delegate-attachments.ts`, ADR-0007, `advisor` description | Requires caller to create a file and pass the path |
| Definition-scoped `skills` and `mcp` | `definition.ts:326-399` | Only `architect` has a private skill; only `researcher` grants the web MCP server |
| `codemode` in subagents | `definition.ts:405-410`; `agents/researcher/AGENT.md`, `agents/comment-sicko/AGENT.md` | Only two definitions declare it; root does not enable it |
| Peer chat between root sessions | `pi/extensions/peer-chat/`, ADR-0015 | New, default inert, human-gated by design |
| `session_search` as a subagent priming input | `pi/extensions/session-search.ts` | Root must search and pass results; subagents' tool allowlists do not include it |
| `architect` private skill pattern | `agents/architect/skills/refactoring/SKILL.md` | Single example; reusable for other agent-only procedures |

**Adjacent mechanisms needing a small extension (c):**

- Mid-job upward channel from subagent to caller: explicitly deferred by ADR-0014; current interim semantics are question-as-terminal-reply, costing one extra delegation.
- Structured reply/schema for fan-out results: explicitly a future schema-scoped option in ADR-0014.
- Per-call effort/spend budget and soft wrap-up: TODO [agent-effort-control](https://github.com/chrisjaure/agent-memory/blob/main/Projects/agent-workspace/Todos/agent-effort-control.md); model, thinking, and `max_turns` come only from the definition (`docs/architecture.md` "Known limitations").
- External A2A peers, cross-machine discovery, URL invite, `peer_answer`: deferred in ADR-0015 and `docs/research/peer-agents-a2a.md`.
- Shared private-skill library across agents: ADR-0016 records that a shared library more than two agents draw from is a reversal trigger.
- Cross-directory subagent launch: the launcher has no `cwd` parameter; it uses `process.cwd()` (`launcher.ts` default surface call).
- Headless/CI loop runner: Zellij is the only surface (`docs/architecture.md` "Known limitations").

## 2. External agent-to-agent and multi-agent patterns

Primary/authoritative sources located:

| Pattern | Source | Key claim / detail |
| --- | --- | --- |
| Prompt chaining, routing, parallelization, orchestrator-workers, evaluator-optimizer | Anthropic, [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) (2024-12-19) | Orchestrator-workers fits tasks whose subtasks cannot be predicted in advance; evaluator-optimizer fits clear evaluation criteria where iterative refinement helps |
| Orchestrator-worker research system | Anthropic, [How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) (2025-06-13) | Multi-agent research outperformed single-agent Claude Opus 4 by 90.2% on the internal research eval; agents use about 4x chat tokens and multi-agent systems about 15x; parallel tool calls were a major lever |
| Five coordination patterns | Anthropic/Claude, [Multi-agent coordination patterns](https://www.claude.com/blog/multi-agent-coordination-patterns) | Generator-verifier, orchestrator-subagent, agent teams, message bus, shared-state; orchestration-subagent recommended as the lowest-coordination default |
| Subagents, handoffs, skills, router | LangChain, [Multi-agent](https://docs.langchain.com/oss/python/langchain/multi-agent) | Subagents route everything through a main agent; handoffs change behavior dynamically; router classifies then dispatches; stateful patterns save 40-50% of calls on repeat requests while stateless subagents keep consistent cost |
| Handoffs vs agents-as-tools | OpenAI, [Orchestration and handoffs](http://developers.openai.com/api/docs/guides/agents/orchestration); [Agents SDK handoffs](https://openai.github.io/openai-agents-python/handoffs) | Handoffs transfer ownership; agents-as-tools keep the manager responsible for the final answer. Start with one agent; add specialists only when contracts change |
| Review and critique / coordinator / parallel / swarm | Google Cloud, [Choose a design pattern for your agentic AI system](https://docs.cloud.google.com/architecture/choose-design-pattern-agentic-ai-system) | Review-and-critique is the generator-critic pattern; parallel lowers latency but adds cost and synthesis complexity; swarm is most complex/costly with loop risk |
| Self-Refine | Madaan et al., [Self-Refine](https://proceedings.neurips.cc/paper_files/paper/2023/file/91edff07232fb1b55a505a9e9f6c0ff3-Paper-Conference.pdf) (NeurIPS 2023; [code](https://github.com/madaan/self-refine)) | One model alternates feedback and refinement across seven tasks |
| Multiagent Debate | Du et al., [Improving Factuality and Reasoning in Language Models through Multiagent Debate](https://proceedings.mlr.press/v235/du24e.html) (ICML 2024) | Multiple instances propose and debate reasoning over rounds to reach a common answer; improves math and strategic reasoning |
| Agent-as-a-Judge | [Agent-as-a-Judge](https://arxiv.org/html/2410.10934) | Agentic systems evaluate agentic systems with intermediate feedback, applied to code generation |
| Coordination topology comparison | [MultiAgentBench](https://aclanthology.org/2025.acl-long.421.pdf) (ACL 2025) | Compares star, chain, tree, graph protocols; graph performs best in the research scenario, with planning improving milestone rates |
| Red-team debate | [RedDebate](https://proceedings.mlr.press/v306/asad26a.html) (ICML 2026) | Multi-agent argumentation across debate scenarios uncovers unsafe failure modes automatically |
| Supervisor/worker, fan-out/fan-in, critic/verifier, DAG, swarm | [Warp docs: Multi-agent orchestration](https://docs.warp.dev/platform/orchestration) | Critic/verifier is writer proposes, critic reviews, writer revises until approved or budget exhausted; swarms are harder to debug |
| Subagents, dynamic workflows, advisor | [Claude Platform docs: Multiagent orchestration](https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration) | Subagents for parallelization, specialization, and escalation; dynamic workflows program many agents and combine results |

## 3. Mechanism to capability map

| Mechanism (evidence) | What exists | A2A capability unlocked |
| --- | --- | --- |
| `talk_to_agent` + `agents/<name>/AGENT.md` (`agent-tools.ts:463`, `definition.ts:283`) | Root-only tool launching a named definition with its own model, thinking, tools, skills, MCP, prompt, and turn cap | Specialist routing, parallel review, model/prompt bake-offs |
| Context-addressed instances (`contextId`, `launcher.ts:809-821`; ADR-0003) | Fresh isolated conversation per `(name, contextId)`; same definition in multiple contexts; reuse continues the conversation | Generator-critic loops, spec interviews, per-shard instances |
| `wait: false`, `timeout`, completion watcher (`agent-tools.ts:171-187`, `completion-watcher.ts`) | Blocking default; async dispatch returns `working`; expired waits return `timeout` without cancelling; later replies injected as `subagent-result` | Background research/audit fan-out with later synthesis |
| `stop_agent` (`agent-tools.ts:563`) | Cancels by `name`/`contextId`/`taskId` via registry; never spawns; suppresses delivery | Bounding cost and killing bad branches |
| Attachments (`delegate-attachments.ts:25`; `agent-receiver.ts:286-288`) | Up to 8 paths, 512 KiB each, 1 MiB total; realpath and permission check receiver-side; bytes never enter caller context | Sending diffs, logs, and plans to read-only specialists |
| Depth cap and tool exclusion (`definition.ts:245`, `agent-tools.ts:410`, `launcher.ts:809`) | Subagents cannot call `talk_to_agent`, `a2a_*`, `tool_search`; codemode excluded unless declared | Root stays the single orchestrator; policy isolation blocks subagent meshes |
| `peer_send` / peer chat (`peer-chat/index.ts:379`, `peer-app.ts`, ADR-0015) | Attended roots message each other over A2A message-mode; `/invite`, `/peers`, `/peer-inbox`, `/kick`; sessionId identity; grant ledger; loop cap 6 | Two independent root sessions collaborating across panes, checkouts, or repos |
| `session_search` (`session-search.ts:23`, `session-search/sqlite-index.ts`) | FTS5 search over prior sessions' distilled memory; `project`/`all`; current session excluded; raw fallback | Feeding prior decisions and findings into fresh agents |
| Shared filesystem, git, and hooks (`.pi/extensions/session-provenance.ts`, `.githooks/prepare-commit-msg`, `scripts/pi-session-provenance`) | Agents share the working tree; commits get `Pi-Session` trailers; ADRs/plans/docs persist | File-based handoff artifacts, verifiable changes, provenance |
| Layered instructions and skills (`pi/AGENTS.md`, `AGENTS.md`, `AGENTS.local.md`, `pi/skills/`, `agents/<name>/skills/`) | Global, repo, clone, and agent-private instruction layers; 7 global skills; private skill folder per agent | Role contracts, reusable workflow prompts |
| Checks and gates (`mise.toml`, `tests/extension-check.sh`, `tests/check.sh`, `scripts/check-audit.ts`) | `mise run check` selects affected checks; `check:full` mirrors CI; extension tests cover delegation and peer chat | Verification loops with code-capable `worker` plus read-only reviewers |
| `bench agents [--json]` (`bin/bench-commands/agents`) | Lists live subagent instances with label, context, port, pane, idle time, status | Observing and diagnosing multi-agent runs |

## 4. Ranked use cases

All ten can be run today with prompts and existing definitions; none requires runtime code. A skill or prompt template makes each repeatable.

### 1. Parallel review board

**Pitch:** one diff, three isolated reviewers with different mandates, synthesized into a consensus table.

**Repo mechanisms:** root `talk_to_agent` in parallel; `reviewer`, `architect`, `comment-sicko`, optional `advisor`; `attachments`; `contextId` reuse for follow-ups; `bench agents`.

**Workflow:**

1. Root writes the diff to a scratch file, for example `git diff > /tmp/review.diff` or `scratch/review.diff`, so the diff never enters root context. `advisor`'s description explicitly recommends attaching a scratch file holding git diff output (`agents/advisor/AGENT.md:4`).
2. Root calls `reviewer`, `architect`, and `comment-sicko` in parallel in one turn with `attachments: ["/tmp/review.diff"]`.
   - `reviewer`: correctness, missing tests, regressions; cite file and line.
   - `architect`: direction and principle conflicts, stale governing docs; can use its private `refactoring` skill.
   - `comment-sicko`: comment audit under `AGENTS.md` rules.
3. Root, or an `advisor` call with the three replies attached, reconciles agreement and disagreement. Each returned `contextId` can receive a follow-up on the same conversation.
4. If findings warrant code changes, hand accepted fixes to `worker`, then run `mise run check`.

**Why this repo is specifically enabled:** Each reviewer is a separate Pi process with its own tool allowlist (none can edit), model/thinking level, and system prompt. The diff reaches them as a permission-checked file attachment, not pasted into root context. The `architect` private skill is unavailable to root and worker sessions (ADR-0016). Panes are visible and killable in Zellij.

**Effort:** Works today (prompt only). A `pi/skills/review-board/SKILL.md` would make it repeatable.

**Example trigger:** "Run a review board on my uncommitted diff: save `git diff` to `/tmp/review.diff`, then get independent reviews from `reviewer`, `architect`, and `comment-sicko` in parallel with that file attached, and synthesize the findings ranked by agreement."

### 2. Generator-critic fix loop

**Pitch:** a code-capable `worker` implements, read-only `reviewer`/`architect` judge, the same worker context fixes, and `mise run check` gates each round.

**Repo mechanisms:** `talk_to_agent` to `worker`, `reviewer`, `architect`; `contextId` reuse; `attachments`; check gate; `stop_agent` if a round diverges.

**Workflow:**

1. Root delegates a bounded change to `worker` with explicit acceptance criteria and files in scope.
2. Worker reports `Changed`, `Verified`, and `Gaps` (`agents/worker/AGENT.md`).
3. Root saves `git diff` to `/tmp/round.patch` and calls `reviewer` (optionally `architect`) with the patch attached.
4. Root sends accepted findings back to the same `worker` `contextId`: "fix items 1 and 3, re-run `mise run check`, report exact results."
5. Repeat until the reviewer has no material findings, then run `mise run check:full` as the final gate.

**Why this repo is specifically enabled:** `worker` is the only shipped agent with `bash`, `edit`, and `write` (`agents/worker/AGENT.md:6`); reviewers are read-only by construction, so the generator cannot self-approve. The check system (`mise.toml`, `tests/extension-check.sh`, ADR-0010) supplies an objective pass signal. ADR-0011 guarantees wait deadlines never abort a long review mid-reply.

**Effort:** Works today; a prompt template or skill helps with round bookkeeping.

**Example trigger:** "Implement the small refactor in `pi/extensions/subagents/launcher.ts`, then run a worker->reviewer fix loop: attach the diff to `reviewer`, send accepted findings back to the same `worker` context, stop when `reviewer` has no material findings or after 3 rounds, and run `mise run check` at the end."

### 3. Async research swarm with prior-memory priming

**Pitch:** dispatch several narrow research questions in the background, keep working, receive results as messages, and synthesize.

**Repo mechanisms:** `talk_to_agent` with `wait: false` or `timeout`; `researcher` (subq-savant-1.5 plus MCP web via codemode); completion watcher; `session_search`; `stop_agent`.

**Workflow:**

1. Root calls `session_search` for the topic across all projects and extracts prior decisions or file paths.
2. Root dispatches three to five `researcher` calls with distinct narrow objectives and `wait: false`, including prior findings in the task text or as an attachment.
3. Each returns `{status: "working", contextId, taskId}`; as each finishes, the watcher injects a `subagent-result` message. Root can `stop_agent` branches no longer needed.
4. Root synthesizes replies; missing coverage becomes a follow-up on the same `contextId`, with the missing scope named (matching the researcher's required Coverage section in `agents/researcher/AGENT.md`).

**Why this repo is specifically enabled:** `researcher` is the only definition with web MCP granted (`agents/researcher/AGENT.md:7`; server `parallel-mcp-custom` in `pi/mcp.json`) and a long-context mandate. Completion entries persist across `/reload` and deliver exactly once to the owning root session (`completion-watcher.ts`). `session_search` exposes distilled memory from past sessions.

**Caveat:** delivery is scoped to the owning root session; a job finishing after that session ends for good delivers nothing ([architecture](../architecture.md) "Known limitations").

**Effort:** Works today.

**Example trigger:** "Fan out four background `researcher` tasks (`wait: false`) on these four questions, then synthesize their replies into one cited report and flag any gaps."

### 4. Spec interview / clarification relay

**Pitch:** use a subagent as an interrogator or drafter that asks for missing decisions; reply text is the question channel and `contextId` is the continuation handle.

**Repo mechanisms:** `worker`, `architect`, or `advisor`; question-as-reply semantics (ADR-0014); `contextId` reuse; `mode-clarify` and `mode-challenge` as root guidance; the repo rule in `AGENTS.md` and `pi/AGENTS.md` that MCPs must be defined as vertical slices.

**Workflow:**

1. Root delegates a planning task: "Draft an MVP plan for X; if any choice is materially ambiguous, list the decision, options, and your recommendation as questions in your reply."
2. The subagent ends its turn with questions; the job completes with that text (there is no pause state).
3. Root answers from the human or another agent and calls `talk_to_agent` with the same `contextId` plus the answers, asking for the revised plan.
4. Root can run `advisor` on the resulting plan for a second opinion, as the root instruction in `pi/AGENTS.md` ("Conditional Rules") requires for proposed ideas or features.
5. Root implements or hands the plan to `worker` as the specification.

**Why this repo is specifically enabled:** The contract is explicit: questions are reply text and continuation is caller-managed `contextId` ([ADR-0014](../adr/0014-bounded-harvesting-and-question-as-message.md)); the root instructions already mandate refinement and advisor consultation (`pi/AGENTS.md`). This yields a deterministic plan -> questions -> answers -> plan v2 -> advisor protocol with no new protocol.

**Effort:** Works today; the definitions already tell subagents to ask when materially blocked (`agents/worker/AGENT.md:15-16`).

**Example trigger:** "Ask `worker` to propose a vertical-slice implementation plan for feature X and surface every open decision as questions; when it replies, bring the questions to me and continue the same conversation with my answers."

### 5. Two-root peer review / cross-checkout debate over A2A

**Pitch:** two attended root agents in different panes or repositories challenge each other live, each with its own local context, while the human supervises and can `/kick`.

**Repo mechanisms:** `peer_send`, `/invite`, `/peers`, `/peer-inbox replies|open`, `/kick`; peer discovery under the XDG state dir; loop cap 6; `peer-msg` follow-up delivery. This is the only symmetric A2A path; subagents never participate (ADR-0015).

**Workflow:**

1. Open two root Pi sessions, for example session A in this repo and session B in another checkout. Give them unambiguous `/name` labels.
2. In each pane, run `/peer-inbox replies` or `/invite`.
3. In session A: `/invite root-b Please adversarially review this proposal with your repo's constraints: ...`
4. Session B receives a `peer-msg` invite and calls `peer_send("root-a", ...)` from its own context; A replies with `peer_send`. Starts mint a reply grant; replies spend it; `/kick` cuts both directions.
5. The human watches both panes and can stop or kick at any time.

**Why this repo is specifically enabled:** Two peer root sessions keep independent session state, cwd, permissions, and history, and messages are delivered as framed `peer-msg` custom messages, never as user messages (`peer-chat/index.ts:173-216`; `docs/research/peer-agents-a2a.md`). It is the only way to connect a root session in the workspace with a root session rooted in a different project directory, because subagent panes always launch in the caller's cwd. The grant economy and `/kick` bound conversational loops.

**Caveats:** default off; human enable/invite required; same-uid trust only; ledgers reset on reload/restart; send acknowledgement means queued only; no cross-machine discovery (`docs/architecture.md` "Peer chat" known limitations).

**Effort:** Works today; requires two live attended root sessions and human setup.

**Example trigger:** In pane A, `/peer-inbox replies`, then `/invite root-b Red-team this design against the API contract in your checkout.` In pane B, the agent uses `peer_send` to answer.

### 6. Multi-model judge panel / specialist router

**Pitch:** route one artifact to agents whose definitions differ in model, thinking, tools, and instructions, then compare independent judgments.

**Repo mechanisms:** `talk_to_agent` to `advisor` (`kimi-k3.2-flash`, medium, 4 turns), `reviewer` (`kimi-k3.2-flash`), `architect` (`kimi-k3.2-flash`, high thinking), `researcher` (`subq-savant-1.5`, high, web), and `worker` (`muse-ember-1.1`, full coding tools); `attachments`; new definitions under `agents/<name>/AGENT.md` for additional specialists.

**Workflow:**

1. Root saves the artifact (plan, diff, or research question) to a file.
2. Root calls three to five agents in parallel with the same attachment and the same judging question, for example "Is this plan sound? Answer with verdict, evidence, and Coverage."
3. Root compares:
   - `advisor`: fast structural critique; its prompt reserves `Verdict: sound` for no material concern.
   - `architect`: direction against governing docs and principles 1-7 (`docs/architecture.md`).
   - `researcher`: external evidence with URLs.
   - `reviewer`: code/document correctness.
   - `worker`: feasibility and implementation cost.
4. If agents disagree, root re-delegates to both on their existing `contextId`s with the other's argument attached, creating a repo-native debate round.
5. To add a judge with a different model or toolset, add `agents/<new-name>/AGENT.md`. The catalog is built at extension load, so `/reload` or a new session is needed before `talk_to_agent` sees it ([creating-agents guide](../guides/creating-agents.md)).

**Why this repo is specifically enabled:** Model, thinking, tools, skills, MCP, turn cap, and system prompt all live in one small declarative definition. That gives a true multi-model and multi-contract judge panel without a bespoke orchestration framework. There is no per-call model override (`docs/architecture.md` "Known limitations"), so model diversity comes from definitions.

**Effort:** Works today for the six existing definitions; new specialist roles need a new definition file (small config change, no runtime code).

**Example trigger:** "Have `advisor`, `architect`, and `researcher` independently judge this plan file; attach the file to each, then give me a disagreement table and a recommendation."

### 7. Documentation and ADR compliance gate

**Pitch:** before merging a significant change, run a documentation and direction compliance pass with agents that read the governing documents and the diff.

**Repo mechanisms:** `architect` (private `refactoring` skill; instructed to find governing documents and judge by numbered principles), `advisor` (second opinion), `comment-sicko` (comment rules), `worker` (doc/code changes), `documentation` skill for root, and the docs check in `mise run check`.

**Workflow:**

1. Root saves the diff and draft ADR/PR description to scratch files.
2. Root calls `architect` with the diff and relevant governing docs named, asking for per-principle verdicts and docs-silent/conflict findings (`agents/architect/AGENT.md`).
3. Root calls `advisor` on the draft ADR/PR text with the architect's verdict attached.
4. Root calls `comment-sicko` on any code diff to catch comment-rule violations.
5. Root sends required doc/ADR updates to `worker` with explicit files and scope, then runs `mise run check` (`check:docs` is a leaf task in `mise.toml`).

**Why this repo is specifically enabled:** The repo has an unusually explicit judgment corpus: canonical principles in `docs/architecture.md:5-15`, immutable ADRs with provenance under `docs/adr/`, an instruction map in `AGENTS.md`, canonical terms in `docs/glossary.md`, and a living malleability map in `docs/malleability-slope.md`. `architect` is purpose-built to follow pointers from cwd to those documents.

**Effort:** Works today; a small `pi/skills/adr-preflight/SKILL.md` would encode the sequence.

**Example trigger:** "Before I open this PR, run the documentation gate: attach the diff and draft ADR to `architect` and `advisor`, run `comment-sicko` on the code diff, and list every doc that must change in the same PR."

### 8. Cross-session decision archaeology

**Pitch:** recover why a decision was made from earlier sessions, then have a fresh read-only agent synthesize it with evidence.

**Repo mechanisms:** root `session_search` (FTS5 over distilled memory, project/all scope, raw fallback), attached session file paths or snippets, `researcher` or `reviewer` for synthesis, `advisor` for a short verdict.

**Workflow:**

1. Root calls `session_search({ query: "peer chat grant ledger", scope: "all" })`.
2. Hits include timestamps, memory IDs, entry IDs, and session file paths (`session-search.ts`, `session-search/sqlite-index.ts`).
3. Root uses `read` or `grep` on the named session files to extract relevant context, writes an evidence bundle to a scratch file, and delegates to `reviewer` or `researcher` with that file attached: "Distinguish what was decided from what was merely discussed; cite session file and entry IDs."
4. Root optionally sends the answer to `advisor` for a concise recommendation.

**Why this repo is specifically enabled:** `session_search` indexes distilled memory (blackhole observations, reflections, compaction summaries) with FTS5 ranking and a raw-text fallback, and explicitly excludes the current session (`session-search.ts:23-40`). Subagents do not receive `session_search` in their tool allowlists, so root is the memory reader and the subagent is the fresh-context analyst.

**Effort:** Works today.

**Example trigger:** "Search all previous sessions for decisions about subagent attachments, then hand the evidence bundle to `reviewer` and ask what was decided versus discussed."

### 9. Sharded worker fan-out with per-shard review

**Pitch:** split a mechanical multi-file task into disjoint shards, run one `worker` context per shard in parallel, then review each shard independently.

**Repo mechanisms:** multiple `worker` instances with distinct `contextId`s; shared git workspace; `attachments`; `reviewer`/`architect`; `mise run check`; `bench agents`.

**Workflow:**

1. Root partitions files/components into disjoint shards and writes one spec file per shard.
2. Root dispatches one `worker` per shard with a distinct `contextId`, explicit file ownership, and required checks.
3. Each worker reports `Changed`, `Verified`, and `Gaps`.
4. Root produces per-shard diffs, attaches each to a `reviewer` call, and integrates only reviewed shards.
5. Root runs `mise run check`; conflicts are resolved in root or a dedicated worker context.

**Why this repo is specifically enabled:** Definitions are stateless templates; ADR-0003 allows parallel instances of the same definition, and each instance has its own session and turn budget. Per-shard panes are visible, so a runaway worker can be inspected or closed.

**Caveats:** There is no file locking, merge arbitration, or shared memory between workers. Use disjoint paths only. `worker` has full `bash/edit/write` without human approval inside its pane, so scope discipline is mandatory.

**Effort:** Works today, but higher coordination risk than cases 1-8.

**Example trigger:** "Split the rename across these four packages into four shards; run one `worker` per shard in parallel, each restricted to its package, then have `reviewer` inspect each diff before you integrate."

### 10. Red-team / blue-team exercise with two root sessions

**Pitch:** one root session plays red team proposing exploits or failure modes; another root session plays blue team defending with local repository evidence; both iterate under human supervision.

**Repo mechanisms:** peer chat (`peer_send`, `/invite`, `/kick`) between attended root sessions; each root can additionally use `worker`, `reviewer`, `architect`, and `researcher` locally; shared or separate files for artifacts.

**Workflow:**

1. Root A (red team) and root B (blue team) run `/peer-inbox replies` and `/invite` each other.
2. A red-teams a design and sends concrete attack scenarios via `peer_send`; B evaluates each against its local repo and replies with mitigations; A challenges mitigations.
3. Each root may use local subagents for evidence (for example B asks `reviewer` to inspect a handler; A asks `researcher` to check prior art).
4. The human monitors both panes; `/kick` stops the exchange; the final consensus becomes a markdown artifact and ADR.

**Why this repo is specifically enabled:** Unlike a single root talking to read-only subagents, two root sessions each have full agency, their own filesystem view, and can independently run their own subagents. The A2A peer protocol (`peer-app.ts`, `peer-client.ts`) plus the grant ledger is a concrete primitive for this, and the human remains present in both panes (the confirmed persona story in `docs/personas.md` "Agent collaboration").

**Caveats:** peer chat is default off, needs human enable/invite, and is same-machine/same-uid only.

**Effort:** Works today; requires human setup of two sessions.

**Example trigger:** In pane A: `/invite root-b Red-team this API design.` In pane B: "You are blue team; answer each red-team claim with concrete file:line evidence using your local repo."

## 5. HumanLayer lens: context engineering and control loops

### 5.1 Subagents as context firewalls

HumanLayer's Advanced Context Engineering post argues that subagents are about context control, not anthropomorphized roles: a fresh context window handles finding, searching, or summarizing so the parent gets straight to work without tool noise, and the ideal subagent response looks like a compaction output ([Advanced Context Engineering](https://www.humanlayer.dev/blog/advanced-context-engineering)). Their harness-engineering post calls subagents a "context firewall" and argues that only the prompt and final result cross into the parent ([Skill Issue: Harness Engineering for Coding Agents](https://www.humanlayer.dev/blog/skill-issue-harness-engineering-for-coding-agents)). They recommend frequent intentional compaction around a research/plan/implement flow, keeping context utilization in the 40-60% range, and using cheaper models for subagents while the parent orchestrates.

Mapping to this repo:

| HumanLayer claim | Repo mechanism | Fit |
| --- | --- | --- |
| Subagents are for context control; only prompt and condensed result cross | Separate Pi process/session per context; result returns as tool result or later `subagent-result` message (`agent-tools.ts:463`, `completion-watcher.ts`); attachments send file refs, not bytes (`delegate-attachments.ts`) | Direct match |
| Frequent intentional compaction, research -> plan -> implement | `mode-clarify`, `mode-challenge`, `mode-trace`, `documentation` skills; `architect`/`advisor` for plan review; `worker` for implementation; `mise run check` as gate; ADRs/docs as compaction artifacts | Direct match, but not encoded as one workflow skill |
| Own your context window (Factor 3) | Definition compiler owns `--tools`, `--no-skills`/`--skill`, `--no-mcp`/MCP patterns, and `--append-system-prompt` (`definition.ts:283-430`); attachments keep diffs out of root; `session_search` recovers past context on demand | Direct match |
| Small, focused agents (Factor 10) | `advisor` is 4 turns and read-only; `reviewer`/`architect` are read-only; only `worker` has `bash/edit/write`; only `researcher` has web MCP | Direct match |
| Own your control flow (Factor 8) | `job-engine.ts` owns per-context serialization, reply window, cancel/settle, and turn budget; `launcher.ts` owns panes, ports, locks, reuse; root owns the orchestration loop | Direct match |
| Expensive parent, cheaper subagents for cost control | Models are pinned per definition (`advisor`/`reviewer`/`architect` use `kimi-k3.2-flash`, `researcher` uses `subq-savant-1.5`, `worker` uses `muse-ember-1.1`), while root defaults to `muse-ember-1.1` (`pi/settings.json:4-5`); no per-call model override | Partial: structure exists, cost routing is manual |
| Contact humans with tool calls (Factor 7) | Repo retired `request_input` and the pause state: a subagent asks in reply text and root answers on the same `contextId` (ADR-0014). Teammate contact is `peer_send` between root sessions, not a subagent tool | Deliberately different; upward channel remains deferred |
| Long context is not the answer; keep each window small and focused | `pi-context-view` is installed for context visibility (`pi/README.md`); `context-audit` audits always-loaded context. The 40-60% utilization target and 100k-token warning are not encoded in this repo | Partial: mechanism present, no runtime budget policy |

HumanLayer's `subagent-orchestrator` skill excerpt says to delegate research and codebase understanding to subagents, use separate subagents for separate tasks, launch them in parallel, avoid overlapping tasks, and keep the parent focused on orchestration ([Long-Context Isn't the Answer](https://www.humanlayer.dev/blog/long-context-isnt-the-answer)). This repo has no equivalent skill in `pi/skills/`; its root rules only require `advisor` for proposed ideas (`pi/AGENTS.md` "Conditional Rules").

### 5.2 The 12 factors mapped to this repo

HumanLayer's [12 Factor Agents](https://www.humanlayer.dev/blog/12-factor-agents) and [GitHub repo](https://github.com/humanlayer/12-factor-agents) list: natural language to tool calls, own your prompts, own your context window, tools are structured outputs, unify execution state and business state, launch/pause/resume with simple APIs, contact humans with tool calls, own your control flow, compact errors into context window, small focused agents, trigger from anywhere, and make your agent a stateless reducer.

| Factor | Repo analogue | Gap or note |
| --- | --- | --- |
| 2. Own your prompts | `agents/<name>/AGENT.md` frontmatter and body; `--append-system-prompt` in `definition.ts` | Prompt is declarative per definition |
| 3. Own your context window | `definition.ts` compilation, attachments, bounded reply harvesting in `job-engine.ts` | No runtime context-utilization budget |
| 5. Unify execution state and business state | `job-service.ts` retained snapshots; `contextId` conversation continuity; Pi session files | Job state is in memory per receiver lifetime; restarts lose snapshots |
| 6. Launch/pause/resume with simple APIs | `talk_to_agent`, `wait: false`, `contextId`, idle reap/resume via session ID | No pause state; question-as-reply costs an extra turn |
| 7. Contact humans with tool calls | Retired `request_input`; questions are reply text (ADR-0014); permission prompts in attended root panes | Factor 7 explicitly notes its abstraction can extend to `Agent->Agent` requests; peer chat does that only between roots |
| 8. Own your control flow | `job-engine.ts` and `launcher.ts`; root orchestration via tools; no job deadline (ADR-0011) | Loop policy is prompt-level, not a script |
| 9. Compact errors into context window | `tests/check-report.sh` quiet success / full failure log; `worker` reports exact checks run | No automatic error-compaction policy across agents |
| 10. Small, focused agents | Six definitions with narrow tools and turn caps | Good fit; avoid role-play definitions without real tool/context differences |
| 11. Trigger from anywhere | Peer chat is local loopback only; no headless/CI surface | No scheduled or event-driven trigger in repo |

### 5.3 Control loops: set point, sensor, controller, actuator, disturbance

HumanLayer's [control-loop taxonomy](https://github.com/humanlayer/skills/blob/main/plugins/design-control-loop/skills/design-control-loop/references/control-loop-taxonomy.md) describes an agentic loop as a control system:

- **Set point:** desired end state for some property of the codebase: an invariant ("no module imports across these boundaries"), a threshold ("coverage >= 80% in `core`"), or a direction ("fewer occurrences each run").
- **Sensor:** how the loop measures current state and the gap to the set point. It can be a linter, structural/AST search, type checker, test suite, telemetry query, code-search query, custom script, or an agent that inspects the code. Trade-offs are stability, repeatability, cost, and whether it can be silently disabled.
- **Controller:** how the loop turns the measurement into the next change, sized to stay low-risk and reviewable. It decides what to do now versus defer, which target, how many, and in what order. It can be deterministic, agentic, or data-driven.
- **Actuator:** what applies the change: a coding agent plus a repo-local skill, often running in CI and opening a PR.
- **Disturbance:** anything changing the system from outside the loop: teammates' commits, dependency updates, generated code, flaky tests, large refactors.
- **Extras:** flow control (for example stop scheduled runs while a PR for this loop is open), dampener/regression gate, scope gate, batch size, and durable memory (reviewer feedback and known false positives).

The same taxonomy's [design-control-loop skill](https://github.com/humanlayer/skills/blob/main/plugins/design-control-loop/skills/design-control-loop/SKILL.md) interviews the user to design the loop and builds locally runnable components plus a scheduled coding-agent workflow. The [worked React Doctor example](https://github.com/humanlayer/skills/blob/main/plugins/design-control-loop/skills/design-control-loop/references/example-control-loop.md) shows sensor and controller fused into an existing configurable tool, with the actuator prompt deciding fix/ignore/skip per issue.

HumanLayer's [Agent Control Plane](https://github.com/humanlayer/agentcontrolplane) (ACP) is a Kubernetes-based distributed agent scheduler for unsupervised outer-loop agents that make asynchronous tool calls such as requesting human feedback or delegating work to other agents; it is explicitly built around an "observable control loop architecture".

In [Loop Engineering from First Principles](https://ai.engineer/talks/xIt_mTQp6mY-loop-engineering-from-first-principles) (Kyle Mistele, AI Engineer World's Fair 2026), the worked example is an incremental RPC-to-Effect migration:

- The danger is oversteering: an unattended loop can produce a 40,000-line PR nobody wants to read.
- Sensor approaches are deterministic (ESLint, ast-grep, Packwerk), agentic (agent + skill + natural-language rules), or hybrid.
- Review comments become persistent steering through an `/iterate` comment that updates a version-controlled feedback file loaded on future runs.
- A PR label gives simple backpressure: before checking out code or invoking an agent, stop if an open PR for this loop already exists, so at most one PR per loop is open.
- Once trusted, throughput grows by larger batches or by separate implementation contexts, while human review capacity remains the constraint.
- Run each component locally by hand before wiring CI.

HumanLayer's [Context-Efficient Backpressure](https://www.humanlayer.dev/blog/context-efficient-backpressure) gives the deterministic pattern: swallow all passing build/test/lint output and print a single check mark; dump the stashed output only when exit code is non-zero.

Mapping the control-loop parts onto this repo:

| Control-loop part | Repo mechanism | Status |
| --- | --- | --- |
| **Set point** | Invariants in `docs/architecture.md:5-15`, `AGENTS.md`, ADRs, `docs/glossary.md`, `docs/malleability-slope.md`; executable targets in `mise.toml` and `tests/` | Present as documents and checks, not as one loop spec |
| **Sensor, deterministic** | `mise run check`, `mise run check:full`, `tests/check.sh`, `tests/extension-check.sh`, `scripts/check-audit.ts`, `scripts/comment-check.ts`, `scripts/pi-session-provenance` | Present and runnable |
| **Sensor, agentic** | `reviewer`, `architect`, `comment-sicko`, `advisor`, `researcher`; all read-only and none has `bash`, so they cannot run checks themselves and need sensor output attached or written to a file | Present, must be fed by root/worker |
| **Sensor, hybrid / backpressure** | `tests/check-report.sh` prints one `check ok: ...` line on success, or `check FAILED`, `full log: <path>`, and a short excerpt on failure | Direct match to HumanLayer's quiet-success/full-failure pattern |
| **Controller** | Root agent chooses target, batch size, and order via `talk_to_agent`/`stop_agent`; `architect` or `advisor` can prioritize or judge; `contextId` retains state; `job-engine.ts` bounds each inner run | Present, but policy lives in prompts, not a script or definition |
| **Actuator** | `worker` is the only definition with `bash`, `edit`, `write` (`agents/worker/AGENT.md:6`); root can commit; `peer_send` can hand work to another attended root session | Present |
| **Disturbances** | Concurrent commits/edits by other agents, dependency updates, generated code, stale reused panes (definition and private-skill edits only reach a fresh launch, ADR-0016), root session ending before async delivery, hook formatting | Mostly unmanaged |
| **Flow control / backpressure** | Peer chat grants and loop cap 6 (`peer-chat/index.ts:38,184`); per-definition `max_turns`; idle reap at 120s (`launcher.ts:124`); `stop_agent` cancels and suppresses delivery. No scheduler, no PR bounding, no automatic stop while a previous change is unreviewed | Partial; scheduling and PR bounding need new code |
| **Dampener / regression gate** | `mise run check` and CI `check:full`; `check:audit` fails closed on unclaimed dirty files; `comment-check.ts` is warning-only (exit 0, `scripts/comment-check.ts` header), so it is a sensor, not a gate | Present for standard checks, no generic baseline comparison |
| **Memory** | `session_search` over prior distilled sessions (`session-search.ts`), ADRs, `TODO.md`, docs, git history with `Pi-Session:` trailers (`.githooks/prepare-commit-msg`, `scripts/pi-session-provenance`) | Infrastructure present; no per-loop feedback file yet |
| **Scope gate** | Per-definition `tools` allowlist (`definition.ts`), read-only reviewers, `AGENT_DEPTH=1`; `worker` has unrestricted coding tools and no path sandbox, so scope is prompt-enforced | Partial (tool-level, not path-level) |
| **Run locally first** | Everything runs locally through `mise` and `bench`; no headless/print surface, Zellij only (`docs/architecture.md` "Known limitations") | Local yes, CI/scheduled no |

### 5.4 Nested loops already in the subagent runtime

1. **Inner loop (inside one subagent):** Pi's own turn loop, model -> tool -> result -> repeat. `pi/extensions/subagents/job-engine.ts` bounds it: per-context serialization, a snapshot index before dispatch, bounded reply harvesting between the job's user entry and the next user entry, turn-budget abort at `turn_end`, and no job deadline (ADR-0011). Cancel aborts the current turn and holds the queue until the real settle arrives so late turns cannot cross into the next job.
2. **Middle loop (root orchestrating subagents):** root calls `talk_to_agent`, gets `{status, reply, contextId, taskId}` or a later `subagent-result` message from `completion-watcher.ts`; `stop_agent` is the manual cancel. This is the controller/actuator loop, currently driven by root prompts.
3. **Outer loop (human plus repo):** the human sets goals; root chooses targets; checks (`mise run check`) supply the sensor; ADRs, docs, and git record memory; other sessions and commits are disturbances.

### 5.5 Repo-native control-loop designs

**A. Test-failure repair loop (best first slice).**

- **Set point:** `mise run check:full` exits 0 with no new failures.
- **Sensor:** `tests/check-report.sh mise run check` (already returns `check ok: ...` or `check FAILED` plus a log path).
- **Controller:** root parses the failure excerpt, groups by file/component, picks one smallest failure group.
- **Actuator:** `worker` edits code and re-runs the exact failing check; root re-runs the sensor.
- **Dampener:** no previously passing test/file regresses; `check:full` at the end.
- **Memory:** root records failed hypotheses in a versioned feedback file, for example `docs/loop/test-loop-feedback.md` (does not exist yet; a new file, not code).
- **Flow control:** stop after N rounds or when the same failure repeats twice; surface to the human instead of looping.

**B. Comment-audit loop.**

- **Set point:** `node scripts/comment-check.ts` reports zero files above the 15% warning ratio (`scripts/comment-check.ts` sets `WARN_RATIO = 0.15` and `MIN_CODE_LINES = 50`).
- **Sensor:** `node scripts/comment-check.ts` plus `comment-sicko` on the target file.
- **Controller:** root picks the highest-ratio file and limits batch size to one file or one comment block.
- **Actuator:** `worker` deletes or reshapes comments according to `AGENTS.md` comment rules.
- **Verifier:** `comment-sicko` with the edited file attached; `mise run check` for extension behavior.
- **Dampener:** extension tests and comment ratio must not get worse elsewhere.

**C. Documentation/ADR drift loop.**

- **Set point:** the docs and audit components of `mise run check` pass and `architect` reports no docs-drift or principle conflict.
- **Sensor:** `tests/check.sh docs-check` plus `architect` with the change diff and governing docs.
- **Controller:** root selects one drifted document or claim.
- **Actuator:** `worker` updates docs; `advisor` reviews ADR wording before merge.
- **Dampener:** `mise run check:full`.

**D. Review-comment steering loop (HumanLayer `/iterate` analogue).**

- **Set point:** review feedback on a PR or branch is resolved and encoded for future runs.
- **Sensor:** human review comments or `reviewer`/`architect` findings.
- **Memory:** a versioned markdown feedback file loaded into `worker`'s context on every iteration, mirroring HumanLayer's `/iterate` + feedback-file pattern in the [Loop Engineering talk](https://ai.engineer/talks/xIt_mTQp6mY-loop-engineering-from-first-principles).
- **Controller:** root prioritizes each comment; **Actuator:** `worker`.
- **Fit:** works as a manual workflow today; PR-comment triggers, PR-label backpressure, and scheduled runs need new integration code and a headless surface this repo does not have yet.

## 6. What sounds cool but does NOT work well here

| Idea | Why it does not work today |
| --- | --- |
| Autonomous subagent swarm / agents debating each other sideways | Subagents cannot call `talk_to_agent`, `a2a_*`, or `tool_search` (`definition.ts:245-249`, `agent-tools.ts:410-413`); depth cap 1 (`launcher.ts:809-814`); peer chat is root-only and subagents never see it (ADR-0015). Root must be the message bus. |
| Mid-job clarification / agent pauses to ask, then continues | `request_input` pause tool was retired; ADR-0014 makes questions ordinary terminal reply text, costing one extra delegation. The fire-and-continue upward channel is explicitly deferred (`docs/adr/0014-bounded-harvesting-and-question-as-message.md`). |
| Unattended peer-chat loops or swarms of root sessions | Peer chat is default inert, requires human `/invite` or inbox opt-in, defaults to replies-only, has a grant ledger and loop cap 6, and `/kick` cuts both directions (`docs/architecture.md` "Peer chat"; `peer-chat/index.ts:38,184`). |
| Running the agent graph in CI / headless scripts | Zellij is the only shipped surface; there is no headless or print-mode path (`docs/architecture.md` "Known limitations"). `talk_to_agent` only exists inside a root Pi session. |
| Launching subagents into another repository directory | Launcher spawns the pane in `process.cwd()`; `talk_to_agent` has no `cwd` parameter (`agent-tools.ts:463-520`; `launcher.ts` default surface). Use a separate root session plus peer chat for cross-repo work. |
| Shared-memory blackboard / structured fan-in | Each context is isolated; there is no shared memory beyond the filesystem. Replies are plain text; a structured reply schema/tool is deferred (ADR-0014). Root must parse and reconcile text. |
| Persistent named personas / always-on agents | No singleton identity: lifecycle is one instance per A2A context, idle panes are reaped after 120s by default (`launcher.ts:124`), and definition/skill edits only reach a fresh pane. `contextId` reuses a conversation, not a permanent agent. |
| Unbounded parallel writers editing the same files | No lock/merge protocol between worker instances; concurrent edits conflict on the shared filesystem. Shard by disjoint paths and verify. |
| Free-form web research from any agent | Only `researcher` declares MCP `parallel-mcp-custom` (`agents/researcher/AGENT.md:7`); other definitions declare `mcp: []`. `comment-sicko`'s codemode has no MCP server to call. |

## 7. Gaps, risks, and open questions

- **Cost amplification:** Multi-agent patterns are expensive. Anthropic reports multi-agent systems using about 15x the tokens of chat ([multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)). This repo has no spend budget or per-call effort override; `max_turns` counts assistant turns, not tokens, and is a temporary stopgap (TODO [agent-effort-control](https://github.com/chrisjaure/agent-memory/blob/main/Projects/agent-workspace/Todos/agent-effort-control.md); `docs/architecture.md` "Known limitations"). Fan-out should be small and use `wait: false` and `stop_agent` deliberately.
- **Coordination overhead:** Root must create adapter files, copy `contextId`s, reconcile replies, and avoid duplicate work when waits expire (`status: "timeout"` is explicitly not retryable; `delegate-client.ts`). No structured reply schema means synthesis tables are model work.
- **Stale context:** Reused contexts keep old transcripts, definitions, and private skills from launch time; new definition or skill edits do not reach an existing pane until a fresh context or pane close (`docs/architecture.md` "Known limitations"; ADR-0016 consequences). Registry records from a different extension version are rejected, orphaning old panes.
- **Delivery scoping:** Completion-watcher persistence is per owning root session and rehydrates on `/reload` or same-session restart; a job finishing after that session ends for good delivers nothing (`docs/architecture.md` "Known limitations"; `completion-watcher.ts` header).
- **No shared memory:** The only cross-agent state is the filesystem and git. Large findings must be written to files or carried in root context; attachment caps are 8 files, 512 KiB each, 1 MiB total (`delegate-attachments.ts:25`; `agent-receiver.ts:286-288`).
- **Security and trust boundaries:** `worker` has full coding tools and runs unattended; declared tools are pre-approved in the pane, so delegate only bounded, verifiable tasks ([creating-agents guide](../guides/creating-agents.md); [permissions guide](../guides/pi-permissions.md)). Peer chat trusts the local uid; discovery files carry bearer tokens and are mode 0600; AgentCards are unauthenticated (`docs/architecture.md` "Peer chat" known limitations).
- **Failure handling:** Error kinds are explicit (`budget_exceeded`, `timeout`, `empty_reply`, `launcher_error`, `transport_error`, `unauthorized`, `malformed_response`, `aborted`, `agent_error`; [creating-agents guide](../guides/creating-agents.md)), but the root agent must react to `kind`; there is no automatic retry.
- **Observability:** `bench agents` lists instances, but there are no traces or metrics for cross-agent conversations beyond pane transcripts and session files; session transcripts are never garbage-collected (`docs/architecture.md` "Known limitations").
- **Zellij dependency:** All execution requires a running Zellij session for pane creation; tests use a fake surface.
- **Open questions:** Should a root-level `subagent-orchestrator` skill be added to encode context-firewall behavior? Should loop feedback files become a repo convention, and if so where? Should a headless/CI surface be built, or is the human-launched Zellij boundary the intended safety gate? These are product/scope decisions, not findings.

## 8. Recommended first experiments

**Experiment 1 (smallest vertical slice): three-lens review board on one real uncommitted diff.**

1. Produce an attachment file: `git diff > /tmp/review.diff`. The global permission config allows `/tmp/*` and workspace paths, and `.diff` maps to `text/plain` in `delegate-attachments.ts:10-20`.
2. Prompt the root agent: "Run a review board on `/tmp/review.diff`: call `reviewer`, `architect`, and `comment-sicko` in parallel in this turn with `attachments: ["/tmp/review.diff"]`. Give each a distinct lens: reviewer = correctness/tests, architect = principles/docs conflicts, comment-sicko = comment audit. Then synthesize a table of findings ranked by how many agents agree, with file:line for each, and make no edits."
3. **Pass signal:** three independent replies arrive (one per pane; `bench agents` shows three live instances), each cites concrete file paths or lines, and root produces a synthesized table distinguishing consensus from disagreement. No files are modified.
4. **Measure:** wall-clock time, token usage, and whether the lenses produced non-overlapping findings.
5. **Pivot if it fails:** if the diff exceeds the attachment cap, split it per file; if read-only agents overlap too much, replace `architect` with `advisor` for a short verdict; if the workflow pays off, encode it as `pi/skills/review-board/SKILL.md` rather than adding runtime code.

**Experiment 2: measure the context-firewall effect.** Run the same review board with `pi-context-view` before and after. Success signal: root context grows mainly by the three condensed verdicts, not by the files the reviewers read. This tests HumanLayer's core context-control rationale directly.

**Experiment 3 (next loop): test-failure repair loop.** After the review board works, run the loop in section 5.5 A: sensor `tests/check-report.sh mise run check`, controller root, actuator `worker`, verifier `reviewer`, dampener `mise run check:full`, memory a versioned feedback file. This is the smallest HumanLayer-style control loop that fits the repo's local-only surface.

## 9. Sources consulted

### Local sources

- Root instructions: `AGENTS.md`, `pi/AGENTS.md`, `AGENTS.local.md`, `README.md`, `CONTRIBUTING.md`.
- Architecture and decisions: `docs/architecture.md`, `docs/glossary.md`, `docs/personas.md`, `docs/malleability-slope.md`, `docs/adr/0002-subagent-transport-job-engine.md`, `docs/adr/0003-agent-primitive-shape.md`, `docs/adr/0005-request-input-pause.md`, `docs/adr/0006-replace-advisor-plugin.md`, `docs/adr/0007-subagent-attachments.md`, `docs/adr/0010-built-in-runner-derived-selection.md`, `docs/adr/0011-bound-delegate-waits-never-abort-on-deadline.md`, `docs/adr/0013-private-local-wire-for-subagent-delegation.md`, `docs/adr/0014-bounded-harvesting-and-question-as-message.md`, `docs/adr/0015-peer-chat-between-attended-root-sessions.md`, `docs/adr/0016-per-agent-definition-folders.md`.
- Guides and research: `docs/guides/creating-agents.md`, `docs/guides/pi-skills.md`, `docs/guides/pi-permissions.md`, `docs/guides/bench-commands.md`, `docs/research/peer-agents-a2a.md`, `docs/research/README.md`.
- Agent definitions: `agents/advisor/AGENT.md`, `agents/architect/AGENT.md`, `agents/architect/skills/refactoring/SKILL.md`, `agents/comment-sicko/AGENT.md`, `agents/researcher/AGENT.md`, `agents/reviewer/AGENT.md`, `agents/worker/AGENT.md`.
- Extensions and config: `pi/extensions/subagents/index.ts`, `agent-tools.ts`, `agent-receiver.ts`, `launcher.ts`, `definition.ts`, `job-engine.ts`, `job-service.ts`, `completion-watcher.ts`, `delegate-client.ts`, `delegate-errors.ts`, `delegate-attachments.ts`, `registry.ts`, `wire.ts`; `pi/extensions/peer-chat/index.ts`, `peer-app.ts`, `peer-client.ts`, `commands.ts`, `discovery.ts`; `pi/extensions/session-search.ts`, `session-search/core.ts`, `session-search/sqlite-index.ts`; `pi/extensions/pi-permission-system/config.json`; `.pi/extensions/pi-permission-system/config.json`; `.pi/extensions/session-provenance.ts`; `pi/settings.json`; `pi/mcp.json`; `pi/README.md`.
- Skills: `pi/skills/*/SKILL.md` (`context-audit`, `decompose-problem`, `documentation`, `mode-challenge`, `mode-clarify`, `mode-trace`, `skill-writing`).
- Tooling and checks: `mise.toml`, `tests/check.sh`, `tests/check-report.sh`, `tests/extension-check.sh`, `scripts/check-audit.ts`, `scripts/comment-check.ts`, `scripts/affected.ts`, `scripts/pi-session-provenance`, `.githooks/prepare-commit-msg`, `bin/bench-commands/agents`, `zellij/layouts/Agent.kdl`.
- Tests inspected by name: `tests/agent-launcher.test.ts`, `tests/agent-receiver.test.ts`, `tests/agent-tools.test.ts`, `tests/peer-chat.test.ts`, `tests/session-search.test.ts`.
- Pi documentation: `/home/chrisjaure/.local/share/mise/installs/pi/1.11.0/pi/docs/codemode.md`, `/home/chrisjaure/.local/share/mise/installs/pi/1.11.0/pi/docs/settings.md`.

### External sources

- Anthropic, [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- Anthropic, [How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- Anthropic/Claude, [Multi-agent coordination patterns](https://www.claude.com/blog/multi-agent-coordination-patterns)
- LangChain, [Multi-agent](https://docs.langchain.com/oss/python/langchain/multi-agent)
- OpenAI, [Orchestration and handoffs](http://developers.openai.com/api/docs/guides/agents/orchestration)
- OpenAI Agents SDK, [Handoffs](https://openai.github.io/openai-agents-python/handoffs)
- Google Cloud, [Choose a design pattern for your agentic AI system](https://docs.cloud.google.com/architecture/choose-design-pattern-agentic-ai-system)
- Madaan et al., [Self-Refine](https://proceedings.neurips.cc/paper_files/paper/2023/file/91edff07232fb1b55a505a9e9f6c0ff3-Paper-Conference.pdf) ([code](https://github.com/madaan/self-refine))
- Du et al., [Improving Factuality and Reasoning in Language Models through Multiagent Debate](https://proceedings.mlr.press/v235/du24e.html)
- [Agent-as-a-Judge](https://arxiv.org/html/2410.10934)
- [MultiAgentBench](https://aclanthology.org/2025.acl-long.421.pdf)
- [RedDebate](https://proceedings.mlr.press/v306/asad26a.html)
- Warp, [Multi-agent orchestration](https://docs.warp.dev/platform/orchestration)
- Claude Platform, [Multiagent orchestration](https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration)
- HumanLayer, [Advanced Context Engineering for Coding Agents](https://www.humanlayer.dev/blog/advanced-context-engineering)
- HumanLayer, [Skill Issue: Harness Engineering for Coding Agents](https://www.humanlayer.dev/blog/skill-issue-harness-engineering-for-coding-agents)
- HumanLayer, [Long-Context Isn't the Answer](https://www.humanlayer.dev/blog/long-context-isnt-the-answer)
- HumanLayer, [12 Factor Agents](https://www.humanlayer.dev/blog/12-factor-agents) and [humanlayer/12-factor-agents](https://github.com/humanlayer/12-factor-agents)
- HumanLayer, [Factor 7: Contact Humans with Tool Calls](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-07-contact-humans-with-tools.md)
- HumanLayer, [Factor 8: Own Your Control Flow](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-08-own-your-control-flow.md)
- HumanLayer, [Control Loop Taxonomy](https://github.com/humanlayer/skills/blob/main/plugins/design-control-loop/skills/design-control-loop/references/control-loop-taxonomy.md)
- HumanLayer, [design-control-loop SKILL.md](https://github.com/humanlayer/skills/blob/main/plugins/design-control-loop/skills/design-control-loop/SKILL.md)
- HumanLayer, [Example Control Loop: React Doctor](https://github.com/humanlayer/skills/blob/main/plugins/design-control-loop/skills/design-control-loop/references/example-control-loop.md)
- HumanLayer, [Agent Control Plane](https://github.com/humanlayer/agentcontrolplane)
- Kyle Mistele, HumanLayer, [Loop Engineering from First Principles](https://ai.engineer/talks/xIt_mTQp6mY-loop-engineering-from-first-principles) (AI Engineer World's Fair 2026)
- HumanLayer, [Context-Efficient Backpressure for Coding Agents](https://www.humanlayer.dev/blog/context-efficient-backpressure)
