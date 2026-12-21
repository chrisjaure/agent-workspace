# 0008. Commit session trailers rolled up into ADR provenance

Status: accepted Date: 2026-12-21 (PR #17)

Provenance: 01a2991b-d6f9-71c7-85aa-c82638dcd2ef

## Context

Tracing why a decision was made meant manual archaeology: asking agents to paste their session id into docs, or exporting sessions into `sessions/` by hand, inconsistently. Both relied on memory at write time, and neither survived into the durable records (PR descriptions rot into merge commits; ADRs are the permanent layer a provenance chain should terminate in).

## Decision

- Commits made from pi sessions carry a `Pi-Session: <session uuid>` trailer, stamped by the versioned `.githooks/prepare-commit-msg` hook from `PI_SESSION_ID` (no-op outside pi, on merges, and on amends that already carry one).
- Hook activation is launch-env injection, not persistent config: `workspace_export_env` (`bin/lib/workspace-env.sh`) appends `core.hooksPath` to `GIT_CONFIG_COUNT`/`KEY`/`VALUE` when the workspace root has `.githooks/`, so workspace-launched processes (agent-workspace sessions, bench scripts) use the versioned hooks and no git config file is written.
- At ADR drafting time the `Provenance:` header line is filled by rolling trailers up over the PR's commits (`bin/pi-session-provenance`); `tests/docs-check.sh` requires the line in every ADR and rejects malformed values. Pre-stamping decisions record `not recorded`, except where session search attributes one confidently (ADR-0005).

## Alternatives considered

- Stamp PR bodies via an extension rewriting `gh pr create` commands: rejected; shell-string surgery on `--body`/`--body-file` is fragile, and PR text is not the durable layer ADRs need.
- Persistent `core.hooksPath` in git config (written by setup tooling): rejected by owner preference; launch-env injection achieves the same with no permanent machine state. A pi extension injecting per session was also considered and dropped: launch env is the workspace-owned surface, and sessions that matter for commits are workspace-launched.
- Convention only (instructions to record ids by hand): the status quo being replaced; compliance was the failure mode.

## Consequences

- Commits made outside pi sessions are unstamped (and miss the pre-commit formatter); recorded in architecture's [known limitations](../architecture.md#known-limitations). Those commits will not appear in a later roll-up.
- Session ids are machine-local UUIDs: resolving one needs the session-search/recall tooling on a machine with the pi session store, not the repo alone. The id is still the lookup key.

## Reversal triggers

- Roll-ups routinely missing the sessions that made the decision (e.g. drafting regularly happens in a different session than implementing, with unstamped manual commits): revisit stamping PR bodies or drafting-time session capture.
