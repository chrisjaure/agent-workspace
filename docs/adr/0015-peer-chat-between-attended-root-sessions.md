# 0015. Peer chat between attended root sessions over A2A

Status: accepted Date: 2026-12-23 PR #36

Provenance: 01a2a10d-cdca-7694-9841-1e35d9fdafd4

## Context

[ADR 0013](0013-private-local-wire-for-subagent-delegation.md) kept local subagent dispatch on a private wire and reserved A2A for external agent-to-agent communication. Between launched subagents and foreign frameworks sits a third case that reservation did not name: two independently running, human-attended root sessions in this workspace that a human wants in live conversation with each other. The peer-chat experiment (landed in `experiments/` by PR #34, live-tested in real panes) proved that shape works; it was not shippable as-is (no depth gating, tmpdir roster shared with any local process, a custom config file, no in-repo tests, experiment identity strings).

[ADR 0003](0003-agent-primitive-shape.md) rejects a human-facing picker, manual launch, and attended persistent persona panes, but those rejections concerned _launching_ subagent instances. Inviting an already-running root session opens nothing new, launches nothing, and keeps the human present in both panes, so promotion extends ADR 0003 rather than reopening it. Separately, the upward subagent-to-caller channel remains deferred under [ADR 0014](0014-bounded-harvesting-and-question-as-message.md) (questions ride reply text); peer chat must neither depend on that decision nor silently settle it.

## Decision

Peer chat ships as `pi/extensions/peer-chat/`, an auto-discovered extension serving attended root sessions only, and ADR 0013's reserved A2A channel is clarified to include those sessions. ADR 0013 is not edited, and ADR 0014 is preserved unchanged.

- **Roots only.** The factory registers nothing in a launched subagent pane (local-wire env present, or depth 1, matching the launcher's own gate). The peer extension imports nothing from `pi/extensions/subagents/` and implements no upward channel: subagents never peer sideways or down, and question-in-reply-text remains the interim upward semantics.
- **Default inert, human-gated.** In a root session peer chat holds no listener socket, writes no discovery record, scans no roster, and keeps `peer_send` inactive until a human opts in: `/peer-inbox`, `/invite`, or the startup default (`--peer-inbox` flag over settings `peerChat.inbox` over off, read via `getSettings()` with no manual trust check). Starts between peers are bounded by the mirror grant ledger: `/invite` mints the first grant, replies-mode refusals are visible, `/kick` cuts both directions until a human re-invites, and a loop guard caps consecutive peer-woken turns behind the grants.
- **SessionId-keyed identity.** Ledgers and kicks key on sessionId; display labels resolve from live discovery records (claimed labels only as fallback when no live entry resolves), and identity-less messages are refused. Labels are the session `/name` verbatim (cwd-tail fallback), rewritten live on rename. Ambiguous labels are refused by the typed human commands and by `peer_send`; the picker resolves by position.
- **Local discovery, same-uid trust.** Live sessions announce 0600 JSON records in a 0700 machine-wide state dir (`agent-workspace/peers` under the XDG state base), pruned by pid death. The trust boundary is the local uid: tokens are readable by same-uid processes and sessionIds can be claimed, so binding stops spoofing and ledger splitting without pretending to authenticate. The AgentCard stays unauthenticated and declares no security schemes while RPC requires the bearer token; that gap is recorded as a limitation, not advertised as interop.
- **Disjoint ports with bind-retry.** The peer listener binds by direct retry across its own default range, disjoint from the launcher's, and stamps the AgentCard URL with the port that actually bound, so peer and launcher panes can never mistake each other's listeners.

## Alternatives considered

- Keep peer chat experiment-only (`pi -e` loading): rejected; the shape is proven and the hardening (gating, identity, tests, docs) only pays off as a shipped extension.
- Carry root-to-root chat over the private local wire instead of A2A: rejected; that wire is caller-owned job dispatch between a root and its own launches, and independent attended sessions are exactly the peer case ADR 0013 reserves A2A for. Stretching the wire would re-couple peer semantics to job states.
- Cross-machine discovery or a URL invite form now: deferred until an external peer actually exists; local state-dir discovery covers the attended same-machine case, and the URL form can arrive with the first real external peer.
- Advertise bearer security on the AgentCard now: deferred with the interop scope above; documenting the gap is preferred to half-claiming a boundary the same-uid roster cannot enforce.
- Shared XDG resolver imported from `subagents/registry.ts`: amended during review; the peer extension resolves the state base locally because extensions do not import each other.

## Consequences

- Extends ADR 0003 (root-to-root invite is not launch), clarifies ADR 0013's boundary in this record rather than by editing it, and leaves ADR 0014 untouched; the upward channel stays a separate, still-open slice.
- Accepted limitations (same-uid boundary, unauthenticated card, mirror ledgers resetting on restart/reload, ack meaning queued-only, notice bypass) live in the [architecture peer-chat limitations](../architecture.md#known-limitations) list, which is the living owner; this record does not restate them.
- A fresh extension instance on `/reload` reapplies the startup default and resets ledgers, kicks, and in-session opt-in, matching the auto-approve precedent: the settings file is the durable opt-in.
- Reversal triggers: an external peer arrives needing discovery or authentication beyond the same-uid roster; wrong-recipient or kick-evasion failures observed despite sessionId binding and ambiguity refusals; or the upward-channel design landing and redrawing the root/subagent messaging boundary.
