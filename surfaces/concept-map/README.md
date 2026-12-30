# Concept map generator

Iteration loop while the layout is still moving. None of this assumes a final form; keep changes small and visual.

```sh
node --disable-warning=ExperimentalWarning surfaces/concept-map/build.ts # regenerate output/workspace-concept-map.html
node surfaces/concept-map/verify.mjs                # rebuild to /tmp + headless browser smoke checks
node surfaces/concept-map/verify.mjs --shots        # also write screenshots to /tmp/workspace-map-shots/
node surfaces/concept-map/test-extract.mjs          # Node-only extractor checks (real + fixture workspace)
mise run map:verify                                      # same as verify.mjs
```

`verify.mjs` is a local manual check only: it drives a locally installed `agent-browser` binary that is not pinned in `mise.toml`, so it is not a CI gate and must not become one. Run it manually via `mise run map:verify` (the task name stays); the CI-safe coverage is the Node test suite (`tests/concept-map.test.ts` via `mise run check`).

## Agent iteration loop

1. **Edit the right file** (table below). Browser behavior goes in `client.js` (plain script now, no template-literal escaping); prompt templates go in `prompts.ts`, workspace-skill resolution in `skills.ts`, two-hop paths in `hop2.ts` (pure modules inlined by the build); page assembly, card dimensions/labels, and the `Today:` lines go in `build.ts`.
2. **Syntax-check before building**: `node --check client.js` (the build also runs a `vm.Script` gate over the inlined script and fails first).
3. **Rebuild**: `node --disable-warning=ExperimentalWarning build.ts` writes the gitignored `output/workspace-concept-map.html`. `verify.mjs` rebuilds to `/tmp/workspace-map-verify.html` instead, so it never dirties the tree.
4. **Verify and look**: `node verify.mjs --shots`, then read the screenshots in `/tmp/workspace-map-shots/` (`shot-rest`, `shot-focus-architect`, `shot-simulate`, `shot-focus-root`). Assertions are count-based (concepts visible at rest, links per focus); update them in `verify.mjs` when a change intentionally alters counts.
5. **Extractor changes**: run `node test-extract.mjs` (real workspace plus a synthetic fixture for the skills branches).
6. **Gate and commit**: `mise run check`, then commit generator edits (the regenerated HTML is gitignored output, never committed).

## Where to change what

| File | What lives there |
| --- | --- |
| `extract.ts` | Graph builder: wraps `pi/extensions/subagents/definition.ts` (`compileDefinition`) plus settings/mcp/skills; extension inventory and activations come from `inventory.ts`/`activations.ts` below. New node/edge kinds start here |
| `inventory.ts` | SDK loader inventory (extension tools/commands, skills, load errors) replacing source-text scanning and the static skills walk; config-hermetic (in-memory settings), registration-gating env vars scrubbed; executes extension registration code in-process (see ADR 0022) |
| `activations.ts` | Static `setActiveTools` analysis (oxc AST): activator helpers, registration contexts, cross-file deps resolution; fail-loud diagnostics |
| `live.ts` | Opt-in live MCP overlay (`--live`): connects to declared servers with a bounded post-bind tool poll and overlays verified MCP tools and server status onto the declared baseline |
| `build.ts` | Assembler: loads graph + data, inlines `style.css` and `client.js`, writes the single HTML file. Card sizes (`CARD_DIM`), subtitle lines (`CT`/`CL`), body copy, and `Today:` counts live here; a new node type needs a `CARD_DIM` entry or layout falls back silently |
| `client.js` | Browser logic: layout, stacks, focus links, inspector, pan/zoom, and prompt state/DOM wiring (templates live in `prompts.ts`). Edit here for behavior changes |
| `prompts.ts` | Pure prompt builders (Scope skills / Change model / Restrict MCP templates); inlined by the build, called from `client.js` with prompt state |
| `skills.ts` | Pure workspace-skill resolution (`effectiveSkillNames`); inlined by the build |
| `hop2.ts` | Pure two-hop focus paths (`hop2Edges`, caller supplies the first-edge predicate); inlined by the build |
| `style.css` | Page and SVG styling (inlined by the build) |
| `concept-data.json` | Concepts (structural ones are filtered to the canvas, in JSON order) and `ownerConcept`; concept links are `STATIC_SPECS` in `build.ts` |
| `verify.mjs` / `test-extract.mjs` | Loop tools above; `verify.mjs` is local-manual-only (unpinned `agent-browser`, not a CI gate) |

## Framing notes

- Agent-designer view: all 6 concepts are visible on load with stacks collapsed; a focus link auto-expands the stacks it lands in. Canvas width is fixed (3 columns).
- Every structural concept with children needs a stack bar: `build.ts` generates bars from the structural concepts filtered (`cat === "structural"`) from `concept-data.json` in JSON order, and `computeLayout` dereferences the bar for open stacks. A missing bar throws mid-refresh and silently drops links.
- Output (`output/workspace-concept-map.html`) is gitignored generated output, never committed; rebuild after config or generator edits.
