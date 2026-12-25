# Research

Discrete research and POC artifacts: investigations whose findings are meant to be read as a dated record, not maintained as current truth. Living references (terms, architecture, scores, personas) stay in [`docs/`](../) and link here when they cite a specific investigation.

Resolved research is not kept in the tree. Once its decisions have graduated to [decision records](../adr/README.md), committed follow-ups to `TODO.md`, and accepted constraints to architecture's known-limitations list, the file is deleted and stays reachable here: each archived entry links to the last commit that contained it. From a local clone, `git log --all --oneline -- docs/research/<file>` finds the same history. Finding archived research should take deliberate effort; keeping it beside current truth invites readers to treat dated findings as live contracts.

## Active

Still linked from open TODOs; archives when they resolve.

- [Malleable knowledge surface](knowledge-surface.md): prior art, confirmed use cases and constraints, and a bounded verdict that a GUI over plain Markdown files is needed beyond the terminal (SilverBullet as observed candidate in the maintainer's external notes). Adoption into this workspace is not done. Linked from open TODO `e8c53b30`.
- [gh-aw research outcomes](gh-aw-research.md): whether `gh aw` can drive Pi as a workflows engine for dependency bumps, and the credential-route blocker for this workspace's models. Linked from open TODO `66a9f309`.
- [gh aw research: process and pitfalls](gh-aw-research-process.md): how that research was conducted, where it nearly went wrong, and the requirements it derives for a future researcher subagent. Linked from open TODO `66a9f309`.
- [Peer agents over A2A](peer-agents-a2a.md): the greenfield `/invite` peer-chat experiment and its manual-test findings, the initiator-determines-synchrony use-case split, the harvesting-removal evaluation and framework precedents, Pi Roam's agent-to-agent plugin as prior art (network/inbox permissions, reply-grant loop bound, bounded `answer` pull), and the convergence boundaries and open decisions for promotion. No open TODO links it yet.
- [Agent-to-agent use cases and control loops](agent-to-agent-use-cases.md): inventory of the workspace's A2A mechanisms (subagents, peer chat, session search, skills/instructions, git/checks), external coordination patterns, ranked use cases with example triggers, and a HumanLayer-style context-engineering and control-loop mapping. No open TODO links it yet.
- [Review signal extractor experiment](review-signal-extractor.md): deterministic Layer 0 diff signals (`scripts/review-signals.ts`) smoke-calibrated against Jev 1.16 tier/lane classification on six historical commits, the signal bugs the corpus caught, and the adopted floor/model merge rule (`scripts/review-merge.ts`). No open TODO links it yet.
- [Review triage end-to-end run log](review-triage-e2e-run.md): CP1–CP5 good-enough pipeline run (extractor v2, diff packing, jev-1.16 classify, merge guardrails) over the six-commit corpus with per-commit decisions and costs.

## Archived

Deleted from the tree; content lives at the linked commit.

- [Agent primitive POC](https://github.com/chrisjaure/agent-workspace/blob/2a848d61fb8027507727f285c8da548eacc04cc5/docs/research/agent-primitive-poc.md): POC and slice history for the shipped subagent mechanism. Contract lives in the [glossary](../glossary.md), [architecture](../architecture.md#agent-delegation), and the [creating-agents guide](../guides/creating-agents.md); the transport decision is [ADR-0002](../adr/0002-subagent-transport-job-engine.md) and the primitive-shape decisions are [ADR-0003](../adr/0003-agent-primitive-shape.md).
- [Replace advisor plugin with a subagent: exploration](https://github.com/chrisjaure/agent-workspace/blob/2a848d61fb8027507727f285c8da548eacc04cc5/docs/research/replace-advisor-exploration.md): usage inventory of the removed plugin and the port/drop decisions. Decision is [ADR-0006](../adr/0006-replace-advisor-plugin.md).
- [Subagent attachments: specification](https://github.com/chrisjaure/agent-workspace/blob/2a848d61fb8027507727f285c8da548eacc04cc5/docs/research/subagent-attachments-spec.md): receiver-reads-by-path design, permission probe matrix, and rejected delivery shapes. Decision is [ADR-0007](../adr/0007-subagent-attachments.md).
- [Peer agents over A2A](https://github.com/chrisjaure/agent-workspace/blob/9322e6f93d2b9117e17770f5250757561571234a/docs/research/peer-agents-a2a.md): greenfield `/invite` peer-chat experiment, manual-test findings, and the transport and synchrony decisions behind promotion. Decision is [ADR-0015](../adr/0015-peer-chat-between-attended-root-sessions.md); living contract is the [Peer chat section](../architecture.md#peer-chat).
- [Test suite research](https://github.com/chrisjaure/agent-workspace/blob/deb5ddc58b7eee6a3e49ff24ac2a2281a13c8ad9/docs/research/test-suite-research.md): measured baseline, runner options, and the root causes of the slow and flaky runs behind the check interface, derived selection, AI-shaped output, and CI. Decision is [ADR-0010](../adr/0010-built-in-runner-derived-selection.md); invocation is in [`CONTRIBUTING.md`](../../CONTRIBUTING.md).
