# AI adoption patterns research

Research for TODO `7ab78e6b-b352-48c5-a6c2-a3c93d72513e` (Teach in layers). It informs the ladder drafted in [teaching-layers.md](../teaching-layers.md); persona definitions are in [personas.md](../personas.md) and the customization map is in [malleability-slope.md](../malleability-slope.md).

Status (2026-12-21): quick scan, not a systematic review. Seven sources were read (six objective-focused excerpts and one abstract), and several more were found but not read. No full pages and no user testing. Treat every finding below as a pointer, not a verified claim.

## Questions asked

1. In what order do people actually adopt AI tools at work?
2. What makes them plateau or stop?
3. Does layered or progressive disclosure help learning, and does it conflict with understanding the system?

## Provenance

Basis legend: **search hit** means the source appeared in a web search only. **Excerpt** means it was fetched with the default excerpt mode focused on an objective, not the full page. **Abstract** means only the paper's abstract was read.

<details>
<summary>Provenance: adoption stages</summary>

- Kellogg Insight, [The 4 Stages of AI Adoption](https://insight.kellogg.northwestern.edu/article/4-stages-ai-adoption) (excerpt; publish date not captured). Basis: the summary and early sections, read through an objective-focused excerpt about adoption stages and barriers.

</details>

<details>
<summary>Provenance: onboarding and literacy frameworks</summary>

- Krystal Higgins, [Levels of user onboarding](https://www.kryshiggins.com/levels-of-user-onboarding) (2023-03-05, excerpt). Basis: an objective-focused excerpt covering the four levels and the first two in detail.
- EDUCAUSE Review, [A Framework for AI Literacy](https://er.educause.edu/articles/2024/6/a-framework-for-ai-literacy) (2024-06 per the URL; excerpt). Basis: an objective-focused excerpt covering the pyramid overview and level 1.

</details>

<details>
<summary>Provenance: learnability through layered interfaces</summary>

- Forsey, Leahy, Fields, Minocha, Attfield, and Snell, [Designing for Learnability: Improvement Through Layered Interfaces](https://journals.sagepub.com/doi/abs/10.1177/10648046241273291) (2025, abstract). Basis: abstract only; the experimental details and its limits were not read.

</details>

<details>
<summary>Provenance: trust calibration</summary>

- Microsoft Research, [Appropriate reliance on GenAI: Research synthesis](https://www.microsoft.com/en-us/research/wp-content/uploads/2024/03/GenAI_AppropriateReliance_Published2024-3-21.pdf) (2024, excerpt). Basis: an objective-focused excerpt of the PDF covering definitions, measurement, and overreliance mitigations.
- The Decision Lab, [Calibrated Trust in AI: How to Measure Appropriate Reliance](https://thedecisionlab.com/guides/customer-trust-in-ai) (excerpt; date not captured). Basis: an objective-focused excerpt covering trust, reliance, calibration, and precursors.
- PLOS One, [Adaptive trust calibration for human-AI collaboration](https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0229132) (PLOS One, excerpt). Basis: an objective-focused excerpt covering the abstract and introduction.

</details>

Found but not read (search hits): [ActivTrak AI adoption maturity data](https://www.activtrak.com/blog/ai-adoption-maturity-data), [BCG, "AI Adoption Puzzle"](https://www.bcg.com/publications/2025/ai-adoption-puzzle-why-usage-up-impact-not), [Clemson AI Literacy Framework v1](https://media.clemson.edu/otei/AI-literacy-framework-v1.pdf), [a practitioner evidence dossier](https://radekduha.cz/research/adopce-ai/practitioner/report.md), [Each&Other, "Discovering features"](https://www.eachandother.com/views/discovering-features), [Pendo, "Build an Onboarding Engine"](https://www.pendo.io/resources/build-an-onboarding-engine-for-product-and-customer-success), [a CHI survey of trust-calibration measurement](https://dl.acm.org/doi/full/10.1145/3544548.3581197), [Trust to Reliance measurement constructs](https://dl.acm.org/doi/full/10.1145/3772363.3798835), and [a study on transparency and automation use](https://link.springer.com/article/10.1186/s41235-024-00599-x).

## Findings

### Adoption is described as a relationship, not a feature set

Kellogg describes four increasingly sophisticated stages: replacing manual tasks (**cog**), replacing more sophisticated tasks (**intern**), peer partnering with AI (**collaborator**), and functioning as a specialist or contractor (**agent**). It names lack of expertise, mistrust, and inertia as inhibitors, and says most SMBs are still stuck at level 1.

Relevance: the last stage is "you manage an agent", which is where subagents and workflows live. The earlier stages are about what the worker trusts the tool to do, not which buttons exist.

Scope caveat: the article is about small and mid-sized businesses, not individual knowledge workers.

### Onboarding has levels, and the outer one is the goal

Higgins describes four levels of user onboarding: **interface orientation** (navigation and affordances), **process onboarding** (tasks and workflows), **new meanings onboarding**, and **systems understanding**. She argues that interface orientation alone is unlikely to move retention or engagement, and that the biggest opportunities are at the higher levels.

Relevance: "systems understanding" is close to the TODO's "intellectual control". A ladder that only teaches the interface would miss the stated goal.

### Literacy levels are explicitly not strict prerequisites

EDUCAUSE presents four levels: **Understand AI**, **Use and Apply AI**, **Analyze and Evaluate AI**, and **Create AI**. The article says the levels build on each other but that it is not necessary to learn everything at one level before moving to the next.

Relevance: gating should test whether the learner can do a specific thing, not whether they have mastered the whole level.

### Progressive disclosure has tentative support, with individual differences

Forsey et al. propose progressive disclosure through layered interfaces (presenting a subset of functionality) and report an experimental study with "tentative conclusions": learnability improved, but differences between participants suggested a customized approach.

Relevance: supports making lower levels visibly simpler, and warns against one fixed ladder for everyone.

### Trust is calibration, not enthusiasm

Trust is a belief about the system's reliability; reliance is the behavior (accepting, checking, changing, or setting aside its output). **Calibrated trust** is when both match the system's real performance on a task. Overreliance and underreliance are both failures, not just the first. The Microsoft synthesis adds that appropriate reliance has two measurable halves: **correct AI reliance** (accepting the AI when it is right) and **correct self-reliance** (rejecting it when it is wrong), combined as appropriateness of reliance. A PLOS One study proposes detecting miscalibration from reliance behavior and prompting recalibration with "trust calibration cues".

The Microsoft synthesis also reports mitigations for overreliance: verification-focused explanations, first-person expressions of uncertainty, and AI self-critiques. The Decision Lab notes that past experience, task expertise, general trust in technology, and the stakes of the decision all shape trust.

Relevance: a ladder should not reward acceptance. A learner who never checks may be over-trusting or disengaged, not ready. Readiness evidence should include discrimination: accepting a correct result and catching a wrong one.

Scope caveat: these are survey and experimental findings, not long-term use in an agent workspace.

## What this implies for the ladder (hypotheses, not decisions)

- Target systems understanding, not interface orientation: each layer should change the learner's model of what the agent is doing.
- Describe layers by the relationship they enable (what can be handed to the agent), not by the mechanism's name.
- Gate on a demonstrated task, not on mastery of a concept.
- A level should be visibly simpler, not only hidden.
- A learner who never reaches delegation is a normal terminal state, not a failure.
- An override is evidence that a boundary is wrong, or that the learner is ahead.
- Treat trust as a per-capability calibration: gate on discrimination (accept right, reject wrong), not on how much the learner likes the agent.

## Open questions

- What is the unit of a layer: a feature, a need, an action, or a relationship? (The ladder draft compares three framings.)
- What tells the system the learner is ready: an explicit ask, a completed checkpoint task, or observed behavior?
- How is trust calibrated without ground truth: can a checkpoint include a known-flawed plan or output the learner must catch?
- Where does progress live across sessions, and how is it inspected or changed without a terminal?
- Does the gate block capability or only introduction?
- Does gating help this persona, or does it block real work that needs the capability?

## Gaps

- No source read here studies individual knowledge workers; the closest are SMBs and higher education.
- Nothing read here tests gating in an agent workspace, so the effect of hard versus soft gates is unknown.
- Excerpts can drop adjacent caveats; a claim that matters should be checked against the full page before it is acted on.
- The trust sources are frameworks and experiments, not evidence about long-term agent use by a knowledge worker.
