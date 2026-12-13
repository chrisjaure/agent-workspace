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

TODO 5 asks whether this workspace needs an additional surface for
persisting and exploring knowledge, where the current terminal surface
is said to have inherent limitations and a high bar. This document
answers that question from prior art before designing anything.

Open assumption, deliberately not settled here: that a new surface is
needed at all. The properties under discussion may or may not be
meetable in a terminal. See Tentative mapping.

Terms are defined in the [glossary](glossary.md); target personas are
in [personas](personas.md); the customization map that TODO 5 may
eventually extend is in the [malleability slope](malleability-slope.md).

## Working properties (hypotheses, provenance pending)

- Simple capture: saving context must be near-frictionless at the
  moment of experience.
- Progressive structure: prose, then links, then properties/schema,
  then scripts, added only where use shows payoff.
- Relational traversal: connections between items answerable by human
  and agent alike.
- Human/agent interaction: each surface is an opportunity for human
  and agent to interact, for example by leaving notes for each other.
- Aggregate analysis: operations over the whole corpus, not only
  retrieval of one item.
- Visualization: aggregate/query results rendered for human grasp.
- In-context reshaping: human or collaborator can build new views,
  queries, or conventions within the surface.
- Human intellectual control over the knowledge and its organizing
  mechanisms (per [philosophy](philosophy.md)).

Current support for each is tracked in Tentative mapping.

## Candidate use cases and constraints for TODO 5

Discussion candidates, maintainer feedback 2026-12-12. Not decisions
until the maintainer confirms the whole set. Scope of the evaluation:
cross-project persistence shared with the workspace collaboration
agent, not per-project notes.

Use cases:

- Capture now, structure later: inbox and daily notes first; concepts
  with links and frontmatter only where they earn it.
- Wander connections: following wikilinks between concepts, quotes,
  and podcast notes.
- Ask across the corpus: lists and queries over everything (concepts
  by school, all podcast notes), not one file at a time.
- Tailor the surface, with an agent: an agent helps add views,
  queries, or conventions inside the surface.
- Non-terminal access: browsing, reading, and simple edits without a
  shell (the stretch-persona bridge in TODO 5's framing).

Struck as standalone use cases: resurfacing to steep (daily picks)
and producing knowledge from sources (the podcast pipeline). The
maintainer sees both as particular instances of tailoring the
surface, so they are evidence for that use case, not separate ones.

Constraints:

- Corpus stays plain files in git, readable and writable by agents,
  nothing trapped in an app database.
- Basic use needs no terminal; tailoring escalates in layers (point
  and click, then Lua/Python, then agent help).
- Changes happen in context, inside the surface, with no separate
  build toolchain.
- Minimal setup cost: up and useful in minutes, with no accounts,
  servers to babysit, or toolchain to learn first.
- Local and disposable: if the surface is dropped, the files are
  still usable.
- Human control stays inspectable: agent changes show up as ordinary
  file edits that can be reviewed or reverted.
- Compose rather than replace: surfaces feed each other (marimo into
  SilverBullet) instead of one monolith doing everything.

## Source material

### Personal information management (PIM)

Question: what do people actually do when keeping and finding their
own information, and where does it break?

- Jones (2007), "Personal Information Management," Annual Review of
  Information Science and Technology.
  Source: https://asistdl.onlinelibrary.wiley.com/doi/full/10.1002/aris.2007.1440410117
  - PIM activities come in three families, framed as maintaining a
    mapping between information and need: finding/refinding (need
    toward information), keeping (information toward anticipated
    need), and meta-level activities (managing and organizing the
    personal information space itself).
  - Meta-level work explicitly includes the structuring questions:
    how should information be structured, according to what schema,
    following which strategies, and how can tools help either to
    structure or to obviate structuring.
  - Information fragmentation is a core problem: several separate,
    roughly comparable but inconsistent organizational schemes across
    documents, paper, e-mail, and Web references. Notes tools that add
    yet another organization are experienced as "one organization too
    many".
- Indratmo & Vassileva (2008), "A Review of Organizational Structures
  of Personal Information Management," Journal of Digital Information.
  Source: https://jodi-ojs-tdl.tdl.org/jodi/article/view/251
  - Classifies organizational structures into hierarchical, flat,
    linear, spatial, and network, discussing strengths and weaknesses
    of each and deriving design recommendations. Links are one
    structure among five, not an assumed default.
  - Fragmentation shows up as people recreating similar hierarchies
    across different PIM tools.
  - Network-structure trade-offs: to fill (the relevant section was
    not captured in the excerpts read).
- Literature review (2013), "Fundamental personal information
  management activities: Organisation, finding and keeping."
  Source: https://www.tandfonline.com/doi/full/10.1080/00049670.2013.875452
  - Summarizes PIM studies: people preferentially browse rather than
    search their own information ("orienteering"), and the keep
    decision is driven by predicting future value, which is inherently
    difficult because value changes over time (Marshall 2007, as
    summarized there).

<details>
<summary>Provenance: PIM bundle</summary>

- Basis: search excerpts from full-text pages and PDFs, first pass.
  Jones and Indratmo were fetched directly; the 2013 review is
  excerpt-level only. No full text read end to end.
- Jones is a secondary review synthesis: treat its claims as "the
  field reports," not primary observation.
</details>

### Sensemaking

Question: how does knowledge work proceed from encountered information
to a usable product, and where would tooling leverage sit?

- Pirolli & Card (2005), "The Sensemaking Process and Leverage Points
  for Analyst Technology as Identified Through Cognitive Task
  Analysis."
  Source read: https://irp.fas.org/eprint/pirolli.pdf (a later 2006
  FAS report by Pirolli that summarizes the loop, not the 2005 paper)
  - Two interacting loops: a foraging loop (seeking, search and
    filter, read and extract) and a sensemaking loop (iteratively
    developing a mental model that best fits the evidence).
  - Sensemaking as fitting data into a frame and a frame around the
    data.
  - Bottom-up stages reported for the 2005 loop: search and filter,
    read and extract, schematize, build a case, tell the story.
  - Specific leverage points: to fill from the 2005 paper itself.

