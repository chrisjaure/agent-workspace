# Subagent attachments: specification

Status: IMPLEMENTED (receiver-reads-by-path design). Remaining follow-ups are listed under Open questions.

Related: `docs/research/replace-advisor-exploration.md` (fork 1: delivering git diff context to read-only subagents without pasting command output through the caller LLM).

## Problem

Read-only subagent definitions (`advisor`, `reviewer`, `architect`) have no `bash`, so they cannot produce context such as a git diff themselves. Three delivery shapes were considered:

| Shape                           | Caller LLM token cost                                                                                   | Verdict                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Paste output into task text     | Diff enters caller context as a tool result, stays for every later turn, and is paid again as task text | Rejected: token cost                                                                                        |
| Pi CLI `@file` at pane launch   | ~0                                                                                                      | Rejected: auto-runs a context-only turn at launch, launcher never sees the per-call path, first-launch only |
| **Attachments API (this spec)** | ~0 (paths only)                                                                                         | Proposed, pending security design                                                                           |

## Design

### API surface

One new optional parameter on `delegate_agent`:

```ts
delegate_agent(name, task, {
  contextId?,          // existing
  attachments?: string[],  // new: filesystem paths, resolved relative to caller cwd
})
```

Constraints:

- Paths only. No inline content parameter (that duplicates `task` and reintroduces caller-token cost).
- `task` remains required and non-empty: the job engine attributes replies by matching the dispatched user entry text, and an empty match would attribute the first later user entry.
- Attachment count is capped (proposed: 8 per call).

### Wire format (A2A)

The caller extension sends paths, **never file bytes**. Each attachment becomes a `url` part in the A2A message:

```ts
{
  content: { $case: "url", value: "file:///abs/resolved/path" },
  filename: "<basename>",
  mediaType: "<sniffed or extension-mapped MIME type>",
}
```

`raw` byte parts are rejected by the receiver (see Security). The message body stays tiny, so the receiver HTTP body cap (1 MiB, `server.ts`) is not a factor.

Sender responsibilities (`agent-tools.ts`, `client.ts`):

- Resolve each path to absolute against the caller cwd.
- Fail the call before creating any task if a path does not exist or is not a regular file. (Existence is a sender convenience check only; it grants nothing.)
- Map extension to MIME type with a small table (text kinds plus common image types). Unknown/binary types are still sent as paths; the receiver decides.

### Receiver behavior (`agent-receiver.ts` / `executor.ts` / `job-engine.ts`)

The receiver, running in the subagent pane, materializes each attachment:

1. Parse the `file://` URL to a local path. Non-`file://` URLs are rejected.
2. Resolve symlinks (`realpath`) and use the resolved path for both the policy check and the read, so a symlink cannot smuggle a denied target past a check on its lexical path.
3. **Policy check (fail-closed):** resolve this node's permissions service via `getPermissionsService(sessionId)` (the receiver already imports it for the `agent-definition` authorizer link) and call `checkPermission(surface, resolvedPath, agentName)` where:
   - inside the pane cwd → `path_read` surface (workspace policy: `path: * allow`, `*.env`/`*.env.*` deny);
   - outside the pane cwd → `external_directory_read` surface.

   Never the bare tool surface: the measured probe (below) shows `read` alone returns `allow` for `.env`; the deny comes from the cross-cutting `path` gate, so directional path surfaces are the parity-preserving query. Only an exact `allow` proceeds. `deny` **and** `ask` reject the task: the pane is unattended, and an `ask` forwarded to a human would stall the synchronous caller (the same failure mode the existing authorizer link fast-denies). If the permissions service cannot be resolved, reject: fail-closed.
4. Read the file under caps (proposed: 512 KiB per file, 1 MiB total per call; exceed → task failure with a teaching message, no truncation). Non-image binary content (NUL bytes / undecodable as UTF-8) is rejected.
5. Convert to prompt content, mirroring Pi CLI `file-processor.js`:
   - image media types → `ImageContent` parts;
   - everything else → a text part `<file name="<abs path>">\n<content>\n</file>`.
