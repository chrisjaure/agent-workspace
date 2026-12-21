<!--
Status: draft for discussion, not a decision. It records one ladder and three
framings so the unit question can be compared; nothing here is adopted.
Evidence base: the adoption scan in docs/research/ai-adoption-patterns.md.
Persona assumptions and cliff verdicts live in personas.md and are not revised
here. Open decisions are listed at the end.
-->

# Teaching agent use in layers (draft)

TODO `7ab78e6b-b352-48c5-a6c2-a3c93d72513e` wants each layer exposed successively so the learner sees why it is necessary, proceeds when ready, and gains intellectual control over the system.

## Constraints stated so far

- **Learner:** the stretch persona in [personas](personas.md): domain expert, low CLI fluency, no expectation of programming. The terminal is crossed by the agent, never by the learner.
- **One worker per machine:** progress can be per-machine, but must survive sessions and be inspectable.
- **Teach and gate:** advanced functionality is introduced only at its layer, with an override available to anyone.
- **Visible impact:** a lower level should be simpler on screen and simpler to reason about, not just have fewer tools.
- **Terminal states:** someone may never reach the delegation layer, and that is a normal place to stop.

## Principles (derived, tentative)

1. A layer ends with a **felt limit**, not a completed lesson. The next layer is introduced as the answer to a frustration the learner just experienced.
2. Each level is a **complete place to live**, not a crippled demo of the next one.
3. The gate changes the **surface** (panes, commands, language, agents in play), not only the tool allowlist.
4. **Overrides are evidence**: raising early means the boundary was wrong or the learner was ahead; lowering means the level was too big.

## The ladder

Entry condition: the agent is the interface. Nothing below requires typing a command.

### T1: Watching to directing

- **Felt limit:** "I can't tell what it did, or whether it was right."
- **Feature framing:** learn to prompt the agent.
- **Need framing:** get one specific thing changed.
- **Action framing:** ask for one small change and see exactly what it touched.
- **Checkpoint (draft):** ask for a one-line change to a real note, read the plain-language summary, and say whether it was right.

### T2: Directing to reviewing

- **Felt limit:** "It changed more than I wanted, and I can't check it before it lands."
- **Feature framing:** learn plan-first work, diffs, and the edit/diff commands.
- **Need framing:** keep the work inside a boundary.
- **Action framing:** set a boundary, see the plan, and approve or reject before it lands.
- **Checkpoint (draft):** give a task with an explicit file list and "show me the plan first", then reject one part of the plan.

### T3: Reviewing to reshaping

- **Felt limit:** "I keep repeating the same corrections; the workspace does not fit me."
- **Feature framing:** learn settings, permissions, and themes.
- **Need framing:** make the workspace fit how I work.
- **Action framing:** change one thing about the workspace yourself and watch it take effect.
- **Checkpoint (draft):** change a theme or permission, observe when it activates (reload or restart), then revert it.

### T4: One agent to a second context

- **Felt limit:** "This thread is long and muddled", or "I want a check that is not biased by this conversation", or "I want two things at once."
- **Feature framing:** learn subagents.
- **Need framing:** get an independent look or a parallel helper.
- **Action framing:** ask for a second opinion or a helper without derailing this conversation.
- **Checkpoint (draft):** delegate a bounded review or research task, read the reply, and ask a follow-up in the same context.
- **Open split (from the repo sample):** "second opinion" (a consultation that does not take over the work) may be a separate, earlier layer than "second context" (a helper with its own tools and space). The advisor existed long before subagents in this repo. See the sample ladder below.

### T5: Using a helper to shaping helpers

- **Felt limit:** "The helper was useful but generic; it had the wrong tools or rules."
- **Feature framing:** author agent definitions and skills.
- **Need framing:** make the helper fit my work.
- **Action framing:** shape what the helper can do, or save a routine you repeat.
- **Checkpoint (draft):** change a definition's tools or instructions, run it, and compare with the previous run.

## Layers not built yet

The ladder above stops at shaping helpers, but the workspace keeps growing. These are candidate layers, recorded with what must exist before they can be taught. Status and prerequisites come from repository documents and history, not from use with a learner.

