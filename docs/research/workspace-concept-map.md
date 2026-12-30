<!--
Status: research record and experiment sketch (2026-12-27). Dated snapshot,
not maintained as current truth. Prose here records intent, rationale, and a
proposed experiment from a design discussion; it defines no living contract.
Purpose:
- Capture why a relationship-first concept map of this workspace is worth
  turning into a live catalog and read-mostly customization surface.
- Sketch bounded, vertical-slice experiments before any repo integration or
  UI-driven write path exists.
Living canonical homes (win on conflict):
- Terms: docs/glossary.md (definitions are human decisions)
- Philosophy: docs/philosophy.md
- Customization slope: docs/malleability-slope.md
- Architecture contracts: docs/architecture.md
Graduation:
- If the experiment is adopted, move surviving contracts and intents to their
  canonical living homes, record follow-up work in TODO.md, and archive this
  file from the tree (linking README to the last commit containing it) per
  docs/research/README.md.
-->

# Live workspace concept map as a customization surface

Research record and experiment sketch, 2026-12-27. Dated snapshot, not maintained as current truth. Living terms belong to the [glossary](../glossary.md), philosophy to [`philosophy.md`](../philosophy.md), and customization skills to the [malleability map](../malleability-slope.md); this record links to them rather than redefining them.

Companion static prototype: `surfaces/concept-map/output/workspace-concept-map.html` (generated, gitignored, via `bench map`; self-contained interactive HTML, opens directly in a browser with no network requests). Promoted in PR #53 for continued iteration, it is a static generated snapshot of declared config, not live runtime session state or a server. It is generated from real launcher config via `compileDefinition`: 6 structural concepts (Agent definition, Skill, Model, Tool, Command, Harness), the root agent from `pi/settings.json` stacked under Agent definition, progressive-disclosure stacks, no arrows at rest, focus links to dependency cards including dashed inherited-skill discovery links and dashed two-hop tool paths through extensions and MCP servers, launch-mode badges (`both modes` / `subagent only`) in the inspector with no mode filter, an MCP server exposing its 3 tools, interactive prompt builders (Scope skills, Change model, Restrict MCP) with Copy prompt, and a skills simulation preview driven by the picker. Regenerate it with `bench map` (or `node surfaces/concept-map/build.mjs`) from the generator sources in [`surfaces/concept-map/`](../../surfaces/concept-map/).

## 1. Intent

Explore whether a concept map of the workspace can grow from an explanation diagram into a **meta-surface**: a [surface](../glossary.md) whose job is helping a human understand and reshape the [harness](../glossary.md), rather than do domain work inside it.

Three intent threads from the discussion motivate it:

1. **Teach in layers and keep intellectual control.** The philosophy document states that adopting a large system requires understanding its components and evolution, and that big agent bundles with many cross-dependencies obscure how they got there ([`philosophy.md`](../philosophy.md)). A relationship map shows _why_ a layer exists by showing what connects to it, and lets a newcomer expand one neighborhood at a time instead of reading configuration files in isolation.
2. **Legible feedback applied to the harness itself.** The maintainer's [rigging metaphor](../philosophy.md#amplification--legible-feedback) argues that software agents lack a way to show the "shape" of their output at a glance. Editing a harness has an analogous blind spot: today you cannot see the "shape" of a workspace configuration by reading `settings.json`, `agents/<name>/AGENT.md`, and skill directories separately. A structural overview is a way to perceive that shape and steer it.
3. **Delegate mutation to the collaborator, keep files canonical.** Rather than making a web view a second config editor with its own write semantics, start read-mostly. The UI explains and locates; the [collaborator agent](../glossary.md) performs the edit in plain files that remain git-diffable and inspectable. That preserves the existing division of labor in which the collaborator translates human needs and reshapes mechanisms.

## 2. Discussion model: what the 18 nodes represent

The static prototype groups 18 working concepts into three bands. These labels are discussion vocabulary, not glossary amendments. Two points of friction with current glossary definitions stay open (see §5.4).

