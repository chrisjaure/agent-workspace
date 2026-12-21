# 0009. Adopt the Cloudflare oxlint preset as the lint gate

Status: accepted Date: 2026-12-21 (PR #19)

Provenance: 01a29a61-4928-73f6-9b2a-d47320dfefe3

## Context

Most code in this repo is now agent-written, and agent code mimics the density of what already exists. Measured production comment ratio rose from 7.3% to 14.4% in three days, concentrated in newly added agent-authored files, with no written comment policy and no lint gate anywhere in the repo to counteract the drift. Treating comments as the problem would mean banning or rationing them; the underlying issue is that unsafe assertions and unexplained literals at type boundaries have no mechanical cost, so they accumulate and then need comments to be legible. A trial of the Cloudflare preset reported 435 findings in production TypeScript alone. Link: PR #19.

## Decision

- A single maintained strict lint preset is the code-quality gate for TypeScript, wired into the existing change-aware verification. Findings are fixed in code; per-site suppressions are the exception and must be localized at the site.
- The preset is adopted whole rather than as a curated subset, extended with a magic-numbers rule that requires named constants outside a small exemption set.
- At boundaries where types were previously asserted, values are parsed and validated at runtime instead. Accepting stricter behavior on malformed inputs is part of this decision.
- Test code is exempt from exactly two rules (floating promises and magic numbers); every substantive type rule applies to tests, and the test suite is typechecked by the lint tooling.

## Alternatives considered

- Vendoring the anti-slop plugin: rejected. Its own author recommends the Cloudflare preset, it is not published as a package, it has no magic-number rule, and it requires explanatory comments on assertions, which works against the goal.
- A curated subset of the preset: rejected. Each omitted rule becomes a recurring per-change judgement call for the owner; adopting whole trades one large fix-up round for a zero-judgement steady state.
- A comment ban or comment-ratio ratchet as the gate: not adopted. Policing comment volume directly fights the symptom; the lint rules make boundary code self-describing instead. A written comment policy remains available later on top of this gate.
- Guidance only (a documented comment policy with no enforcement): rejected. Unenforced guidance is what the existing density already overrode.

## Consequences

- New TypeScript must satisfy the preset before it lands; unsafe type assertions at boundaries are now a design smell that costs a parsing helper, by intent.
- Malformed-input behavior becomes stricter where assertions became parsers (unknown keys or shapes that used to pass through now fail validation paths). Accepted as the price of sound types at boundaries.
- The upstream preset's style opinions are imported wholesale, including periodic churn when the preset upgrades; an upgrade that produces a large unrelated rewrite is a cost to weigh, not an automatic adoption.
- The two test exemptions are a standing noise floor: fire-and-forget promises and bare numbers in tests are accepted, and re-litigating them per finding is out of bounds unless this ADR is superseded.
- One real defect class was surfaced and fixed during adoption (concurrent event handling that could double-register guarded work). Lint findings during future preset upgrades should be read as potential defect signals first, style second.

## Reversal triggers

- The preset goes unmaintained, or its false-positive rate makes fix-in-code systematically more expensive than the review time saved.
- Repeated upstream upgrades rewrite unrelated code often enough that pinning and skipping versions becomes the de facto policy.
