---
name: documentation
description: "Use when writing, editing, or reviewing documentation (READMEs, guides, architecture, AGENTS.md, PR descriptions), deciding where a fact belongs, or changing commands, configuration, or behavior that docs describe. Triggers on: 'update the docs', 'document X', 'fix the README', writing doc sections, and code changes whose docs must be updated in the same change. Governs where facts live, what may be duplicated, and when indexes are justified."
---

# documentation

Posture: documentation is a maintenance liability. Every duplicated fact is a tax on every future code change, because whoever makes the change must find and update all copies. The failure mode being suppressed is *adding text* (a new section, a summary, a restatement) when fixing the existing text in place, or linking, would do. Code is the source of truth for how something works today, so what a reader can easily infer from the code needs no documentation. Documentation is the source of truth for intent, constraints, and other human judgement, which code cannot say: that is what is valuable to write down.

## Process

1. **Identify the reader, the change type, and the document kind.** Decide whether this text is for a human at an entry point or for an agent, whether the change is doc-only or accompanies a code change, and whether the document is a living reference or a snapshot (a dated record, not maintained as current truth). Apply *Match duplication and indexes to the reader*.
2. **Decide whether and where to write.** Find existing docs and the primary source, then apply *One canonical home per fact*, *Link, don't restate*, and *Document what code cannot say*. Record needed, agreed intent and constraints in their canonical doc. Stop when no new prose is needed.
3. **Verify the intended statement.** Check claims against the primary source.
4. **Make the smallest sufficient edit.** Correct, delete, or link in place. Choose a canonical home only when none exists. If the change alters behavior that docs describe, grep for the affected statements and update or remove them in the same change.
5. **Validate the result.** Re-grep changed terms for unintended substantive copies, verify any permitted human overview against its source, and run the documented command if behavior is claimed, plus formatters and a local-link scan. Surface adjacent problems separately.

## Rules

### One canonical home per fact

- **Don't:** state the same fact substantively in several docs (e.g. `--new-session` semantics in the README, architecture, and the Zellij README).
- **Do instead:** state it once in the doc that owns the thing it describes, and link from everywhere else. Choose the home by document kind: `docs/architecture.md` is canonical for cross-cutting system contracts and their specifics (provider resolution, dispatcher mechanics, pager mapping); a component README owns that component's behavior (Zellij layouts in `zellij/README.md`); a script's contract lives in its `--help`. Guides own task procedures and link back to architecture or the component doc for specifications; architecture must never depend on a guide as its only source for a system contract. The only permitted extra copy is a short human entry-point overview (see *Match duplication and indexes to the reader*).

### Link, don't restate

- **Don't:** copy even a one-line summary of a fact that lives elsewhere. Summaries drift from their source.
- **Do instead:** link at the point of need, with only the context the surrounding sentence requires. If the link alone works, use only the link. Human entry-point overviews are the exception, under the next rule.

### Match duplication and indexes to the reader

- **Don't:** add overviews or indexes for agent readers, or enumerate files anywhere, unless the index is the document's purpose (a landing page); then it must be generated or drift-checked under *Prefer generated or tested claims*. A script section in the README goes stale on the next addition; naming a directory generically is fine, naming its files is an index. Enumerating files that exist in the tree is duplication even on a landing page: the directory listing already indexes them, and a hand-kept list only adds drift. An index earns its place only for entries no listing can show, such as deleted historical records reachable through pinned history links (the research index). ADRs in `docs/adr/` get no index for this reason.
- **Do instead:** follow the reader identified in Process step 1. A human at an entry point (README, guide landing pages) cannot grep the codebase for the shape of a system, so one short capability overview there is justified, kept at capability level and verified against its generated source (e.g. `bench --help`) in the same edit that touches the underlying thing. An agent needs no overview: the truth is a grep away and always current, so agent-facing docs get pointers, and may be the canonical home only for agent-specific procedures and constraints.

### Fix in place before adding

- **Don't:** add a new section or paragraph alongside a wrong statement.
- **Do instead:** correct or delete the wrong sentence where it stands. Deletion is a valid fix. A new section needs a justification a link cannot satisfy.

### Verify against the primary source

- **Don't:** treat one doc agreeing with another as evidence.
- **Do instead:** verify behavior against code, configuration, or execution: run the command, read the config or code, grep the constant. Verify intent and constraints against an explicit human decision or authoritative record; never infer them from implementation.

### Document what code cannot say

- **Don't:** restate behavior a reader can easily infer from the code, configuration, or `--help` output.
- **Do instead:** document intent, constraints, trade-offs, and rationale. Code shows what happens today; it cannot say why this design, what must not change, or which trade-off was accepted. Writing that judgement down makes it durable and discoverable, and docs are its source of truth. A human entry-point overview may summarize stable behavior when *Match duplication and indexes to the reader* calls for it: keep that summary at contract level and link to the canonical detail.

### Document stable contracts, not volatile specifics

- **Don't:** hand-copy flag lists, counts, versions, timeouts, or internal file paths into durable prose unless those specifics are the document's purpose (a runbook, a compatibility table, a layout doc).
- **Do instead:** document the capability, intent, and constraint, which change rarely, and point at `--help`, configuration, or the public entry point for specifics that change often. Refer to components by their public names, not their internal layout, so refactors do not invalidate the doc. When specifics are the document's purpose, prefer generation or a drift check.

### Prefer generated or tested claims

- **Don't:** hand-maintain an enumerable or assertable fact in prose (a command list, a package list, an exit code).
- **Do instead:** for volatile, enumerable behavioral facts, generate the documentation from its source (for example `bench --help` output, `settings.json`) or add a check that compares the documentation with that source. A test of the behavior alone does not detect prose drift; the check must compare the documented claim with its source or generated output. If neither is practical, link to the source rather than copying the details, or omit specifics the reader does not need. Intent, constraints, trade-offs, and rationale require human verification, not generation or behavioral tests.

### Scope follows the problem

- **Don't:** bundle adjacent fixes, extra sections, or extra files into a documentation change.
- **Do instead:** fix the named issue in its home file. Surface adjacent finds separately instead of silently absorbing them.

### Current truth, no revision history

- **Don't:** narrate what changed or what the docs used to say.
- **Do instead:** state how things are. History belongs in commits and PR descriptions. Labelled snapshots (research records, POC notes) are exempt: they state their findings as of a date and are not maintained; say so in the doc or its index so readers do not treat them as current truth. Decision records (ADRs) are snapshots of this kind: state the decision, alternatives, and consequences as of the decision date, and link the living owner (a guide's limitations list, an architecture contract) instead of restating its contents, which will drift as the owner is pruned or revised.
