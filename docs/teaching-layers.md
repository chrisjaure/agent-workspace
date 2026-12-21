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

### T5: Using a helper to shaping helpers

- **Felt limit:** "The helper was useful but generic; it had the wrong tools or rules."
- **Feature framing:** author agent definitions and skills.
- **Need framing:** make the helper fit my work.
- **Action framing:** shape what the helper can do, or save a routine you repeat.
- **Checkpoint (draft):** change a definition's tools or instructions, run it, and compare with the previous run.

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

## Open decisions

- **Unit:** feature, need, action, or relationship (the table above is the current comparison).
- **Readiness:** explicit ask, checkpoint task, observed behavior, or a mix. Needs discovery; overrides should be recorded as signals.
- **State:** a readable profile the agent reads at session start is the current lean, derived harness configuration later.
- **Gate style:** hard capability gate with an on-demand override, or soft introduction only.
- **Visible simplification:** which of layout, commands, language, tools, skills, and docs change per level.
- **Artifact:** whether the ladder is a written document the agent follows (current lean) or purely agent behavior.
