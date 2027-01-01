---
name: memory-use
description: "Uses a shared memory surface (SilverBullet or similar MCP-backed space) effectively: finding the right pages, reading before editing, respecting project folders and write grants, and leaving derived views to their queries. Use when reading or writing coordination pages in such a space, marking work done there, or drafting page text for another pane to write, even if the user does not name the surface."
disable-model-invocation: false
---

# memory-use

Posture: a memory page steers later agents who were not in this session. The failure mode is writing the wrong page, overwriting unseen work, or letting unmarked proposals read as settled fact. What to record (evidence shape, proposals, completion, corrections) is the surface's own protocol, stated on its protocol page where it has one; this skill covers using the surface itself.

## Discover

- The skill applies only when a memory surface is actually accessible. Discover the server, space name, and tools through the help output your harness exposes where granted, or local instructions (repo docs or config) where it is not; do not assume names.
- Before creating a page, search the space: the page you need may already exist under a project folder. Duplicate pages split the record.

## Bindings

- One space may serve many projects. Your project is the repo in the working directory. Pages you write for your project go under `Projects/<project>/` in the space, unless the surface's protocol designates root pages for that kind of page (agent status pages, the shared protocol, the cross-project board). Project name defaults to the repo directory basename unless an existing project folder or local rules establish another name; treat the basename as a fallback, and if the name is ambiguous, ask or report the gap instead of guessing. This layout applies where the surface uses project folders; on a surface with a different layout, follow that layout instead of inventing folders.
- Shared root pages (protocol, index, cross-project board) belong to no single project: do not rewrite them for project needs, and amend them only through their own stated process. Link freely across projects.
- Follow the surface's protocol page and the project's local rules where they exist (page fields, status vocabularies, completion record, agent status conventions). They override habits formed elsewhere.

## Reading and editing

- Read a page before editing it. Where tools expose a revision, edit against the revision you read; if the page changed since, re-read and merge, never overwrite unseen work.
- After writing, expect index lag: search and existence checks can trail the write. Verify by reading the page back.
- Frontmatter links use the quoted wikilink form (`parent: "[[Projects/<project>/Todos/<task>]]"`); the unquoted form does not render as a link.
- Keep bodies short; link evidence instead of pasting logs.

## Writers and views

- Authority follows grants, not role names. Write-capable panes write only their own delegated slice or page. Read-only panes return text; the delegating session transcribes it verbatim or clearly quoted, attributed with role and date, and consolidates shared pages.
- Derived views (boards, indexes, charts) are machine-rendered from page fields: never hand-edit them. Change the leaf pages they query instead.

## Proposals (mechanics only)

- How proposals are marked and handled (heading, status line, what happens on signoff or rejection) is the protocol page's contract; follow it exactly. Proposed text outside a marked Proposal section reads as settled fact to later readers and queries.

## Gotchas

- Reused agent panes keep the instructions they launched with; re-read this skill (and the surface's protocol page) after compaction or before batch completions.

## Troubleshooting

- Surface unreachable: note it and proceed without writing there.
- Surface lacks expected pages: report the gap; do not improvise replacement canonical pages. Creating your own project's pages under its folder is normal work, not improvisation.
