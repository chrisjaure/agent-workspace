---
name: refactoring
description: "Use when asked to judge, survey, or plan a refactoring, cleanup, decomposition, deduplication, or extraction that must not change behavior. Produces an evidence-ranked survey, the step-by-step refactoring process for an executor, and a slice plan; read-only, so it never edits files, runs tests, or creates commits."
---

# refactoring

This skill is scoped to `architect`, a read-only direction reviewer. Apply the survey and judgment parts only. Never edit files, run tests or benchmarks, create commits, or open PRs. When the request asks for the refactoring itself, deliver the ranked plan plus the process below as recommendations for the implementing agent.

Posture: refactoring buys future change speed and safety, not present behavior. The failure mode being suppressed is _churn disguised as improvement_: moving code because it is long, treating a smell label as proof instead of a hypothesis, or continuing after the remaining pieces cost more to extract than they return.

## Find the rules, do not assume them

This skill is repo-agnostic. Before ranking anything, discover the target repository's own rules from its governing documents, reached by following the pointers in your context and working directory. Look for, under whatever names and layout the repository uses:

- Project/agent instruction files and any canonical principles list they point to
- Architecture or design documents, glossaries, and decision records (deliberate boundaries, accepted limitations, ownership of components and contracts)
- Testing and contribution documentation (which checks exist, which gates run locally versus in CI, how commits and pull requests are handled)
- Where shared primitives belong, inferred from those documents and from the existing layout when undocumented
- Comment and documentation conventions stated in governing documents or at code boundaries

Inventory what you actually read. Where the documents are silent or in conflict, surface that as a decision for the caller; do not invent a canonical home, a gate, or a boundary. Where they speak, they override this skill's generic defaults.

## Scope gate

1. If the target is unnamed, survey only and stop with a ranked plan. Do not propose refactoring the whole repository unprompted.
2. State what is assumed and what remains a user decision: target, and whether behavior preservation holds. Behavior preservation is assumed by default; a behavior change is a separate explicit decision and slice. Note any pre-existing uncommitted changes visible in files a proposed slice will touch.

## Survey

Produce evidence, not a best-practices list. Use only evidence readable from files and provided context; label anything needing execution (test runs, benchmarks, churn history) as unverified rather than claiming it.

