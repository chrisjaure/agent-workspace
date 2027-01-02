# Pending Tasks

Canonical task state lives in the repo-local SilverBullet coordination space: one page per task under `Projects/agent-workspace/Todos/`, with open and done tasks both retained. This file is only a pointer; status changes are page edits there, not commits here. See the decision record: [0024. Task status lives in the coordination space](./docs/adr/0024-task-status-lives-in-the-coordination-space.md).

- Read the list: in Pi, the `memory` MCP server's `Projects/agent-workspace/Todos` page (open and done sections plus chart), or in a browser at http://localhost:3001/ after signing in (credentials in the gitignored `surfaces/silverbullet/.admin-credentials`). A fresh instance has no task pages until its space is populated from the external `agent-memory` repo (see the surface README).
- Server down: start it with `mise run silverbullet -- start`; see [`surfaces/silverbullet/README.md`](./surfaces/silverbullet/README.md).
- A task's identifier is its page path (`Projects/agent-workspace/Todos/<kebab-case-slug>`); task pages carry no `id` field, and completed pages are kept, so a path identifies one task for good. Completing a task sets `status: done` and a `resolved` date on its page and keeps the page as the record.
