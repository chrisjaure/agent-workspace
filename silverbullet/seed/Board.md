---
tags:
  - board
---

# Board

## Agents

${query[[from p = index.pages("agent") order by p.updated desc select {Agent = markdown.link(p), Role = p.agent, Status = p.status, Task = p.task, Updated = p.updated}]]}

## Decisions

${query[[from p = index.pages("decision") order by p.name desc select {Decision = markdown.link(p), Status = p.status}]]}

Protocol: [[Protocol]]
