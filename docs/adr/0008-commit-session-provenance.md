# 0008. Commit session trailers rolled up into ADR provenance

Status: accepted Date: 2026-12-21 (PR #17)

Provenance: 01a2991b-d6f9-71c7-85aa-c82638dcd2ef

## Context

Tracing why a decision was made meant manual archaeology: asking agents to paste their session id into documents, or exporting sessions by hand, inconsistently. Both relied on memory at write time, and neither survived into the durable records (PR descriptions rot into merge commits; ADRs are the permanent layer a provenance chain should terminate in).

## Decision

- Commits made from pi sessions carry a `Pi-Session: <session uuid>` trailer, stamped by a versioned commit hook from the pi session identity (no-op outside pi, on merges, and on amends that already carry one).
- Hook activation is per-session environment injection, not persistent configuration: a project-local pi extension, which loads only for pi sessions rooted in this repo and only when the project is trusted, registers the versioned hooks in the session process environment when the hook is present, so session git invocations use them and no git configuration file is written. The hooks also self-scope: they no-op outside the repo that owns them, while still matching that repo's linked worktrees.
- At ADR drafting time the `Provenance:` header line is filled by rolling the trailers up over the PR's commits with repo tooling; the ADR form check requires the line in every ADR and rejects malformed values. Pre-stamping decisions record `not recorded`, except where session search attributes one confidently.

## Alternatives considered

- Stamp PR bodies by rewriting the PR-creation command: rejected; shell-string surgery on the body argument is fragile, and PR text is not the durable layer ADRs need.
- Persistent hook-path configuration written by setup tooling: rejected by owner preference; per-session env injection achieves the same with no permanent machine state.
- Activation through the workspace launch environment: considered and rejected after architect review. Environment exported at launch is process-wide for every launcher-spawned process (bench scripts, project tabs in other repos), so the hook path would replace every repo's hook directory with this workspace's, bypassing foreign hooks and imposing this workspace's formatting policy there. Project-local extension activation scopes injection to pi processes in sessions rooted in this repo; the hooks' self-scope guard covers the remaining within-session case (git commands targeting a foreign repo).
- Convention only (instructions to record ids by hand): the status quo being replaced; compliance was the failure mode.

## Consequences

- Commits made outside pi sessions rooted in this repo are unstamped (and miss the pre-commit formatter): non-pi workspace shells and pi sessions in other repos get no injection, and the hooks no-op if reached anyway. Recorded in architecture's [known limitations](../architecture.md#known-limitations). Those commits will not appear in a later roll-up.
- While the injection is active, the hook path points at this repo's hooks for the whole pi process: a commit in a foreign repo during such a session bypasses that repo's own hooks entirely (ours no-op via the self-scope guard, theirs never run). Rare in practice (sessions rooted here commit here), accepted as the cost of env-based activation.
- Project-local extension loading requires the project to be trusted (first-run trust prompt), the same gate other project-local workspace configuration already relies on.
- Session ids are machine-local UUIDs: resolving one needs the session-search/recall tooling on a machine with the pi session store, not the repo alone. The id is still the lookup key.

## Reversal triggers

- Roll-ups routinely missing the sessions that made the decision (e.g. drafting regularly happens in a different session than implementing, with unstamped manual commits): revisit stamping PR bodies or drafting-time session capture.
