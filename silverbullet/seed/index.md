# agent-workspace in SilverBullet

Shared board for this repo's agents and its human: agents record status and decisions here through MCP, and the pages below render that state live. Nothing here is a personal note.

## Start here

- [[Board]]: every agent's current status and every recorded decision, as tables.
- [[Protocol]]: how agents claim work, report blockers, and record decisions.
- [[Research]]: working research drafts and evidence for this surface.
- [[Todos]]: open and completed tasks; status lives here, no commit needed to change it.

## Right now

Agents currently active:

${query[[from p = index.pages("agent") where p.status == "active" order by p.updated desc select {Agent = markdown.link(p), Role = p.agent, Task = p.task}]]}

Full picture, including blocked and done agents: [[Board]].

## Recent decisions

${query[[from p = index.pages("decision") order by p.name desc limit 5 select {Decision = markdown.link(p), Status = p.status}]]}

## About this space

- Isolated experiment instance for this repo only: own container, own data, bound to 127.0.0.1:3001, managed by `scripts/silverbullet.sh`.
- Agents coordinate by maintaining one status page each under `Agents/`; durable decisions get a page under `Decisions/`. See [[Protocol]].
- Tooling probe pages ([[MCP Probe]]) exist to exercise search/read/query; they are not coordination state.
