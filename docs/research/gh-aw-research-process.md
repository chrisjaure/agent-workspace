# gh aw research: process and pitfalls

Snapshot as of 2026-12-20. Dated research record, not maintained as current truth: the researcher subagent this doc specified has since shipped ([`agents/researcher/AGENT.md`](../../agents/researcher/AGENT.md)); effort bounds remain TODO [agent-effort-control](https://github.com/chrisjaure/agent-memory/blob/main/Projects/agent-workspace/Todos/agent-effort-control.md).

How the research behind [gh-aw-research.md](gh-aw-research.md) was conducted, where the process itself nearly went wrong, and what a researcher subagent must do differently. Domain findings about gh aw live in the outcomes doc, not here.

## Process followed

1. **Scope from the TODO entry, not from curiosity.** Questions pinned before searching: Is Pi a supported engine or a custom integration? What credentials does a Pi workflow need? Can the workspace's current `opencode-go/...` models be used? What is the safe-output shape for a dependency-bump PR?
2. **Local inventory first (cheap, authoritative for this repo).** `mise.toml` and `pi/package.json` pins and their sync rule, `tests/extension-check.sh` enforcement, absence of `.github/`, `gh` version/auth/scopes, and whether the `gh aw` extension was installed (it was not).
3. **Targeted web searches** against official sources (`github.github.com/gh-aw`, the `github/gh-aw` repo docs) with atomic objectives: engines/custom engines, install/compile/safe-outputs, dependency-update examples. Parallel calls in one batch.
4. **Focused fetches** of the specific pages the search excerpts pointed at: Pi setup, Pi reference, safe-outputs. Two rounds, because the first round's excerpts truncated adjacent details.
5. **Empirical spike in a scratch directory** (`/tmp/ghaw-spike`, outside the repo): install extension, write minimal workflow, compile, compile `--strict`, then deliberately compile with `model: opencode-go/kimi-k3.1-pro` to test the credential-route claim.
6. **Separate doc-claimed from locally verified** in the outcomes doc, and record what was not verified (no workflow run on GitHub).

## Process pitfalls

These are failures of research conduct, not findings about gh aw. Each one is phrased as the mistake (or near-miss) plus the rule it implies for the researcher agent.

1. **Anchoring on the premise as a single claim.** The TODO said "Pi engine obviously", and the first searches were framed as engine support (yes/no). The real blocker sat one level down, in model credential routes, and only surfaced in the second fetch round. Rule: decompose a premise into independently testable claims (engine supported? model route supported? credentials available? output shape fits?) and test each, especially the ones that feel obvious.
2. **Conflating discovery with evidence.** Search results and objective-filtered fetch excerpts were treated as findings in the first round. Excerpts are truncated and relevance-filtered, so caveats adjacent to the excerpt (restrictions, exact configuration recipes) were missed until a second, narrower fetch. Rule: excerpts are pointers for discovery only. A claim that will appear in the output needs the full page, or an empirical test.
3. **Arbitrary slicing of tool output.** To keep responses manageable I sliced large JSON results to a fixed character count. Caveats do not respect character budgets; a slice boundary can silently drop the paragraph that contradicts the headline. Rule: paginate or filter by claim, never by arbitrary length, and re-fetch the specific section a claim depends on.
4. **Losing warnings through my own piping.** Compile commands exit 0 with warnings, and piping through `tail` hid the early ones. "Succeeded" was nearly reported as "clean". Rule: capture full output in the research log, grep it for warnings/errors, and treat exit 0 as "ran", not "clean".
5. **Following a tool's self-remediation advice without testing it.** A warning instructed me to run a fix command. Running it reported no fixes needed, twice, under different conditions. Only a manual edit resolved it. Rule: vendor-supplied remediation is a hypothesis. Run it, check the resulting state changed as promised, and report it as broken if it did not.
6. **Changing the experiment environment mid-spike.** The scratch directory started as a non-git folder with a missing extension, then gained `git init` and a remote mid-experiment. Early and late observations were therefore not comparable, and one warning class appeared and disappeared for environmental rather than configuration reasons. Rule: pin the environment protocol before experimenting (fresh dir, git state, tool versions, auth state), record the baseline, and change one variable at a time.
7. **Stopping one rung below the claim.** Compile success verifies configuration acceptance only. Runtime authentication, cost, and output quality were not verified, and an outcomes draft written at that point would have overclaimed feasibility. Rule: use an explicit verification ladder (doc-claimed, compiled, dry-run, actually run), state the rung reached for each claim, and name the gap.
8. **Unpinned source versions.** Three versions of the same tool were in play at once (workspace pin, current online docs, installed compiler), discovered late and by accident. Rule: record the version of every tool used and the version/date of every source consulted, up front, in the process log.
9. **Undeclared side effects.** The spike installed a `gh` extension globally and left a scratch directory behind. Harmless here, but neither was declared in advance or cleaned up. Rule: declare expected side effects before experiments (installs, scratch space, accounts touched), prefer scratch/outside-repo locations, and note cleanup state in the log.
10. **Capability checks consumed the delegation path before research started.** Verifying the timeout stack and the shipped subagents' tool lists was necessary, but it happened inline and ad hoc: had this been delegated, the checks would have burned the same scarce turns the research needed, and a read-only agent would have stopped at doc summaries, including stale ones. Rule: check agent capabilities (tools, deadlines, depth limits) as a pre-flight step, budgeted separately from the research task itself, and decompose the task around the verified limits (for example, soft wrap-up before any hard cap).

## Gaps found in advisor review

Advisor rating of this research: 7/10 for exploratory research conduct, not yet sufficient for an adoption decision. Caveat: the rating rests on a reported summary of the work; the Advisor did not independently inspect the outcomes doc, generated workflow, or compiler output.

Credited: starting from repository constraints, testing the important premise with a minimal compile, deliberately testing the intended `opencode-go` model instead of stopping at the default, separating compile success from runtime proof, and correcting this doc when domain findings and process pitfalls were conflated.

Missing research that would have changed the decision quality:

1. **No comparison against non-agentic automation.** Dependabot, Renovate, or a small deterministic workflow is the baseline (ecosystem support, grouped updates, handling of the `mise.toml`/`pi/package.json` sync, test execution, PR maintenance, cost, failure behavior). Without it, "gh aw can compile a dependency workflow" does not justify the new agentic trust boundary. The outcomes doc flags Dependabot overlap as unverified but does not research it.
2. **No controlled end-to-end run.** A disposable repo or fork with a scoped test credential and one harmless bump would verify diff shape, sync handling, tests, PR permissions, duplicate-run behavior, execution time, and cost. Compile-only verification is a feasibility spike, so the runtime rung of the ladder (pitfall 7) remains unreached.
3. **No concrete security and credential matrix.** Per supported route: required secrets, token permissions, network egress, sandbox boundary, data handling, cost owner. Dependency automation consumes untrusted package metadata, so prompt injection and secret exposure are in scope; safe outputs plus human merging reduce risk but do not answer these questions.
4. **Generated workflow not inspected, project maturity not assessed.** The lock file's triggers, permissions, pinning, secrets, and upgrade mechanism were not reviewed beyond compilation, and gh aw's support status and breaking-change expectations were not established.

Unnecessary or low-value work:

- The `copilot/auto` deprecation and fix-command detour. Pinning the intended model in the first fixture would have exposed the central blocker sooner; optimal order was intended-model test first, happy path second.
- Measuring the lock file's size without inspecting or comparing it. Size alone is not a maintainability finding.
- The researcher frontmatter sketch below remains speculative where depth-1 MCP access is untested; it is a draft, not a validated agent design.

Claim to narrow: the negative compile establishes that the tested model and configuration were rejected by the tested extension version. The outcomes doc's broader phrasing about `opencode-go` models rests on the provider-level error text plus documentation, and should be scoped to that evidence.

Highest-value next step: a dependency-automation comparison, then either one controlled runtime experiment or an explicit credential blocker, rather than more research prose.

## What the researcher agent needs

Derived requirements, for drafting `agents/researcher.md` once per-definition timeouts exist (TODO [agent-effort-control](https://github.com/chrisjaure/agent-memory/blob/main/Projects/agent-workspace/Todos/agent-effort-control.md)):

- **Tools:** `read, grep, find, ls` plus `bash` (compilers, CLIs, timing runs; this grants trusted code execution per the POC notes, so the definition is a trust decision) plus the web MCP server: `mcp: [parallel-mcp-custom]` with the `mcp__parallel_mcp_custom__*` tools selected. Verify at spawn that MCP tools are callable at depth 1 (codemode exclusion is a known unknown).
- **Method (hard-code into the prompt):**
  1. Pre-flight: confirm tool access and effort limits before accepting the task; budget the check separately.
  2. Pin the questions from the TODO entry before searching; decompose the premise into independently testable claims.
  3. Inventory local state first (files, tool versions, auth) with direct commands; record versions of tools and sources.
  4. Prefer official docs; treat search/fetch excerpts as discovery pointers, fetch full pages for load-bearing claims, and never slice evidence arbitrarily.
  5. Verify load-bearing claims empirically in a scratch directory outside the repo when a compiler/CLI exists; pin the environment protocol, change one variable at a time, declare side effects, record exact commands.
  6. Read full tool output including warnings; treat suggested remediation commands as hypotheses to test.
  7. Label every claim by verification rung (doc-claimed, compiled, dry-run, run) and never upgrade a claim silently.
  8. Produce two artifacts: outcomes (current truth, with source links) and a process log (steps, process pitfalls, dead ends).
- **Effort shape:** this research took many sequential tool calls over a long session. It does not fit a 240s/40-turn hard abort with stranded work. The agent needs the soft-threshold wrap-up from TODO [agent-effort-control](https://github.com/chrisjaure/agent-memory/blob/main/Projects/agent-workspace/Todos/agent-effort-control.md) (stop gathering, return partial findings) or a per-definition deadline, before it can be trusted with the advisor-usage and test-runner tasks.
- **Prompt sketch (frontmatter only; body per the method above):**

```yaml
---
name: researcher
description: Evidence-gathering agent for one pinned research question; verifies claims empirically and reports doc-claimed vs locally verified separately.
model: opencode-go/kimi-k3.1-pro
thinking: medium
tools: [read, grep, find, ls, bash, mcp__parallel_mcp_custom__*]
mcp: [parallel-mcp-custom]
skills: []
---
```
