# Connect Pi to a SilverBullet knowledge space

Why connect Pi to SilverBullet? It provides two valuable things:

1. A shared knowledge space for you and the root agent
2. A malleable surface the root agent can use to present rich information to you

This workspace bundles a SilverBullet server for exactly that: the repo-local `memory` instance on port 3001 serves the coordination space (agent status, decision records, tasks) and is documented with the surface itself in [`surfaces/silverbullet`](../../surfaces/silverbullet/README.md). That is the quickest path, and it is the primary path in this guide: the server entry is already in Pi's config, so connecting means starting the server and signing in. Using your own server instead is a variant within step 1; steps 2 and 3 then use your entry's name wherever this guide says `memory`.

In this workspace's terms, a SilverBullet space is a candidate [Surface](../glossary.md) (where work and tailoring happen). The bundled instance is adopted as this repo's coordination surface and as its knowledge surface: agents record workspace knowledge (tasks, decisions, working research state) as pages here, and rendered Boards and lists present it back in the GUI. A separate personal-notes corpus outside this workspace remains out of scope. Pi talks to either server using SilverBullet's built-in connection for outside programs (`/.mcp`, turned off in SilverBullet by default; see the [SilverBullet MCP docs](https://docs.silverbullet.md/Integrations/MCP) to turn it on and approve access). The bundled instance's lifecycle script turns MCP on during first-boot setup.

## 1. Start the server

### Bundled instance (primary path)

The `memory` entry is already in [`pi/mcp.json`](../../pi/mcp.json), pointing at `http://localhost:3001/.mcp`. Start the server:

```bash
mise run silverbullet -- start
```

That creates the container on first run (manual lifecycle, no restart policy: it runs only while started) and enables MCP. Pi does not list this server's tools among the agent's everyday tools; the agent looks them up only when a task needs the space, so this costs almost no space in the agent's instructions. A server that is enabled but unreachable shows up as a failed server in those instructions, so start it before expecting a session to reach it.

### Your own server (variant)

