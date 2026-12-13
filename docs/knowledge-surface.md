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
- Aggregate analysis: operations over the whole corpus, not only
  retrieval of one item.
- Visualization: aggregate/query results rendered for human grasp.
- In-context reshaping: human or collaborator can build new views,
  queries, or conventions within the surface.
- Human intellectual control over the knowledge and its organizing
  mechanisms (per [philosophy](philosophy.md)).

Current support for each is tracked in Tentative mapping.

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
| Stable addressing surviving moves | contested | Luhmann relies on fixed positions; no bundle covers renaming in digital file stores |
| Full-text retrieval | supported | Willett et al.: search of notes; PIM finding/refinding, with a documented preference for browsing |
| Aggregate analysis over a personal corpus | unsupported | No bundle yet shows aggregate analysis as a practiced need; Willett et al. cover revisitation and overview, not corpus-wide trends |
| Visualization necessity (incl. graphs) | open | Willett et al. give design considerations and difficulties, not a verdict; DigiTRiP treats graph views as marketing |
| Reshaping via scripts (Lua/Python) | unsupported here | Existence proofs only (SilverBullet Lua, marimo reactive Python); no evaluation for this workspace |
| Agent-shared traversal of the same corpus | unsupported | No prior art found in these bundles; evidence must come from observed use |
| Terminal sufficiency | open | No bundle argues against it; judged per property as bundles are completed |

## Open questions

- For which persona is visualization a need rather than a nicety? No
  source in these bundles speaks to the maintainer or stretch persona
  specifically.
- What does the maintainer's observed SilverBullet and marimo use
  show? Record as observed-in-use evidence, not inference.
- Where is there precedent for the agent as a co-reader of the same
  knowledge corpus? None found; the nearest literature would be
  mixed-initiative and human-AI collaboration work.
- What would make aggregate analysis "supported"? Either a real
  aggregate question from practice or a study demonstrating it.
- Network structure trade-offs (Indratmo & Vassileva) and Willett et
  al.'s design considerations are still unread in detail.
- Does any bundle argue against a new surface outright (terminal or
  plain files already sufficient per property)?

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
