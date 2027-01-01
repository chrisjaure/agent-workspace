---
tags:
  - todo-index
---

# Todos

Open task list for this repo. Status lives here, not in git: flipping status is a page edit; when done, flip `status` to `done`, add a `resolved` date, and keep the page (see [[Protocol]]). Bodies are human-written; UUIDs are never reused, so references stay unambiguous after removal.

## Overview

${todoChart()}

## Open

${query[[from p = index.pages("todo") where p.status == "open" order by p.opened select {Todo = markdown.link(p), Title = p.title, Status = p.status, Opened = p.opened}]]}

## Done

Seeded from `TODO.md` git history (entries removed when resolved). ${query[[from p = index.pages("todo") where p.status == "done" order by p.resolved desc select {Todo = markdown.link(p), Title = p.title, Resolved = p.resolved}]]}
