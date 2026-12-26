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
| Persona | This workspace | A target user profile defined by assumptions such as CLI fluency, programming ability, domain expertise, and motivation. Used to judge whether a cliff is acceptable. Not to be confused with folk: personas describe who we design for; folk describe tailoring roles anyone can occupy. Current target persona: the CLI-fluent workspace maintainer. Stretch persona: a broader knowledge worker, low in CLI fluency, expert in their domain. Agent persona: a root agent, tool-fluent by construction, whose scarce budget is context (see personas.md). |
| Surface | This workspace | Where work and tailoring happen. Today in this workspace: primarily the terminal and TUIs. A GUI malleable knowledge surface over plain Markdown files (SilverBullet in observed practice outside this workspace) is a candidate complement, not yet adopted here. See the [malleable knowledge surface](research/knowledge-surface.md) research for the verdict and its bounds; adoption is tracked in TODO `e8c53b30`. |
| Harness | This workspace | The configured agent environment (instructions, tools, permissions, commands, surfaces) that equips agents to act. The collaborator can reshape it; task agents operate within it. |
| Root agent | This workspace | A depth-0 session the human opens and drives directly. Umbrella mechanism for the collaborator agent and the task agent; a root agent can delegate to subagents. Contrast subagent. |
| Collaborator agent | This workspace | The root agent in home scope: the persistent session that converses with the human, holding the handyman function (translating needs, observing use) and the programmer function (reshaping mechanisms) in one actor. It evolves the harness and delegates to subagents. |
| Task agent | This workspace | The root agent in per-task scope: a human-opened session for one task or project tab, the main entry point for that work. Typically an expert worker or tinkerer in the project domain, operating within the equipped harness rather than reshaping the workspace. Same depth-0 mechanism as the collaborator agent, differing in scope; not a subagent. |
| Subagent | Pi | A depth-1 agent a root agent delegates to from a named agent definition, in a visible stacked pane. It cannot delegate further; one instance per conversation, reusable via its session `agentId` to resume the conversation. Unlike typical industry subagents it is visible and resumable, not hidden and one-shot. Mechanism: [architecture](architecture.md#agent-delegation). |
| Agent definition | This workspace | The portable job specification in workspace-root `agents/<name>/AGENT.md` (name matching the folder) that launchers compile into Pi flags, either as a subagent instance (via `talk_to_agent`) or as an attended peer root session (via `bench agent <name>`, where `subagent.tools`/`subagent.mcp` are ignored and `subagent.max_turns` is not enforced); it may bundle private skills under `agents/<name>/skills/`. Project-specific conventions stay in that project's `AGENTS.md`. Fields and procedure: [creating-agents guide](guides/creating-agents.md). |
| Peer session | This workspace (tentative) | An independent attended root session a human launches (`bench agent <name>`) or reaches by invitation, for live agent-to-agent chat over A2A (`peer_send`, `/invite`). Contrast subagent: a peer is already running attended and depth-0, and no agent can launch one (permission policy denies `bench agent` inside Pi sessions). |
