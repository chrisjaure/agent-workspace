---
name: refactoring
description: "Use when asked to judge, survey, or plan a refactoring, cleanup, decomposition, deduplication, or extraction that must not change behavior. Produces an evidence-ranked survey and slice plan for an executor; read-only, so it never edits files, runs tests, or creates commits."
---

# refactoring

This skill is scoped to `architect`, a read-only direction reviewer. Apply the survey and judgment parts only. Never edit files, run tests or benchmarks, create commits, or open PRs. When the request asks for the refactoring itself, deliver the ranked plan and name the execution and verification steps as recommendations for the implementing agent.

Posture: refactoring buys future change speed and safety, not present behavior. The failure mode being suppressed is _churn disguised as improvement_: moving code because it is long, treating a smell label as proof instead of a hypothesis, or continuing after the remaining pieces cost more to extract than they return.

Adapted from the generic refactoring-specialist workflow to this workspace. Local rules in `AGENTS.md`, `CONTRIBUTING.md`, and `docs/architecture.md` override any conflicting generic instruction. Paths and examples naming this workspace are illustrative; the target repository's governing documents and layout win where they differ.

## Scope gate

1. If the target is unnamed, survey only and stop with a ranked plan. Do not propose refactoring the whole workspace unprompted.
2. State what is assumed and what remains a user decision: target, and whether behavior preservation holds. Behavior preservation is assumed by default; a behavior change is a separate explicit decision and slice. Note any pre-existing uncommitted changes visible in files a proposed slice will touch.
3. Read the governing `AGENTS.md` layers, affected canonical docs (especially `docs/architecture.md` for system contracts), and owning comments before ranking anything as a smell.

## Survey

Produce evidence, not a best-practices list. Use only evidence readable from files and provided context; label anything needing execution (test runs, benchmarks, churn history) as unverified rather than claiming it.

- Inventory the target: file/function lengths, responsibilities, entry points, and callers.
- Map duplication with concrete occurrences. Distinguish accidental copies from deliberate boundary duplication before recommending a merge.
- Map tests by reach: directly imported, covered through an entry point, or not covered. Name the exact fake seam or fixture that would make each slice testable.
- Name the narrowest relevant tests an executor should run as the baseline, and say plainly that they were not run here. A skipped or unrun gate is not evidence that untouched code was exercised.
- Performance: for hot paths, or slices that would change algorithmic complexity, allocation volume, lock hold time, or I/O/call structure, record performance as unverified and recommend a before/after benchmark. Pure verbatim moves with none of those changes do not need benchmark overhead.
- Check contracts that constrain extraction: wire/registry/file formats, lock and ordering invariants, error strings and kinds, lifecycle state ownership, import boundaries, and documented accepted limitations.
- Rank by expected value: churn and change pain, multiplied by testability, divided by coupling and behavioral risk. For each candidate give target, smell, evidence, proposed move, risk, and first slice.
- Prompt the survey with the compact smell list: long methods, large classes, long parameter lists, divergent change, shotgun surgery, feature envy, data clumps, primitive obsession. Each suspected smell needs observable evidence and a specific move (for example: move the feature-envious function to the data's owner; introduce a parameter object only for a real data clump; extract a method for length plus a second responsibility). Discard labels the evidence does not support. Divergent change and shotgun surgery need churn history, so treat them as unverified unless the caller provided it.

False positives to call out explicitly:

- Length alone, when the function is cohesive and directly tested. Tests make extraction safer, not unnecessary; rank such a unit only with separate responsibility or churn evidence.
- Presentation literals or registration schemas whose types are inferred from a framework; extracting them may require more plumbing than it saves.
- Duplication across a deliberate boundary. In this repo, for example, peer-chat imports nothing from subagents (`docs/architecture.md`); erasing that boundary for a tiny helper needs a user decision.
- Accepted limitations documented in `docs/architecture.md`; they are product/design decisions, not refactoring targets unless reopened.

Complexity and coverage percentages are only reported when a repo tool actually measures them. Otherwise use function/file length, duplication counts, and test counts as labeled proxies.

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
- One phase, handler, or query at a time. Keep orchestration in the entry point and lifecycle/state ownership in its current owner unless the architecture says otherwise.
- Prefer existing decomposition patterns in the subsystem over inventing a new file layout.
- Non-extraction slices (rename, inline, signature cleanup) update all callers and imports together, preserve formatting and behavior, and are verified as one atomic move.
- Dedupe only when the copies share the same boundary and contract. Put shared primitives in their canonical home (`bin/lib/` for sourced shell libraries, `pi/extensions/lib/` for cross-extension TypeScript helpers, or the owning extension module); migrate consumers in the same change.
- Keep public APIs narrow. A helper becomes exported only when it has a real consumer or a stable contract, not just because a test wants to call it.
- Keep comments to boundary why: external protocol/platform behavior, races, ordering invariants, and guarantees the signature cannot express. Keeper comments move with the code; narration exposed by the extraction is deleted. For a substantial diff, the `comment-sicko` subagent can audit comments report-only; the caller decides and implements.
- Update the canonical ownership statement in `docs/architecture.md` in the same change when extraction moves ownership. Do not add file indexes or duplicate contracts elsewhere.
- Verification per slice: the executor runs the narrow affected tests after each slice and backs out only that slice (its own diff, never whole-file restore over earlier slices or pre-existing user changes) if one fails, rather than fixing behavior inside it or stacking another extraction on top.

**Stop rules:** recommend stopping rather than forcing the pattern when a helper needs a wide bag of parameters or `any`-typed plumbing, when only a test seam would justify the API, when the remaining code is mostly declarative literals, or when the next slice's readability gain is speculative. Marginal extraction is deferred work, not incompleteness.

## Report

End with:

- The ranked candidates with evidence, proposed first slice, and its characterization plan.
- Deliberately untouched candidates and why: deliberate boundaries, accepted limitations, weak test safety nets, or marginal value.
- Unverified items: tests and benchmarks not run, churn history not provided, coverage not measured.
- The executor's verification steps: direct affected tests plus `mise run check` locally (never `check:full` locally; CI owns it), re-measuring only what was measured before, and reporting counts as the runner reported them. Extraction may increase total lines; the claim to evaluate is isolation and testability, not deletion.

## When not to fire

- A bug fix, feature, or formatting change that happens to touch old code.
- Copyediting docs with no code-structure change (use the `documentation` skill).
- A symptom whose cause is unclear (use `mode-trace` first; refactoring the wrong thing faster is not progress).
- Production/test behavior changes disguised as cleanup. If behavior must change, name it as a separate decision and slice.
- Schema or data migrations, which change data semantics and operational risk rather than code structure.

---

Source: [refactoring-specialist.md](https://github.com/VoltAgent/awesome-claude-code-subagents/blob/main/categories/06-developer-experience/refactoring-specialist.md)
