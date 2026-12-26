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

## 3fc12b04-9f97-4244-ac47-1796523efeaa: `bench agent`: launch a defined agent as a peer root session -- 2026-12-26

Add a bench command that launches an agent defined in `agents/<name>/AGENT.md` as an attended root (peer) session with peer mode enabled at startup, instead of only as a delegated subagent. Motivation: sometimes chat with the architect or researcher directly as a resident specialist; peer mode lets the main root session reach it later. Design settled 2026-12-26:

- Runs in the current terminal: execs through `bin/workspace-agent` (the translation layer for `AGENT`, no `AGENT` policy of its own), inheriting cwd, blocking until exit. No Zellij surface targeting and no directory picker.
- Fresh Pi session by default; all arguments after the agent name pass through to Pi verbatim (so `--continue` or `--session-id` are the caller's choice). With no name, an fzf picker over `agents/*/AGENT.md` (name and description) runs first, in the current terminal. An unknown name is a usage error listing available agents.
- Definition translation reuses `compileDefinition` as a root variant: model, thinking, private `agents/<name>/skills/` via `--skill`, body via `--append-system-prompt`, and `harness_override` carry over. `max_turns` runtime cap is dropped. Tool scoping does not carry over at all: root argv has no `--tools`, `--exclude-tools`, or `--no-mcp`, because root sessions are attended and the human plus the permission system are the guardrails, not the definition allowlist (which exists for unattended subagent panes). The `tools:` and `mcp:` fields scope only the subagent form; every MCP server and tool (including `peer_send`, `talk_to_agent`, codemode) is available to a peer root. Open assumption to validate in practice: a system prompt tuned for a restricted tool set may behave differently with the full set. Revisit trigger: concrete observed misbehavior attributable to the extra tools (a read-only role editing files unprompted, an advisor-shaped root delegating instead of answering, a researcher bypassing MCP search with weaker bash results), or repeated surprise at the unrestricted surface. On trigger, options are restoring the definition allowlist for roots (with peer tools appended) or adding a root-specific restriction field; do not pre-build either.
- Injected before passthrough args, so last-wins flag handling gives the caller precedence: `--peer-inbox replies` and `--name <agent>@<cwd-basename>`.
- No automatic peer grant: first contact is the existing human ritual (`/invite` inside a session), or the specialist messaging a peer at the human's direction while chatting.
- Name stays `bench agent` (launch) beside `bench agents` (list subagent instances); help text for both disambiguates.
- Agents must not launch roots: `pi/extensions/pi-permission-system/config.json` gains bash deny rules for `bench agent` (with a reason) applying to all Pi sessions, subagent and root alike. The human terminal is outside Pi and unaffected. No `AGENT_DEPTH` check inside the bench command; the permission deny is the mechanism.

Milestones (sequential; each pass signal gates the next):

1. Root compile variant in `definition.ts`: typed `mode: "root" | "subagent"` input (sessionId required only for subagent); root omits `--session-id`, `--tools`, `--exclude-tools`, and `--no-mcp` entirely (tools/mcp fields ignored, including unknown-server validation), and drops the `max_turns` runtime cap (field validation stays, tested). `skills:`/`--no-skills`, private skills, and `harness_override` carry over via the shared path (asserted). Export shared `AGENT_NAME_RE` and `listAgentDefinitions()` for bench resolution, errors, and the picker. Pass: root argv tests (no session-id/tools/exclude/no-mcp flags for any tools/mcp/codemode declaration, architect private skill) and subagent argv byte-identical; `mise run check` clean. Pivot: duplicate core/extension flags are verified last-wins in Pi 1.11.0 (only `--append-system-prompt` accumulates); if a root check in milestone 4 shows a prompt misbehaving under the full tool set, that is the recorded revisit trigger, not a silent per-agent workaround.
2. Named launch: `bin/bench-commands/agent` (Node, `chmod +x`, line-2 `bench-description` disambiguating from `agents`, `bench-requires: node`, `bench-requires-optional: fzf`) resolves the definition, appends `--peer-inbox replies` and `--name <agent>@<cwd-basename>`, then passthrough args, and spawns `workspace-agent` (workspace-root-relative) with `argv.slice(1)` (never filter `"pi"` by value), `stdio: inherit`, no shell. Child env scrubs `WORKSPACE_AGENT_ARGS` and pins `PI_CODING_AGENT_DIR`/`AGENT_WORKSPACE_DIR`. `-h`/`--help` exits 0; unknown name and leading-flag first args are usage errors (exit 2), never path lookups. Permission deny rules for `bench agent` land in the permission config in this milestone, plus the `README.md` command row (docs-check stays green from here on). Pass: fake `AGENT` recorder (incl. `AGENT="node recorder.mjs --mark"`) through `bin/bench` asserts byte-exact argv (multi-line body with quotes/`$`/backticks, cwd basename with spaces), flag order, clean env, child exit 7 and SIGTERM propagation; `mise run check` clean. Pivot: if signal/exit propagation fails under spawn, re-raise the child's signal on the default handler rather than wrapping in a shell.
3. No-name picker: reuse the shared catalog helper; fzf invocation mirrors `bin/bench` (tab-delimited name/description, flattened descriptions, `--accept-nth=1`; exits 1/130 = clean cancel exit 0, other statuses propagated); no-name with non-TTY stdin/stdout exits 2 with usage; missing fzf on this path exits 127. Pass: non-TTY invocation test and `mise run check` clean. The picker itself is deliberately not PTY-tested (rationale in the tests/bench-agent.test.ts header: it mirrors bin/bench, failures are loud and recoverable via the named path, and PTY harnesses proved environment-coupled); verify manually (pick + cancel in a terminal) whenever pickAgent changes.
4. Live peer dogfood (inside a Zellij session with `pi/auth.json` present): launch `bench agent advisor` in a spare terminal; mechanical checks split from model behavior: discovery as `advisor@<cwd>`, `peer_send` and `talk_to_agent` registered/activatable, architect private skill loaded, main-session bash `bench agent ...` denied by the permission rule naming its reason, then `/invite` first contact and a `peer_send` round trip. Pass: all checks observed live. Pivot on label/flag/registration surprises: fix the milestone 1/2 seams, not peer-chat.
5. Docs and closeout: command reference and bench-commands guide, cross-disambiguating `agent`/`agents` help, `docs/guides/creating-agents.md` corrections (it currently claims no manual-launch entry point), `definition.ts` header, human-confirmed glossary wording (`Agent definition`, `Peer session`); ADR question answered at PR time. Pass: `mise run check` clean; TODO entry removed in the resolving commit. Pivot: if checks fail on affected-test selection, fix test placement/`mise.toml` sources rather than skipping `check:docs` or `check:extension`.
