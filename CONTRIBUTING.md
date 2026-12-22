# Contributing

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/) for commit subjects:

```text
<type>[optional scope][!]: <description>
```

Use a lowercase type, an optional concise scope, and an imperative description without a trailing period. Keep the subject focused on the change.

Common types:

- `feat`: add or change user-facing behavior
- `fix`: correct a bug
- `docs`: documentation-only changes
- `style`: formatting or presentation changes without behavior changes
- `refactor`: code change that neither fixes a bug nor adds behavior
- `perf`: performance improvement
- `test`: add or update tests
- `build`: build system or dependency changes
- `ci`: continuous-integration changes
- `chore`: maintenance work
- `revert`: revert an earlier commit

Examples:

```text
feat(zellij): add project picker to agent layout
fix(pi): ignore local trust state
chore: add workspace launcher
```

Mark a breaking change with `!` after the type or scope (for example, `feat(pi)!: rename the agent config directory`) and explain it in the body or a `BREAKING CHANGE:` footer.

To enable the included commit-message template in this clone, run:

```sh
git config --local commit.template "$PWD/.gitmessage"
```

## Tests

Run the workspace checks before opening a pull request:

```sh
mise run check:full
```

During iteration, `mise run check` is the faster, change-aware gate: it runs the Pi extension check (lint and typecheck plus the affected TypeScript tests, when TypeScript work is selected) and runs the static gate only when a changed path is outside the Pi-extension domain (shell, docs, or configuration). Both tasks print one line on success; on failure they print an excerpt and the path to the full log.

The full gate runs both underlying scripts, which are also callable directly. `tests/check.sh` runs shellcheck over the workspace scripts, then the portability regression suite (`tests/portability.sh`), the commit-stamping and pre-commit hook suites (`tests/commit-provenance.sh`, `tests/precommit-hook.sh`), and the docs check (`tests/docs-check.sh`: ADR form integrity and research-link hygiene). Run the suite alone while iterating.

CI runs the same full gate (`mise run check:full`) on pull requests and pushes to `main`.

`tests/check.sh` does not run the TypeScript extension tests. Those run through the change-aware `tests/extension-check.sh` (lint and typecheck, then the affected `tests/*.test.ts` files under `node --test`; formatting is enforced by the pre-commit hook, not here; it only triggers when Pi extension inputs changed relative to `HEAD`, and needs the root `node_modules`, i.e. `npm ci`):

```sh
sh tests/extension-check.sh
```

Extension `<name>` is tested by `tests/<name>.test.ts`. Selection is derived from the import graph ([`scripts/affected.ts`](scripts/affected.ts)): a changed source file runs every `tests/*.test.ts` that imports it, directly or transitively. Changes to any of the selector's full-run inputs run full mode instead (`FULL_INPUTS` in the selector is the authoritative list), including the version-sync checks between `mise.toml` and the manifest. The selector prints `FULL` when it cannot answer safely (for example an unresolved import or a changed fixture under `tests/`), so unknown inputs escalate instead of silently skipping. `sh tests/extension-check.sh --all` forces full mode even when nothing changed.

## Pull request descriptions

Use this format. Scale it to the change: a tiny PR needs only Intent and Validation; omit Review follow-up and Deferred when they are empty rather than writing "N/A".

```text
## Intent

<The problem or outcome, and why now. One or two short paragraphs. Name explicit non-goals here if scope was a decision.>

## Decisions

- **<Decision>.** <Rationale and the main trade-off or rejected alternative, in one or two sentences.>
- For bug fixes, state the root cause here.
- Call out breaking changes explicitly.

## Validation

Evidence for the reviewer: <screenshot, preview, CI run, or report link; or "none" with the reason. Required in substance for visual changes, where rendering is the claim.>

<details>
<summary>Verification details <gap summary, e.g. "not verified: rendering"> </summary>

<Exact commands and checks actually run, with results and scope. For agents and auditors; collapsed because command output rarely helps human reviewers.>

</details>

## Review follow-up

<Changes made in response to review, and reviewer findings left unaddressed with reasons. Omit if there was no review round.>

## Deferred

<Consciously out-of-scope follow-ups, with TODO item numbers or links. Omit if none.>
```

Rules, especially for agent-written descriptions:

- Describe decisions and evidence, not the diff. Do not paste a commit list, file-by-file changelog, or a restatement of the title.
- Never claim validation that did not happen. If a check was not run, a page was not rendered, or a source was not re-read, say so in the evidence line or the collapsed summary itself, not only inside the details: humans must see gaps without expanding anything.
- In the collapsed details, list only checks that could plausibly have failed informatively. Omit baseline hygiene (for example `git diff --check` on a clean tree) unless it is the point of the change.
- For visual changes (UI, figures, rendered docs), the evidence line needs a screenshot, preview, or render link, or an explicit statement that none exists and rendering is the review gate.
- Link only URLs verified in tool output or context; never guess links, issue numbers, or file paths.
- Keep proportional length (roughly 15-50 lines). Cut anything a reviewer can see from the diff in seconds.
- After review changes, update the description so no claim goes stale; move resolved review items to Review follow-up rather than rewriting history silently.

## Architecture decision records

Significant decisions (trade-offs a future change could re-litigate, or constraints future work must respect) are recorded in [`docs/adr/`](docs/adr/README.md). A decision is made when its PR merges, so an ADR is drafted in the PR branch only once merging is intended, never maintained through earlier checkpoints while the decision is still churning; it lands accepted with the merge. ADRs are immutable after merging (supersede, do not rewrite) and are dated by the merging PR. The header carries a `Provenance:` line with the pi session ids rolled up from the PR's commits by `scripts/pi-session-provenance` at drafting time (`not recorded` for pre-stamping decisions).

Two lanes:

- **Direct to `main`**: small changes with no significant trade-off. Commit message only, existing checks apply. If a trade-off emerges before pushing, escalate to the PR lane (commits are local, so this costs nothing); never downgrade a PR to direct to dodge the ADR question.
- **PR branch**: everything else. At merge intent, answer the ADR question from the PR's Decisions section: either draft the ADR, or state one line, `No ADR: <reason>`. The PR description's Decisions section is where the question is answered either way.

Cardinality is per separable decision, not per PR: one PR may record several ADRs when it carries several decisions with different scopes, and one ADR may span several PRs, dated by the merge that completed it.

Retroactive ADRs (recording already-merged decisions) cite the merging PR and carry its merge date. Accepted limitations of a shipped mechanism are not ADRs: they live in architecture's known-limitations list and are pruned when fixed. Findings and measurements with no binding decision graduate to git history via the [research index](docs/research/README.md), not to an ADR.
