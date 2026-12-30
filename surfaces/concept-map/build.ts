// Generates surfaces/concept-map/output/workspace-concept-map.html from live workspace launcher config via extract.ts.
// Run from anywhere: node --disable-warning=ExperimentalWarning surfaces/concept-map/build.ts [--out PATH]
// (Invoke with --disable-warning=ExperimentalWarning: stripTypeScriptTypes warns.)
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph, WORKSPACE_ROOT } from "./extract.ts";
import type {
	ConceptData,
	ConceptGraph,
	GraphNode,
	NodeType,
} from "./schema.ts";
import { parseConceptData, parseConceptGraph } from "./schema.ts";

type ConceptBox = Omit<
	NonNullable<ConceptData["CONCEPTS"]>[number],
	"title" | "box"
> & {
	title: string;
	box: { x: number; y: number; w: number; h: number };
	today: string;
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argVal = (name: string, dflt: string): string => {
	const i = args.indexOf(name);
	return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const graphPath = argVal("--graph", "");
const live = args.includes("--live");
const outPath = argVal(
	"--out",
	path.join(HERE, "output", "workspace-concept-map.html"),
);

const css = fs.readFileSync(path.join(HERE, "style.css"), "utf8");
const clientJs = fs.readFileSync(path.join(HERE, "client.js"), "utf8");
// Pure Node-importable TS modules inlined ahead of client.js in dependency
// order; types are stripped with Node's erasable-syntax transform and the
// single export list is removed (no imports between them, so they share
// one script scope in the browser copy).
const PURE_MODULES = ["skills.ts", "hop2.ts", "prompts.ts"];
const pureJs = PURE_MODULES.map((name) => {
	const src = fs.readFileSync(path.join(HERE, name), "utf8");
	const strippedTypes = stripTypeScriptTypes(src);
	const stripped = strippedTypes.replace(/^export\s*\{[^}]*\};?\s*$/m, "");
	if (stripped === strippedTypes)
		throw new Error(name + ": no single export list found to strip");
	return (
		"// --- inlined from " +
		name +
		" (types and export list stripped) ---\n" +
		stripped
	);
}).join("\n");
const orig = parseConceptData(
	JSON.parse(
		fs.readFileSync(path.join(HERE, "concept-data.json"), "utf8"),
	) as unknown,
	"concept-data.json",
);
const graph: ConceptGraph = parseConceptGraph(
	graphPath
		? (JSON.parse(fs.readFileSync(graphPath, "utf8")) as unknown)
		: await buildGraph(WORKSPACE_ROOT, { live }),
	graphPath || "extract.buildGraph()",
);

const byType = <T extends NodeType>(
	t: T,
): Array<Extract<GraphNode, { type: T }>> =>
	graph.nodes.filter((n): n is Extract<GraphNode, { type: T }> => n.type === t);
const usedModels = byType("model").filter(
	(n) =>
		(n.detail.referencedCount || 0) > 0 ||
		(n.detail.blackholeRoles || []).length > 0,
).length;
const scopedModels = byType("model").filter(
	(n) => n.detail.scopedInSettings,
).length;

// concept-data.json is the single home for concept identity and ownership;
const ownerConcept = orig.ownerConcept;
const concepts: Array<ConceptBox> = (orig.CONCEPTS || [])
	.filter((c) => c.cat === "structural")
	.map((c) => ({
		...c,
		title: c.title.join(" "),
		box: { x: 0, y: 0, w: 336, h: 86 },
		today: "",
	}));

const mcpServerCount = byType("mcp").length;
const TODAY: Record<string, string> = {
	"agent-definition": `Today: ${byType("definition").length} AGENT.md + ${byType("root").length} root agent${byType("root").length === 1 ? "" : "s"}`,
	skill: `Today: ${byType("skill").filter((n) => n.detail.origin === "workspace").length} workspace + ${byType("skill").filter((n) => n.detail.origin === "private").length} private`,
	model: `Today: ${scopedModels} scoped · ${usedModels} in use`,
	tool: `Today: ${byType("tool").length} tools (${byType("tool").filter((n) => n.origin === "mcp").length} via MCP) + ${mcpServerCount} MCP server${mcpServerCount === 1 ? "" : "s"}`,
	command: `Today: ${byType("command").length} commands · human-run`,
	harness: `Today: Pi · ${byType("extension").length} local extensions · ${byType("package").length} packages`,
};
concepts.forEach((c) => {
	c.today = TODAY[c.id] || `Today: ${c.inst}`;
});

const esc = (s: unknown): string =>
	String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
const trunc = (s: unknown, n: number): string => {
	const str = String(s ?? "");
	return str.length > n ? str.slice(0, n - 1) + "…" : str;
};
const shortModel = (m: unknown): string =>
	String(m || "").replace(/^opencode-go\//, "");

function conceptSVG(c: ConceptBox): string {
	return (
		`<g class="node s concept-box" data-id="${esc(c.id)}" data-cat="structural" tabindex="0" role="button" aria-label="${esc(c.title)}">` +
		`<rect class="box" x="0" y="0" width="336" height="86" rx="10"/>` +
		`<rect class="accent-bar" x="12" y="12" width="4" height="62" rx="2"/>` +
		`<text class="title" font-size="15.5" x="26" y="29">${esc(c.title)}</text>` +
		`<text class="gloss" font-size="11.5" x="26" y="50">${esc(c.gloss)}</text>` +
		`<text class="inst" font-size="12" x="26" y="70">${esc(c.today)}</text></g>`
	);
}

function instCardContent(n: GraphNode): string {
	if (n.type === "definition") {
		const d = n.detail;
		const privTag =
			d.privateSkills && d.privateSkills.length
				? "+priv skill"
				: d.privateTools && d.privateTools.length
					? "+priv tool"
					: "";
		return (
			`<text class="inst-title" font-size="13.5" x="20" y="24">${esc(n.name)}</text>` +
			(privTag
				? `<text class="inst-tag" font-size="10" x="324" y="23" text-anchor="end">${esc(privTag)}</text>`
				: "") +
			`<text font-size="11.5" x="20" y="47" fill="var(--ink)">${esc(trunc(shortModel(d.model), 36))}</text>`
		);
	}
	if (n.type === "model") {
		const d = n.detail;
		const used = (d.referencedCount || 0) > 0;
		const bhRoles = d.blackholeRoles || [];
		const label =
			(d.isRootDefault ? "★ " : "") + (d.shortName || shortModel(n.label));
		const sub = used
			? "used ×" + d.referencedCount
			: bhRoles.length
				? "blackhole: " + bhRoles.join(", ")
				: "unused";
		return (
			`<text class="inst-title" font-size="10.5" x="12" y="16">${esc(trunc(label, 23))}</text>` +
			`<text class="${used || bhRoles.length ? "inst-sub used-line" : "inst-micro"}" font-size="10" x="12" y="32">${esc(trunc(sub, 27))}${d.isRootDefault ? " · root default" : ""}</text>`
		);
	}
	if (n.type === "skill") {
		const d = n.detail;
		if (d.origin === "private") {
			const privTitle = d.skillName || n.name || n.label;
			const privTag = d.ownerDefinition
				? `private · ${d.ownerDefinition}`
				: "private";
			return (
				`<text class="inst-title" font-size="12" x="16" y="20.5">${esc(privTitle)}</text>` +
				`<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">${esc(privTag)}</text>`
			);
		}
		const wsTag = d.disableModelInvocation
			? "not model-invocable"
			: `×${(d.inheritedByDefinitions || []).length} inherit`;
		return (
			`<text class="inst-title" font-size="12" x="16" y="20.5">${esc(n.label)}</text>` +
			`<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">${esc(wsTag)}</text>`
		);
	}
	if (n.type === "root") {
		const d = n.detail;
		const rootModel = shortModel(
			d.defaultModelResolved || d.defaultModelRaw || "unset",
		);
		return (
			`<text class="inst-title" font-size="13.5" x="20" y="24">root agent</text>` +
			`<text class="inst-tag" font-size="10" x="324" y="23" text-anchor="end">pi/settings.json</text>` +
			`<text font-size="11.5" x="20" y="47" fill="var(--ink)">${esc(trunc(rootModel, 36))} · root default</text>`
		);
	}
	if (n.type === "tool") {
		const d = n.detail;
		if (n.origin === "mcp") {
			return (
				`<text class="inst-title" font-size="12" x="14" y="21.5">${esc(trunc(n.label, 19))}</text>` +
				`<text class="inst-tag" font-size="10" x="153" y="21" text-anchor="end">MCP</text>`
			);
		}
		const count =
			"declaredByCount" in n.summary ? n.summary.declaredByCount : 0;
		return (
			`<text class="inst-title" font-size="12" x="14" y="21.5">${esc(trunc(n.name, 19))}</text>` +
			`<text class="inst-tag" font-size="10" x="153" y="21" text-anchor="end">${count === 0 ? "priv" : "×" + count}</text>`
		);
	}
	if (n.type === "command") {
		const d = n.detail;
		return (
			`<text class="inst-title" font-size="12" x="16" y="20.5">${esc(trunc(n.label, 30))}</text>` +
			`<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">${esc(trunc((d.providedBy || "") + " ext", 16))}</text>`
		);
	}
	if (n.type === "package") {
		let pl = n.label.replace(/^npm:/, "");
		const vat = pl.lastIndexOf("@");
		if (vat > 0) pl = pl.slice(0, vat);
		if (pl.charAt(0) === "@" && pl.indexOf("/") >= 0)
			pl = pl.slice(pl.indexOf("/") + 1);
		if (!pl) pl = n.label;
		return (
			`<text class="inst-title" font-size="11.5" x="16" y="20.5">${esc(trunc(pl, 36))}</text>` +
			`<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">pkg</text>`
		);
	}
	if (n.type === "extension") {
		return (
			`<text class="inst-title" font-size="12" x="16" y="17">${esc(trunc(n.label, 30))}</text>` +
			`<text class="inst-tag" font-size="10" x="326" y="17" text-anchor="end">ext</text>` +
			`<text class="inst-sub" font-size="10.5" x="16" y="33">${esc(trunc(n.subtitle, 42))}</text>`
		);
	}
	if (n.type === "mcp") {
		const d = n.detail;
		const userCount = (d.declaredByDefinitions || []).length;
		return (
			`<text class="inst-title" font-size="11.5" x="16" y="20.5">${esc(trunc(n.label, 36))}</text>` +
			`<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">MCP · ${userCount} user${userCount === 1 ? "" : "s"}</text>`
		);
	}
	return `<text class="inst-title" font-size="12" x="14" y="21">${esc((n as GraphNode).label)}</text>`;
}

const CARD_DIM: Record<NodeType, { w: number; h: number }> = {
	definition: { w: 336, h: 58 },
	model: { w: 163, h: 40 },
	skill: { w: 336, h: 32 },
	root: { w: 336, h: 58 },
	tool: { w: 163, h: 34 },
	package: { w: 336, h: 32 },
	extension: { w: 336, h: 40 },
	mcp: { w: 336, h: 32 },
	command: { w: 336, h: 34 },
};

function instSVG(n: GraphNode): string {
	const dim = CARD_DIM[n.type];
	const used = n.type === "model" && n.detail.referencedCount > 0;
	const unused = n.type === "model" && !used;
	const boxCls =
		"box inst-box" +
		(used ? " used" : "") +
		(unused ? " unused" : "") +
		(n.type === "skill" && n.detail.origin === "private" ? " private" : "");
	const accentH = dim.h - 14;
	return (
		`<g class="inst-node ${esc(n.type)}" data-id="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(n.label)}" style="display:none">` +
		`<rect class="${boxCls}" x="0" y="0" width="${dim.w}" height="${dim.h}" rx="8"/>` +
		`<rect class="inst-accent" x="5" y="7" width="3.5" height="${accentH}" rx="2"/>` +
		instCardContent(n) +
		`</g>`
	);
}

const stackBarHTML = concepts
	.map((c) => c.id)
	.map(
		(id) =>
			`<g class="stack-bar" data-concept-bar="${id}" tabindex="0" role="button" aria-label="Toggle instances for ${esc(id)}">` +
			`<rect class="deck-rect deck-2" x="8" y="7" width="320" height="26" rx="7"/>` +
			`<rect class="deck-rect deck-1" x="4" y="3.5" width="328" height="27" rx="7"/>` +
			`<rect class="bar-box" x="0" y="0" width="336" height="28" rx="7"/>` +
			`<text class="bar-label" x="14" y="19" font-size="11.5">▸ Show instances</text></g>`,
	)
	.join("\n");

const jsonScript = (id: string, obj: unknown): string =>
	`<script type="application/json" id="${id}">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Workspace concept map - progressive stacks</title>
<style>
${css}
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div>
      <div class="eyebrow">Concept model · Agent workspace</div>
      <h1>Workspace structure and live launcher config</h1>
      <p class="lede">The ${concepts.length} structural concepts of the workspace, with real declared instances tucked into stacks beneath each concept. Click a concept to inspect it; click a card to draw links to its dependency cards.</p>
      <div><span class="banner">Declared launcher config · not live session state</span></div>
    </div>
    <div class="controls">
      <button type="button" class="btn" id="collapse-all">Collapse all</button>
      <button type="button" class="btn" id="expand-all">Expand all</button>
      <button type="button" class="btn" id="theme-toggle" aria-pressed="false">Dark mode</button>
    </div>
  </header>

  <div class="layout">
    <div class="map-area">
      <div class="map-card">
        <div class="map-toolbar">
          <div class="legend">
            <span class="legend-item"><span class="line-sample" style="border-color:var(--s-accent)"></span>Declared model / skill link</span>
            <span class="legend-item"><span class="line-sample cross" style="border-color:var(--sim)"></span>Simulation preview</span>
          </div>
          <span class="map-hint">Click ▸ bar to expand a stack · click card to draw links to its dependencies</span>
        </div>
        <div class="map-scroll">
          <div class="map-canvas">
            <svg id="concept-svg" viewBox="0 0 1120 980" role="group" aria-label="Workspace concept and instance map">
              <defs>
                <marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="3.5" markerHeight="3.5" orient="auto-start-reverse"><path class="arr-head" d="M0 0L10 5L0 10z"/></marker>
                <marker id="arr-hi" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="3.5" markerHeight="3.5" orient="auto-start-reverse"><path class="arr-head-hi" d="M0 0L10 5L0 10z"/></marker>
                <marker id="arr-sim" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="3.5" markerHeight="3.5" orient="auto-start-reverse"><path class="arr-head-sim" d="M0 0L10 5L0 10z"/></marker>
              </defs>
              <rect id="svg-bg" x="-4000" y="-4000" width="12000" height="12000" fill="transparent"/>
              <g id="instance-edges"></g>
              <g id="instance-nodes">
${graph.nodes.map(instSVG).join("\n")}
              </g>
              <g id="concept-nodes">
${concepts.map(conceptSVG).join("\n")}
              </g>
              <g id="stack-bars">
${stackBarHTML}
              </g>
            </svg>
          </div>
        </div>
      </div>
    </div>
    <aside class="inspector" id="inspector" aria-live="polite"></aside>
  </div>

  <footer>Structural concepts and declared launcher config · Single-file offline HTML · Source: agents/, pi/</footer>
</div>

${jsonScript("graph-data", graph)}
${jsonScript("concept-data", { concepts, ownerConcept })}
${jsonScript("instance-data", { cardDim: CARD_DIM })}

<script>
${pureJs}
${clientJs}</script>
</body>
</html>
`;

new vm.Script(pureJs + "\n" + clientJs, { filename: "concept-map-inline.js" });
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, html);
console.log(
	"wrote " +
		outPath +
		" (" +
		html.length +
		" bytes, nodes=" +
		graph.nodes.length +
		")",
);
