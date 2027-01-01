# Architectural principles

Seven malleable principles canonical: [`docs/architecture.md`](./docs/architecture.md#design-principles) (numbered). Workspace consequences below always-loaded (everyday root-agent changes):

- Composable primitives over fixed, single-use components: same behavior at two entry points (root resolution, surface creation, selection, command metadata) -> extract shared primitive, narrow documented contract, don't duplicate. Sourced libs `bin/lib/`; `bin/` PATH-prepended, so bare-name commands only (`bench`, `workspace-open`); maintenance scripts `scripts/`, never `bin/`. Migrate consumers same change.
- Tool-specific integrations explicit/localized; dependencies only when workflow needs. Standard interfaces/user config (e.g. `$EDITOR`, never hard-code editor).

# Repository guidance

Process detail lives in owning doc; below names trigger:

- Commits/PRs/ADRs: [`CONTRIBUTING.md`](./CONTRIBUTING.md). User signals intent to merge a PR embodying significant trade-off -> draft ADR in PR branch before merging.
- Checks: discover via `mise tasks ls` / `mise tasks info <task>` (`mise.toml`); only `mise run check` locally (covers shellcheck on shell changes; no separate shellcheck/full), CI `check:full` ([`CONTRIBUTING.md`](./CONTRIBUTING.md#tests)).
- TS tooling: `tsrs` typechecks (root + tests tsconfigs, via `check:extension`), not `tsc`; `oxlint` (`oxlint.config.ts`, Cloudflare preset + plugin banning non-literal dynamic imports; ADR-0009) lints, not ESLint; format only via `mise run format` (`oxfmt`).
- No backwards-compat/legacy handling unless asked.
- Agent coordination surface (opt-in): repo-local SilverBullet (MCP `memory` in `pi/mcp.json`, see [`surfaces/silverbullet/README.md`](./surfaces/silverbullet/README.md)). When the server is up, before overlapping delegated work check its Board (this repo's tasks and project Board live under `Projects/agent-workspace/` in the space); maintain your own `Agents/<role>` status page and record working decision notes as tagged pages (durable decisions themselves graduate into repo records, per ADR-0023), per the in-space Protocol page. When it is down, note that and proceed without it. Human-facing state belongs on pages the Board queries, not only in chat.
- TS dialect (extensions, scripts, tests, surfaces): erasable only (`erasableSyntaxOnly`, root `tsconfig.json`); unions/const objects, never enums/namespaces/parameter properties/legacy decorators. Uniform: Node type-strips most `.ts`; concept-map build inlines pure modules via `stripTypeScriptTypes` (throws on non-erasable).

# Code comments

- Files: purpose + what lives elsewhere. Exported docs: one line only for signature-inexpressible guarantee (range, rejection, ordering, sentinel), else delete/narrow/rename. Intent/invariants/trade-offs only.
- Inline: boundary why only (external, platform, protocol, race, cost), never restate next line. Own-code why = debt: short, once at canonical boundary; encode via rename/extract/type/test/lint.
- Suppressions = comments: only faulty/pedantic/style-only, justified adjacent; fix correctness in code, don't suppress.
- Functions short/single-purpose (much past ~40 lines needs reason); named helper over narrating comment block.

# Documentation

- Customize workspace: read matching [`docs/guides/README.md`](./docs/guides/README.md) first.
- [`docs/glossary.md`](./docs/glossary.md) canonical terms: link, don't redefine; follow meta comment when extending.
- [`docs/personas.md`](./docs/personas.md): assumptions/cliff verdicts human-owned; never invent/revise; agent drafts proposed until confirmed.
- [`docs/malleability-slope.md`](./docs/malleability-slope.md) (skill vs customization power): living reference; follow top meta (update triggers, provenance) when editing.
- Pi/Zellij config in-repo; don't search global config unless asked.