<details>
<summary>Provenance: sensemaking bundle</summary>

- Basis: excerpts of the 2006 FAS report, plus a search excerpt naming
  the 2005 loop stages. The 2005 paper was not read in full. Claims
  attributed to it are second-hand until it is.
</details>

### Note-taking practice and visualization

Question: what do people do with their own notes over time, and does
visualization demonstrably help revisitation, organization, or
analysis?

- Willett, Goffin & Isenberg (2015), "Understanding Digital
  Note-Taking Practice for Visualization," IEEE Computer Graphics and
  Applications.
  Source: https://petra.isenberg.cc/publications/papers/Willett_2015_UDN.pdf
  - Digital notes are malleable (editable, searchable, shareable) but
    in practice accumulate into large corpora that are hard to keep
    organized and in which content is easily lost.
  - A mixed-methods study of Evernote users, identifying editing,
    organization, and sharing practices and the resulting "lost in
    the pile" problem.
  - Design considerations target revisitation, organization, and
    sharing through visualization.
  - Digital note collections are heterogeneous (text, images, links,
    metadata vary per note), which makes visualization design harder
    than for file systems or e-mail.
  - Detailed design considerations: to fill.

<details>
<summary>Provenance: note-taking bundle</summary>

- Basis: PDF excerpts (introduction and related work), first pass.
  Empirical study; the strongest evidence type in this document, but
  population, setting, and what the study does not claim (for example
  aggregate trend analysis, or that graphs help) are to fill on close
  reading.
</details>

### Historical lineage: associative trails and slip-box systems

Question: what did earlier knowledge systems actually do, beneath
modern folklore about them?