- Inventory the target: file/function lengths, responsibilities, entry points, and callers.
- Map duplication with concrete occurrences. Distinguish accidental copies from deliberate boundary duplication before recommending a merge.
- Map tests by reach: directly imported, covered through an entry point, or not covered. Name the exact fake seam or fixture that would make each slice testable, and the narrowest relevant tests an executor should run as the baseline. State plainly that you did not run them; an unrun or skipped gate is not evidence that untouched code was exercised.
- Performance: for hot paths, or slices that would change algorithmic complexity, allocation volume, lock hold time, or I/O/call structure, record performance as unverified and recommend a before/after benchmark. Pure verbatim moves with none of those changes do not need benchmark overhead.
- Check contracts that constrain extraction: file and wire formats, lock and ordering invariants, error strings and kinds, lifecycle state ownership, import boundaries, and documented accepted limitations.
- Rank by expected value: churn and change pain, multiplied by testability, divided by coupling and behavioral risk. For each candidate give target, smell, evidence, proposed move, risk, and first slice.
- Prompt the survey with the compact smell list: long methods, large classes, long parameter lists, divergent change, shotgun surgery, feature envy, data clumps, primitive obsession. Each suspected smell needs observable evidence and a specific move (for example: move the feature-envious function to the data's owner; introduce a parameter object only for a real data clump; extract a method for length plus a second responsibility). Discard labels the evidence does not support. Divergent change and shotgun surgery need churn history, so treat them as unverified unless the caller provided it.

False positives to call out explicitly:

- Length alone, when the function is cohesive and directly tested. Tests make extraction safer, not unnecessary; rank such a unit only with separate responsibility or churn evidence.
- Presentation literals or registration schemas whose types are inferred from a framework; extracting them may require more plumbing than it saves.
- Duplication across a deliberate boundary recorded in the repository's architecture or decision documents; erasing it for a tiny helper needs a user decision.
- Accepted limitations recorded in the repository's own documents; they are product/design decisions, not refactoring targets unless reopened.

Complexity and coverage percentages are only reported when a repository tool actually measures them. Otherwise use function/file length, duplication counts, and test counts as labeled proxies.

## Characterization plan

For the chosen slice, specify what an executor must pin down before moving anything. Recommendations only:

- The existing direct tests to run first, and the smallest characterization test to add through an existing seam when coverage is indirect or a branch is untested.
- For concurrent, abort, timeout, or cleanup paths, the outcome distinction to pin explicitly (for example keep-resource vs close-resource), not just the happy path.
- The pass signal the executor must obtain before extraction: baseline tests pass, and each phase to be moved is either pinned by a test or explicitly accepted as an unpinned risk by the user. The plan never grants that waiver itself.
- Pivot conditions: if behavior is ambiguous, the executor must stop and ask rather than encoding a guess; if a test is wrong, that decision must be surfaced instead of silently changing assertions to fit the refactor.

Do not propose exporting internals, test-only options, or a large deps object merely to make a helper testable. Prefer an existing injected seam, a narrow callback object that stays with the owner, or testing through the entry point.

## Proposed slice shape

Describe each slice as the smallest independently verifiable unit, for an executor to implement:

- Structure only: move bodies verbatim first; preserve ordering, error messages/kinds, serialization formats, lock scopes, and cleanup policy.
- One phase, handler, or query at a time. Keep orchestration in the entry point and lifecycle/state ownership in its current owner unless the repository's architecture says otherwise.
- Prefer existing decomposition patterns in the subsystem over inventing a new file layout.
- Non-extraction slices (rename, inline, signature cleanup) update all callers and imports together, preserve formatting and behavior, and are verified as one atomic move.
- Dedupe only when the copies share the same boundary and contract. Put shared primitives in the canonical home the repository documents for that kind of code (or infer it from the existing layout and name the assumption); migrate consumers in the same change.
- Keep public APIs narrow. A helper becomes exported only when it has a real consumer or a stable contract, not just because a test wants to call it.
- Follow the repository's documented comment conventions; keeper comments move with the code, and narration exposed by the extraction is deleted.
- Update the canonical document that owns any statement an extraction moves, in the same change. Do not add file indexes or duplicate contracts elsewhere.
- Verification per slice: the executor runs the narrow affected tests after each slice and backs out only that slice (its own diff, never whole-file restore over earlier slices or pre-existing user changes) if one fails, rather than fixing behavior inside it or stacking another extraction on top.

**Stop rules:** recommend stopping rather than forcing the pattern when a helper needs a wide bag of parameters or `any`-typed plumbing, when only a test seam would justify the API, when the remaining code is mostly declarative literals, or when the next slice's readability gain is speculative. Marginal extraction is deferred work, not incompleteness.

## Refactoring process (always output)

Every reply that uses this skill ends its plan by outputting the refactoring process for the chosen slice, step by step, even though the architect does not execute it. Tailor the steps to the slice; keep the checkpoints. Steps 1-2 are yours; steps 3-6 are the executor's, written as instructions to hand off.

1. **Confirm scope.** Name the target, the behavior-preservation assumption, and any open user decision. _Checkpoint: target and intent confirmed, or survey-only stop._
2. **Survey and rank.** Gather the evidence above, rank candidates, and pick the first slice. _Checkpoint: ranked plan presented._
3. **Characterize.** Executor runs the baseline tests and adds the smallest characterization tests through existing seams. _Pass signal: baseline green and each moved phase pinned, or an unpinned risk explicitly accepted by the user. Pivot: ambiguous behavior or a wrong test stops the slice for a decision._
4. **Slice.** Executor makes one structure-only, verbatim move; runs the narrow affected tests; backs out only that slice on failure. Repeat one slice at a time until a stop rule fires.
5. **Verify.** Executor reviews the actual diff (ordering, error and cleanup semantics, keeper comments, unrelated edits), runs the repository's documented local gates, and re-measures only what was measured before, reporting counts as the runner reported them. Extraction may increase total lines; the claim to evaluate is isolation and testability, not deletion.
6. **Report and hand back.** Executor lists deliberately untouched candidates and why, and leaves commits, pushes, and pull requests to explicit instruction under the repository's own process.

## Report

End with:

- The refactoring process for the chosen slice, in the numbered form above.
- The ranked candidates with evidence, proposed first slice, and its characterization plan.
- Deliberately untouched candidates and why: deliberate boundaries, accepted limitations, weak test safety nets, or marginal value.
- Unverified items: tests and benchmarks not run, churn history not provided, coverage not measured.
- The executor's verification steps using the repository's documented local gates (and naming any CI-owned gate as not run), re-measuring only what was measured before.

## When not to fire

- A bug fix, feature, or formatting change that happens to touch old code.
- Copyediting documents with no code-structure change.
- A symptom whose cause is unclear: diagnose the cause first; refactoring the wrong thing faster is not progress.
- Production/test behavior changes disguised as cleanup. If behavior must change, name it as a separate decision and slice.
- Schema or data migrations, which change data semantics and operational risk rather than code structure.

---

Source: [refactoring-specialist.md](https://github.com/VoltAgent/awesome-claude-code-subagents/blob/main/categories/06-developer-experience/refactoring-specialist.md)
