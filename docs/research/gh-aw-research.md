# gh aw research outcomes

Research for TODO `66a9f309-6826-49e2-b68e-9f3079e243bc` (explore `gh aw` as a workflows primitive, first workflow: dependency bumps, Pi engine). Method and pitfalls: [gh-aw-research-process.md](gh-aw-research-process.md).

## Verdict

Feasible with the Pi engine. Pi is a built-in gh aw engine (`engine: pi`), not a custom integration. The main integration cost for this workspace is credentials: the model routes gh aw supports sandboxed are Copilot, Anthropic, OpenAI/Codex, and Google, plus one documented OpenRouter recipe. The workspace's current `opencode-go/...` models have no credential-isolated route (verified by a failed compile, below).

## How gh aw works (doc-verified)

- Authoring: a Markdown file in `.github/workflows/<name>.md` with YAML frontmatter (triggers, permissions, engine, model, tools, safe-outputs) and a Markdown body (agent instructions). Compiling (`gh aw compile`) generates `<name>.lock.yml` beside it. The lock file is generated output: never hand-edit it. Body-only edits do not need recompilation; frontmatter changes do. ([workflow structure](https://github.github.com/gh-aw/reference/workflow-structure/), [compilation process](https://github.com/github/gh-aw/blob/main/docs/src/content/docs/reference/compilation-process.md))
- Installation: `gh extension install github/gh-aw`; prerequisites are `gh` v2.0.0+, logged in (`repo,workflow` scopes), a repo with write access, and Actions enabled. ([quickstart](https://github.github.com/gh-aw/setup/quick-start))
- Safety model: the agent runs sandboxed with read-only permissions; effects happen through declared safe outputs processed after the agent finishes. Relevant outputs here: `create-pull-request` (default max 1) and `push-to-pull-request-branch`. ([safe outputs](https://github.github.com/gh-aw/reference/safe-outputs/))
- Strict mode (`gh aw compile --strict`) enforces no write permissions outside safe outputs, explicit network config, and pinned actions. It compiled clean in the spike below.
- Budgets: for Pi, `max-turns` and `max-ai-credits` are enforced by the inference proxy, and `max-tool-calls` caps pre-dispatch calls. A credits cap is the spend knob for a scheduled workflow. ([Pi reference](https://github.github.com/gh-aw/reference/engines/pi/))
- Threat detection uses Copilot by default even when the main agent uses another provider, unless a detection engine is chosen explicitly. That is a hidden second credential dependency.
- Pi-specific limits: no native `tools.web-search`, no `max-continuations`, no native `engine.agent` selection, no custom harness scripts. Pi does support native MCP, codemode, sub-agents, and workflow-installed packages. ([engine comparison](https://github.github.com/gh-aw/reference/engines/))

## Pi engine and authentication

Model prefix determines the credential ([Pi reference](https://github.github.com/gh-aw/reference/engines/pi/), [Pi setup](https://github.github.com/gh-aw/engines/pi/)):

| `model:` prefix                        | Credential                                                                                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `copilot/` or none                     | `copilot-requests: write` permission, or `COPILOT_GITHUB_TOKEN` secret (personal subscription billing)                                                    |
| `anthropic/<model>`                    | `ANTHROPIC_API_KEY`                                                                                                                                       |
| `openai/<model>` or `codex/<model>`    | `OPENAI_API_KEY` or `CODEX_API_KEY`                                                                                                                       |
| `google/<model>`                       | `GEMINI_API_KEY`                                                                                                                                          |
| OpenRouter (documented recipe)         | `engine.model-provider: openai`, `OPENAI_BASE_URL: https://openrouter.ai/api/v1`, `OPENAI_API_KEY` mapped from an OpenRouter secret, sandboxed            |
| anything else (e.g. `opencode-go/...`) | No credential-isolated route. Compile fails unless a compatible custom API target is configured, or the agent sandbox is disabled (docs: not recommended) |

Version note: the workspace pins Pi 1.10.0 (`mise.toml`, synced with `pi/package.json`). The gh aw compiler resolves its own Pi version for the workflow (1.6.1 in the spike; the reference docs say the default is 1.3.0). The workflow agent is therefore not the workspace's Pi build, and workspace extensions (subagents, advisor) are absent unless installed as workflow packages.

## Empirical spike (locally verified)

In a scratch directory outside this repo, with `gh aw` v1.4.8:

1. Installed the extension: `gh extension install github/gh-aw`.
2. Wrote a minimal weekly dependency-bump workflow with `engine: pi`, `model: router`, `copilot-requests: write`, and a `create-pull-request` safe output.
3. `gh aw compile deps` succeeded and produced a 2277-line, ~158 KB `deps.lock.yml` pinning actions and container images by SHA. Pi resolved to 1.6.1.
4. `gh aw compile deps --strict` also succeeded.
5. Setting `model: opencode-go/kimi-k3.1-pro` failed compilation with: provider `opencode-go` has no credential-isolated AWF route; configure `engine.model-provider` and a compatible custom API target, or disable the agent sandbox.

This verifies compile-time behavior only. No workflow was run on GitHub, so runtime auth, cost, and output quality are unverified.

## Fit to this repo (dependency bumps)

- Bump surfaces: version pins in `mise.toml` (with sync comments) and `pi/package.json` / `pi/package-lock.json`; `tests/extension-check.sh` enforces the Pi version sync between `mise.toml` and `pi/package.json`. A bump workflow must update both sides of a sync pair and run the test suite before proposing a PR. That is a repo-specific instruction set for the workflow body, not something to encode in `bin/` code.
- The safe-output shape fits: agent proposes one PR (`create-pull-request`, max 1), human merges. No direct commits.
- Whether Dependabot already covers these surfaces (npm in `pi/`, GitHub Actions once they exist) and whether it can read `mise.toml` pins is unverified; check before building, since overlapping automation is wasteful.
- This repo has no `.github/` today, so the first workflow also introduces the compile step into the contributor flow: editing frontmatter requires recompiling and committing the lock file. That belongs in `CONTRIBUTING.md` when adopted.

## Proposed first workflow (sketch, not adopted)

`.github/workflows/dependency-bumps.md`: weekly schedule plus `workflow_dispatch`; Pi engine; credential route TBD (decision below); read-only permissions plus the credential permission for the chosen route; `create-pull-request` safe output (max 1); `max-ai-credits` cap. Body: inventory pins in `mise.toml` and `pi/package.json`, update outdated ones in both sync locations, run `tests/check.sh` and `tests/extension-check.sh`, open one PR or do nothing if nothing changed.

## Decisions still open

1. Credential route: Copilot token/subscription, a direct Anthropic/OpenAI/Google API key, or the OpenRouter recipe. This decides cost model and which secrets live in the repo.
2. Whether a sandboxed custom route for the current provider is worth pursuing, versus accepting a second provider for workflows.
3. Spend cap (`max-ai-credits`) and schedule cadence for a weekly run.
4. Threat detection: supply Copilot credentials for it, or select a detection engine.
5. Primitive shape in this workspace: `.github/workflows/` files only, or a `bin/` wrapper around compile/dispatch once a second workflow exists. Defer the wrapper until there is a second consumer (composable primitives over fixed, single-use components, per `AGENTS.md`).
