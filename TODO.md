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

## 471a006c-c567-453a-bce3-beda93179290: Agent definition contract: subagent grouping and uniform list semantics -- 2026-12-26

Purpose: reduce cognitive load for anyone using this workspace or a copy. A reader should predict every field's behavior from one uniform rule plus the grouping, without knowing our history. Motivation is cohesion, not an observed authoring incident.

Design (architect-reviewed 2026-12-26, amended):

- New nested `subagent:` namespace holding the delegation guardrails `tools`, `mcp`, `max_turns`. Top-level fields (`name`, `description`, `model`, `thinking`, `skills`, `harness_override`) are session configuration applying to both launch forms. One-sentence criterion in header and guide: top-level fields apply to both launch forms; `subagent:` holds fields applied only to `talk_to_agent` delegations. No `root:` section (ADR 0020 deferred a root-specific restriction field; revisit only on a concrete root-only setting).
- Hard break, no dual-read: legacy top-level `tools`/`mcp`/`max_turns` rejected with targeted permanent errors naming the new `subagent.<field>` path; unknown keys inside `subagent:` rejected; general top-level unknown-key tolerance unchanged. `ParsedDefinition` and `compileDefinition` mode logic untouched; only YAML extraction in `parseDefinition` changes.
- Container presence carries zero meaning: omitted `subagent` and `subagent: {}` both mean all subagent defaults; bare `subagent:` (YAML null) rejected as non-mapping. Only leaf presence matters (e.g. `subagent.mcp: []`).
- Uniform list semantics for every list field: absent means default, `[]` means none, `[a, b]` means only those. This removes the current asymmetry where `mcp: []` disables all servers but `tools: []` silently falls back to Pi default tools: `subagent.tools: []` now emits `--no-tools`. `tools: []` combined with non-empty `mcp:` is rejected (incoherent: no tools but MCP servers named). Asymmetry fix must be stated honestly in docs: presence semantics are uniform, defaults still differ per field.
- Root mode still validates `subagent` fields (invalid `max_turns`, `request_input` in tools) but does not apply them; docs say "validated on root launch, not applied."
- Applied-when signal lives in the `bench agent` picker only (a pre-launch stderr notice is invisible once Pi takes over the terminal; post-exit recap and confirmation gate rejected): aligned bold-cyan names, static `--header` ("Root launch does not apply delegation guardrails: tools, mcp, max_turns"), right 50% preview pane (`wrap-word`) showing only the selected agent's YAML frontmatter, ANSI-highlighted via `bat` when available with plain fallback. Name pad width computed from the catalog's longest name.
- No ADR supersession: ADR 0003/0020 remain behaviorally true; ADR question answered in the PR description (small new ADR or "No ADR: grouping and list semantics only").

Milestones:

1. Parser nesting in `parseDefinition`, targeted legacy-key errors, unknown `subagent` keys and bare `subagent:` rejected; migrate all six definitions, inline test fixtures, and the `definition.ts` header (header moves here, not M4, so each commit stays self-consistent). Pass: `tests/agent-launcher.test.ts` green against migrated definitions and fixtures; legacy top-level fields produce the targeted errors.
2. Uniform empty semantics: `tools: []` emits `--no-tools`; `tools: []` + non-empty `mcp:` rejected. Both gated on `toolsPresent && tools.length === 0` (absent `tools` with `mcp: [server]` stays valid); combo rejection lives in `compileDefinition` validation outside the root-mode MCP block so it applies in both modes. `--no-tools` coexisting with `--exclude-tools` verified against Pi 1.11.0 (real print-mode launch with both flags succeeds). Pass: compile tests assert argv for absent / `[]` / `[a, b]` across list fields, plus the combo rejection in both modes.
3. Picker: aligned colored names, static header, right-half YAML preview with bat fallback. Pass: bench-agent tests green; manual terminal check of picker rendering (picker path is deliberately not PTY-tested, see tests/bench-agent.test.ts header).
4. Docs closeout: `definition.ts` header tree, `creating-agents.md` (separate shared `skills` from subagent-only `mcp`; fix `tools: []` implication), glossary field paths; ADR question in PR description. Pass: `mise run check` clean; TODO entry removed in resolving commit.