- "Niklas Luhmann's Card Index: The Fabrication of Serendipity,"
  Sociologica.
  Source: https://sociologica.unibo.it/article/download/8350/8272/26621
  - About 75,000 cards. Reading notes were not filed as excerpted:
    they were reformulated against the cards already written ("what
    could be utilized in which way").
  - Load-bearing features: an organization and numbering method with
    fixed positions, an internal system of links, and a keyword
    index. The article calls the result a "second memory" that
    systematically produced surprising ideas.
  - Fixed-position addressing: each card gets a number and a position
    that does not change over time.
  - Described by Luhmann as a combination of disorder and order,
    clustering with unpredictable combinations.
- DigiTRiP, "Taking 'smart' notes: warnings from history."
  Source: https://digitrip.hypotheses.org/3207
  - Documents the modern PKM boom (Roam Research and similar tools,
    bi-directional linking, graph views) as downstream of Ahrens
    (2017).
  - Argues neither Luhmann's note-taking system nor his productivity
    was unique, and traces associative indexing to Bush's 1945 Memex.
  - Lessons for academics: to fill.
- Bob Doto, "Misconceptions About the Relationship Between Permanent &
  Evergreen Notes."
  Source: https://writing.bobdoto.computer/misconceptions-about-the-relationship-between-permanent-and-evergreen-notes
  - Evergreen-note principles (atomic, concept-oriented, densely
    linked, associative ontologies) are themselves sourced to Luhmann
    and Ahrens; argues the permanent/evergreen distinction is largely
    a conflation based on terminology.

<details>
<summary>Provenance: lineage bundle</summary>

- Basis: PDF and blog excerpts, first pass. The Sociologica article is
  scholarly; DigiTRiP and Doto are practitioner/academic blog posts and
  are useful as provenance cautions, not as scholarship.
</details>

### Existing malleable systems (case studies, not evaluations)

Question: what tailoring mechanisms exist in systems the maintainer
already uses, and what would each cost to adopt here?

- SilverBullet. Source: https://silverbullet.md/
  - A folder of markdown files under the user's control; desktop app
    or self-hosted server.
  - Write first, then "add links and structure when you need it":
    links, backlinks, related pages, and an object graph; tags and
    frontmatter turn notes into queryable data; Space Lua adds
    queries, commands, widgets, and templates.
- marimo. Source: https://docs.marimo.io/
  - Reactive Python notebook: cells form a directed acyclic graph, so
    running a cell reruns dependents or marks them stale, and deleting
    a cell scrubs its variables (no hidden state).
  - Stored as git-friendly `.py`, executable as a script or app;
    interactive sliders, tables, and plots bound to Python; native SQL
    and dataframe support.
- Ink & Switch, "Malleable software" and related end-user programming
  work. Already load-bearing in this repo; see the
  [malleability slope](malleability-slope.md) source material.
  Source: https://www.inkandswitch.com/essay/malleable-software/
  - Claims not already covered by the slope doc: to fill.

### Agent memory architectures

Question: how should an agent persist and retrieve experience, and does
heavy up-front structuring help or hurt?

- Kumar (2026), "The bitter lesson for agent memory," Hatchery blog.
  Source: https://hatchery.build/blog/the-bitter-lesson-for-agent-memory
  - Frames agent memory with the encoding / consolidation /
    retrieval cycle: models have anterograde amnesia, so systems must
    persist experience across sessions.
  - Core finding as reported: letting an agent run SQL queries and
    search over its own event log beats or matches specialized memory
    systems on all major memory benchmarks and scales with model
    intelligence.
  - Argument: memory systems lose task-relevant information during
    compression, while agentic search defers compression to query
    time. The proposed design maximizes the epistemic value of
    searching past events using a hierarchy of derived views over an
    immutable event log.
  - Surveys memory stores as vector embeddings, graphs/ontologies, or
    summaries/notes, with open-loop extraction (Mem0, Supermemory,
    Mastra) versus in-loop write tools, and treats compaction as a
    form of encoding.
  - Evaluated a raw-log setup with no encoding or consolidation: an
    immutable SQLite event log queried by the agent with FTS5 search
    and read-only SQL, across five benchmarks (DolphinBench,
    LongMemEval V1/V2, BEAM up to 10M tokens, Continual Learning
    Bench) and several frontier models. Reported: Pareto-optimal cost
    and accuracy on DolphinBench (85.7% at $4.73 versus Mem0's 70.7%
    at $96.21), best on LongMemEval V1 and all BEAM sizes, close
    second on LongMemEval V2.
  - Reported scaling: gains from a stronger model widen with history
    size (for example +6.4 points at BEAM-100K versus +13.8 at
    BEAM-10M), attributed to better SQL writing.
  - Reported negative result for added structure: sleep-time wiki
    consolidation helps weaker and mid-tier models but its gain
    collapses to run-to-run noise or negative on the strongest ones.
    The authors read wikis as scaffolding for weaker models and raw
    logs as sufficient for stronger ones.
  - Proposed design: a three-tier hierarchy over the immutable log,
    L0 hot cache of materialised views (zero hops), L1 high-scent
    index pointers (one hop), L2 the lossless event log. Implementation
    and performance are left to a future post.
  - Relevance to TODO 5: the closest prior art so far for persistent
    knowledge an agent traverses. It supports capture-first, structure-
    later designs, stable identity through an append-only log, and
    treating structure as a cache or index over raw events. It does
    not address human exploration, visualization, or shared
    human-agent traversal.

<details>
<summary>Provenance: memory bundle</summary>

- Basis: full text read (about 33k characters), 2026-12-12.
  Company-authored blog, not peer-reviewed. Benchmark numbers are
  self-reported; some baselines are self-reported by their vendors;
  prompts were tuned on a subset of one benchmark. Treat results as
  the authors' evidence, not independent replication.
</details>

<details>
<summary>Provenance: systems bundle</summary>

- Basis: vendor primary documentation and homepage excerpts, first
  pass. Primary evidence that mechanisms exist; no independent
  evaluation claimed. Observed use by the maintainer (SilverBullet
  notes, marimo AI pipeline) is to be recorded as observed-in-use
  evidence.
</details>

## Tentative mapping (discussion notes, not decisions)

Status key: supported (a bundle backs it), contested (a bundle cuts
against or limits it), unsupported (no bundle yet; hypothesis only),
open (evidence exists but does not settle it).

| Candidate primitive / property | Status | Basis or gap |
|---|---|---|
| Simple capture | supported | PIM: fragmentation and keeping costs; Willett et al.: corpora hard to organize, content easily lost |
| Progressive structure | supported | Jones: meta-level schema questions; SilverBullet case: structure added when needed |
| Links and backlinks | contested as default | Lineage: associative trails and Luhmann's linking; PIM: five structures with trade-offs; Doto: terminology conflation |
| Stable addressing surviving moves | contested | Luhmann relies on fixed positions; the Hatchery design uses an immutable event log; no bundle covers renaming in digital file stores |
| Full-text retrieval | supported | Willett et al.: search of notes; PIM finding/refinding, with a documented preference for browsing |
| Aggregate analysis over a personal corpus | open | Hatchery shows SQL aggregate querying over an event log is useful to an agent; human-facing aggregate analysis remains unsupported |
| Visualization necessity (incl. graphs) | open | Willett et al. give design considerations and difficulties, not a verdict; DigiTRiP treats graph views as marketing. Maintainer judgment (2026-12-12): a need for all human roles |
| Reshaping via scripts (Lua/Python) | unsupported here | Existence proofs only (SilverBullet Lua, marimo reactive Python); no evaluation for this workspace |
| Agent-shared traversal of the same corpus | unsupported in bundles | Nearest bundle precedent is agentic search over its own event log (Hatchery). Maintainer reports tool precedent (IWE, SilverBullet MCP server), not yet examined as sources. Maintainer hypothesis: each surface is an opportunity for human/agent interaction, for example leaving notes for each other |
| Terminal sufficiency | open | No bundle argues against it; judged per property as bundles are completed |

## Observed in use (maintainer)

First pass by filesystem inspection of `../notes/` (SilverBullet) and
`../notebooks/` (marimo), 2026-12-12. Counts exclude `node_modules`,
`_site`, and `.venv`. Both are the maintainer's separate personal
projects outside this workspace, recorded here as observed practice
by analogy, not as workspace components available to bundle.

SilverBullet (`../notes/`): a personal knowledge graph of 132 Markdown
pages across Concepts, Daily, Resources, Library, Docs, and Inbox,
with 219 wikilinks. Concepts carry frontmatter (`tags: concept`,
`school: "[[Stoicism]]"`). Page templates (Concept, Stoic Quote,
Hidden Brain) inject frontmatter and structure. `index.md` runs
custom Lua queries for deterministic daily picks (one Stoic concept,
one Personalist concept, one podcast, one quote, chosen by date) and
lists concepts by school. `Library/Config.md` adds custom commands
and plugs (KaTeX math, prettify, fonts, Ink theme). An `AGENTS.md`
in that space already directs agents to edit the same Markdown files
directly and use SilverBullet queries only for rendered output, so
human and agent already share this corpus as plain files.

Maintainer answers (2026-12-12): the daily picks are the part actually
opened day to day. They were recently added with an agent's help;
before that, the maintainer picked a random item from a list to read.
The picks help them steep in knowledge they want to absorb, and are a
concrete example of tailoring the surface to a need with an agent's
help. Agent support in this space was also only recently added, so
what agents should edit freely versus leave alone is not yet
discovered.

marimo (`../notebooks/`): one notebook, `podcast-summary-v2.py`,
built to replace Google Opal. It is a multi-step pipeline (transcript
to structured summary to concept synthesis and infographic prompt to
generated infographic) run as a marimo app, with editable
intermediate prompt and summary cells and a save step that writes the
resulting note and image into `../notes/` (36 infographics present).
The stated reasons are step visibility for debugging, type hints for
learning Python, and no AI abstraction. Its outputs become the
podcast pages the SilverBullet daily pick surfaces. The maintainer
skims intermediates before proceeding rather than editing them. Known
friction: the template format is duplicated in the marimo notebook and
as a SilverBullet template, and the two copies must be kept in sync
by hand.

## Open questions

Answered by maintainer, 2026-12-12:

- Visualization is a need for all human roles, not a persona-specific
  nicety. (No bundle speaks to maintainer or stretch persona; this is
  the maintainer's judgment.)
- Precedent for an agent as co-reader of the same corpus exists in
  tools: the maintainer reports IWE and a SilverBullet MCP server.
  Reported, not yet examined as sources here. The notes space's own
  `AGENTS.md` already directs agents to its files and reserves
  SilverBullet queries/MCP for rendered output.

Still open:

- What would make aggregate analysis "supported"? Either a real
  aggregate question from practice or a study demonstrating it. No
  answer yet (maintainer, 2026-12-12).
- Does any bundle argue against a new surface outright (terminal or
  plain files already sufficient per property)? Needs analysis.
- Tension between the bitter-lesson view (let the model decide its
  own memory and structure) and the workspace's human-control
  principle: which memory decisions should stay inspectable or
  human-owned? Undecided (maintainer, 2026-12-12).

## Experiment

Deferred by human decision: no experiment is planned until the source
bundles are close-read and this mapping is revised. Revisit only when
that reading exposes a specific falsifiable question.

## Evidence log

| Date | Source | Basis | Claims carried forward |
|---|---|---|---|
| 2026-12-12 | First search pass over all bundles | Search excerpts and abstracts | Skeleton entries only |
| 2026-12-12 | Jones 2007 | Search excerpts of full text | Three activity families; fragmentation; meta-level schema questions |
| 2026-12-12 | Indratmo & Vassileva 2008 | PDF excerpts | Five organizational structures; cross-tool fragmentation; network section still to fill |
| 2026-12-12 | Pirolli 2006 FAS report (summarizing Pirolli & Card 2005) | PDF excerpts | Foraging and sensemaking loops; frame-fitting definition |
| 2026-12-12 | Willett, Goffin & Isenberg 2015 | PDF excerpts | Evernote study; notes lost in the pile; visualization design considerations for revisitation, organization, sharing |
| 2026-12-12 | Luhmann card index article | PDF excerpts | Numbering with fixed positions, internal links, keyword index, fabricated serendipity |
| 2026-12-12 | DigiTRiP; Doto | Blog excerpts | Zettelkasten hype versus history; permanent/evergreen terminology conflation |
| 2026-12-12 | silverbullet.md; docs.marimo.io | Vendor docs excerpts | Mechanisms exist: markdown plus links/backlinks/object graph/Lua; reactive DAG notebook in .py with bound UI |
| 2026-12-12 | Kumar 2026, "The bitter lesson for agent memory" (Hatchery) | Full text read | Raw event log + agentic SQL/FTS5 reported to match or beat specialized memory across five benchmarks; wiki consolidation helps weaker models only; L0/L1/L2 hierarchy over an immutable log |
| 2026-12-12 | Maintainer's `../notes/` and `../notebooks/` | Filesystem inspection, first pass | SilverBullet: 132-page linked Markdown graph with templates, frontmatter, Lua daily-pick queries; agents already edit same files. marimo: one podcast-to-infographic pipeline notebook replacing Opal, saving notes/images into the SilverBullet space |
