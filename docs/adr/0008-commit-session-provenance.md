# 0008. Commit session trailers rolled up into ADR provenance

Status: accepted Date: 2026-12-21 (PR #17)

Provenance: 01a2991b-d6f9-71c7-85aa-c82638dcd2ef

## Context

Tracing why a decision was made meant manual archaeology: asking agents to paste their session id into docs, or exporting sessions into `sessions/` by hand, inconsistently. Both relied on memory at write time, and neither survived into the durable records (PR descriptions rot into merge commits; ADRs are the permanent layer a provenance chain should terminate in).

## Decision

- Commits made from pi sessions carry a `Pi-Session: <session uuid>` trailer, stamped by the versioned `.githooks/prepare-commit-msg` hook from `PI_SESSION_ID` (no-op outside pi, on merges, and on amends that already carry one).
- Hook activation is per-session env injection, not persistent config: the project-local extension `.pi/extensions/session-provenance.ts` (loads only for pi sessions rooted in this repo, when the project is trusted) appends `core.hooksPath` to `GIT_CONFIG_COUNT`/`KEY`/`VALUE` in the pi process on `session_start` when the session repo has `.githooks/prepare-commit-msg`, so bash-tool git invocations use the versioned hooks and no git config file is written. The hooks also self-scope: they no-op outside the repo that owns `.githooks/` (compared via git common dir, so worktrees of this repo still match).
- At ADR drafting time the `Provenance:` header line is filled by rolling trailers up over the PR's commits (`scripts/pi-session-provenance`); `tests/docs-check.sh` requires the line in every ADR and rejects malformed values. Pre-stamping decisions record `not recorded`, except where session search attributes one confidently (ADR-0005).

## Alternatives considered

- Stamp PR bodies via an extension rewriting `gh pr create` commands: rejected; shell-string surgery on `--body`/`--body-file` is fragile, and PR text is not the durable layer ADRs need.
- Persistent `core.hooksPath` in git config (written by setup tooling): rejected by owner preference; per-session env injection achieves the same with no permanent machine state.
- Launch-env injection via `workspace_export_env` (`bin/lib/workspace-env.sh`): considered and rejected after architect review. Env exported at workspace launch is process-wide for every launcher-spawned process (bench scripts, project tabs in other repos), so `core.hooksPath` would replace *every* repo's hook directory with this workspace's, bypassing foreign hooks and imposing this workspace's formatting policy there. The project-local extension scopes injection to pi processes in sessions rooted in this repo; the hooks' self-scope guard covers the remaining within-session case (git commands targeting a foreign repo).
- Convention only (instructions to record ids by hand): the status quo being replaced; compliance was the failure mode.

## Consequences

- Commits made outside pi sessions rooted in this repo are unstamped (and miss the pre-commit formatter): non-pi workspace shells and pi sessions in other repos get no injection, and the hooks no-op if reached anyway. Recorded in architecture's [known limitations](../architecture.md#known-limitations). Those commits will not appear in a later roll-up.
- While the injection is active, `core.hooksPath` points at this repo's `.githooks/` for the whole pi process: a bash-tool commit in a *foreign* repo during such a session bypasses that repo's own hooks entirely (ours no-op via the self-scope guard, theirs never run). Rare in practice (sessions rooted here commit here), accepted as the cost of env-based activation.
- Project-local extension loading requires the project to be trusted (first-run trust prompt), the same gate the permission-system config in `.pi/extensions/` already relies on.
- Session ids are machine-local UUIDs: resolving one needs the session-search/recall tooling on a machine with the pi session store, not the repo alone. The id is still the lookup key.

## Reversal triggers

- Roll-ups routinely missing the sessions that made the decision (e.g. drafting regularly happens in a different session than implementing, with unstamped manual commits): revisit stamping PR bodies or drafting-time session capture.
