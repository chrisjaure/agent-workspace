<!--
Purpose: target user profiles for this workspace, plus user stories as they are
recorded. Personas fix starting assumptions (CLI fluency, programming ability,
domain expertise, motivation) against which cliffs and surfaces are judged.
Extending it:
- Persona assumptions and cliff-acceptability verdicts are human decisions.
  Record them when stated, with their source.
- Agents may draft user stories from recorded needs and decisions, marked
  proposed until confirmed.
- Keep personas distinct from MacLean's folk (tailoring roles anyone can
  occupy); see glossary.md.
-->

# Personas and user stories

Personas describe who we design for; folk describe tailoring roles anyone can occupy. A person in either persona can be a worker, tinkerer, handyman, or programmer in MacLean's sense. The persona only fixes the starting assumptions against which cliffs are judged.

| Persona | Assumptions | Acceptable cliffs | Slope work implied |
| --- | --- | --- | --- |
| Workspace maintainer (current target) | CLI-fluent; can edit files and scripts and learn programming mechanisms when motivated; domain expert in their own workflows; wants control and composability. | Terminal fluency as a disclosed entry gate. Upper cliffs (e.g. creating a Zellij plugin) may remain visible; not everyone needs to reach the top. | Keep the slope and cliffs visible in the map and figure. Smooth a cliff only when the maintainer actually hits it. |
| Broader knowledge worker (stretch) | Domain expert; low CLI fluency; no expectation of programming; wants to get work done, and to persist and explore knowledge, through agents and surfaces. | The terminal entry gate is not acceptable as a requirement. Direct programming is not an expected path. | Bridge the gate rather than require crossing it: the collaborator agent crosses the terminal and programming mechanisms on the worker's behalf through conversation, ideally teaching in layers (TODO `7ab78e6b`) so the bridge stays inspectable. A malleable knowledge surface could remove the gate by providing non-terminal direct manipulation: its use cases and constraints are defined in the [knowledge-surface research](research/knowledge-surface.md), but adopting one into this workspace is open (TODO `e8c53b30`). The collaborator bridge is unexplored; trust, visibility, and what the worker still needs to understand are open questions. |

## User stories

### Root agent

Proposed persona and stories authored by a root agent, confirmed in outline by the maintainer (2026-12-25); wording unconfirmed until the maintainer confirms it. This is not yet a settled table row or a `Persona` glossary entry: promoting it takes a maintainer decision and a matching glossary update.

Proposed persona: the root agent as a user of this workspace's agent-facing surfaces (tools, context, instructions), whether it primarily reshapes the harness (collaborator agent) or works within it (task agent). It is tool- and CLI-fluent by construction, since its tools are its terminal. It learns mechanisms from loaded context and repository docs rather than lived experience, and its domain knowledge arrives only through what is loaded or read, so undiscoverable knowledge is effectively absent for it. Its scarce resource is its context budget: always-loaded instructions and tool definitions are a budget cost, not a skill cliff. Tailoring cliffs and the terminal entry gate do not apply to it in their human sense. Permission gates are likewise not cliffs: actions reserved to the maintainer (pushing without being asked, merging, final scope decisions) are acceptable when the gate is visible and askable. Unacceptable for it: silent behavior, invisible state (running work it cannot stop, changes it cannot attribute), and knowledge that exists only in the maintainer's head or in a closed session.

- As a root agent, I want to delegate bounded jobs to subagents while knowing what is running, which session each result will land in, and how to stop any of it, so I can correlate late results with their jobs and never need to dispatch the same work twice.
- As a root agent, I want conversation handles and background results to be recoverable after context compaction without relying on conversation memory, and delivery failures (such as a session that has ended) to be reported rather than silent, so a reload or compaction never silently loses work or causes me to send it twice.
- As a root agent, I want always-loaded instructions and tool definitions to stay small, and tools to appear only when they can be used, so my context budget remains available for the task itself and I can still discover the right tool when its precondition holds.
- As a root agent, I want to find the canonical instruction or document for a topic instead of guessing or writing a copy, so many agents sharing one workspace do not silently diverge.
- As a root agent, I want to see my own active subagent work and the peer sessions the maintainer has enabled or invited, and to know when contact requires a human invitation, so I coordinate through permitted channels without bypassing supervision.
- As a root agent, I want concurrent edits in our shared checkout to be isolated or at least attributable, so another session changing the same files does not silently overwrite or confuse my work.
- As a root agent, I want to know when a subagent conversation I am continuing may be stale (for example its definition changed after it started), so I can start fresh instead of continuing outdated context.
- As a root agent, I want permission and scope refusals to name the specific boundary and what authorizes the action, so I can relay an exact request to the maintainer instead of retrying or working around the gate.

### Agent collaboration

Confirmed by the maintainer (2026-12-23).

- As a workspace maintainer, I want my agent to delegate bounded jobs to subagents and receive each result reliably (in the same turn, later if backgrounded, resuming after a clarification if needed) so that work proceeds without me relaying between panes.
- As a workspace maintainer, I want to invite another running agent, in this framework or another, into a channel where agents exchange messages asynchronously from their own contexts over many turns while I supervise, so that collaboration happens directly instead of through me copying between sessions.
- As a workspace maintainer, I want to control who may start a peer conversation with a session, with exchanges bounded by that permission and refusals that say why, so that sessions are not arbitrarily reachable and loops do not run on silently.
- As a workspace maintainer, I want all agent-to-agent messages and spawning visible in the panes involved, marked by origin, with my local instructions taking precedence and the ability to pause or stop an exchange, so that I can inspect and override autonomous interaction at any time.
