---
name: refactoring
description: "Use when asked to refactor, clean up code structure, decompose, deduplicate, or extract phases from existing code without changing behavior; or for a refactoring survey of a file, subsystem, or repo. Covers evidence-ranked targets, test baselines, small verified slices, and stop rules. Skip ordinary feature and bugfix work that only incidentally touches old code."
---

# refactoring

Posture: refactoring buys future change speed and safety, not present behavior. The failure mode being suppressed is _churn disguised as improvement_: moving code because it is long, treating a smell label as proof instead of a hypothesis, or continuing after the remaining pieces cost more to extract than they return. A successful slice makes one phase easier to read, test, or change without widening behavior, contracts, or scope.

Adapted from the generic refactoring-specialist workflow to this workspace. Local rules in `AGENTS.md`, `CONTRIBUTING.md`, and `docs/architecture.md` override any conflicting generic instruction (external trackers, commit frequency, CI commands, or tool names).

## Scope gate

1. If the target is unnamed, survey only and stop with a ranked plan. Do not refactor the whole workspace unprompted.
2. State what is assumed and what remains a user decision: target, branch/worktree, and whether commits or a PR are wanted. Behavior preservation is assumed by default; a behavior change is a separate explicit decision and slice. Note any pre-existing uncommitted changes in files the slice will touch.
3. Read the governing `AGENTS.md` layers, affected canonical docs (especially `docs/architecture.md` for system contracts), and owning comments before ranking anything as a smell.

## Phase 1: survey

Produce evidence, not a best-practices list.