6. Dispatch via the existing job engine: `submit` and `HostSession.dispatch` carry a content array (`(TextContent | ImageContent)[]`) instead of a bare string; `agent-receiver.ts` forwards it to `pi.sendUserMessage(content, { deliverAs: "followUp" })`.

Rejected attachments fail the whole task before dispatch (structured A2A failure), never a partial delivery: a reviewer quietly missing its diff is the failure mode this feature exists to remove.

## Security analysis

### Assets and actors

- **Assets:** files readable by the local user (credentials, `.env` files, keys, unrelated documents), delivered into a subagent session transcript (persisted on disk) and into a third-party model provider's prompt.
- **Actors:** the caller LLM (can be prompt-injected by untrusted content it reads), any holder of the per-instance bearer token, untrusted repository content (attached files may contain instructions aimed at the subagent).

### Threats

| # | Threat                                                                                           | Sender-reads-bytes design                                                                                                                                    | This design (receiver-reads-by-path)                                                                                                                            |
| - | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Caller LLM attaches a credential file (e.g. `~/.ssh/id_rsa`, `~/.pi/agent/auth.json`)            | **Vulnerable.** Extension `fs` reads bypass the permission system (it intercepts tool calls, not extension code); content crosses to the subagent unverified | Receiver policy-checks the resolved path: `*.env` deny and external `ask` both reject; only policy-`allow` paths proceed                                        |
| 2 | Non-`delegate_agent` client holding the bearer token sends crafted parts                         | **Vulnerable.** Receiver cannot verify claimed `filename`/`mediaType` against actual bytes                                                                   | `raw` parts rejected outright; receiver reads the exact path it checked, so there is nothing to lie about                                                       |
| 3 | Symlink in an allowed directory pointing at a denied file                                        | Sender-side lexical check bypassed                                                                                                                           | `realpath` before check and read                                                                                                                                |
| 4 | Prompt injection inside an attached diff/file                                                    | Present                                                                                                                                                      | Present, same class as the subagent reading the same file with its `read` tool today; read-only tool allowlist bounds the blast radius for `advisor`/`reviewer` |
| 5 | Resource exhaustion (huge/many files)                                                            | 1 MiB HTTP cap applies                                                                                                                                       | Explicit per-file/total caps and count cap above; HTTP cap irrelevant since no bytes cross                                                                      |
| 6 | Path never intended for the subagent but policy-allowed (e.g. in-tree config containing a token) | Present                                                                                                                                                      | Present, **at parity with the subagent's own `read` tool**, which can read the same file today                                                                  |

### Governing invariant

> An attachment must never be more permissive than the subagent's own `read` tool would be for the same path in the same pane.

Receiver-side enforcement by construction is what makes this hold. Any design where bytes originate sender-side breaks the invariant because the receiver cannot verify provenance. That variant is a security blocker and is rejected.

### Residual risks accepted under parity

- Policy-`allow` paths (in-tree files, `/tmp/*`) become prompt content instead of tool-result content. The delta vs `read` is delivery shape, not access.
- Attached content persists in the subagent session file, as tool results already do.
- TOCTOU between `realpath`+check and read exists in principle; on a local single-user machine with the caller already holding filesystem access, the window adds no practical exposure beyond parity.

## Alternatives considered

| Alternative                                                | Why not                                                                                                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sender reads bytes, sends `raw` parts                      | Blocks on threat 1/2 above; provenance unverifiable at receiver                                                                                        |
| Sender-side `checkPermission` then bytes                   | Same provenance problem; also duplicates policy logic in caller node                                                                                   |
| Allowlist roots only (cwd + `/tmp`), no permission service | Simpler, but invents a second policy that drifts from `config.json`; the permission service API already exists and is already imported by the receiver |
| URI pointing at an HTTP URL, receiver fetches              | SSRF surface for no benefit; local paths are the use case                                                                                              |

