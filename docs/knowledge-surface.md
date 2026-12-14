<!--
Status: living reference, partially filled from a first close-reading pass.
Gaps are marked "to fill" and are not findings.
Purpose:
- Ground the TODO 5 question (a malleable surface for persisting and
  exploring knowledge) in prior art, the way docs/malleability-slope.md
  grounds workspace customization in MacLean et al. and Ink & Switch.
- Keep invented primitives labelled as hypotheses until a source bundle
  or observed use supports, contests, or replaces them.
Update triggers (when noticed; never a same-commit obligation):
- A source below is read in full: tighten its excerpt-level notes and
  record the reading in the evidence log.
- A new relevant source is found: add it to its bundle at the next
  related edit, with basis stated.
- Actual use contradicts a mapping row: flag it in one line where found
  (TODO 5, commit note, or remark); promote it into the mapping at the
  next related edit, marked as a hypothesis until checked.
Evidence and provenance:
- Provenance lives in collapsed per-bundle blocks, basis stated per
  bundle (full text, abstract, search excerpt, vendor primary docs,
  or observed in use).
- Vendor documentation is primary evidence that a mechanism exists in
  that system; it is not independent evaluation of its value here.
- Claim strength must match basis: "this review argues" requires more
  than an abstract excerpt.
Persona scope:
- Judged against docs/personas.md. The stretch persona (broader
  knowledge worker, low CLI fluency) is where a non-terminal surface
  carries the most weight; the current maintainer persona may not
  need one. Do not assume either verdict in advance.
Sunset:
- If TODO 5 resolves into a chosen design or is dropped, fold the
  surviving source bundles into the deciding document and archive
  this file as a dated snapshot pointing to it. Never leave both
  claiming to be current.
-->

# Malleable knowledge surface: prior art and tentative mapping

TODO 5 asks whether this workspace needs an additional surface for persisting and exploring knowledge, where the current terminal surface is said to have inherent limitations and a high bar. This document answers that question from prior art before designing anything.

Open assumption, deliberately not settled here: that a new surface is needed at all. The properties under discussion may or may not be meetable in a terminal. See Tentative mapping.

Terms are defined in the [glossary](glossary.md); target personas are in [personas](personas.md); the customization map that TODO 5 may eventually extend is in the [malleability slope](malleability-slope.md).

## Working properties (hypotheses, provenance pending)

- Simple capture: saving context must be near-frictionless at the moment of experience.
- Progressive structure: prose, then links, then properties/schema, then scripts, added only where use shows payoff.
- Relational traversal: connections between items answerable by human and agent alike.
- Human/agent interaction: each surface is an opportunity for human and agent to interact, for example by leaving notes for each other.
- Aggregate analysis: operations over the whole corpus, not only retrieval of one item.
- Visualization: aggregate/query results rendered for human grasp.
- In-context reshaping: human or collaborator can build new views, queries, or conventions within the surface.
- Human intellectual control over the knowledge and its organizing mechanisms (per [philosophy](philosophy.md)).

Current support for each is tracked in Tentative mapping.

## Candidate use cases and constraints for TODO 5

Maintainer feedback 2026-12-12; confirmed representative by the maintainer 2026-12-13. Scope of the evaluation: cross-project persistence shared with the workspace collaboration agent, not per-project notes. Both personas are in scope: the stretch persona question is whether a non-terminal surface is needed *given* the agent bridge, not by default (see Decision procedure).

Use cases:

