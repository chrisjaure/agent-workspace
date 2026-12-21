# 0003. Attachments by receiver-reads-by-path

Status: accepted Date: 2026-12-21 (PR #14)

## Context

Read-only subagent definitions (`advisor`, `reviewer`, `architect`) have no `bash`, so they cannot produce context such as a git diff themselves, and callers reliably forgot to paste it. Probing the real permission stack (PermissionManager + PermissionResolver + LocalPermissionsService) measured three load-bearing facts: the bare `read` surface allows `.env` (only the directional `path_read` surface denies it); a lexical `/tmp/*` allow passes a symlink to `auth.json`, so the check must run on the realpath; and the project scope's `external_directory` catch-all shadowed the global `/tmp/*` allow under last-match-wins composition.

## Decision

`delegate_agent` accepts `attachments`: local file paths. The caller extension resolves them to `file://` url parts and sends paths, never bytes. The receiver realpath-resolves each path, checks it against the directional permission surfaces (`path_read` in-workspace, `external_directory_read` outside), and delivers the contents into the subagent's first prompt, failing closed on deny, ask, or a missing permission service. Size and count caps live in the implementation, not in callers' heads. Permission ownership: the global scope owns broad allows such as `/tmp/*`; project scope adds only workspace-specific allows (achieved by removing the project catch-all, not by duplicating the allow).

## Alternatives considered

- Paste command output into task text: rejected, the diff enters caller context as a tool result, stays for every later turn, and is paid again as task text.
- Pi CLI `@file` at pane launch: rejected, it auto-runs a context-only turn at launch, the launcher never sees the per-call path, and reused panes get nothing.
- Sender reads bytes and sends raw parts, optionally after a sender-side permission check: rejected, provenance is unverifiable at the receiver and policy logic duplicates into the caller.
- Allowlist roots (cwd + `/tmp`) with no permission service: rejected, invents a second policy that drifts from `config.json`.
- HTTP URL parts fetched by the receiver: rejected, SSRF surface for no benefit.

## Consequences

- Attachment policy is exactly the workspace permission policy, evaluated receiver-side; there is no second allowlist to maintain.
- Realpath-before-check ordering is load-bearing and must not be "optimized" to the lexical path (symlink escape, measured).
- Known limitations, recorded in the [creating-agents guide](../guides/creating-agents.md#known-limitations): image delivery works mechanically but acceptance is per-model, and per-agent policy resolution does not read workspace-root `agents/` definitions.
- `file://` paths are built and parsed with `pathToFileURL`/`fileURLToPath` helpers, never hand-rolled (Windows-path safety).
