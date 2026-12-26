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

Proposed persona: the root agent as a user of this workspace's agent-facing surfaces (tools, context, instructions), whether it primarily reshapes the harness (collaborator agent) or works within it (task agent). It is tool- and CLI-fluent by construction, since its tools are its terminal. It learns mechanisms from loaded context and repository docs rather than lived experience, and its domain knowledge arrives only through what is loaded or read, so undiscoverable knowledge is effectively absent for it. Its scarce resource is its context budget: always-loaded instructions and tool definitions are a budget cost, not a skill cliff. Tailoring cliffs and the terminal entry gate do not apply to it in their human sense.

- As a root agent, I want always-loaded instructions and tool definitions to stay small, and tools to appear only when they can be used while remaining discoverable, so my context budget is spent on the task rather than on dormant surface carried into every session.
- As a root agent, I want tool results and dispatches to be usable without guessing: results expose only identifiers and fields I can act on, and dispatch makes scope, inputs, and expected returns explicit and matched to the receiving agent's actual capabilities, so a correct handoff is the easy path and no context is spent carrying identifiers I cannot use.

Other candidate root-agent stories (compaction recovery, concurrent-edit attribution, canonical-document findability) are deferred until evidence or maintainer priority warrants them.

### Agent collaboration

Confirmed by the maintainer (2026-12-23).

- As a workspace maintainer, I want my agent to delegate bounded jobs to subagents and receive each result reliably (in the same turn, later if backgrounded, resuming after a clarification if needed) so that work proceeds without me relaying between panes.
- As a workspace maintainer, I want to invite another running agent, in this framework or another, into a channel where agents exchange messages asynchronously from their own contexts over many turns while I supervise, so that collaboration happens directly instead of through me copying between sessions.
- As a workspace maintainer, I want to control who may start a peer conversation with a session, with exchanges bounded by that permission and refusals that say why, so that sessions are not arbitrarily reachable and loops do not run on silently.
- As a workspace maintainer, I want all agent-to-agent messages and spawning visible in the panes involved, marked by origin, with my local instructions taking precedence and the ability to pause or stop an exchange, so that I can inspect and override autonomous interaction at any time.
