# Concept map generator (provisional POC tooling)

Iteration loop while the layout is still moving. None of this assumes a final form; keep changes small and visual.

```sh
node docs/research/concept-map/build.mjs                 # regenerate ../workspace-concept-map.html
node docs/research/concept-map/verify.mjs                # rebuild to /tmp + headless browser smoke checks
node docs/research/concept-map/verify.mjs --shots        # also write screenshots to /tmp/workspace-map-shots/
node docs/research/concept-map/test-extract.mjs          # Node-only extractor checks (real + fixture workspace)
mise run map:verify                                      # same as verify.mjs
```

| File | What lives there |
| --- | --- |
| `extract.mjs` | Graph builder: wraps `pi/extensions/subagents/definition.ts` (`compileDefinition`) plus settings/mcp/skills on disk |
| `build.mjs` | Assembler: loads graph + data, inlines `style.css` and `client.js`, writes the single HTML file |
| `client.js` | All browser logic: layout, stacks, focus links, inspector, pan/zoom. Edit here for behavior changes |
| `style.css` | Page and SVG styling (inlined by the build) |
| `concept-data.json` | The 6 structural concepts and their curated links |
| `prompts.mjs` | Read-only prompt preview templates (skills scoping) |
| `verify.mjs` / `test-extract.mjs` | Loop tools above; not CI gates |

Output (`../workspace-concept-map.html`) is committed so the PR shows the current state; rebuild after config or generator edits and commit the result together.