- Capture now, structure later: inbox and daily notes first; concepts with links and frontmatter only where they earn it.
- Wander connections: following wikilinks between concepts, quotes, and podcast notes.
- Ask across the corpus: lists and queries over everything (concepts by school, all podcast notes), not one file at a time.
- Tailor the surface, with an agent: an agent helps add views, queries, or conventions inside the surface.
- Non-terminal access: browsing, reading, and simple edits without a shell (the stretch-persona bridge in TODO 5's framing).

Struck as standalone use cases: resurfacing to steep (daily picks) and producing knowledge from sources (the podcast pipeline). The maintainer sees both as particular instances of tailoring the surface, so they are evidence for that use case, not separate ones. Wander connections was also dropped (2026-12-13): the maintainer reports no good use case to back it, so it is not tested and carries no verdict claim.

Constraints:

- Corpus stays plain files in git, readable and writable by agents, nothing trapped in an app database.
- Basic use needs no terminal; tailoring escalates in layers (point and click, then Lua/Python, then agent help).
- Changes happen in context, inside the surface, with no separate build toolchain.
- Minimal setup cost: up and useful in minutes, with no accounts, servers to babysit, or toolchain to learn first.
- Local and disposable: if the surface is dropped, the files are still usable.
- Human control stays inspectable: agent changes show up as ordinary file edits that can be reviewed or reverted.
- Compose rather than replace: surfaces feed each other (marimo into SilverBullet) instead of one monolith doing everything.

## Source material

### Personal information management (PIM)

Question: what do people actually do when keeping and finding their own information, and where does it break?

- Jones (2007), "Personal Information Management," Annual Review of Information Science and Technology. Source: https://asistdl.onlinelibrary.wiley.com/doi/full/10.1002/aris.2007.1440410117
  - PIM activities come in three families, framed as maintaining a mapping between information and need: finding/refinding (need toward information), keeping (information toward anticipated need), and meta-level activities (managing and organizing the personal information space itself).
  - Meta-level work explicitly includes the structuring questions: how should information be structured, according to what schema, following which strategies, and how can tools help either to structure or to obviate structuring.
  - Information fragmentation is a core problem: several separate, roughly comparable but inconsistent organizational schemes across documents, paper, e-mail, and Web references. Notes tools that add yet another organization are experienced as "one organization too many".
- Indratmo & Vassileva (2008), "A Review of Organizational Structures of Personal Information Management," Journal of Digital Information. Source: https://jodi-ojs-tdl.tdl.org/jodi/article/view/251
  - Classifies organizational structures into hierarchical, flat, linear, spatial, and network, discussing strengths and weaknesses of each and deriving design recommendations. Links are one structure among five, not an assumed default.
  - Fragmentation shows up as people recreating similar hierarchies across different PIM tools.
  - Network structure (section 2.5, full text): strength and weakness are the same property, unconstrained linking. It enables wandering by following links, sharing, and transparent access across locations; it makes overviews hard, users get "lost" in hypertext, and broken links are common when items move. Semantic Web/RDF fixes were proposed at the time, with vocabulary and ontology burden as costs.
  - Design recommendation (section 3.2): treat structures as views, not replacements. Keep the familiar hierarchy and add tags, spatial arrangement, and arbitrary links, with multiple visualizations (chronological, spatial, network) over the same collection, on the overview-first/detail-on-demand pattern.
- Literature review (2013), "Fundamental personal information management activities: Organisation, finding and keeping." Source: https://www.tandfonline.com/doi/full/10.1080/00049670.2013.875452
  - Summarizes PIM studies: people preferentially browse rather than search their own information ("orienteering"), and the keep decision is driven by predicting future value, which is inherently difficult because value changes over time (Marshall 2007, as summarized there).

<details>
<summary>Provenance: PIM bundle</summary>

- Basis: Indratmo & Vassileva read in full (19-page PDF, section 2.5 and section 3.2 extracted) 2026-12-13; Jones from search excerpts of full text; the 2013 review is excerpt-level only.
- Jones is a secondary review synthesis: treat its claims as "the field reports," not primary observation.

</details>

### Sensemaking

Question: how does knowledge work proceed from encountered information to a usable product, and where would tooling leverage sit?

- Pirolli & Card (2005), "The Sensemaking Process and Leverage Points for Analyst Technology as Identified Through Cognitive Task Analysis." Source read: https://irp.fas.org/eprint/pirolli.pdf (a later 2006 FAS report by Pirolli that summarizes the loop, not the 2005 paper)
  - Two interacting loops: a foraging loop (seeking, search and filter, read and extract) and a sensemaking loop (iteratively developing a mental model that best fits the evidence).
  - Sensemaking as fitting data into a frame and a frame around the data.
  - Bottom-up stages reported for the 2005 loop: search and filter, read and extract, schematize, build a case, tell the story.
  - Specific leverage points: to fill from the 2005 paper itself.

<details>
<summary>Provenance: sensemaking bundle</summary>

- Basis: excerpts of the 2006 FAS report, plus a search excerpt naming the 2005 loop stages. The 2005 paper was not read in full. Claims attributed to it are second-hand until it is.

</details>

### Note-taking practice and visualization

Question: what do people do with their own notes over time, and does visualization demonstrably help revisitation, organization, or analysis?

- Willett, Goffin & Isenberg (2015), "Understanding Digital Note-Taking Practice for Visualization," IEEE Computer Graphics and Applications. Source: https://petra.isenberg.cc/publications/papers/Willett_2015_UDN.pdf
  - Digital notes are malleable (editable, searchable, shareable) but in practice accumulate into large corpora that are hard to keep organized and in which content is easily lost.
  - A mixed-methods study of Evernote users, identifying editing, organization, and sharing practices and the resulting "lost in the pile" problem.
  - Design considerations target revisitation, organization, and sharing through visualization.
  - Digital note collections are heterogeneous (text, images, links, metadata vary per note), which makes visualization design harder than for file systems or e-mail.
  - Method (close reading 2026-12-13): metadata from Evernote users (100M+ user platform chosen for reach) plus nine 60-90 minute interviews. 83% reported using text search to locate deeper notes, 72% previously added structure; visual recognition and temporal association mattered when search and organization failed. Sharing raw notes drew pushback (self-consciousness about structure/style); people curated or copy-pasted instead, losing provenance.
  - Design implications: visualizations should support recall and reflection (overviews of forgotten content; timestamps, authorship, and similarity metadata are underused), organization (surface relationships via proximity, color, or explicit links), and sharing (visual abstractions as conversation starters that cut reformatting). Their sketched designs (a flipping-card Note Board, Highlights timelines/histograms of activity and notebook usage, a temporal Note Spiral of related notes) are untested proposals, not evaluated results. Heterogeneity of note types, styles, and organization schemes is "the sheer variety" they call the biggest challenge for note visualization. No verdict that graph views help; the closest is visualizing relationships by several encodings.

<details>
<summary>Provenance: note-taking bundle</summary>

- Basis: close reading of the full PDF excerpts (study, takeaways, implications, conclusion) 2026-12-13. Empirical mixed-methods study of Evernote users; the strongest evidence type in this document. It does not evaluate any visualization design, and does not claim graphs help.

</details>

### Historical lineage: associative trails and slip-box systems

Question: what did earlier knowledge systems actually do, beneath modern folklore about them?

- "Niklas Luhmann's Card Index: The Fabrication of Serendipity," Sociologica. Source: https://sociologica.unibo.it/article/download/8350/8272/26621
  - About 75,000 cards. Reading notes were not filed as excerpted: they were reformulated against the cards already written ("what could be utilized in which way").
  - Load-bearing features: an organization and numbering method with fixed positions, an internal system of links, and a keyword index. The article calls the result a "second memory" that systematically produced surprising ideas.
  - Fixed-position addressing: each card gets a number and a position that does not change over time.
  - Described by Luhmann as a combination of disorder and order, clustering with unpredictable combinations.
- DigiTRiP, "Taking 'smart' notes: warnings from history." Source: https://digitrip.hypotheses.org/3207
  - Documents the modern PKM boom (Roam Research and similar tools, bi-directional linking, graph views) as downstream of Ahrens (2017).
  - Argues neither Luhmann's note-taking system nor his productivity was unique, and traces associative indexing to Bush's 1945 Memex.
  - Lessons for academics: to fill.
- Bob Doto, "Misconceptions About the Relationship Between Permanent & Evergreen Notes." Source: https://writing.bobdoto.computer/misconceptions-about-the-relationship-between-permanent-and-evergreen-notes
  - Evergreen-note principles (atomic, concept-oriented, densely linked, associative ontologies) are themselves sourced to Luhmann and Ahrens; argues the permanent/evergreen distinction is largely a conflation based on terminology.

<details>
<summary>Provenance: lineage bundle</summary>

- Basis: PDF and blog excerpts, first pass. The Sociologica article is scholarly; DigiTRiP and Doto are practitioner/academic blog posts and are useful as provenance cautions, not as scholarship.

</details>

### Existing malleable systems (case studies, not evaluations)

Question: what tailoring mechanisms exist in systems the maintainer already uses, and what would each cost to adopt here?

- SilverBullet. Source: https://silverbullet.md/
  - A folder of markdown files under the user's control; desktop app or self-hosted server.
  - Write first, then "add links and structure when you need it": links, backlinks, related pages, and an object graph; tags and frontmatter turn notes into queryable data; Space Lua adds queries, commands, widgets, and templates.
- marimo. Source: https://docs.marimo.io/
  - Reactive Python notebook: cells form a directed acyclic graph, so running a cell reruns dependents or marks them stale, and deleting a cell scrubs its variables (no hidden state).
  - Stored as git-friendly `.py`, executable as a script or app; interactive sliders, tables, and plots bound to Python; native SQL and dataframe support.
- Ink & Switch, "Malleable software" and related end-user programming work. Already load-bearing in this repo; see the [malleability slope](malleability-slope.md) source material. Source: https://www.inkandswitch.com/essay/malleable-software/
  - Claims not already covered by the slope doc: to fill.
- IWE. Source: https://iwe.md/ and https://github.com/iwe-org/iwe
  - A folder of Markdown files as a knowledge graph: LSP in the editor for humans, CLI and MCP server for agents, same files and links, no database, cloud, or account (vendor docs, first pass 2026-12-13).
  - Agent mechanism: `find` (fuzzy/full-text plus frontmatter and graph-edge filters), `retrieve` (one call returning a document with linked context, including parent context for inclusion links), `tree`, `stats`, guarded `update`, and refactor commands (rename follows references). Multiple parents allowed without duplicating files.
- SilverBullet MCP (native). Source: https://docs.silverbullet.md/Integrations/MCP
  - SilverBullet Server/Desktop can act as an MCP server (`/.mcp`, off by default on server, OAuth consent per space) exposing `read` (including rendered-with-queries-evaluated), `write`, `edit`, `search`, `lua`, and `screenshot` tools to external agents (vendor primary docs, first pass 2026-12-13). This supersedes the third-party bridges previously reported.

### Agent memory architectures

Question: how should an agent persist and retrieve experience, and does heavy up-front structuring help or hurt?

- Kumar (2026), "The bitter lesson for agent memory," Hatchery blog. Source: https://hatchery.build/blog/the-bitter-lesson-for-agent-memory
  - Frames agent memory with the encoding / consolidation / retrieval cycle: models have anterograde amnesia, so systems must persist experience across sessions.
  - Core finding as reported: letting an agent run SQL queries and search over its own event log beats or matches specialized memory systems on all major memory benchmarks and scales with model intelligence.
  - Argument: memory systems lose task-relevant information during compression, while agentic search defers compression to query time. The proposed design maximizes the epistemic value of searching past events using a hierarchy of derived views over an immutable event log.
  - Surveys memory stores as vector embeddings, graphs/ontologies, or summaries/notes, with open-loop extraction (Mem0, Supermemory, Mastra) versus in-loop write tools, and treats compaction as a form of encoding.
  - Evaluated a raw-log setup with no encoding or consolidation: an immutable SQLite event log queried by the agent with FTS5 search and read-only SQL, across five benchmarks (DolphinBench, LongMemEval V1/V2, BEAM up to 10M tokens, Continual Learning Bench) and several frontier models. Reported: Pareto-optimal cost and accuracy on DolphinBench (85.7% at $4.73 versus Mem0's 70.7% at $96.21), best on LongMemEval V1 and all BEAM sizes, close second on LongMemEval V2.
  - Reported scaling: gains from a stronger model widen with history size (for example +6.4 points at BEAM-100K versus +13.8 at BEAM-10M), attributed to better SQL writing.
  - Reported negative result for added structure: sleep-time wiki consolidation helps weaker and mid-tier models but its gain collapses to run-to-run noise or negative on the strongest ones. The authors read wikis as scaffolding for weaker models and raw logs as sufficient for stronger ones.
  - Proposed design: a three-tier hierarchy over the immutable log, L0 hot cache of materialised views (zero hops), L1 high-scent index pointers (one hop), L2 the lossless event log. Implementation and performance are left to a future post.
  - Relevance to TODO 5: the closest prior art so far for persistent knowledge an agent traverses. It supports capture-first, structure- later designs, stable identity through an append-only log, and treating structure as a cache or index over raw events. It does not address human exploration, visualization, or shared human-agent traversal.

<details>
<summary>Provenance: memory bundle</summary>

- Basis: full text read (about 33k characters), 2026-12-12. Company-authored blog, not peer-reviewed. Benchmark numbers are self-reported; some baselines are self-reported by their vendors; prompts were tuned on a subset of one benchmark. Treat results as the authors' evidence, not independent replication.

</details>

<details>
<summary>Provenance: systems bundle</summary>

- Basis: vendor primary documentation and homepage excerpts, first pass. Primary evidence that mechanisms exist; no independent evaluation claimed. Observed use by the maintainer (SilverBullet notes, marimo AI pipeline) is to be recorded as observed-in-use evidence.

</details>

## Tentative mapping (discussion notes, not decisions)

Status key: supported (a bundle backs it), contested (a bundle cuts against or limits it), unsupported (no bundle yet; hypothesis only), open (evidence exists but does not settle it).

| Candidate primitive / property            | Status                                                    | Basis or gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Simple capture                            | supported                                                 | PIM: fragmentation and keeping costs; Willett et al.: corpora hard to organize, content easily lost                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Progressive structure                     | supported                                                 | Jones: meta-level schema questions; SilverBullet case: structure added when needed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Links and backlinks                       | contested as default                                      | Lineage: associative trails and Luhmann's linking; PIM: five structures with trade-offs; Indratmo (full text): unconstrained linking enables wandering but users get lost, overviews are hard, links break on moves; Doto: terminology conflation                                                                                                                                                                                                                                                                                                                                                                                 |
| Stable addressing surviving moves         | contested                                                 | Luhmann relies on fixed positions; the Hatchery design uses an immutable event log; no bundle covers renaming in digital file stores                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Full-text retrieval                       | supported                                                 | Willett et al.: search of notes; PIM finding/refinding, with a documented preference for browsing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Aggregate analysis over a personal corpus | open (need supported in observed practice, efficacy open) | Hatchery: SQL aggregates useful to an agent. Observed practice: `../notes/index.md` runs aggregate Lua queries (concepts by school, daily picks). Willett: Highlights timelines/histograms over activity, notebook usage, note lengths are proposed visuals, untested; their formative stream-graphs did surface variation over time during elicitation. No study demonstrates human aggregate analysis helps.                                                                                                                                                                                                                    |
| Visualization necessity (incl. graphs)    | open (design support, no efficacy evidence)               | Willett et al. (close-read): visualization can plausibly support recall/reflection, organization, and sharing; sketches are untested, heterogeneity is the main challenge, no graph verdict. Indratmo: recommend multiple visualizations as views over one collection (overview first). DigiTRiP treats graph views as marketing. Maintainer judgment (2026-12-12): a need for all human roles                                                                                                                                                                                                                                    |
| Reshaping via scripts (Lua/Python)        | unsupported here                                          | Existence proofs only (SilverBullet Lua, marimo reactive Python); no evaluation for this workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Agent-shared traversal of the same corpus | supported as mechanism, open as value here                | Mechanisms exist and are documented as vendor primary sources: SilverBullet native MCP (`read` rendered, `write`, `edit`, `search`, `lua`, `screenshot`); IWE CLI+MCP (`find`/`retrieve` with graph context over the same files). Observed in use: `../notes/AGENTS.md` already directs agents to edit the same Markdown files. No bundle evaluates whether shared traversal beats agent-over-files-here; the bitter-lesson tension (human-owned structure vs model-decided structure) is still open. Maintainer hypothesis: each surface is an opportunity for human/agent interaction, for example leaving notes for each other |
| Terminal sufficiency                      | open; narrowed                                            | No bundle tests a terminal baseline directly, so there is no evidence either way about the terminal as such. What the bundles do show: agent traversal over plain files via terminal CLI+MCP is sufficient as a mechanism (IWE, SilverBullet MCP, Hatchery); human browsing/overview in linked corpora has documented failure modes (lost in hypertext, lost in the pile, notes that look alike) that Willett/Indratmo address with visualization, without evaluating terminal TUIs. The remaining question is empirical and belongs to the Checkpoint 3 task runs.                                                               |

## Observed in use (maintainer)

First pass by filesystem inspection of `../notes/` (SilverBullet) and `../notebooks/` (marimo), 2026-12-12. Counts exclude `node_modules`, `_site`, and `.venv`. Both are the maintainer's separate personal projects outside this workspace, recorded here as observed practice by analogy, not as workspace components available to bundle.

SilverBullet (`../notes/`): a personal knowledge graph of 132 Markdown pages across Concepts, Daily, Resources, Library, Docs, and Inbox, with 219 wikilinks. Concepts carry frontmatter (`tags: concept`, `school: "[[Stoicism]]"`). Page templates (Concept, Stoic Quote, Hidden Brain) inject frontmatter and structure. `index.md` runs custom Lua queries for deterministic daily picks (one Stoic concept, one Personalist concept, one podcast, one quote, chosen by date) and lists concepts by school. `Library/Config.md` adds custom commands and plugs (KaTeX math, prettify, fonts, Ink theme). An `AGENTS.md` in that space already directs agents to edit the same Markdown files directly and use SilverBullet queries only for rendered output, so human and agent already share this corpus as plain files.

Maintainer answers (2026-12-12): the daily picks are the part actually opened day to day. They were recently added with an agent's help; before that, the maintainer picked a random item from a list to read. The picks help them steep in knowledge they want to absorb, and are a concrete example of tailoring the surface to a need with an agent's help. Agent support in this space was also only recently added, so what agents should edit freely versus leave alone is not yet discovered. Device split (2026-12-13): quick notes are mostly captured from the maintainer's phone through the SilverBullet GUI, and reading is primarily from the phone; the computer is used for more complex notes and for generating notes with a pipeline. The terminal surface is absent on the phone, so capture-now and non-terminal access for the maintainer are already served by the GUI surface in observed practice, not by any terminal workflow.

marimo (`../notebooks/`): one notebook, `podcast-summary-v2.py`, built to replace Google Opal. It is a multi-step pipeline (transcript to structured summary to concept synthesis and infographic prompt to generated infographic) run as a marimo app, with editable intermediate prompt and summary cells and a save step that writes the resulting note and image into `../notes/` (36 infographics present). The stated reasons are step visibility for debugging, type hints for learning Python, and no AI abstraction. Its outputs become the podcast pages the SilverBullet daily pick surfaces. The maintainer skims intermediates before proceeding rather than editing them. Known friction: the template format is duplicated in the marimo notebook and as a SilverBullet template, and the two copies must be kept in sync by hand.

## Open questions

Answered by maintainer, 2026-12-12:

- Visualization is a need for all human roles, not a persona-specific nicety. (No bundle speaks to maintainer or stretch persona; this is the maintainer's judgment.)
- Precedent for an agent as co-reader of the same corpus exists in tools: IWE and SilverBullet's native MCP server, both examined as vendor primary docs 2026-12-13 (see Existing malleable systems). The notes space's own `AGENTS.md` already directs agents to its files and reserves SilverBullet queries/MCP for rendered output.

Still open:

- What would make aggregate analysis "supported"? Either a real aggregate question from practice or a study demonstrating it. No answer yet (maintainer, 2026-12-12).
- Does any bundle argue against a new surface outright (terminal or plain files already sufficient per property)? Narrowed 2026-12-13: no outright argument. Agent-side traversal over plain files via terminal CLI+MCP is shown sufficient as a mechanism (IWE, SilverBullet MCP); human overview/browsing failures are documented but no bundle tests a modern terminal/TUI baseline. This is now an empirical question for the task runs, not a reading question.
- Tension between the bitter-lesson view (let the model decide its own memory and structure) and the workspace's human-control principle: which memory decisions should stay inspectable or human-owned? Undecided (maintainer, 2026-12-12).

## Decision procedure

The TODO 5 question is answered per (use case x persona) cell, not as one verdict: for each cell, does the best terminal baseline (editor, search, a script, the agent in the terminal, plus a plausible small TUI fix) meet the constraint at acceptable cost; if not, does a candidate surface pass the same task within the constraints above?

Test tasks (one per confirmed use case, grounded in the observed `../notes/` corpus; to be confirmed by the maintainer):

- Capture now: save a raw thought from a podcast or reading into Inbox/Daily with no structure beyond a title, then refind it later the same day without remembering its path.
- Wander connections: DROPPED 2026-12-13 (maintainer: no good use case backs it). Untested; no claim rests on it.
- Ask across the corpus: list all concepts by `school` (Stoicism vs Personalism) and all podcast-tagged notes: an aggregate answer no single file contains.
- Tailor the surface, with an agent: add or change one view (for example a daily-pick rule or a concepts-by-school list) with agent help, inspect where it is defined, review the file diff, and revert it: all without leaving the surface.
- Non-terminal access: browse, read, and make a simple edit (fix a typo, add a link) with no shell or editor commands, scored separately for direct manipulation (GUI) and for the agent bridge (conversation only).

Per task, record: success, time, backtracking/wayfinding errors, and inspectability (can the person point at where the data and any view or query are defined, and change them). Report the result as a use-case x persona matrix, so "needed" can hold for one cell and not others.

Run protocol (2026-12-13): plumbing is not the presented surface. The agent executor always uses the CLI behind the scenes; what is being tested is what the human is presented with and interacts through. Three presented variants:

- A. Direct terminal (maintainer baseline): human sees and uses the shell, editor, and search themselves.
- B. Mediated conversation (stretch proxy): human interacts only by plain-language requests and by reading rendered outputs (pages, screenshots, diffs) the agent presents. No shell syntax, paths, or commands in the presented layer.
- C. Direct manipulation (candidate surface): human clicks, browses, and edits in a rendered GUI (the live SilverBullet space is the current candidate; marimo app is the candidate for notebook-style views). The agent still does CLI plumbing underneath.

Learning effects: the same person running the same corpus twice learns where things are. Use two isomorphic task sets on different slices (for example Stoicism concepts vs Personalist concepts, different starting podcast notes) and counterbalance order across variants. Agent-side feasibility is already established for the aggregate task (terminal `grep` over Concepts frontmatter returns the school split directly), so the open measurement is the human side: success, time, wayfinding errors, inspectability.

Stretch-proxy limitation: the maintainer running variant B is not the stretch persona. Variant B can falsify "conversation is insufficient for these tasks" for a CLI-fluent proxy, but cannot establish sufficiency for a low-CLI-fluency worker. Record results as proxy evidence, weaker than any true stretch-persona run.

Observed-practice result (2026-12-13, capture-now and non-terminal access, maintainer):

No synthetic pilot was needed for these two cells. The maintainer reports capturing most quick notes from their phone in the SilverBullet GUI and reading primarily from the phone, using the computer (and terminal pipelines) for complex notes and generated notes. Scored as PASS for the candidate GUI surface from observed daily practice: capture-now and non-terminal read/simple-edit are already happening in the surface. For the terminal baseline these cells fail structurally on the phone, where no terminal surface exists (other mobile plain-text editors fed by file sync are a separate candidate, not the terminal baseline). This is maintainer evidence; it does not by itself establish stretch-persona sufficiency or superiority over every non-terminal alternative.

Pilot result (2026-12-13, variant C, ask-across-corpus tasks, Personalist set):

In the live SilverBullet GUI, unaided by agent answers, the maintainer verified the link count for one Personalist concept (Subjectivity) from its backlinks in about 10 seconds (excluding transcription), confidence 5/5, and listed the five linking notes correctly. Finding zero-link Personalist concepts took 2-3 minutes of hovering over concepts in the graph view; the reported answer (none) was correct, but confidence was only 3/5: absence was inferred per concept by inspection, and the maintainer noted that higher confidence would require a Lua script they do not know off hand. Independent ground truth computed after the run: Subjectivity is linked from exactly the five reported notes, and no Personalist concept has zero linked resource notes. Scored as: direct manipulation passes single-item verification with real inspectability (the checkability variant B failed), but aggregate absence checking by hand is slow, low-confidence, and scales linearly with concepts hovered. The pre-registered prediction (single-item pass, absence unreliable without a tailored view) held on method and confidence, not on outcome. The tailored-view remedy is the tailor-with-agent task in the Decision procedure.

Pilot result (2026-12-13, tailor-with-agent, Personalist counts view in SilverBullet):

A fresh notes session with SilverBullet MCP access was asked (in plain language) to add a page showing Personalist concepts with linked podcast/resource note counts, zero-link concepts highlighted. Build time request-to-presented was about 2 minutes 20 seconds. The agent ran extensive Space Lua via MCP (concept and podcast page queries, mention-relation counts deduped per source page) and cross-checked edge cases with shell Python/`rg`, and discovered that SilverBullet's mention index misses two quoted wikilinks that file-level counting includes, so a live query over the relation index would undercount against a file-reading definition. The page it wrote (`TODO5 Pilot Counts`) contains a hardcoded table, not a live Lua view. The counts are exact against the established ground truth (1, 2, 2, 4, 2, 5, 4, 3; zero-link: none; Subjectivity sanity check 5 passes), but as an artifact it is a stale-prone snapshot with no inspectable definition in the page. The maintainer inspected by clicking through to concept pages and validating backlinks, reported lower trust than a live Lua view would get ("if it were lua script i would trust the results more"), and asked no repair follow-up, so the repair loop was not exercised. Scored as: tailor-by-agent passes correctness of a one-shot answer through MCP plumbing, fails the in-context reshaping claim for this artifact (nothing living to inspect, edit, or keep current). Two qualifications: the request did not specify a live/updating view, and the relation-index quirk means a correct live view may need to parse page text rather than trust `index.relations("mention")`. Iteration 2 (same session, maintainer rejected the static form): the agent converted the page to a live Space Lua view defined on the page, scanning note text so quoted links count, with zero-link highlighting. Request-to-presented took about 4 minutes 41 seconds, most of it bisection debugging on a scratch page (SilverBullet directives break on blank lines inside the expression); the agent then verified liveness by temporarily adding a quoted link to a real note, observing the count move, and reverting it (checksum-verified), and deleted the scratch page. Final counts again match ground truth and the maintainer judged the page looks right and would keep it if the information were valuable, while doubting the script is the best one: it re-reads every podcast note on each render (O(notes x concepts)), substring-matches full concept page names (missing short wikilinks, and prefix collisions are possible), and scopes to podcast-tagged notes rather than all Resources. Scored as: iteration 2 passes the tailor cell (living, inspectable, self-defining view, produced and repaired by the agent in context, correct on this corpus), with script quality and scope semantics as recorded caveats. The debugging burden was absorbed by the agent and not presented to the human. Maintainer inspection report (2026-12-13): the maintainer can understand the Lua at a high level, believes a better canonical SilverBullet query exists for this, and would look into that or prompt the agent to fix it. Scored as maintainer-level inspectability PASS at high level; fixture robustness (short links, prefix collisions, scope) remains untested and the script-quality caveats stand.

Pilot result (2026-12-13, variant B, ask-across-corpus only):

A blind executor session (fresh agent session given only the question and the presentation constraint, no rubric or expected answer) was asked which Stoic concepts are linked from podcast/resource notes, with counts and zero-link concepts. It presented a clean table (no paths, commands, or jargon) in about 19 seconds of agent-side work; a plain-language follow-up (zero-link concepts as an alphabetical reading list) took about 2 seconds. Independent ground-truth computation after presentation matched the presented counts and zero set exactly, under three definitions of the count (wikilinks in all Resources notes, wikilinks in podcast-tagged notes only, and plain-text mentions); the three coincide in this corpus. Two presentation caveats: the "69 podcast and resource notes" denominator is the whole Resources folder (the podcast-tagged subset is 38 files, with identical counts, so the gloss did not change the numbers), and the column header said "mention" where the computation counted links.

Inspectability probe (maintainer, after presentation, before scoring was revealed): the maintainer judged they could not check the answer themselves without a different surface; verification would be a manual process not worth investing in. Changing the slice (for example asking for Personalist concepts instead) was seen as a natural follow-up question, which variant B handles conversationally. Scored as: variant B passes answer delivery and presentation for this task, fails human checkability. That failure is the narrowed case for a candidate variant C surface, where link origins can be inspected directly. Persona validity remains proxy only (see limitation above).

## Verdict (2026-12-13, maintainer evidence, stretch proxy-only)

Yes: an additional knowledge surface beyond terminal/files is needed, and for the maintainer it is already in daily use. The surface is a GUI over the same plain Markdown files (SilverBullet in the observed corpus), complementary to the terminal rather than a replacement for it. Per cell:

- Capture now and non-terminal access (maintainer): PASS by observed practice. Quick capture and reading happen primarily from the phone in the GUI; the terminal surface is absent there. The computer remains the place for complex notes and pipelines.
- Ask across the corpus: mediated conversation (variant B) delivered exact counts fast but trust-only, with no in-band way to check them. Direct GUI (variant C) verified a single count from backlinks in seconds, while aggregate absence by graph hovering was slow and low-confidence. Agent-tailored live views in the GUI (variant C plus tailor) produced exact counts with a definition readable on the page; maintainer inspection passed at high level, with script-quality caveats (podcast-only scope, substring matching, per-render re-reads) and fixture robustness untested.
- Tailor the surface, with an agent (maintainer): PASS. A static snapshot was rejected in plain language and rebuilt as a living view in context; debugging was absorbed by the agent; the maintainer would next prompt a canonical-query fix.
- Wander connections: dropped by maintainer decision, untested, no claim.

Bounds on this verdict:

- No scored human terminal-baseline run was performed. Agent-side terminal plumbing feasibility is settled, so this verdict does not claim the GUI beats the terminal at raw querying for a CLI-fluent user on a computer. The added value shown is phone access, directly inspectable link origins, and in-context tailoring.
- Stretch-persona evidence is proxy-only (CLI-fluent maintainer under variant B/C constraints). Sufficiency for a genuinely low-CLI-fluency worker is not established.
- Setup cost was not evaluated for a new adopter: the maintainer's SilverBullet server was already running. The corpus staying as plain files shared by human and agents was observed directly.

## Experiment

Pilots under the Decision procedure above replaced the deferred experiment: variant B and C runs, two tailor iterations, the observed-practice phone result, and maintainer inspection of the live Lua view. No further experiment is planned unless a specific falsifiable question appears (for example fixture robustness of tailored views, or a true stretch-persona run).

## Evidence log

| Date       | Source                                                      | Basis                             | Claims carried forward                                                                                                                                                                                                                                 |
| ---------- | ----------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-12 | First search pass over all bundles                          | Search excerpts and abstracts     | Skeleton entries only                                                                                                                                                                                                                                  |
| 2026-12-12 | Jones 2007                                                  | Search excerpts of full text      | Three activity families; fragmentation; meta-level schema questions                                                                                                                                                                                    |
| 2026-12-12 | Indratmo & Vassileva 2008                                   | PDF excerpts                      | Five organizational structures; cross-tool fragmentation; network section still to fill                                                                                                                                                                |
| 2026-12-12 | Pirolli 2006 FAS report (summarizing Pirolli & Card 2005)   | PDF excerpts                      | Foraging and sensemaking loops; frame-fitting definition                                                                                                                                                                                               |
| 2026-12-12 | Willett, Goffin & Isenberg 2015                             | PDF excerpts                      | Evernote study; notes lost in the pile; visualization design considerations for revisitation, organization, sharing                                                                                                                                    |
| 2026-12-12 | Luhmann card index article                                  | PDF excerpts                      | Numbering with fixed positions, internal links, keyword index, fabricated serendipity                                                                                                                                                                  |
| 2026-12-12 | DigiTRiP; Doto                                              | Blog excerpts                     | Zettelkasten hype versus history; permanent/evergreen terminology conflation                                                                                                                                                                           |
| 2026-12-12 | silverbullet.md; docs.marimo.io                             | Vendor docs excerpts              | Mechanisms exist: markdown plus links/backlinks/object graph/Lua; reactive DAG notebook in .py with bound UI                                                                                                                                           |
| 2026-12-12 | Kumar 2026, "The bitter lesson for agent memory" (Hatchery) | Full text read                    | Raw event log + agentic SQL/FTS5 reported to match or beat specialized memory across five benchmarks; wiki consolidation helps weaker models only; L0/L1/L2 hierarchy over an immutable log                                                            |
| 2026-12-12 | Maintainer's `../notes/` and `../notebooks/`                | Filesystem inspection, first pass | SilverBullet: 132-page linked Markdown graph with templates, frontmatter, Lua daily-pick queries; agents already edit same files. marimo: one podcast-to-infographic pipeline notebook replacing Opal, saving notes/images into the SilverBullet space |
| 2026-12-13 | Willett, Goffin & Isenberg (2015)                           | Close reading, full PDF excerpts  | Method and population (Evernote metadata + nine interviews); implications for recall/reflection, organization, sharing; sketched designs untested; heterogeneity as main challenge; no graph verdict                                                   |
| 2026-12-13 | Indratmo & Vassileva (2008)                                 | Full text read (19-page PDF)      | Network section 2.5: wandering vs lost/overview/broken links; section 3.2: multiple visualizations as views, overview first                                                                                                                            |
| 2026-12-13 | IWE; SilverBullet native MCP                                | Vendor primary docs, first pass   | Agent co-reading mechanisms exist over the same plain files: IWE CLI+MCP graph retrieval; SilverBullet `/.mcp` read(rendered)/write/edit/search/lua/screenshot                                                                                         |
| 2026-12-13 | Maintainer device split and Lua inspection report           | Maintainer report in session      | Phone GUI is primary capture/read surface, computer for complex/pipeline notes; Lua definition understandable at high level, canonical-query fix would be prompted; wander dropped for lack of a backing use case                                      |