## Probe results (measured, production wiring)

Probe constructed the real stack (`PermissionManager` + `PermissionResolver` + `LocalPermissionsService`, agentDir `~/agent-workspace/pi`, cold session, no session grants) and queried `checkPermission` per surface × path:

| Path                                            | `path_read`     | `external_directory_read` | Receiver outcome   |
| ----------------------------------------------- | --------------- | ------------------------- | ------------------ |
| `file.txt`, `docs/readme.md` (in-tree)          | allow (`*`)     | ask                       | attach             |
| `.env`, `config/.env.local` (in-tree)           | deny (`*.env*`) | ask                       | reject             |
| `.env.example` (in-tree)                        | allow           | ask                       | attach             |
| `/tmp/advisor.patch`                            | allow (`*`)     | ask → allow after fix¹    | attach (after fix) |
| `/tmp/link.txt` → symlink to `auth.json`        | allow           | ask                       | reject             |
| `$HOME/secret.txt`, `$HOME/.pi/agent/auth.json` | allow           | ask                       | reject             |

Two findings that change the design defaults:

1. Bare `read` surface is not a policy check: it returned `allow` for `.env`; only `path`/`path_read` deny. Attachments must query the directional path surfaces, classified by cwd containment.
2. `/tmp/*` allow is shadowed in effective policy. The global scope (`pi/extensions/pi-permission-system/config.json`) allows `/tmp/*`, but the project scope (`.pi/extensions/pi-permission-system/config.json`) sets `external_directory: {"*": ask, …}` and composes later, so last-match-wins yields `ask` for `/tmp` (measured in the main checkout and in a worktree). Under fail-closed parity, scratch files must live inside the working tree unless that shadow is fixed; fixing it also stops `/tmp` read prompts in root sessions. Resolution: the project catch-all was removed rather than duplicating the allow at project scope, so the global scope owns `/tmp/*: allow`, project scope keeps only workspace-specific allows (the mise-installs path), and unmatched external paths still resolve `ask` via the global catch-all (verified live in both directions).

## Open questions

1. Scratch location: RESOLVED. The project-scope shadow was fixed by removing the project `external_directory` catch-all from `.pi/extensions/pi-permission-system/config.json` (leaving only the mise-installs allow), so the global scope's `/tmp/*: allow` applies; re-probing confirmed `/tmp/advisor.patch` resolves `external_directory_read=allow` and a home-directory file still resolves `ask`. One measured caveat the implementation must keep: a `/tmp` symlink to `~/.pi/agent/auth.json` resolves `allow` on its lexical path, so the receiver's realpath-before-check order is load-bearing (canonical target resolves `ask` and rejects).
2. `agentName` argument: per-agent policy resolution reads `pi/agents/` and `<cwd>/.pi/agents/`, not workspace-root `agents/`, so it is likely inert for current definitions. Pass the definition name anyway; confirm no behavior change.
3. Image support: delivery works mechanically, but whether target models accept images is per-model. Out of scope for the advisor use case; keep the mapping so image-capable definitions can use it later.
4. Windows paths in `file://` URLs: pane and caller are the same machine; use `pathToFileURL`/`fileURLToPath` helpers and do not hand-roll.

## Implementation checklist (after acceptance)

- [ ] `client.ts`: `userTextMessage` gains optional attachments → `url` parts
- [ ] `agent-tools.ts`: `attachments` param, path resolution, existence fail-fast
- [ ] `executor.ts`: part extraction (text + `url` file parts; reject `raw`/`data`)
- [ ] `agent-receiver.ts`: materialization (realpath, policy check fail-closed, caps, binary reject) and content-array dispatch
- [ ] `job-engine.ts`: `submit`/`dispatch` carry content array; text still required
- [ ] Tests: probe matrix above as regression fixtures; symlink escape; missing service fails closed; oversize rejects; image vs text mapping; missing path fails before task creation
- [ ] Docs: update advisor/reviewer guidance to attach scratch context files instead of naming them for `read`
