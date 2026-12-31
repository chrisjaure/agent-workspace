# Pending Tasks

<!--
Instructions:
- Task headers have a UUID identifier assigned at creation, a summary, and a date. UUIDs are never reused, so references to a task stay unambiguous after other tasks are resolved and removed.
- Task bodies are written by humans.
- Completed tasks are removed, and the commit message includes the commit that resolved them.
-->

## 675fd34b-939f-4f50-881d-5efcbb03eda8: Better permission system -- 2026-11-27

After using it for a couple days, I found the current pi permission plugin to be more annoying than safe, with too many prompts and speed bumps. Probably a container would be the safest method as explained in [Run Pi in an isolated environment](https://docs.pi.dev/latest/containerization). That will increase complexity though. Maybe the current plugin is a good enough default, and users can add more advanced permissions if they want?

Update 2026-12-26: I discovered auto-approve mode which eases the friction and is a good alternative in a low-stakes environment (like the one I use it in now). I added some mechanisms to make it easier to enable so this is lower priority now.

## 7ab78e6b-b352-48c5-a6c2-a3c93d72513e: Teach in layers -- 2026-11-29

I want to expose the user to each layer successively so they can see why each layer is necessary for themselves and only proceed when they're ready. This will help them gain intellectual control over the system. I know this is vague. Needs more thought.

## 996319e6-2685-4284-a05d-6f4485a26d16: Agent effort control -- 2026-12-20

Effort is currently controlled by a hard `max_turns` cap. Definitions mark the caps temporary and point here.

Whether stronger machinery (token budgets, engine-injected soft thresholds, visible budgets) is needed is unproven: the original motivation was a single pre-cap reviewer run (2026-12-20, 17 turns, $0.51 at earlier pricing). `max_turns` counts `turn_end` rounds only, so per-turn token cost varies widely (roughly 5k-135k across recent subagent sessions); that variance is acceptable while the dollar bound stays small. There is deliberately no job deadline to reuse for wall-clock budgets (`delegate-client` polls with an infinite deadline; see architecture).

Revisit only on a trigger: a single delegated run whose cost is materially painful. Record the threshold when it happens. Until then, do not build budget machinery on assumptions.

## 66a9f309-6826-49e2-b68e-9f3079e243bc: Explore gh aw for a workflows primitive -- 2026-12-20

Experimental. Explore `gh aw` to add another primitive later: workflows. First workflow would be dependency bumps, with the Pi agent engine driving it. More details need exploration, including whether gh aw can drive Pi as its engine. Ref: https://github.github.com/gh-aw/

Research done 2026-12-20: [outcomes](docs/research/gh-aw-research.md), [process and pitfalls](docs/research/gh-aw-research-process.md). Pi is a built-in gh aw engine, but the workspace's `opencode-go/...` models have no sandboxed credential route (compile-verified rejection); a credential route (Copilot, direct API key, or the documented OpenRouter recipe) is the open decision. The process artifact specified a researcher subagent (tools, method, effort needs); it has since shipped (`agents/researcher/AGENT.md`) under the temporary turn cap (TODO `996319e6`).

## 934e47ad-6666-46e9-8141-e79fc2aa16df: Adaptive PR review triage as a real subsystem -- 2026-12-25

Build adaptive PR review triage properly, relatively soon. Motivation: route each PR to proportional review effort (deterministic floor plus a decision model reading the packed diff, merged fail-closed) instead of one review depth for everything.

PR #43 ("experiment: adaptive PR review triage", branch `feat/review-signal-extractor` at `f9d0521`) was closed unmerged on 2026-12-25: it added 1,854 lines across 15 files to canonical `scripts/` with no production caller, which is too much permanent noise for a six-commit smoke experiment. The branch and PR remain the reference implementation and validation record; do not merge it as-is.

When picked up, build it as a subsystem, not a script pile: (1) a root-invoked skill that actually runs triage and dispatches reviewer/architect lanes from the verdict, so the code has a caller; (2) an ADR recording the placement and ownership decision; (3) a calibration gate before routine use (blind independent labels, temporal tuning/validation split, floor-only and size-only baselines, per-tier false-low rates), since the experiment's expected tiers were assigned by the experimenter. Historical signals (author ownership, per-file defect/hotspot history) are the designed follow-up for reviewer routing; they are not implemented.

## e8c53b30-42fb-4cfa-b10b-bd5196ae66f6: Adopt a malleable knowledge surface into the workspace -- 2026-12-21

Research done 2026-12-12/13: [malleable knowledge surface](docs/research/knowledge-surface.md). The definition scope is complete (confirmed use cases and constraints, scored pilots, bounded verdict: a GUI over plain Markdown files, complementary to the terminal, with SilverBullet as the observed candidate in the maintainer's external notes). Adoption into this workspace is not done: no surface is pinned, launched, or vendored here, and the corpus/tool/launch choices are still open. Deferred until picked up deliberately.

Update 2026-12-26: bundling evaluated and rejected. An in-repo SilverBullet server (container, first-boot user/space seeding, port and volume ownership) was too fiddly to fit cohesively with the workspace's self-contained, teach-in-layers posture. The supported integration is instead an opt-in MCP connector to a user-run SilverBullet server: see [Connect Pi to a SilverBullet knowledge space over MCP](docs/guides/silverbullet-mcp.md). That connector does not close this TODO: no surface is adopted here, and the corpus/tool/launch choices remain open.

## ed32a3cc-d6f6-4219-9cc5-24aec14ab643: Scheduling primitive -- 2026-12-30

Once a codebase reaches a certain size, it becomes impractical to maintain it manually. Scheduling agents then becomes an important capability. Whether these are local agents or remote agents, I'm still unsure. There's a lot of tech debt that can be done on regular intervals without a human initiating it.

May be related to `66a9f309-6826-49e2-b68e-9f3079e243bc` above. That could be a remote version of this.

## d983a459-16d9-4805-827d-6313294a96b8: Test refactor -- 2026-12-31

I pretty much let my agents write the tests in this repo without much oversight. It's gotten a bit incoherent so it's time to reset. Research has been done in [`check-gate-and-test-stance.md`](./docs/research/check-gate-and-test-stance.md) to guide the work, but nothing has been decided yet. The main issue is we have to testing guidelines to follow.
