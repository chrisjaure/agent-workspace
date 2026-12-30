# 0022. Derive extension inventory and tool activations from Pi itself

Status: accepted Date: (pending merge, PR #62)

Provenance: 01a2c3c1-a4d5-71ab-8450-847de0ab851c

## Context

The concept map derived its extension inventory by scanning extension source text with regular expressions, and runtime tool activations (a command or event switching on a tool that starts inactive) from a hand-maintained table. Both mechanisms fail silently: a fixture stress test showed registrations written in any non-canonical shape (different quoting, key order, or indirection) vanish from the map with no error, and on the real workspace the hand table captured 3 of the 6 actual activation paths, missing session-start rehydration and inbound-message delivery. When activation paths are missed, the map omits them while reporting success. See [PR #62](https://github.com/chrisjaure/agent-workspace/pull/62).

## Decision

The concept map's extension and skill inventory is whatever Pi's own resource discovery loads for the workspace, under hermetic configuration (in-memory settings, no package installs, project trust denied, registration-gating agent environment variables scrubbed). Runtime activations are discovered by static semantic analysis of extension source rather than maintained by hand, and unresolved activation sources, unknown directions, activator helpers with no literal tool names, uncovered conditional tools, and load failures fail the build instead of degrading the map silently. Live server state (what MCP servers actually expose once connected) is an opt-in overlay on top of the declared baseline, never part of the default verified build.

## Alternatives considered

- Keep regex scanning and the hand table, patched case by case: rejected because each miss is silent and the table rots with every rename.
- Snapshot the compiled context from inside a running session via a custom extension: rejected because the loader yields the same inventory truth headlessly, and no live session exists in the build/verify path; activation triggers (which command or event flips a tool on) are not observable from a single live snapshot anyway.
- Make the live overlay the default: rejected because it spawns server processes and touches the network, making the verified build non-deterministic and slow.

## Consequences

Building the map now executes extension registration code in-process with the caller's environment, cwd, and filesystem access, minus the scrubbed registration gates. The opt-in live mode goes further: it binds the workspace's extensions in a throwaway session and runs their session-start handlers, so it should only run against workspaces whose extensions are trusted to start. The analyzer's limits (registration receiver must be literally named `pi`, tool names and activation flags must be literals, cross-file wiring must be locally defined) bound what it can see: shapes outside them that produce residual sources, unknown directions, literal-free activators, or uncovered conditional tools break the build until the analyzer learns them. Known blind spots remain accepted limits: helpers imported from elsewhere and passed as callbacks are not wired, and a non-literal direct activation list drops silently unless it leaves a conditional tool uncovered. Package-provided extensions stay out of the inventory; only locally discovered extensions are mapped. A connected server that exposes zero tools is reported as unconnected, since connectedness is judged by visible tools. Reversal trigger: if extension factories become unsafe to execute in a build context, fall back to analysis-only discovery and accept its blind spots explicitly.
