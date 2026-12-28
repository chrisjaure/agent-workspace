# Concept map generator (provisional POC tooling)

Iteration loop while the layout is still moving. None of this assumes a final form; keep changes small and visual.

```sh
node docs/research/concept-map/build.mjs                 # regenerate ../workspace-concept-map.html
node docs/research/concept-map/verify.mjs                # rebuild to /tmp + headless browser smoke checks
node docs/research/concept-map/verify.mjs --shots        # also write screenshots to /tmp/workspace-map-shots/
node docs/research/concept-map/test-extract.mjs          # Node-only extractor checks (real + fixture workspace)
mise run map:verify                                      # same as verify.mjs
```

## Agent iteration loop

1. **Edit the right file** (table below). Browser behavior goes in `client.js` (plain script now, no template-literal escaping); page assembly, card dimensions/labels, and the `Today:` lines go in `build.mjs`.
2. **Syntax-check before building**: `node --check client.js` (the build also runs a `vm.Script` gate over the inlined script and fails first).
3. **Rebuild**: `node build.mjs` writes the committed `../workspace-concept-map.html`. `verify.mjs` rebuilds to `/tmp/workspace-map-verify.html` instead, so it never dirties the tree.
4. **Verify and look**: `node verify.mjs --shots`, then read the screenshots in `/tmp/workspace-map-shots/` (`shot-rest`, `shot-focus-architect`, `shot-simulate`, `shot-focus-root`). Assertions are count-based (concepts visible at rest, links per focus); update them in `verify.mjs` when a change intentionally alters counts.
5. **Extractor changes**: run `node test-extract.mjs` (real workspace plus a synthetic fixture for the skills branches).
6. **Gate and commit**: `mise run check`, then commit generator edits and the regenerated HTML together.

## Where to change what

| File | What lives there |
| --- | --- |
| `extract.mjs` | Graph builder: wraps `pi/extensions/subagents/definition.ts` (`compileDefinition`) plus settings/mcp/skills, `pi/extensions/` entry points, and `zellij/` artifacts on disk. New node/edge kinds start here |
| `build.mjs` | Assembler: loads graph + data, inlines `style.css` and `client.js`, writes the single HTML file. Card sizes (`CARD_DIM`), subtitle lines (`CT`/`CL`), body copy, and `Today:` counts live here; a new node type needs a `CARD_DIM` entry or layout falls back silently |
| `client.js` | All browser logic: layout, stacks, focus links, inspector, pan/zoom. Edit here for behavior changes |
| `style.css` | Page and SVG styling (inlined by the build) |
| `concept-data.json` | The 6 structural concepts and their curated links |
| `prompts.mjs` | Read-only prompt preview templates (skills scoping) |
| `verify.mjs` / `test-extract.mjs` | Loop tools above; not CI gates |

## Framing notes

- Agent-designer view: Harness and Surface are hidden on load (4 concepts visible) and appear via the **Harness + Surface** checkbox, Expand all, or automatically when a focus link lands in them (`contextVisible` in `client.js`). Canvas width follows the visible concepts.
- Every structural concept with children needs a stack bar: `build.mjs` generates bars from `STRUCT_IDS`, and `computeLayout` dereferences the bar for open stacks. A missing bar throws mid-refresh and silently drops links.
- Output (`../workspace-concept-map.html`) is committed so the PR shows the current state; rebuild after config or generator edits and commit the result together.
