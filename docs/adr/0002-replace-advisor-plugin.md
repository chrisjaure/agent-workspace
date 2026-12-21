# 0002. Replace the advisor plugin with an advisor subagent

Status: accepted Date: 2026-12-21 (PR #14)

## Context

`pi-advisor-flow` (0.19.0) exposed a ~40-key configuration surface that is global-only: project `advisor.json` files are not applied, so effective behavior was governed by defaults nobody chose. Measured usage over 2026-11-23 to 2026-12-21 (110 calls in 45 sessions) showed the used path is a voluntary draft+question consultation; `followUpTo` was used once, `force` never, tracked-file handoff twice (both refused by default consent), and the gates were default-on but masked by the persisted `simpleMode: true` override. Median advisor spend was 7,278 tokens per call. A subagent mechanism already existed ([ADR-0001](0001-subagent-transport-job-engine.md)).

## Decision

Replace the plugin with `agents/advisor.md`, consulted via `delegate_agent`. The definition is read-only, `max_turns: 4`, with a visible read budget (at most three named or governing files, no tree sweeps), a required Coverage section (Read / Not read or not provided), and a budget guard that delivers a partial verdict instead of aborting. Deliberately dropped: plan/failure/completion/loop gates, Scout and Jev screening, outcome logging, per-call usage display, automatic history reconstruction, the same-model guard, and the fallback model. Continuity, when wanted, is `contextId` reuse; diff context arrives via attachments ([ADR-0003](0003-subagent-attachments.md)). The plugin package, `pi/advisor.json`, its permission allow, and its README line were removed.

## Alternatives considered

- Keep the plugin and tune its persisted overrides: rejected, the surface stays global-only and mostly unused, and every default keeps shaping calls invisibly.
- Port the full feature set to tooling around the subagent: rejected, measured use does not justify it; `followUpTo` and `force` were effectively never used, and attachments plus `contextId` reuse cover the two real needs.

## Consequences

- Parity losses are accepted for the measured workflow: no gates, no automatic conversation reconstruction, no usage footer, no model fallback. Quality now depends more on caller-supplied context; on the one side-by-side comparison (the removal proposal itself) the gap showed as latency, not quality, since the subagent answers multi-turn where the plugin answered in one shot.
- The structural effort bound (turn cap, targeted reads, partial-verdict fallback) is a stopgap, not spend control: it bounds neither response size nor deadline behavior, and max-turn enforcement is unverified. Durable effort control is TODO `996319e6`.
- A material item in the advisor's not-read list is followed up on the same `contextId` with that file attached (guidance in `pi/AGENTS.md`).
