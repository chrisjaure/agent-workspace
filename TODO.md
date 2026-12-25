# Pending Tasks

<!--
Instructions:
- Task headers have a UUID identifier assigned at creation, a summary, and a date. UUIDs are never reused, so references to a task stay unambiguous after other tasks are resolved and removed.
- Task bodies are written by humans.
- Completed tasks are removed, and the commit message includes the commit that resolved them.
-->

## 675fd34b-939f-4f50-881d-5efcbb03eda8: Better permission system -- 2026-11-27

After using it for a couple days, I found the current pi permission plugin to be more annoying than safe, with too many prompts and speed bumps. Probably a container would be the safest method as explained in [Run Pi in an isolated environment](https://docs.pi.dev/latest/containerization). That will increase complexity though. Maybe the current plugin is a good enough default, and users can add more advanced permissions if they want?

## 7ab78e6b-b352-48c5-a6c2-a3c93d72513e: Teach in layers -- 2026-11-29

I want to expose the user to each layer successively so they can see why each layer is necessary for themselves and only proceed when they're ready. This will help them gain intellectual control over the system. I know this is vague. Needs more thought.

## 996319e6-2685-4284-a05d-6f4485a26d16: Agent effort control -- 2026-12-20

The intent is to control how much effort (tokens, cost, wall-clock) a delegated agent spends on a task. Evidence motivating it: the first real reviewer delegation ran 17 assistant turns and 57 tool calls (615,889 tokens, $0.51) where the advisor spends one turn. `max_turns` (agent primitive slice 6) is a poor proxy: it counts assistant rounds only (tool calls within a turn are not counted), so turns of wildly different token cost count equally, and the agent is never told its budget.

The core problem is not where in a turn an abort lands, or which unit the budget counts: it is aborting after the agent has done substantial work but before it has returned a reply, so the spend is stranded in the subagent's context and never reaches the caller. Any budget (tokens, wall-clock, or turns) therefore needs a soft threshold well before the hard stop that prompts the agent to stop gathering work and return what it already has as a partial reply; the hard abort is only a backstop if the agent ignores the wrap-up prompt.

Open directions: measure spend in tokens (per-turn usage is visible to the receiver) or wall-clock (the job deadline already exists) rather than rounds; make any budget visible to the agent so it can pace itself; and give the agent a wrap-up opportunity at the soft threshold instead of discarding its work at a hard abort. Stopgap in place: all shipped definitions set a temporary turn cap so effort is bounded by default (`reviewer` and `architect` at `max_turns: 40`; `advisor` at `max_turns: 4` with read-only tools and a visible read budget), marked temporary in each definition. It inherits the stranded-work problem above; removing it waits on the soft-threshold wrap-up mechanism landing. `thinking` remains the only other effort knob.

## 66a9f309-6826-49e2-b68e-9f3079e243bc: Explore gh aw for a workflows primitive -- 2026-12-20

Experimental. Explore `gh aw` to add another primitive later: workflows. First workflow would be dependency bumps, with the Pi agent engine driving it. More details need exploration, including whether gh aw can drive Pi as its engine. Ref: https://github.github.com/gh-aw/

Research done 2026-12-20: [outcomes](docs/research/gh-aw-research.md), [process and pitfalls](docs/research/gh-aw-research-process.md). Pi is a built-in gh aw engine, but the workspace's `opencode-go/...` models have no sandboxed credential route (compile-verified rejection); a credential route (Copilot, direct API key, or the documented OpenRouter recipe) is the open decision. The process artifact specified a researcher subagent (tools, method, effort needs); it has since shipped (`agents/researcher/AGENT.md`) under the temporary turn cap, still blocked on soft-threshold wrap-up (TODO `996319e6`).

## 934e47ad-6666-46e9-8141-e79fc2aa16df: Adaptive PR review triage as a real subsystem -- 2026-12-25

Build adaptive PR review triage properly, relatively soon. Motivation: route each PR to proportional review effort (deterministic floor plus a decision model reading the packed diff, merged fail-closed) instead of one review depth for everything.

PR #43 ("experiment: adaptive PR review triage", branch `feat/review-signal-extractor` at `f9d0521`) was closed unmerged on 2026-12-25: it added 1,854 lines across 15 files to canonical `scripts/` with no production caller, which is too much permanent noise for a six-commit smoke experiment. The branch and PR remain the reference implementation and validation record; do not merge it as-is.

When picked up, build it as a subsystem, not a script pile: (1) a root-invoked skill that actually runs triage and dispatches reviewer/architect lanes from the verdict, so the code has a caller; (2) an ADR recording the placement and ownership decision; (3) a calibration gate before routine use (blind independent labels, temporal tuning/validation split, floor-only and size-only baselines, per-tier false-low rates), since the experiment's expected tiers were assigned by the experimenter. Historical signals (author ownership, per-file defect/hotspot history) are the designed follow-up for reviewer routing; they are not implemented.

## e8c53b30-42fb-4cfa-b10b-bd5196ae66f6: Adopt a malleable knowledge surface into the workspace -- 2026-12-21

Research done 2026-12-12/13: [malleable knowledge surface](docs/research/knowledge-surface.md). The definition scope is complete (confirmed use cases and constraints, scored pilots, bounded verdict: a GUI over plain Markdown files, complementary to the terminal, with SilverBullet as the observed candidate in the maintainer's external notes). Adoption into this workspace is not done: no surface is pinned, launched, or vendored here, and the corpus/tool/launch choices are still open. Deferred until picked up deliberately.