| Band | Concepts in the prototype | Current instance notes shown in the prototype |
| --- | --- | --- |
| **Guiding principles** (6) | Malleability; Amplification & bounds; Legible feedback; Intellectual control; Workarounds, not perfection; Self-contained & disposable | Qualities the workspace optimizes for, not components |
| **Structural components** (8) | Agent definition, Skill, Surface, Agent instance, Tool / primitive, Harness, Model, Workflow | Examples shown: `agents/<name>/`, `SKILL.md` files, Zellij (TUI), root / subagent sessions, Pi tools and `bench` CLI, Pi + `pi/` config, OpenCode Go, PR review flows |
| **Cross-cutting concerns** (4) | Context, Guardrails / bounds, Definition vs instance, Steering vs perception | Concerns that apply across components rather than sitting inside one box |

In the discussion we also separated three things that often share a name: a **process definition** (steps, ordering, trigger, definition of done), a **control-flow topology pattern** (such as hub-and-spoke orchestration, pipelines, or blackboard), and an **executor role** (script, coordinator agent, or human running a runbook). That distinction belongs in this record as background context for the Workflow node, without promoting "workflow" or "coordinator" to settled glossary terms here.

## 3. Rationale from the discussion

### 3.1 Why relationships beat a grid, and where grids still win

