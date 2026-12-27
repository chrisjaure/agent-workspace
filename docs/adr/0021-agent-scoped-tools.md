# 0021. Agent-scoped tools load from the definition folder

Status: accepted Date: 2026-12-26 (PR #51)

Provenance: 01a2b300-4181-73de-8a61-f55821dcaa46

## Context

Per-agent definition folders bundle private skills that always load for that agent (ADR 0016), but every other capability beyond built-in tools and MCP servers had to be registered globally for all sessions or bought with a broad built-in tool. The first concrete need is a read-only research agent that can persist its report to a contained, project-local location without receiving general file-write access. ADR 0003 requires definitions to carry their tools explicitly; the current delegation contract defines present-but-empty tool scoping as no tools. Folder-carried tools must compose with both instead of silently replacing either.

## Decision

A definition may bundle scoped tool modules in a per-agent tools folder beside its private skills. Presence in that folder is the declaration: no frontmatter field opts in or out.

- Scoped tools load for sessions compiled from that definition in both launch forms, and only those sessions. The private-folder composition rule from ADR 0016 extends to them: definition scoping selects non-private tools, while scoped tools always load in addition. Present-but-empty subagent tool scoping therefore means no non-private tools when scoped tools exist in the folder, and literal no tools when the scoped-tool set is empty. The attended root form stays unrestricted (ADR 0020) and gains scoped tools without an allowlist.
- The filename stem of a scoped tool module is its registered tool name. The compiler owns stem validation because it builds the tool selection: invalid forms and reserved names (built-ins, excluded tools, retired tools, server-pattern forms) fail the launch permanently. Names must also be unique against global extensions; that collision class cannot be enumerated at compile time.
- Scoped tools are executable code carried by the definition folder and are trusted exactly like other workspace-owned extensions and harness overrides. Each tool enforces its own containment and permission promises; the folder grants availability, not safety. A reused session keeps its launch-time tools, matching private skills and definitions generally: only a fresh launch picks up edits.

This supersedes ADR 0003's explicit-tools point only insofar as definitions may now also carry implicit folder-scoped tools. The rest of that decision stands.

## Alternatives considered

- Require scoped tools to be named in the definition's tool scoping: rejected. It breaks the additive private-folder rule, and the root form ignores that scoping, so availability would differ by launch form for the same folder.
- Let the tools folder replace tool scoping as the allowlist: rejected. Agents still need built-in and server tool selection composed with their private capabilities, and an allowlist on the root form contradicts ADR 0020.
- Register capabilities globally and gate them per session: rejected. Availability would hinge on runtime filtering invisible in the definition, and one agent's capability could leak into unrelated sessions.
- Grant the broad built-in write tool for contained persistence: rejected for the motivating need. The capability granted (any file) far exceeds the capability wanted (one confined report location), and containment belongs inside the tool.
- Add a frontmatter denylist or opt-out for scoped tools: rejected as pre-building. No per-delegation denial need exists yet; the reversal trigger below names when to reconsider.

## Consequences

- Safety shifts from definition scoping to scoped tool implementations. A carelessly written scoped tool can defeat a read-only definition's intent, so scoped tools are reviewed as extensions, not as configuration. Permission policy still gates calls by tool name as it does for other tools.
- The empty-list rule gains one documented carve-out stated in the guide: empty means no non-private tools. Agents with no scoped tool modules (including an empty tools folder) keep the literal meaning.
- Revisit this decision if a concrete need appears to deny a scoped tool for a particular delegation, if several agents need a shared scoped-tool library, or if always-on scoped capability causes observed misbehavior. Options then are an explicit opt-out field or a shared-library decision superseding this one.
