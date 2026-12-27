# Connect Pi to a SilverBullet knowledge space

Why connect Pi to SilverBullet? It provides two valuable things:

1. A shared knowledge space for you and the root agent
2. A malleable surface the root agent can use to present rich information to you

This workspace does not include a SilverBullet server. In this workspace's terms, a SilverBullet space is a candidate [Surface](../glossary.md) (where work and tailoring happen), not yet adopted here; connecting Pi to your own server does not change that. You run [SilverBullet](https://silverbullet.md/) yourself, and Pi talks to it using SilverBullet's built-in connection for outside programs (`/.mcp`, turned off in SilverBullet by default; see the [SilverBullet MCP docs](https://docs.silverbullet.md/Integrations/MCP) to turn it on and approve access).

Follow this guide to connect a SilverBullet server that already has MCP access configured.

## 1. Add your server's address to Pi's config

In [`pi/mcp.json`](../../pi/mcp.json), add an entry like this, with your own server's address:

```json
"silverbullet": {
  "url": "http://localhost:3000/.mcp",
  "description": "Shared SilverBullet knowledge space: read, search, and record knowledge for you and the agent."
}
```

Keep the name `silverbullet` exactly: your sign-in is saved under that name plus the address, and the per-subagent grants in step 3 use the name too.

Two things worth knowing:

- Pi does not list this server's tools among the agent's everyday tools. The agent looks them up only when a task needs the knowledge space, so this costs almost no space in the agent's instructions. A server that is enabled but unreachable shows up as a failed server in those instructions, so use an address for a server you actually keep running, or set `"enabled": false` (keep the `url` line) to park the entry on a machine where you are not signed in.
- After editing this file by hand, run `/reload` in Pi (or start a new session) for the change to take effect.

Adding the entry alone does not sign you in. Pi will report the new server as needing sign-in until you complete step 2, so do that right after the reload, before expecting the agent to reach the knowledge space.

## 2. Sign in once

In Pi, run `/mcp login silverbullet` (or `pi mcp login silverbullet` in a terminal; the terminal form also works with no Pi session open). The `/mcp` menu shows the same sign-in option for a server that needs it. A browser window asks you to approve Pi's access to your knowledge space (SilverBullet calls it a "space"). That approval is the account setup; there is no user to create inside this workspace.

Your sign-in is saved in `pi/mcp-auth.json`. That file is already ignored by git, so it never gets committed: never copy tokens from it into tracked files. Pi renews the sign-in on its own while the approval stays valid; if you revoke it, the server shows as needing sign-in until you run the login command again.

Check that it worked with `pi mcp list` in a terminal: your server should show as connected and you should see available tools.

## 3. Optional: let a subagent read the knowledge space

Your root agent (the main agent you talk to) needs no extra rules. With the default permissions, Pi asks you before each write, edit, or `lua` action, so the root agent can record knowledge with your approval each time. [Auto-approve](pi-permissions.md) answers those questions for you instead, if you turn it on.

By default, subagents cannot reach the knowledge space at all. To let one read it, change that subagent's own [agent definition](../glossary.md). Open `agents/<name>/AGENT.md` and add this list under `subagent.tools`:

- `read`: the normal file-reading tool the subagent already uses.
- `codemode`: lets the subagent run small scripts that call the server's tools. The server's tools are reached this way by default; they are not listed as everyday tools.
- `mcp__silverbullet__read` and `mcp__silverbullet__search`: Pi's names for the server's `read` and `search` tools (`mcp__<server>__<tool>`).

```yaml
subagent:
  tools: [read, codemode, mcp__silverbullet__read, mcp__silverbullet__search]
```

Naming only the reading tools means the writing ones, such as `write`, are not there for this subagent to call at all.

One thing to know: you may also put `silverbullet` in the definition's `subagent.mcp` list next to these names. On its own, that list means “all of this server's tools”. Here the named tools win over that broader grant: this subagent still gets only `read` and `search`. The server must still be listed and turned on in `pi/mcp.json` (step 1); the definition list only limits what this subagent gets.

Use `/mcp` in Pi to see the tool names your server actually offers; they can differ between SilverBullet versions. Treat `lua` as a writing tool: it runs little SilverBullet programs, and those can change things, not just search.

The change applies the next time you start that subagent. This only applies when another agent starts it as a subagent. If you start the same definition yourself with `bench agent <name>`, it runs as a main agent and these limits do not apply. See [creating subagent definitions](./creating-agents.md) for the definition format.

## Malleability scorecard

| Customization | Where/how | Takes effect | Reload/restart? |
| --- | --- | --- | --- |
| Connect Pi to your SilverBullet knowledge space | `silverbullet` entry in `pi/mcp.json`, then `/mcp login silverbullet` to approve access in a browser | The next Pi session, or right away when you sign in inside a running session | `/reload` after hand-editing `pi/mcp.json` |
| Use a different server, or park the connection | Change `url`, or add `"enabled": false` (keep `url`), in `pi/mcp.json` | Sessions started after the change; the `/mcp` menu edits this same file when you toggle the server there | `/reload` |
| Let one subagent read the knowledge space (optional) | `codemode` plus exact `mcp__silverbullet__read` / `mcp__silverbullet__search` entries in that subagent's `subagent.tools` (`agents/<name>/AGENT.md`), and no `subagent.mcp` grant for `silverbullet`; subagents without the entries get no access, and the root agent is unaffected | That subagent's next fresh launch | No reload; fresh subagent launch |
| Remove the connection entirely | Delete the `silverbullet` entry from `pi/mcp.json`; optionally delete your sign-in from the gitignored `pi/mcp-auth.json` | The server stops connecting from the next session | `/reload` |
