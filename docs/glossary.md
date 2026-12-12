<!--
Purpose: canonical workspace terms, defined once here and linked to from other docs
rather than redefined. Useful across sessions and areas.
Extending it:
- Add a term when it is coined or starts being reused across sessions.
- Mark the language source (named source, or "this workspace" when coined here).
- Definitions once settled are human decisions. Agents may append candidate terms
  marked tentative; do not silently redefine an existing term.
- Group new terms by area as the glossary grows; keep each definition short enough
  to quote from memory of the term alone.
-->

# Glossary

| Term | Source | Meaning in this workspace |
| --- | --- | --- |
| Skill required | MacLean | Tailoring skill only, not work-domain expertise. By domain skill, MacLean's worker ranks highest. |
| Tailoring power | MacLean | The range and control of changes a technique enables within its own domain. Equal power scores in different domains do not imply equal capability. |
| Slope | MacLean | A progression where each increment of power requires only a small increment of skill. A "gentle slope" is the design goal. |
| Cliff | Ink & Switch usage | A jump in required skill before the next increment of power becomes usable, e.g. a separate build toolchain. |
| Plateau | MacLean Fig. 3 | The flattened top of the slope, where additional skill adds little tailoring power. |
| Technique | MacLean | A specific way of performing a customization. The unit plotted in the [workspace malleability map](malleability-slope.md). |
| Action | This workspace | A concrete customization act labeled on the adapted slope figure (e.g. "Prompt collaborator", "Edit instructions"). Used like "technique" in the figure; whether actions group into distinct bands is open (see the [malleability map discussion](malleability-slope.md)). |
| Folk | MacLean | Community roles by tailoring skill and relationship to others: **worker** (plains, wants work done), **tinkerer** (foothills, explores), **handyman** (foothills and peaks, bridges workers to programmers), **programmer** (peaks, understands the system, often inaccessible). Roles, not identities or species: one actor can occupy several and move between them. |
| Persona | This workspace | A target user profile defined by assumptions such as CLI fluency, programming ability, domain expertise, and motivation. Used to judge whether a cliff is acceptable. Not to be confused with folk: personas describe who we design for; folk describe tailoring roles anyone can occupy. Current target persona: the CLI-fluent workspace maintainer. Stretch persona: a broader knowledge worker, low in CLI fluency, expert in their domain. |
| Surface | This workspace | Where work and tailoring happen. Today: primarily the terminal and TUIs. TODO 5 proposes an additional malleable knowledge surface for persisting and exploring knowledge. |
| Harness | This workspace | The configured agent environment (instructions, tools, permissions, commands, surfaces) that equips agents to act. The collaborator can reshape it; task agents operate within it. |
| Collaborator agent | This workspace | The persistent home agent that converses with the human. It holds the handyman function (translating needs, observing use) and the programmer function (reshaping mechanisms) in one actor. |
| Task agent | This workspace | An ephemeral project/session agent that executes domain work within the equipped harness. Typically an expert worker or tinkerer in the project domain, not the workspace programmer. |
