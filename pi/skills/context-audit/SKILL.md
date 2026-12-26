---
name: context-audit
description: "Use when auditing or refining always-loaded context (AGENTS.md layers, skill metadata, subagent roster), deciding what earns its place every session, or repeating a context-usage audit."
disable-model-invocation: true
---

# context-audit

Posture: measure first, ground in research, classify under an approved rubric, and edit only in measured slices. The failure modes being suppressed are _invented criteria_ (compressing by length instinct) and _silent behaviour loss_ (collapsing enumerations or pointers that no longer load at the moment of need).

## Scope

Pin the scope before measuring. Default: the **always-loaded layer only**: AGENTS.md files, and skill metadata (name + description). On-demand bodies, extension tool schemas, and history growth/compaction are separate audits; include them only if the user expands scope. Files on disk that never load (session stores, package caches) are not context.

## Procedure

Run as sequential checkpoints; pause for user confirmation after each. Do not edit before checkpoint 3 approval.

### 1. Inventory and baseline

- Itemise every always-loaded item with bytes and load trigger. Use `wc -c` and section splits (`^#` headings); label token figures as estimates (chars/4) unless a real tokenizer ran.
- Separate tiers: always-loaded vs on-demand (skill bodies, linked docs) vs never-loaded.
- Pass signal: per-item sizes, a total, and a duplicate-facts list from grep across the always-loaded files.

### 2. Classify against the recorded research

Use the recorded findings below; they were fetched and read during the first audit.

Then classify each section keep / compress / pointer-only / delete under the rubric below. Present the classification; wait for approval.

### 3. Apply one measured slice

- Apply approved items, re-measure with the checkpoint 1 method, verify every removed instruction is still reachable where it is needed, and run the repo's canonical local check.
- Pass signal: before/after delta, preserved-pointer checklist, check output.
- Pivot if a pruned skill stops triggering: fix its description routing rather than restoring the whole body.

### 4. Remaining slices

Apply the rest of the approved classification the same way, or stop after checkpoint 3. Report untouched candidates with the rule that protected them.

## Recorded research findings

- **Attention budget / smallest high-signal set.** Good context is the smallest set of high-signal tokens maximising the desired outcome; let agents retrieve progressively instead of preloading. ([Anthropic, Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents), vendor guidance, 2025-09-29.)
- **Progressive disclosure for skills.** Metadata (name + description) is preloaded; the body loads only when the skill triggers; bundled files load on demand. Metadata's job is routing only. ([Anthropic, Agent Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills); [agentskills.io specification](https://agentskills.io/specification).)
- **Context files cost more, help on average not measurably.** Providing AGENTS.md-style files raised inference cost ~20% and steps (+2.45 to +3.92) with no average task-success gain; no correlation between file length and resolution; ablating whole categories did not significantly change accuracy. Burden of proof sits on keeping a section. ([Evaluating AGENTS.md, arXiv:2602.11988](https://arxiv.org/html/2602.11988), preprint; SWE-bench/CTXbench transfer to interactive workspaces is unproven.)
- **Negative constraints beat positive directives.** Every individually beneficial rule in the ablation was a "do not X" constraint; every harmful one was a positive "do X" directive restating model competence. Mechanisms proposed: negatives prune the action space and activate only when the agent is about to err; much of the gain is context priming, not specific instruction content. ([Guardrails Beat Guidance, arXiv:2604.11088](https://arxiv.org/html/2604.11088), preprint; single agent/model, Claude Code + Opus 4.6.)
- **Irrelevant and competing context distracts.** Models are easily distracted by irrelevant prompt content, and where relevant information sits in a long input affects whether it gets used. ([Shi et al., ICML 2023](http://proceedings.mlr.press/v202/shi23a.html); [Liu et al., TACL 2024](https://direct.mit.edu/tacl/article/doi/10.1162/tacl_a_00638/119630/Lost-in-the-Middle-How-Language-Models-Use-Long), peer-reviewed; non-instruction tasks, transfer by analogy.)

## Rubric

Two discovery tests come first:

- **1a Retrieval**: content lives in a canonical doc already being read at the moment of need. Derivable then, so not always-loaded.
- **1b Capability discovery**: content names what exists (tools, commands, hooks, layers). A listing in context beats a command to discover it, because the command presupposes the awareness it should create. Also covers this workspace's instruction map: file locations are derivable by `ls`, but load triggers and conflict precedence are harness behaviour, not in the tree.

Then the compression rules:

1. **Classify enumerations per item**: executed procedure (keep structure, shorten items only) vs recognition cues (items may compress, with loss statement) vs discovery/navigation listings (keep; rule 1b). When unsure, treat as executed. Collapsing an executed checklist into prose is the known failure: it discards the tick-off function.
2. **Pointer replacement requires load-timing proof**: the destination must load at or before the moment the instruction is needed, verified in the destination file, not assumed from its existence.
3. **Separate operative instruction from rationale**: what/when/next-action stays; why it works that way may move on-demand. Retained operative text must remain self-sufficient.
4. **Negative constraints: verbatim or delete.** Delete only a duplicate whose surviving copy covers the same load context, or as a separately approved behaviour change. Never paraphrase a boundary.
5. **Delete wholly duplicated clauses in preference to paraphrasing unique ones.** "Wholly duplicated" means identical trigger, scope, exceptions, audience, and load coverage. Identical text in different session layers (always-loaded vs on-trigger skill body) is not redundant.
6. **Every compression carries a loss statement**: name the behaviour that could change. Statements live in the proposal/review, never in the compressed current-truth file. Pure deduplication may record "no behavioural loss identified" with the load-coverage reason.
7. **No size exemption for duplication scanning.** Grep everything; intervene on small sections only for duplication or contradiction, never for marginal savings. Contradictions get surfaced, not silently resolved.
8. **Human decisions are compression boundaries**: user rulings, settled terminology, and behaviour-changing losses require explicit confirmation.
9. **Validate after editing**: re-grep moved terms, verify pointers, anchors, and triggers still resolve and load at the moment of need.

## Examples

- **Executed enumeration (keep structure)**: a checkpoint rule listing Goal/Steps/Pass signal/Pivot. Compressing it to one prose sentence was tried and reverted on user review: the checklist is executed in order, so its structure is the instruction.
- **Load-timing proof (pointer passes)**: advisor delegation mechanics (scratch-file attachments, Coverage follow-up) deleted from a global conditional because the advisor roster description carries the attachment rule always-loaded and the advisor body carries Coverage at launch, when the mechanics matter.
- **Not wholly duplicated (keep both)**: "artifacts are current truth, no revision history" always-loaded in the global AGENTS file, and the long form in the documentation skill body. Different load coverage: the short guardrail fires in every session, the long form only on doc tasks.
- **Discovery listing (keep)**: the environment tool table (`mise`/`gh`/`podman`) and the instruction map survived classification despite being "derivable": neither `which` nor `ls` runs unprompted mid-task, and load semantics are not in the tree.

## Boundaries

- No edits before classification approval; no silent scope expansion to on-demand or tool-schema audits.
- Compression savings are reported measured, never projected-as-achieved.
- Use the recorded research by default. If a refresh is requested and sources cannot be fetched, say so and classify under the rubric explicitly labelled ungrounded, rather than presenting instinct as evidence.