| Layer             | What it would let a learner do              | What must exist first                                         | Who it seems to be for                      | Status                                                                           |
| ----------------- | ------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| Workflows         | Have recurring work happen without them     | A workflow engine, a credential route, safe outputs, a target | The maintainer; maybe the top of any ladder | Research only ([gh aw research](../research/gh-aw-research.md), TODO `66a9f309`) |
| Effort control    | Bound what a delegated agent spends         | Spend measurement and a soft wrap-up before the hard stop     | Anyone who delegates                        | TODO `996319e6`                                                                  |
| Parallel helpers  | Run several bounded jobs at once            | Orchestration and per-instance visibility                     | Advanced                                    | Partial: subagents exist, no teaching story                                      |
| Knowledge surface | Read and shape knowledge without a terminal | The surface itself                                            | The stretch persona's bridge, not a rung    | Research ([knowledge surface](knowledge-surface.md), TODO 5)                     |

Workflows are the clearest "doesn't exist yet" layer: the concept is understood, there is a research note, and the blocker is credentials rather than the idea. It also looks maintainer-shaped: its first use would be dependency bumps, not a knowledge worker's daily work. That is a test case for whether every layer needs to be stretch-persona reachable (an open decision below).

The knowledge surface is listed for contrast: it is a **bridge** for the persona (it removes the terminal gate), not a layer **above** their current ability. Not every future thing is a rung.

## Sample ladder: this repo's evolution

Provenance: `git log` of this repository (over 120 commits, 2026-11-23 to 2026-12-21), from commit subjects and bodies. Basis: observed in the repository history. It is one CLI-fluent maintainer's path, not a stretch-persona learner's, so it is evidence about capability order and felt limits, not about teaching order.

| Phase           | Dates            | What appeared                                                        | What it shows                                                                                              |
| --------------- | ---------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Base workspace  | Nov 23           | Launcher, Zellij layout, Pi settings, permissions, advisor package   | The starting bundle was not minimal: several later layers were present as packages before being understood |
| Surface tuning  | Nov 24-25        | Editor command, theme guide, diff workflow, skills, bench commands   | Small customizations cluster around the surface actually used                                              |
| Second opinion  | Nov 26           | Advisor defaults and fallback                                        | A light consultation mechanism was tuned weeks before delegation existed                                   |
| Project hygiene | Nov 27 to Dec 13 | Demos, TODO, portability, Git tools, visualization, research notes   | The workspace turns on itself: documenting and testing its own slopes                                      |
| Continuity      | Dec 16-19        | Memory compaction, cross-session search, context extension           | Managing context is a layer before delegating it                                                           |
| Delegation      | Dec 19-21        | Agent primitive (slices 1-6), definitions, tests, A2A, request_input | The advanced layer needed a month of prior layers plus several days of slices                              |
| Automation      | Not built        | Workflows (gh aw)                                                    | Still research; blocked on a credential route                                                              |

Observations, as hypotheses for the ladder:

- **A need can be met before its full mechanism exists.** The advisor gave a second opinion long before subagents gave a second context (the advisor package was in the first commit; the agent primitive landed 2026-12-19). The current T4 may deserve to split into "second opinion" and "second context".
- **A capability without its ecosystem is useless.** `codemode isn't useful without more tools` (2026-11-29) was followed by a web search MCP (2026-12-04). A layer needs the tools and credentials that make it useful before it is taught.
- **Permissions are felt continuously, not learned once.** Small permission fixes run through November, and a deliberate tightening with an irreversible-operation deny list arrived 2026-12-18 after real use. Treat permissions as recurring friction, not one lesson.
- **Advanced layers are built in slices, then simplified.** The agent primitive shipped slices 1-6, and the next day removed the persona concept and manual launching. Teach the simplified model, not the construction history.
- **Effort control arrives with delegation.** A temporary 40-turn cap was added the day after the primitive; the real budget design is still open. It belongs inside the delegation layer.
- **Most of this sample is above the stretch persona's entry point.** The history records where the concepts end up; it does not show what a newcomer should see first. Use it to define the top of a ladder and its prerequisites, not the entry.

