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

Personas describe who we design for; folk describe tailoring roles anyone can occupy. A person in either human persona can be a worker, tinkerer, handyman, or programmer in MacLean's sense. The persona only fixes the starting assumptions against which cliffs are judged.

| Persona | Assumptions | Acceptable cliffs | Slope work implied |
| --- | --- | --- | --- |
| Workspace maintainer (current target) | CLI-fluent; can edit files and scripts and learn programming mechanisms when motivated; domain expert in their own workflows; wants control and composability. | Terminal fluency as a disclosed entry gate. Upper cliffs (e.g. creating a Zellij plugin) may remain visible; not everyone needs to reach the top. | Keep the slope and cliffs visible in the map and figure. Smooth a cliff only when the maintainer actually hits it. |
| Root agent | Tool- and CLI-fluent by construction (its tools are its terminal); learns mechanisms from loaded context and repository docs, with domain knowledge only from what is loaded or read; scarce resource is its context budget. Covers both collaborator and task agents. | No human-style tailoring cliff or terminal entry gate: tools are its terminal. Context-budget cost and permission gates are not cliffs in glossary terms; actions reserved to the maintainer are acceptable when the gate is visible and askable. | Keep always-loaded context and tool definitions small and lazy-but-discoverable; expose only actionable result fields. |
| Broader knowledge worker (stretch) | Domain expert; low CLI fluency; no expectation of programming; wants to get work done, and to persist and explore knowledge, through agents and surfaces. | The terminal entry gate is not acceptable as a requirement. Direct programming is not an expected path. | Bridge the gate rather than require crossing it: the collaborator agent crosses the terminal and programming mechanisms on the worker's behalf through conversation, ideally teaching in layers (TODO [teach-in-layers](https://github.com/chrisjaure/agent-memory/blob/main/Projects/agent-workspace/Todos/teach-in-layers.md)) so the bridge stays inspectable. A malleable knowledge surface could remove the gate by providing non-terminal direct manipulation: its use cases and constraints are defined in the knowledge-surface research (moved to the `memory` space page `Projects/agent-workspace/Research/2026-12-12-malleable-knowledge-surface`), adopted into this workspace as the bundled SilverBullet surface (TODO [adopt-knowledge-surface](https://github.com/chrisjaure/agent-memory/blob/main/Projects/agent-workspace/Todos/adopt-knowledge-surface.md), resolved; see ADR-0023). The collaborator bridge is unexplored; trust, visibility, and what the worker still needs to understand are open questions. |

## User stories

### AI

- As a root agent, I want always-loaded context and tools to stay small, and tools to appear only when they can be used while remaining discoverable, so my context budget is spent on the task rather than on irrelevant information.

### Agent collaboration

- As a workspace maintainer, I want my agent to delegate bounded jobs to subagents and receive each result reliably (in the same turn, later if backgrounded, resuming after a clarification if needed) so that work proceeds without me relaying between panes.
- As a workspace maintainer, I want to invite another running agent, in this framework or another, into a channel where agents exchange messages asynchronously from their own contexts over many turns while I supervise, so that collaboration happens directly instead of through me copying between sessions.
- As a workspace maintainer, I want to control who may start a peer conversation with a session, with exchanges bounded by that permission and refusals that say why, so that sessions are not arbitrarily reachable and loops do not run on silently.
- As a workspace maintainer, I want all agent-to-agent messages and spawning visible in the panes involved, marked by origin, with my local instructions taking precedence and the ability to pause or stop an exchange, so that I can inspect and override autonomous interaction at any time.