Pi Roam is prior art for a component-customization view outside the terminal ([pi.dev/roam](https://pi.dev/roam)). Its public page describes bringing Pi's malleability into a browser and desktop surface to craft agentic apps; its component onboarding grid is cited here from the maintainer's direct observation of the product, not from source inspection. A grid layout of customizable components is a natural baseline, and the discussion converged on why a relationship view complements it:

- **A grid shows inventory; a graph shows consequences.** Customization errors usually happen at seams: granting a tool to an agent definition changes what its reachable capabilities can do; omitting or adding a key changes inheritance behavior. A grid asks the user to carry those dependencies in their head. A graph externalizes them.
- **Progressive disclosure is teach-in-layers in UI form.** Expanding one hop from a selected node gives a concrete, local explanation of why a part exists before exposing deeper mechanisms (extension hooks, permission rules, delegation bounds). That maps naturally onto the foothill-to-peak progression in the [malleability map](../malleability-slope.md).
- **Grids still win for simple, known edits and dense settings forms.** A graph with all instances and edges expanded becomes a hairball, and once a user already knows which knob to turn, a form is faster than a canvas. So the preferred shape is **graph for navigation and consequence, inspector panel for fields and values**, not wire-dragging as the mutation primitive. Arbitrary wire-dragging also implies that any two nouns compose, which real component contracts do not allow.

A graph meta-surface also clarifies the TUI vs GUI question without replacing Zellij for daily work: Zellij remains the work surface, while a browser/HTML view is a candidate complement for seeing and navigating structural relationships. This is a question about surfaces, not a verdict against the terminal.

### 3.2 Why generic overview maps disappoint, and the stacked-card fix

Generic concept maps (boxes labeled "Skill" and "Agent definition" connected by abstract arrows) fail in two opposite ways: too abstract to help with a real task, and too dense if you try to draw every live object and edge.

The design move that resolved both is **typed containers holding stacked instance cards**:

- The outer skeleton stays the small set of concept types (18 in the prototype), so layout and type-level edges are stable.
- Inside a container, stacked mini-cards show real entries from this workspace, with key attributes visible at a glance (for an agent definition: model, tool count, `max_turns`, MCP count). Containers carry summary badges and fold overflow behind counts rather than rendering everything expanded.
- At rest, edges connect **types** (`Agent definition` to `Model`). When a user focuses a card, edges re-route to the specific cards it touches (`researcher` to `subq-savant-1.5` and `parallel-mcp-custom`), and unrelated cards dim.

Concrete live sources already in the repo support this without a database:

| Card container | Source today | Concrete detail a card can surface |
| --- | --- | --- |
| Agent definition | `agents/<name>/AGENT.md` frontmatter | `worker` uses model `opencode-go/muse-ember-1.1` and declares 7 `subagent.tools` entries including `bash`/`edit`/`write`, `max_turns: 25`. `researcher` uses model `opencode-go/subq-savant-1.5` and declares `mcp: [parallel-mcp-custom]`. Declared `subagent.tools` counts are labeled as declared entries, not effective tool counts |
| Skill | `pi/skills/<name>/SKILL.md` and private `agents/<name>/skills/` | Workspace skills vs private skills (for example, `architect` bundles a private `refactoring` skill) |
| Tool | `subagent.tools` lists, private `agents/<name>/tools/*.ts`, harness defaults | Declared subagent tool allowlists vs private scoped tools loaded alongside them |
| MCP server | `pi/mcp.json` (`mcpServers`) and `subagent.mcp` lists | Configured servers (currently `parallel-mcp-custom` in `pi/mcp.json`) vs definitions referencing them |
| Model | `pi/settings.json` (`defaultModel`, `enabledModels`) plus agent frontmatter | Default model, enabled model choices, and which models are actually referenced by definitions. "Enabled" and "in use" are distinct facts worth separating visually |
| Harness packages and extensions | `pi/settings.json` `packages`, `pi/extensions/` | Pinned npm extension packages and local extensions |

### 3.3 Live catalog beats generic map: the skills-scoping case

Checking real definitions against subagent launch code exposed a relationship that a generic map actively obscures. In [`definition.ts`](../../pi/extensions/subagents/definition.ts), skills scoping compiles into Pi CLI flags as follows:

- If the `skills` key is **absent** from frontmatter (`skillsPresent === false`), the launcher does **not** pass `--no-skills`. Pi's normal skill discovery runs, and any private skill paths are also passed with `--skill`.
- If `skills` is **present and non-empty**, the launcher passes `--no-skills` plus one `--skill <path>` per named skill (bare names resolve under `pi/skills/`, values containing `/` resolve from the workspace root, unknown names fail fast at launch) plus private skills.
- If `skills: []` is **explicitly empty**, `--no-skills` is passed with no named `--skill` flags, disabling workspace discovery while private skills still load. Private skills under `agents/<name>/skills/` are always included ([ADR-0016](../adr/0016-per-agent-definition-folders.md)).

As of 2026-12-27, **none of the six shipped `agents/*/AGENT.md` files declares `skills`**. Their effective relationship to `Skill` is therefore "inherited via discovery", plus explicit private-skill links where present.

That breaks naive graph drawing rules in two directions:

1. Drawing only frontmatter `skills` edges draws **zero** `Agent definition` to `Skill` links, making skills look disconnected from agent definitions.
2. Drawing every effective discovery edge draws **6 agents × 7 workspace skills = 42 cross-links**, recreating the hairball.

The proposed visual grammar is **edge provenance and state**:

- **Solid canvas edges** for explicit bindings only: named `skills` entries, private skill folders, model choices, declared MCP server references (validated against `pi/mcp.json` `mcpServers` at launch, where unknown names fail fast), and private tools.
- **No bulk inherited edges drawn on the canvas at all.** Instead, the Skill container carries a persistent summary badge (for example, `7 workspace skills · inherited by 6 of 6 definitions`), and a focused definition's field row and inspector panel state its skill mode in words (`Inherits workspace skills via discovery (skills omitted)` or `Scoped to 3 named skills`). Keeping implicit inheritance off the edge layer is what guarantees the 42-line hairball never renders.

**Launch-mode provenance on fields.** Mode scoping in [`definition.ts`](../../pi/extensions/subagents/definition.ts) is field-specific, not card-wide:

- Top-level fields (`model`, `thinking`, `skills`) apply to **both** launch forms.
- `subagent.tools` and `subagent.mcp` apply **only** to subagent launches via `talk_to_agent`. Attended peer root sessions launched via `bench agent <name>` ignore them for tool/MCP restriction.
- `subagent.max_turns` is validated in both modes, but enforced only for subagent launches.
- Private agent-scoped tools under `agents/<name>/tools/` load in **both** modes, in addition to `subagent.tools` scoping in subagent mode.

Therefore scope badges belong on individual `subagent.*` chips (`subagent only`), never on the card as a whole, and a "5 declared `subagent.tools` entries" label must not be presented as the effective tool count (which also depends on private tools, base exclusions, MCP patterns, and mode).

### 3.4 Declared configuration vs running instances are separate lenses

A live catalog can drift into lying if it mixes blueprint and runtime state in one undifferentiated node. Keep two explicit lenses:

- **Declared (config) lens:** what is on disk and what a launch would use. Derived from `AGENT.md` files, skill directories, and `pi/settings.json`. This is the right Slice 1 scope.
- **Running (instance) lens:** what is executing now. Running subagents already have an observation-only source in [`bench agents --json`](../../bin/bench-commands/agents), backed by the shared listing logic in [`pi/extensions/subagents/registry.ts`](../../pi/extensions/subagents/registry.ts) and Zellij pane inspection. Peer root sessions and the collaborator live in Zellij panes rather than that registry.

### 3.5 Prompt handoff instead of UI file writes

In a read-mostly customization UI, the output of a click is a **well-scoped prompt for an agent**, not a file write.

Why this fits the workspace:

- No write API, no partial-write rollback, and no competing config store. Files on disk stay the only source of truth, diffable with git and editable by the human or collaborator directly.
- The collaborator already holds both tailoring roles (handyman and programmer, per its glossary definition). The map becomes a **context collector**: the human points at a concrete card, and the UI packages current values, the file path, and relevant constraints into an instruction.
- Prompts generated from live state can carry **contextual guardrails** that a generic template would miss. For example, an action "Scope skills for this agent" on a definition that omits `skills` can generate a prompt stating that skills are currently inherited via discovery and that setting `skills:` will switch launch to `--no-skills`, so the agent must list everything needed rather than assuming workspace skills still load. A second action on `worker` would not repeat that warning about the current state being omitted.

Two handoff paths serve different jobs:

| Handoff path | Strength | Cost |
| --- | --- | --- |
| **Copy or send prompt to the current collaborator session** | Keeps conversational context; follow-ups like "make it cheaper" work naturally | Shares the current session's context window |
| **Start a fresh agent session with the prompt (for example in a new Zellij pane)** | Isolated task context; clean background or parallel work | Starts cold, without prior discussion context |

"Copy/send to current collaborator" should be the default for small tweaks, with fresh-session launch as an explicit choice.

## 4. Experiment sketch (vertical slices)

MVP rule for this experiment: prove **value of seeing and pointing** before adding **live runtime state** or **any write path**. Each slice below is independently demo-able and ends with a concrete pass signal.

### Slice 1: Live read-only catalog of declared configuration (MVP)

**Goal:** replace the prototype's hand-authored nodes with stacked cards generated from real workspace files, while keeping type-level layout clean.

**Steps:**

1. Build a small read-only extractor that reads `agents/*/AGENT.md` frontmatter using `parseDefinition` from [`definition.ts`](../../pi/extensions/subagents/definition.ts) (or the same YAML parser if frontend separation prevents importing it), `pi/skills/*/SKILL.md`, private skill directories under `agents/<name>/skills/`, `pi/mcp.json` (`mcpServers`), and `pi/settings.json`.
2. Encode the skills and mode rules from §3.3 explicitly. Note the current code boundary: `parseDefinition` is exported, but skills-to-argv assembly is inlined inside `compileDefinition` (which also validates tools, MCP, and model and needs a session ID). For a POC, test the extractor's model against `compileDefinition` argv outputs on fixtures rather than re-deriving expectations from the extractor itself. Extracting a shared skill-scoping helper is an option only if the experiment graduates. Boundary of what is verified: the extractor models launcher flags and definitions, not a running Pi process's internal discovery result.
3. Render stacked instance cards inside the existing structural type boxes. Keep type-level edges at rest and draw only explicit instance edges on focus (model, named/private skills, declared MCP servers, private tools). Render inherited workspace skills only via the persistent Skill container badge and the focused card's field text, never as bulk edges.
4. Put `subagent only` badges on `subagent.tools`, `subagent.mcp`, and `subagent.max_turns` chips specifically, and label tool counts as "declared `subagent.tools`" rather than effective tool totals. Note private tools separately as loading in both modes.
5. Keep Slice 1 as a local static page reading a generated JSON snapshot written before the interaction baseline is recorded (no server writes, no edits to tracked workspace config). Decide its script home only if it graduates past POC (candidate pattern: an observation-only entry like `bench agents --json`).

**Pass signal:**

- **Automated logic tests on fixtures (not live config):** hand-written expected outputs for `skills` omitted (no `--no-skills` in `compileDefinition` argv), `skills: []` (`--no-skills` with zero named `--skill` flags plus private ones), non-empty `skills` (bare name and `/` path resolution, unknown skill rejected at launch), private skill inclusion, and root vs subagent mode scoping (`subagent.tools` ignored in root argv, `max_turns` still validated). Test against `compileDefinition` or the extractor compared to `compileDefinition` argv, so expected values do not come from the extractor's own logic.
- **Live-tree rendering check (run once at build/demo time, allowed to drift with config edits):** for the generated JSON snapshot and the rendered DOM, verify that cards for the six current definitions and workspace skills exist, `researcher` links to its model from `AGENT.md` and `parallel-mcp-custom`, `architect` shows its private `refactoring` skill, and the Skill badge reports `6 of 6` inheriting while the current files omit `skills`. Keep these values out of unit-test constants.
- **Field scoping check in the rendered page:** every `subagent.tools` chip carries `subagent only`, and the tool label reads "declared" rather than an effective total.
- **No-mutation check:** capture `git status --porcelain` after generating the snapshot and before interacting, click through all cards and container expansions, and assert the porcelain output is byte-identical afterward (clean git status cannot detect writes to gitignored paths, which is why file-generation paths must stay explicit).

**Pivot if it fails:**

- If stacked cards overflow containers or edges still tangle: cap visible cards per container (top N plus "+k more"), add semantic zoom or focus-only 1-hop neighborhoods, and drop cross-container detail into the inspector panel instead of on-canvas edges.
- If modeling skill flags in the extractor still diverges from `compileDefinition`: derive subagent skill flags directly from `compileDefinition` output argv (`--no-skills` presence and `--skill` values) instead of maintaining a parallel rule implementation. That reuses one source of truth without refactoring `definition.ts` yet.

### Slice 2: Contextual prompt generation and handoff

**Goal:** turn selection on the map into a high-quality delegation prompt without giving the UI file-write powers.

**Steps:**

1. For a selected card, offer 2 to 4 contextual actions tailored to that type, starting with: **Change model**, **Scope skills**, **Review tool bounds**, and **Explain this component's relationships**.
2. Fill a prompt template from live card fields: file path, current frontmatter values, model, `max_turns`, MCP list, and the skills inheritance state. For scoped tools, include the subagent vs peer-root mode caveat. For an `Explain` action, list the connected nodes and file locations so the collaborator answers from primary sources.
3. Provide **Copy prompt** (clipboard) as the guaranteed baseline, plus **Send to current collaborator** or **Open in a new Zellij pane with this prompt** if an existing workspace launcher/pane mechanism supports passing an initial prompt cleanly (for example via Zellij's `action new-pane` or the workspace agent launcher, verified against existing commands before wiring). Prefer reusing an existing launch primitive over adding a second one.

**Pass signal (committed scope: Copy prompt):**

- The generated "Scope skills" prompt for a fixture or live definition with omitted `skills` names the switch to `--no-skills` and asks to preserve existing model, MCP, and `max_turns`.
- Clicking Copy prompt puts the exact generated text on the clipboard, and `git status --porcelain` before vs after the click is unchanged.

**Optional Slice 2b checkpoint (fresh-pane launch, separate pass signal):**

- Only attempted if an existing Zellij or workspace launch mechanism passes an initial prompt cleanly. Pass signal: clicking launch opens exactly one Zellij pane running the configured agent command with the prompt delivered once (verified manually in Zellij), and if launch fails, the prompt remains available via Copy prompt with an error notice.

**Pivot if it fails:**

- If automated delivery into an existing interactive Pi prompt or a new pane proves flaky (TUI input races, bracketed paste): ship Copy prompt only and let the human paste into whichever session they choose. Clipboard alone preserves most of the value.

### Slice 3 (deferred until Slices 1 and 2 earn real use): running-instance overlay and refresh

**Goal:** show live instances alongside definitions without conflating blueprint and runtime.

**Steps:**

- Add a toggleable "Running subagents" layer fed from `bench agents --json`, rendered as instance badges attached to definition cards by subagent name rather than new root-level boxes.
- Add manual refresh first; automatic file/pane watching only if staleness is observed in use. Mapping Zellij panes for peer root sessions (`bench agent <name>`) back to definition cards depends on pane-title/metadata identity conventions not verified here, so leave peer root sessions out until that mapping is confirmed.

**Pass signal:**

- When `bench agents --json` lists a running subagent of name `X`, refreshing attaches its instance badge to definition `X`'s card; when `bench agents --json` no longer lists it, the next refresh removes that badge. A definition that has no row in `bench agents --json` shows no instance badge regardless of how many sessions are open in Zellij.

### Explicitly out of scope for this experiment

- Direct file writes or arbitrary wire-dragging edits from the browser UI.
- Visualizing the "shape" of a PR diff (a related ambition in `philosophy.md`, but a separate experiment with different data).
- Changing glossary definitions or renaming Harness / Runtime.

## 5. Trade-offs and open questions

### 5.1 Can a browser meta-surface stay maintainable?

Every hand-maintained node in a UI rots. Slice 1 avoids that by deriving cards from files on disk, and by keeping the node-type skeleton fixed rather than auto-discovering arbitrary concept categories. The remaining drift risk is semantic: our extractor's interpretation of launcher rules diverging from `definition.ts` or Pi's own loader. Reusing shared helpers and testing against fixtures mitigates it; building a second independent parser does not.

### 5.2 Who is this for?

The current target [persona](../personas.md) is the CLI-fluent maintainer, who can already ask the collaborator to explain or change config in prose. The map has to beat "just ask the collaborator" by giving **spatial memory and visible blast radius** (seeing three things share one model or one skill at a glance, and clicking the exact card to build a prompt). For the stretch persona with lower CLI fluency, discoverability is higher value, but per `personas.md` assumptions and cliff verdicts there are human decisions and must not be assumed proven by this experiment.

### 5.3 Read-mostly vs "teach in layers" depth

The concept map can explain structure better than it can explain _history and evolution_ ("how did we get here?"), which `philosophy.md` also names as part of intellectual control. A card can link to an ADR or guide, but a graph of today cannot substitute for decision history. Slice 2's "Explain this component" action should point the collaborator at ADRs and architecture sections alongside the graph neighbors.

### 5.4 Open naming tensions with the glossary (human decisions)

Two labels in the 18-node prototype differ from settled or existing glossary usage. They are recorded here rather than changed unilaterally, because glossary definitions are human decisions:

1. **Harness.** The prototype calls Pi itself ("Pi + `pi/` config", agent loop and environment) the Harness. The [glossary](../glossary.md) defines **Harness** as the configured agent environment (instructions, tools, permissions, commands, surfaces) that equips agents to act. In discussion, an alternative split was floated: _runtime_ (or loop engine) for Pi itself, with _Harness_ kept for the equipped environment. No rename is proposed by this document.
2. **Agent instance vs agent definition vs model.** The original 18-node discussion model separated Agent definition (blueprint folder), Agent instance (live session with context), and Model (inference engine). That split was consistent with the glossary's `Agent definition` and `Subagent` entries. "Role" and "persona" were avoided as synonyms: persona is already a glossary term for human target profiles. Update in PR #53: the promoted map drops the Agent instance concept box and places the root agent as a card under Agent definition; glossary definitions themselves are unchanged and remain human decisions.

## 6. Artifact disposition if promoted

Disposition chosen in PR #53: the promoted prototype replaces the 18-node HTML at `surfaces/concept-map/output/workspace-concept-map.html` (generated, gitignored) and is regenerated by `bench map` (or `node surfaces/concept-map/build.mjs`; generator sources in `surfaces/concept-map/` wrap `pi/extensions/subagents/definition.ts`; prompt generation runs in the browser from the embedded graph data), kept as a self-contained offline HTML file with no server and no UI writes. A durable post-research home outside `docs/research/` remains a follow-up decision if it graduates further. Archival of this record is a post-merge follow-up once the promotion lands on main.
