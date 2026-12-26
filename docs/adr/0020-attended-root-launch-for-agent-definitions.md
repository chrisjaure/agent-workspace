# 0020. Attended root launch for agent definitions

Status: accepted Date: 2026-12-26 (PR #49)

Provenance: 01a2b300-4181-73de-8a61-f55821dcaa46

## Context

An agent definition could only be run by delegating to it from a root session. A human who wanted to chat directly with, say, the architect or researcher as a resident specialist had to re-specify the setup by hand or talk through the main session. ADR 0003 recorded this as a deliberate boundary: agents are launched only by agent callers, with no manual-launch entry point.

## Decision

Definitions gain a second launch form alongside the subagent form: a human launches one from a terminal as an attended peer root session (`bench agent <name>`), using the same definition compiler with an explicit root mode. This supersedes ADR 0003's no-manual-launch and no-picker points for human terminal launches; the rest of that decision stands.

- The root form carries the definition's model, thinking level, skills (including private skills), and harness overrides. It does not carry the subagent form's tool restrictions: there is no tool allowlist, no excluded tools, and no MCP restriction, and the per-definition turn cap is not enforced. The premise is that an attended session's guardrails are the human present and the permission system, not a definition written for unattended delegation panes.
- Peer contact is enabled at startup (`replies` inbox), but first contact still requires the human invitation ritual; launching grants nothing automatically.
- Agents are denied the launch command by name. Permission policy denies `bench agent` invocations, with a stated reason, inside every Pi session, root or subagent. Other spellings (absolute paths, invoking Pi directly) are not covered by the deny and fall through to the default permission prompt, where a human decides. The human's terminal is outside Pi and unaffected. There is no depth check inside the launch command itself; the named denial is the mechanism.

## Alternatives considered

- Carry the definition's tool allowlist into the root form (with peer tools appended so they stay registered): rejected. Restricting an attended session contradicts the purpose of launching it; the allowlist fields exist to scope unattended panes. Attended root sessions are fully unrestricted instead.
- Add a root-specific restriction field to definitions: rejected as pre-building. No concrete need exists yet; the revisit trigger below names when to reconsider.
- Cap root turns the way subagent turns are capped: rejected. An attended conversation has no unattended runaway to bound; the human watches it live.
- Gate launching on session depth inside the command: rejected in favor of the permission deny, which applies uniformly to all Pi sessions and fails with a named reason at the policy layer.
- Auto-grant peer contact at launch: rejected. First contact stays a human ritual, as it is for peer chat generally.

## Consequences

- A read-only definition launched as a root can still delegate to a write-capable worker and use any tool. That is accepted: the definition's restrictions scope only its subagent form. Revisit this decision if concrete misbehavior is attributable to the extra tools (a read-only role editing unprompted, an advisor-shaped root delegating instead of answering, a researcher bypassing purpose-built search with weaker generic tools), or if the unrestricted surface keeps surprising. Options then are restoring a definition allowlist for roots or adding a root-specific restriction field.
- The named permission deny is the only outright barrier between an agent and launching attended roots, and it covers the command by name only. It lives in policy configuration that applies to every session; weakening it, or treating it as covering other spellings, reopens the question this decision closed.
