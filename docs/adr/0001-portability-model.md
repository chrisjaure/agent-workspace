# 0001. Portability: explicit tool provider, one root resolver, surface as its own primitive

Status: accepted Date: 2026-12-09 (PR #1)

Provenance: not recorded

## Context

The workspace had to run from any directory and with tools installed by any means, without silently depending on mise and without duplicating root/provider logic across scripts. The contract is now specified as current truth in [architecture.md](../architecture.md); this record keeps the deliberated choices and rejected alternatives.

## Decision

- Tools have an explicit provider: `WORKSPACE_PROVIDER=mise` (default) activates the pinned environment; `WORKSPACE_PROVIDER=path` uses what is already on `PATH`. There is no silent fallback between them; an unknown value exits 2.
- One root resolver: scripts resolve their own path, then walk up to the workspace marker. `AGENT_WORKSPACE_DIR` is exported, not trusted as input. Paths with spaces and directory symlinks work; a symlinked script file is not followed.
- Activation is anchored but transparent: `mise exec --cd` runs at the workspace root, then restores the caller's directory before re-executing the script.
- Command requirements are declarative metadata (`# bench-requires:` / `# bench-requires-optional:` header lines, unioned, command names only). `bench` refuses a missing required tool with exit 127; `bench doctor [command]` reports resolution from the current `PATH` and never activates the provider.
- `workspace-open` is its own primitive owning floating-pane creation and lifetime: Zellij-only for now, errors explicitly when unavailable, keeps the pane open by default (`--close-on-exit` opt-in).
- The guardrail is a test script (`tests/check.sh`: shellcheck plus the portability suite), not a public command.

## Alternatives considered

- Silent mise-to-PATH fallback: rejected; the provider choice must be explicit so failures name their cause.
- Duplicated root/provider logic per script: rejected in favor of the single resolver and shared library.
- A user-facing guardrail command: rejected; developer checks belong in the test script, keeping the command surface small.

## Consequences

- Deferred (Slice B, still open): `workspace-run` and `workspace-pick` primitives and the `WORKSPACE_PICKER` override contract.
- `bench diff` rendering ownership (pager bypass, Delta preference, `less` fallback) landed with its follow-on fixes in the same PR and is specified in architecture.md.