## What the three framings do (tentative)

| Framing | Strength                                | Weakness for the stretch persona                                                         | Possible role                               |
| ------- | --------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------- |
| Feature | Precise; records the mechanism          | Jargon; names something the learner has no model for                                     | Recorded for the maintainer, after the fact |
| Need    | Motivates; connects to real work        | Assumes the need is already felt, and people cannot ask for what they do not know exists | Opens the transition                        |
| Action  | Observable; no jargon; names an outcome | Vague without the need that makes it matter                                              | Describes the transition and its checkpoint |

Tentative synthesis: the three are not competitors. **Need motivates, action describes, feature records.** This is a hypothesis to check against real use, not a decision.

Criteria for deciding the unit (for comparing candidates, not scoring them numerically):

- no jargon for the persona
- names a limit of the previous layer
- has an observable outcome
- is doable in one conversational task
- can serve as a checkpoint

## What a level could change on screen

| Level  | Visible surface                                                                 | Concepts in play                                        |
| ------ | ------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Low    | One pane, one conversation, plain-language action summaries, no command palette | One agent, one context, files as text                   |
| Middle | Diff or editor pane appears, plan-first, settings visible on request            | Agent plus review loop; the workspace has configuration |
| High   | Multiple agent panes, delegation, skills                                        | Many contexts, isolation, orchestration                 |

This is a sketch: the actual surface changes depend on how the gate is implemented.

## Trust as a readiness signal

Trust is the belief that the agent is reliable enough for a task; reliance is what the learner does with its output (accept, check, change, or set aside). **Calibrated trust** is when both match what the agent can actually do. More trust is not the goal: over-trust and under-trust are both failures. Background and sources: [adoption research](research/ai-adoption-patterns.md).

| Signal      | Looks like                                                    | Why it is not enough on its own          |
| ----------- | ------------------------------------------------------------- | ---------------------------------------- |
| Acceptance  | Says yes to everything                                        | Could be over-trust or disengagement     |
| Refusal     | Checks everything, delegates nothing                          | Under-trust; also a valid terminal state |
| Calibration | Accepts correct work, catches wrong work, knows when to check | The target                               |

What can improve it here (draft, per layer):

- **T1:** visible action summaries, and asking "show me what you changed" actually works.
- **T2:** a plan before acting, diffs, reversible steps, and a boundary the learner set.
- **T3:** changes that can be reverted, and permission boundaries that hold even when the agent is wrong.
- **T4:** a bounded job whose reply can be checked against the task.
- **T5:** a helper whose tools and rules the learner chose.

Recovery matters: a learner who watched a failure and a recovery has evidence; one who never saw a failure has none. That is a hypothesis, not a sourced finding.

Measuring without ground truth (draft):

- ask for a prediction before an action ("what do you think it will do?")
- include an honest known-flawed plan or output in a checkpoint and see whether it is caught (no deception: the flaw is a real limitation surfaced for review)
- record overrides and their reasons (see principle 4)
- after a task, ask "would you have checked this last week?"

Gate rule (draft): level up on demonstrated discrimination plus an explicit ask, never on acceptance alone. At T1 the learner cannot yet evaluate correctness, so visibility is the trust builder there, not accuracy.

## Open decisions

- **Unit:** feature, need, action, or relationship (the table above is the current comparison).
- **Readiness:** explicit ask, checkpoint task, observed behavior, or a mix, including a trust-calibration check (accept right, catch wrong). Needs discovery; overrides should be recorded as signals.
- **State:** a readable profile the agent reads at session start is the current lean, derived harness configuration later.
- **Gate style:** hard capability gate with an on-demand override, or soft introduction only.
- **Visible simplification:** which of layout, commands, language, tools, skills, and docs change per level.
- **Artifact:** whether the ladder is a written document the agent follows (current lean) or purely agent behavior.
- **Ceiling:** whether every layer must be reachable by the stretch persona, or the ladder branches at some point (workflows already looks maintainer-only).
