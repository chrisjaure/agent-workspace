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

| Persona                               | Assumptions                                                                                                                                                    | Acceptable cliffs                                                                                                                                 | Slope work implied                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace maintainer (current target) | CLI-fluent; can edit files and scripts and learn programming mechanisms when motivated; domain expert in their own workflows; wants control and composability. | Terminal fluency as a disclosed entry gate. Upper cliffs (e.g. creating a Zellij plugin) may remain visible; not everyone needs to reach the top. | Keep the slope and cliffs visible in the map and figure. Smooth a cliff only when the maintainer actually hits it.                                                                                                                                                                                                                                                                                                                                                                                               |
| Broader knowledge worker (stretch)    | Domain expert; low CLI fluency; no expectation of programming; wants to get work done, and to persist and explore knowledge, through agents and surfaces.      | The terminal entry gate is not acceptable as a requirement. Direct programming is not an expected path.                                           | Bridge the gate rather than require crossing it: the collaborator agent crosses the terminal and programming mechanisms on the worker's behalf through conversation, ideally teaching in layers (TODO 3) so the bridge stays inspectable. A malleable knowledge surface (TODO 5, use cases and constraints to be defined) could remove the gate by providing non-terminal direct manipulation. Both bridges are unexplored; trust, visibility, and what the worker still needs to understand are open questions. |

## User stories

No user stories recorded yet. Add stories only from stated needs or decisions, one per persona, in the form: as a [persona], I want [capability] so that [outcome].
