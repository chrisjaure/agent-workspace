# 0004. Documentation: one canonical home per fact, lists pinned by drift checks

Status: accepted Date: 2026-12-21 (PR #12)

Provenance: not recorded

## Context

PR #10 and #11 review found duplicated facts across README, guides, and architecture, volatile specifics (durations, exit codes) restated in prose, and hand-maintained lists (command table, package list, guides index) that drifted silently. The `documentation` skill was distilled from that review; its procedure lives in `pi/skills/documentation/SKILL.md`.

## Decision

- One canonical home per fact, linked elsewhere. Cross-cutting contracts (provider behavior, `$AGENT` parsing, bench header mechanics, pager mapping) are specified in architecture.md; guides keep procedures and link back. README no longer restates them.
- Volatile specifics leave prose: behavior stays in code, intent and constraints stay in docs.
- Hand-maintained lists get drift checks in `tests/portability.sh` (README command table vs `bench --help`, `pi/README.md` packages vs `settings.json`, guides index vs `docs/guides/` files), so drift fails `tests/check.sh`.
- The skill carries two qualifications from the audit: a living-vs-snapshot classification (research/POC records are dated, not maintained as current truth) and an index-purpose exception (landing-page indexes are legitimate when drift-checked).

## Alternatives considered

- Restating facts per audience (each doc self-contained): rejected; every restated fact is a tax on each future change, and the drift found in #10/#11 was the measured cost.
- Hand-maintained lists checked by reviewers only: rejected; three drift checks were added instead, and they caught extractor bugs during development, which is the point.

## Consequences

- New hand-maintained lists should either link to a canonical home or gain a drift check in the same change.
- The ADR process itself (PR #16) follows this rule: the trigger lives in workspace `AGENTS.md`, not the global agent context, and its form is enforced by `tests/docs-check.sh`.