- Inventory the target: file/function lengths, responsibilities, entry points, callers, and recent churn (for example `git log --name-only`) when history is available.
- Map duplication with concrete occurrences. Distinguish accidental copies from deliberate boundary duplication before recommending a merge.
- Map tests by reach: directly imported, covered through an entry point, or not covered. Name the exact fake seam or fixture that makes a slice testable.
- Establish a baseline with the narrowest relevant tests (the full local gate runs at Phase 4). Note when a clean-tree check mostly skips: a skipped gate is not evidence that untouched code was exercised.
- Performance non-regression: for hot paths, or slices that change algorithmic complexity, allocation volume, lock hold time, or I/O/call structure, capture a practical before/after benchmark or record performance as unverified. Pure verbatim moves with none of those changes do not need benchmark overhead.
- Check contracts that constrain extraction: wire/registry/file formats, lock and ordering invariants, error strings and kinds, lifecycle state ownership, import boundaries, and documented accepted limitations.
- Rank by expected value: churn and change pain, multiplied by testability, divided by coupling and behavioral risk. For each candidate give target, smell, evidence, proposed move, risk, and first slice.
- Prompt the survey with the compact smell list: long methods, large classes, long parameter lists, divergent change, shotgun surgery, feature envy, data clumps, primitive obsession. Each suspected smell needs observable evidence and a specific move (for example: move the feature-envious function to the data's owner; introduce a parameter object only for a real data clump; extract a method for length plus a second responsibility). Discard labels the evidence does not support; divergent change and shotgun surgery are read from churn history (one file changing for many reasons, one reason touching many files), not from a single snapshot.

False positives to call out explicitly:

- Length alone, when the function is cohesive and directly tested. Tests make extraction safer, not unnecessary; rank such a unit only with separate responsibility or churn evidence.
- Presentation literals or registration schemas whose types are inferred from a framework; extracting them may require more plumbing than it saves.
- Duplication across a deliberate boundary. In this repo, for example, peer-chat imports nothing from subagents (`docs/architecture.md`); do not erase that boundary for a tiny helper without a user decision.
- Accepted limitations documented in `docs/architecture.md`; they are product/design decisions, not refactoring targets unless reopened.

Complexity and coverage percentages are only reported when a repo tool actually measures them. Otherwise use function/file length, churn, duplication counts, and test counts as labeled proxies.

**Checkpoint:** present the ranked survey. Pause for target confirmation only when the target is unnamed, scope or behavior intent is materially ambiguous, or the user asked for a survey/plan only. For an explicit bounded refactor request, present the ranking briefly and proceed to Phase 2 without an extra confirmation turn.

## Phase 2: characterization before extraction

For the chosen slice:

1. **Goal:** prove current behavior around the slice before moving it.
2. **Steps:** run existing direct tests; if coverage is indirect or a branch is untested, add the smallest characterization test through an existing seam. For concurrent, abort, timeout, or cleanup paths, pin the outcome distinction explicitly (for example keep-resource vs close-resource), not just the happy path.
3. **Pass signal:** baseline tests pass, and each phase to be moved is either pinned by a test or explicitly accepted as an unpinned risk by the user before it moves. The skill never grants itself that waiver.
4. **Pivot if fails:** stop and inspect the underlying state. If behavior is ambiguous, ask rather than encoding a guess. If a test is wrong, surface that decision instead of silently changing assertions to fit the refactor.

Do not export internals, add test-only options, or create a large deps object merely to make a helper testable. Prefer an existing injected seam, a narrow callback object for state that stays with the owner, or testing through the entry point.

## Phase 3: one slice at a time

Each slice changes structure only:

- Move bodies verbatim first; preserve ordering, error messages/kinds, serialization formats, lock scopes, and cleanup policy.
- Extract one phase, handler, or query at a time. Keep orchestration in the entry point and lifecycle/state ownership in its current owner unless the architecture says otherwise.
- Prefer existing decomposition patterns in the subsystem over inventing a new file layout.
- Non-extraction slices (rename, inline, signature cleanup) update all callers and imports together, preserve formatting and behavior, and are verified as one atomic move.
- Dedupe only when the copies share the same boundary and contract. Put shared primitives in their canonical home (`bin/lib/` for sourced shell libraries, `pi/extensions/lib/` for cross-extension TypeScript helpers, or the owning extension module); migrate consumers in the same change.
- Keep public APIs narrow. A helper becomes exported only when it has a real consumer or a stable contract, not just because a test wants to call it.
- Keep comments to boundary why: external protocol/platform behavior, races, ordering invariants, and guarantees the signature cannot express. Move keeper comments with the code; delete narration exposed by the extraction. For a substantial diff, the `comment-sicko` subagent can audit comments report-only; the caller decides and implements.
- Update the canonical ownership statement in `docs/architecture.md` in the same change when extraction moves ownership. Do not add file indexes or duplicate contracts elsewhere.

A slice is the smallest independently verifiable unit. Run the narrow affected tests after every slice before starting the next. If a slice fails, back out only that slice (reverse its own diff, captured before the slice; never whole-file restore over earlier slices or pre-existing user changes) rather than fixing behavior inside it or stacking another extraction on top.

**Stop rules:** stop and report, rather than forcing the pattern, when a helper needs a wide bag of parameters or `any`-typed plumbing, when only a test seam would justify the API, when the remaining code is mostly declarative literals, or when the next slice's readability gain is speculative. Marginal extraction is deferred work, not incompleteness.

## Phase 4: verification and report

- Review the actual diff before reporting: unrelated edits, pre-existing user work, accidental non-verbatim changes, altered ordering/error/cleanup semantics, stale or dropped keeper comments, and scope creep. Self-review is the default; a reviewer subagent is optional.
- Run the direct affected tests and `mise run check` locally. Per repo guidance, do not run `check:full` locally; say explicitly when it was not run and CI owns it.
- Do not claim a gate passed if it skipped the changed code. Name the commands/suites executed and report counts as reported by the runner; never estimate them.
- Re-measure only what was measured before: target function/file length, duplication occurrences, test count, and which previously untestable branches are now pinned. Extraction may increase total lines; report that honestly. The win to claim is isolation and testability when the evidence shows it, not deletion.
- List deliberately untouched candidates and why: deliberate boundaries, accepted limitations, weak test safety nets, or marginal value.
- Leave commits, pushes, force updates, and PR creation to explicit user instruction. When asked, follow `CONTRIBUTING.md` for commit messages and PR descriptions; verify the branch base does not silently include unrelated local commits ahead of `origin/main`.

## When not to fire

- A bug fix, feature, or formatting change that happens to touch old code.
- Copyediting docs with no code-structure change (use the `documentation` skill).
- A symptom whose cause is unclear (use `mode-trace` first; refactoring the wrong thing faster is not progress).
- Production/test behavior changes disguised as cleanup. If behavior must change, name it as a separate decision and slice.
- Schema or data migrations, which change data semantics and operational risk rather than code structure.

---

Source: [refactoring-specialist.md](https://github.com/VoltAgent/awesome-claude-code-subagents/blob/main/categories/06-developer-experience/refactoring-specialist.md)