You run [SilverBullet](https://silverbullet.md/) yourself and add an entry like this to `pi/mcp.json`, with your own server's address:

```json
"silverbullet": {
  "url": "http://localhost:3000/.mcp",
  "description": "Shared SilverBullet knowledge space: read, search, and record knowledge for you and the agent."
}
```

Keep the name stable: your sign-in is saved under that name plus the address, and the per-subagent grants in step 3 use the name too. Turn MCP on in your server (see the SilverBullet MCP docs linked above), and use an address for a server you actually keep running, or set `"enabled": false` (keep the `url` line) to park the entry on a machine where you are not signed in. After editing `pi/mcp.json` by hand, run `/reload` in Pi (or start a new session) for the change to take effect.

## 2. Sign in once

In Pi, run `/mcp login memory` for the bundled instance (or your own entry's name; the terminal form `pi mcp login <name>` also works with no Pi session open). The `/mcp` menu shows the same sign-in option for a server that needs it. A browser window asks you to approve Pi's access to the space (SilverBullet calls it a "space"). That approval is the account setup.

Your sign-in is saved in `pi/mcp-auth.json`. That file is already ignored by git, so it never gets committed: never copy tokens from it into tracked files. Pi renews the sign-in on its own while the approval stays valid; if you revoke it, the server shows as needing sign-in until you run the login command again.

Check that it worked with `pi mcp list` in a terminal: your server should show as connected and you should see available tools.

Adding the entry alone does not sign you in. Pi reports a new server as needing sign-in until you complete this step, so do it right after starting the server, before expecting the agent to reach the space.

## 3. Let subagents reach the space

Your root agent (the main agent you talk to) needs no extra rules. With the default permissions, Pi asks you before a `codemode` call runs, so the root agent records knowledge with your approval each time it reaches the server that way. [Auto-approve](pi-permissions.md) answers those questions for you instead, if you turn it on.

By default, subagents cannot reach the space at all: a server is reachable only when the definition names it in `subagent.mcp`, and an absent or empty `mcp` list disables MCP entirely, so listing `codemode` alone grants no server. Two patterns grant access; both need `codemode` in the subagent's `subagent.tools`, which lets the subagent run small scripts that call the server's tools. The server's tools are reached this way by default; they are not listed as everyday tools. Use `/mcp` in Pi to see the tool names your server actually offers; they can differ between SilverBullet versions. Treat `lua` as a writing tool: it runs little SilverBullet programs, and those can change things, not just search.

**Pattern A: grant the server (all tools).** List the server name in the definition's `subagent.mcp`. The subagent can then call every tool the server offers, including writing ones. This is the simple pattern, and the one this workspace uses for its writing role:

```yaml
subagent:
  tools: [read, codemode]
  mcp: [memory]
```

**Pattern B: narrow to named tools (read-only).** Keep the server in `subagent.mcp` so the subagent gets `codemode` access at all, and additionally name only the reading tools in `subagent.tools`. The named tools are then the only ones this subagent can call; the writing ones, such as `write`, are not there for it to call at all. This is the pattern this workspace uses for its read-only roles:

```yaml
subagent:
  tools: [read, codemode, mcp__memory__read, mcp__memory__search]
  mcp: [memory]
```

Calling the tools: a subagent pane reaches the server through `codemode` scripts. The reading tools take a `space` parameter naming the space to search or read; for the bundled instance that name is `agent-workspace`. The tools' own descriptions point at `help` for the list of spaces, but read-only grants (Pattern B) do not include `help`, so pass the bundled name directly. A writing role (Pattern A) keeps the full grant and can call `help` first.

One thing to know: a definition whose `subagent.mcp` list is absent or empty gets no `codemode` tool at all, so neither pattern works until the server is listed. The server must also still be listed and turned on in `pi/mcp.json` (step 1); the definition list only controls what this subagent gets.

The change applies the next time you start that subagent. This only applies when another agent starts it as a subagent. If you start the same definition yourself with `bench agent <name>`, it runs as a main agent and these limits do not apply. See [creating subagent definitions](./creating-agents.md) for the definition format.

## Malleability scorecard

| Customization | Where/how | Takes effect | Reload/restart? |
| --- | --- | --- | --- |
| Use the bundled coordination space | `memory` entry already in `pi/mcp.json`; `mise run silverbullet -- start`, then `/mcp login memory` | The next Pi session, or right away when you sign in inside a running session | Start the server; no reload needed for the existing entry |
| Connect your own SilverBullet server | Add your entry to `pi/mcp.json`, turn MCP on in your server, then `/mcp login <name>` | The next Pi session, or right away when you sign in inside a running session | `/reload` after hand-editing `pi/mcp.json` |
| Use a different server, or park the connection | Change `url`, or add `"enabled": false` (keep `url`), in `pi/mcp.json` | Sessions started after the change; the `/mcp` menu edits this same file when you toggle the server there | `/reload` |
| Let a subagent reach the space: all tools | `codemode` in `subagent.tools`, server name in `subagent.mcp` (`agents/<name>/AGENT.md`); subagents without the listing get no access, and the root agent is unaffected | That subagent's next fresh launch | No reload; fresh subagent launch |
| Let a read-only subagent reach the space | Pattern B: server name in `subagent.mcp` plus `mcp__<server>__read` / `mcp__<server>__search` in `subagent.tools`; only those of the server's tools are callable | That subagent's next fresh launch | No reload; fresh subagent launch |
| Remove the bundled surface | Stop the server (`mise run silverbullet -- stop`), drop the `memory` entry from `pi/mcp.json`, and remove its sign-in from the gitignored `pi/mcp-auth.json` | The server stops connecting from the next session | `/reload` |
| Remove your own connection entirely | Delete your entry from `pi/mcp.json`; optionally delete your sign-in from the gitignored `pi/mcp-auth.json` | The server stops connecting from the next session | `/reload` |
