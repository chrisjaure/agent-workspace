// Provisional POC loop tool: rebuilds the map to a temp HTML and smoke-checks
// rendering in one headless browser session. Not a CI gate (yet).
// Usage: node surfaces/concept-map/verify.mjs [--shots]
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hop2Edges } from "./hop2.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_HTML = "/tmp/workspace-map-verify.html";
const SHOTS = process.argv.includes("--shots")
	? "/tmp/workspace-map-shots"
	: null;
const SESSION = "mapverify";

execFileSync(
	"node",
	[
		"--disable-warning=ExperimentalWarning",
		path.join(HERE, "build.ts"),
		"--out",
		OUT_HTML,
	],
	{
		stdio: "inherit",
	},
);
// Expectations are derived from the graph embedded in the built HTML
// (and concept-data.json), not pinned to today's live config: adding or
// removing a skill, agent, command, extension, model, or MCP server
// must not fail this smoke. Edge expectations mirror the client's draw
// rule (incident edges passing focusEdgePasses, plus deduped hop-2
// edges) over graph data, so a client that drops or duplicates a link
// still fails. Fixture tests own extractor correctness; this file owns
// rendering of whatever the current graph contains.
const builtHtml = readFileSync(OUT_HTML, "utf8");
const graphDataMatch = builtHtml.match(
	/<script type="application\/json" id="graph-data">([\s\S]*?)<\/script>/,
);
assert.ok(graphDataMatch, "built HTML embeds graph-data");
const graph = JSON.parse(graphDataMatch[1]);
const graphNodeById = new Map(graph.nodes.map((n) => [n.id, n]));
const conceptCount = JSON.parse(
	readFileSync(path.join(HERE, "concept-data.json"), "utf8"),
).CONCEPTS.filter((c) => c.cat === "structural").length;
const restCardCount = graph.nodes.filter(
	(n) => n.type === "definition" || n.type === "root",
).length;
const byLabel = (a, b) => a.label.localeCompare(b.label);
const invocableSkills = graph.nodes
	.filter(
		(n) =>
			n.type === "skill" &&
			n.detail.origin === "workspace" &&
			!n.detail.disableModelInvocation,
	)
	.sort(byLabel);
const privateSkills = graph.nodes.filter(
	(n) => n.type === "skill" && n.detail.origin !== "workspace",
);
const nonInvocableSkills = graph.nodes
	.filter(
		(n) =>
			n.type === "skill" &&
			n.detail.origin === "workspace" &&
			n.detail.disableModelInvocation,
	)
	.sort(byLabel);
const expectedSkillOrder = [
	...invocableSkills,
	...privateSkills,
	...nonInvocableSkills,
].map((n) => n.id);
const expectedSkillCheckboxes = invocableSkills.map(
	(n) => n.detail.skillName || n.name,
);
function focusEdgePasses(e, sel) {
	if (e.explicit) {
		const other = e.source === sel ? e.target : e.source;
		return !(
			other &&
			graphNodeById.get(other)?.type === "package" &&
			e.kind !== "uses-model"
		);
	}
	return e.kind === "inherits-skill-discovery" && e.source === sel;
}
function expectedDrawnEdges(sel) {
	const seen = new Map();
	const key = (e) => `${e.source}|${e.target}|${e.kind}`;
	for (const e of graph.edges) {
		if ((e.source === sel || e.target === sel) && focusEdgePasses(e, sel)) {
			seen.set(key(e), e);
		}
	}
	let hop2 = 0;
	const hop2Drawn = [];
	for (const h of hop2Edges(sel, graph.nodes, graph.edges, focusEdgePasses)) {
		if (!seen.has(key(h.edge))) {
			seen.set(key(h.edge), h.edge);
			hop2Drawn.push(h.edge);
			hop2++;
		}
	}
	const byKind = {};
	for (const e of seen.values()) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
	return { total: seen.size, hop2, byKind, hop2Edges: hop2Drawn };
}
const dedupedEdgeCount = (pred) =>
	new Set(
		graph.edges.filter(pred).map((e) => `${e.source}|${e.target}|${e.kind}`),
	).size;
// Scenario subjects for the walkthrough below are likewise read from the
// graph, not named: each section runs only when its subject exists, so
// removing a command, tool, definition, or extension skips that section
// instead of failing on a missing card.
const hasEdge = (pred) => graph.edges.some(pred);
const rootNode = graph.nodes.find((n) => n.type === "root");
const focusedDef =
	graph.nodes.find(
		(n) =>
			n.type === "definition" &&
			hasEdge((e) => e.kind === "loads-skill-private" && e.source === n.id),
	) || graph.nodes.find((n) => n.type === "definition");
const commandProvider = graph.nodes.find(
	(n) =>
		n.type === "extension" &&
		hasEdge((e) => e.kind === "provides-command" && e.source === n.id),
);
const activatingCommand = graph.nodes.find(
	(n) =>
		n.type === "command" &&
		hasEdge((e) => e.kind === "activates-tool" && e.source === n.id),
);
const activatingTool = graph.nodes.find(
	(n) =>
		n.type === "tool" &&
		hasEdge((e) => e.kind === "activates-tool" && e.source === n.id),
);
const activationTargets = (id) =>
	[
		...new Set(
			graph.edges
				.filter((e) => e.source === id && e.kind === "activates-tool")
				.map((e) => e.target),
		),
	].sort();
const mcpDefinition = graph.nodes.find(
	(n) =>
		n.type === "definition" &&
		hasEdge((e) => e.kind === "declares-mcp" && e.source === n.id),
);
const hop2Tool = graph.nodes.find(
	(n) =>
		n.type === "tool" &&
		graph.edges.some(
			(e) =>
				e.target === n.id &&
				e.kind === "provides-tool" &&
				graphNodeById.get(e.source)?.type === "extension" &&
				rootNode &&
				hasEdge(
					(x) =>
						x.source === rootNode.id &&
						x.target === e.source &&
						x.kind === "loads-extension",
				),
		),
);

if (SHOTS) {
	rmSync(SHOTS, { recursive: true, force: true });
	mkdirSync(SHOTS, { recursive: true });
}

const run = (...args) =>
	execFileSync("agent-browser", ["--session", SESSION, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
const evalJson = (js) => {
	let v = JSON.parse(run("eval", js).trim());
	if (typeof v === "string") {
		try {
			v = JSON.parse(v);
		} catch {}
	}
	return v;
};
const click = (js) => evalJson(js + '; "done"');
const shot = (name) => {
	if (SHOTS) run("screenshot", "--full", path.join(SHOTS, name));
};

const visibleCards = `Array.from(document.querySelectorAll('#instance-nodes .inst-node')).filter(g => g.style.display !== 'none')`;
const edgePaths = `Array.from(document.querySelectorAll('#instance-edges path'))`;

try {
	try {
		run("close");
	} catch {}
	run("set", "viewport", "1800", "2400");
	run("open", "file://" + OUT_HTML);

	const rest = evalJson(`JSON.stringify({
    concepts: document.querySelectorAll('#concept-nodes .concept-box').length,
    visibleConcepts: Array.from(document.querySelectorAll('#concept-nodes .concept-box')).filter(g => g.style.display !== 'none').length,
    modeSelect: !!document.getElementById('mode-select'),
    visibleCards: (${visibleCards}).length,
    instEdges: document.querySelectorAll('#instance-edges path').length,
    childChips: document.querySelectorAll('.child-chip').length,
  })`);
	assert.equal(rest.concepts, conceptCount, "rest: structural concept boxes");
	assert.equal(
		rest.visibleCards,
		restCardCount,
		"rest: visible cards are the root agent + definitions",
	);
	assert.equal(rest.instEdges, 0, "rest: no arrows at rest");
	assert.equal(rest.childChips, 0, "rest: no child chips");
	assert.equal(
		rest.visibleConcepts,
		conceptCount,
		"rest: all structural concepts visible (Harness always on, Surface removed)",
	);
	assert.equal(
		evalJson(`!!document.getElementById('context-toggle')`),
		false,
		"rest: no Harness + Surface toggle",
	);
	assert.equal(rest.modeSelect, false, "rest: no mode dropdown");
	console.log("PASS rest");
	shot("shot-rest.png");

	assert.ok(focusedDef, "walkthrough: graph has a definition to focus");
	click(
		`document.querySelector('.inst-node[data-id="${focusedDef.id}"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const focus = evalJson(`JSON.stringify({
    edges: ${edgePaths}.length,
    badTargets: ${edgePaths}.filter(p => { const el = document.querySelector('.inst-node[data-id="' + p.getAttribute('data-target') + '"]'); return !el || el.style.display === 'none'; }).length,
    relatedCount: document.querySelectorAll('.inst-node.related').length,
    relatedDimmedOverlap: document.querySelectorAll('.inst-node.related.dimmed-inst').length,
  })`);
	const focusedDrawn = expectedDrawnEdges(focusedDef.id);
	assert.equal(
		focus.edges,
		focusedDrawn.total,
		"definition focus: draws every expected incident link",
	);
	// .related is marked from unfiltered incident edges plus hop-2
	// endpoints, so its card count need not equal the drawn-link count
	// (multi-kind pairs, package cards). Only sanity-check it here.
	assert.ok(
		focus.relatedCount > 0,
		"definition focus: linked cards are marked related",
	);
	assert.equal(
		focus.relatedDimmedOverlap,
		0,
		"definition focus: no card is both related and dimmed",
	);
	assert.equal(
		focus.badTargets,
		0,
		"definition focus: every link lands on a visible card",
	);
	console.log("PASS focus definition");
	shot("shot-focus-definition.png");

	// Skill stack grouping top-to-bottom: invocable, private, non-invocable.
	const skillOrder = evalJson(`JSON.stringify(
    Array.from(document.querySelectorAll('.inst-node.skill'))
      .filter(g => g.style.display !== 'none')
      .map(g => { const t = g.getAttribute('transform') || ''; return { id: g.getAttribute('data-id'), y: parseFloat(t.slice(t.indexOf(',') + 1)) || 0 }; })
      .sort((a, b) => a.y - b.y)
      .map(x => x.id)
  )`);
	assert.deepEqual(
		skillOrder,
		expectedSkillOrder,
		"skill stack grouped: invocable, private, non-invocable",
	);
	console.log("PASS skill grouping");

	// Scoping checkboxes list only model-invocable workspace skills; the
	// non-invocable ones cannot be scoped in.
	const skillCheckboxes = evalJson(`JSON.stringify(
    [...document.querySelectorAll('.prompt-skill')].map(c => c.value)
  )`);
	assert.deepEqual(
		skillCheckboxes,
		expectedSkillCheckboxes,
		"prompt skill checkboxes are the invocable workspace skills",
	);
	console.log("PASS skill checkboxes exclude non-invocable");

	// Skills picker drives the simulation: uncheck all but the first two
	// invocable skills. Re-query per click: each change re-renders the
	// inspector (detaches prior nodes).
	const sameNameSet = (a, b) =>
		a.length === b.length &&
		[...a].sort().join("\n") === [...b].sort().join("\n");
	const initialScopable = focusedDef.detail.skillsPresent
		? (focusedDef.detail.skills || [])
				.map((raw) =>
					expectedSkillCheckboxes.find(
						(name) => raw === name || raw.endsWith("/" + name),
					),
				)
				.filter(Boolean)
		: [...expectedSkillCheckboxes];
	let simKeep = expectedSkillCheckboxes.slice(0, 2);
	if (sameNameSet(simKeep, initialScopable)) {
		simKeep = expectedSkillCheckboxes.slice(1);
	}
	const canSimulate =
		simKeep.length > 0 && !sameNameSet(simKeep, initialScopable);
	if (!canSimulate) {
		console.log(
			"SKIP simulate: no invocable-skill subset differs from initial",
		);
	} else {
		click(`(() => {
    const keep = ${JSON.stringify(simKeep)};
    let guard = 0;
    while (guard++ < ${expectedSkillCheckboxes.length + 5}) {
      const cb = [...document.querySelectorAll('.prompt-skill')].find(c => c.checked !== keep.includes(c.value));
      if (!cb) break;
      cb.checked = keep.includes(cb.value);
      cb.dispatchEvent(new Event('change', {bubbles:true}));
    }
  })()`);
		const sim = evalJson(`JSON.stringify({
    simPaths: ${edgePaths}.filter(p => p.getAttribute('data-sim') === 'true').length,
    inheritsPaths: ${edgePaths}.filter(p => (p.getAttribute('data-kind') || '').includes('inherits-skill-discovery')).length,
    banner: !!document.getElementById('sim-banner'),
    prompt: document.getElementById('prompt-preview').value,
  })`);
		assert.equal(
			sim.simPaths,
			simKeep.length,
			"simulate: simulated-skill links",
		);
		assert.equal(
			sim.inheritsPaths,
			0,
			"simulate: inherited-skill links suppressed",
		);
		assert.ok(sim.banner, "simulate: banner shown");
		for (const kept of simKeep) {
			assert.ok(
				sim.prompt.includes(`- ${kept}`),
				`simulate prompt lists ${kept}`,
			);
		}
		const simOmitted = expectedSkillCheckboxes.find(
			(name) => !simKeep.includes(name),
		);
		if (simOmitted) {
			assert.ok(
				!sim.prompt.includes(`- ${simOmitted}`),
				"simulate prompt omits unchecked skills",
			);
		}
		console.log("PASS simulate");
		shot("shot-simulate.png");

		click(
			`document.getElementById('reset-sim').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
		);
		const afterReset = evalJson(
			`(${edgePaths}).filter(p => p.getAttribute('data-sim') === 'true').length`,
		);
		assert.equal(afterReset, 0, "simulate reset: no simulated links");
	}

	// Prompt builders: Change model and Restrict MCP generate from the picker, in-browser.
	click(
		`(() => { const a = document.getElementById('prompt-action'); a.value = 'model'; a.dispatchEvent(new Event('change', {bubbles:true})); })()`,
	);
	const pickedModel = graph.nodes
		.filter((n) => n.type === "model")
		.find((n) => n.detail.modelId !== focusedDef.detail.model)?.detail.modelId;
	assert.ok(
		pickedModel,
		"model prompt: graph has a model differing from the definition's current model",
	);
	click(
		`(() => { const s = document.getElementById('prompt-model'); s.value = ${JSON.stringify(pickedModel)}; s.dispatchEvent(new Event('change', {bubbles:true})); })()`,
	);
	const modelPrompt = evalJson(
		`document.getElementById('prompt-preview').value`,
	);
	assert.ok(
		modelPrompt.includes(`switch ${focusedDef.name} to a different model`),
		"model prompt names the definition",
	);
	assert.ok(
		modelPrompt.includes(`model: ${pickedModel}`),
		"model prompt writes the picked model",
	);
	assert.ok(
		modelPrompt.includes(`/${focusedDef.detail.path}`),
		"model prompt targets the definition file",
	);
	click(
		`(() => { const a = document.getElementById('prompt-action'); a.value = 'mcp'; a.dispatchEvent(new Event('change', {bubbles:true})); })()`,
	);
	const firstMcpNode = graph.nodes.find((n) => n.type === "mcp");
	const firstMcpServer = firstMcpNode?.detail.serverName;
	const firstMcpPattern = firstMcpNode?.detail.toolPattern;
	assert.ok(
		firstMcpServer && firstMcpPattern,
		"mcp prompt: graph has a server with a tool pattern to pick",
	);
	// Normalize picker state first: the focused definition may start with
	// some servers checked, and toggling blindly would uncheck one.
	click(`(() => {
    let guard = 0;
    while (guard++ < ${graph.nodes.filter((n) => n.type === "mcp").length + 5}) {
      const cb = [...document.querySelectorAll('.prompt-mcp')].find(c => c.checked);
      if (!cb) break;
      cb.click();
    }
  })()`);
	click(`document.querySelector('.prompt-mcp').click()`);
	const mcpOn = evalJson(`document.getElementById('prompt-preview').value`);
	assert.ok(
		mcpOn.includes(`- ${firstMcpServer}`),
		"mcp prompt lists the checked server",
	);
	assert.ok(
		mcpOn.includes(firstMcpPattern),
		"mcp prompt notes the auto-added wildcard",
	);
	click(`document.querySelector('.prompt-mcp').click()`);
	const mcpOff = evalJson(`document.getElementById('prompt-preview').value`);
	assert.ok(
		mcpOff.includes("mcp: []"),
		"mcp prompt with none checked writes mcp: []",
	);
	console.log("PASS prompt builders");

	click(
		`document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))`,
	);
	const cleared = evalJson(`(${edgePaths}).length`);
	assert.equal(cleared, 0, "Escape clears all links");
	console.log("PASS escape clears");

	// No pan/zoom: no zoom controls, no viewport transform group, and a wheel
	// event over the canvas is not intercepted (the page scrolls).
	const noPanZoom = evalJson(`(() => {
    const svg = document.getElementById('concept-svg');
    const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -240, clientX: 400, clientY: 300 });
    svg.dispatchEvent(ev);
    return JSON.stringify({
      zoomIn: !!document.getElementById('zoom-in'),
      zoomOut: !!document.getElementById('zoom-out'),
      zoomFit: !!document.getElementById('zoom-fit'),
      viewport: !!document.getElementById('viewport'),
      prevented: ev.defaultPrevented,
    });
  })()`);
	assert.deepEqual(
		noPanZoom,
		{
			zoomIn: false,
			zoomOut: false,
			zoomFit: false,
			viewport: false,
			prevented: false,
		},
		"no pan/zoom controls or viewport transform; wheel scrolls the page",
	);
	console.log("PASS no pan/zoom");

	assert.ok(rootNode, "root focus: graph has a root agent");
	click(
		`document.querySelector('.inst-node[data-id="${rootNode.id}"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const rootFocus = evalJson(`JSON.stringify({
    byKind: ${edgePaths}.reduce((a,p) => { const k = p.getAttribute('data-kind'); a[k] = (a[k]||0)+1; return a; }, {}),
    badTargets: ${edgePaths}.filter(p => { const el = document.querySelector('.inst-node[data-id="' + p.getAttribute('data-target') + '"]'); return !el || el.style.display === 'none'; }).length,
    harnessVisible: document.querySelector('#concept-nodes .concept-box[data-id="harness"]').style.display !== 'none',
    hop2: ${edgePaths}.filter(p => (p.getAttribute('class') || '').includes('hop2')).length,
  })`);
	const rootDrawn = expectedDrawnEdges(rootNode.id);
	for (const kind of [
		"loads-extension",
		"root-default-tool",
		"root-default-model",
		"provides-tool",
	]) {
		assert.equal(
			rootFocus.byKind[kind] || 0,
			rootDrawn.byKind[kind] || 0,
			`root focus: ${kind} links match the graph`,
		);
	}
	assert.equal(
		rootFocus.byKind["root-package"] || 0,
		rootDrawn.byKind["root-package"] || 0,
		"root focus: harness package links match the graph",
	);
	assert.equal(
		rootFocus.badTargets,
		0,
		"root focus: every link lands on a visible card",
	);
	assert.ok(rootFocus.harnessVisible, "root focus: Harness auto-revealed");
	// Independent of hop2Edges (which the derivation above shares with
	// the client): hop-2 stays tools-only, commands are never second hop.
	assert.equal(
		rootFocus.byKind["provides-command"] || 0,
		0,
		"root focus: no hop-2 command links (tools first)",
	);
	assert.equal(
		rootFocus.hop2,
		rootDrawn.hop2,
		"root focus: dashed hop-2 edges",
	);
	console.log("PASS root focus reveals harness");
	shot("shot-focus-root.png");

	// Commands: the first extension providing commands draws one link per
	// command it provides.
	if (commandProvider) {
		click(
			`document.querySelector('.inst-node[data-id="${commandProvider.id}"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
		);
		const cmdCount = evalJson(
			`(${edgePaths}).filter(p => p.getAttribute('data-kind') === 'provides-command').length`,
		);
		assert.equal(
			cmdCount,
			dedupedEdgeCount(
				(e) => e.source === commandProvider.id && e.kind === "provides-command",
			),
			"command provider focus: provides-command links match the graph",
		);
		console.log("PASS command provider commands");
	} else {
		console.log(
			"SKIP command provider commands: no extension provides commands",
		);
	}

	if (activatingCommand) {
		click(
			`document.querySelector('.inst-node[data-id="${activatingCommand.id}"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
		);
		const commandFocus = evalJson(`JSON.stringify({
    targets: [...new Set((${edgePaths}).filter(p => p.getAttribute('data-kind') === 'activates-tool').map(p => p.getAttribute('data-target')))].sort(),
  })`);
		assert.deepEqual(
			commandFocus.targets,
			activationTargets(activatingCommand.id),
			"activating command focus: activates-tool targets match the graph",
		);
		console.log("PASS activating command");
		shot("shot-focus-command.png");
	} else {
		console.log("SKIP activating command: no command activates a tool");
	}

	if (activatingTool) {
		click(
			`document.querySelector('.inst-node[data-id="${activatingTool.id}"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
		);
		const activatingFocus = evalJson(`JSON.stringify({
    targets: [...new Set((${edgePaths}).filter(p => p.getAttribute('data-kind') === 'activates-tool').map(p => p.getAttribute('data-target')))].sort(),
  })`);
		assert.deepEqual(
			activatingFocus.targets,
			activationTargets(activatingTool.id),
			"activating tool focus: activates-tool targets match the graph",
		);
		console.log("PASS activating tool");
	} else {
		console.log("SKIP activating tool: no tool activates another tool");
	}

	// Two-hop (tools only), forward: definition -> MCP server -> exposed tools.
	if (mcpDefinition) {
		click(
			`document.querySelector('.inst-node[data-id="${mcpDefinition.id}"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
		);
		const mcpDefFocus = evalJson(`JSON.stringify({
    exposed: ${edgePaths}.filter(p => p.getAttribute('data-kind') === 'mcp-exposes-tool').length,
    exposedHop2: ${edgePaths}.filter(p => p.getAttribute('data-kind') === 'mcp-exposes-tool' && (p.getAttribute('class') || '').includes('hop2')).length,
    declaresMcp: ${edgePaths}.filter(p => p.getAttribute('data-kind') === 'declares-mcp').length,
  })`);
		assert.equal(
			mcpDefFocus.declaresMcp,
			dedupedEdgeCount(
				(e) => e.source === mcpDefinition.id && e.kind === "declares-mcp",
			),
			"MCP definition focus: declares-mcp links match the graph",
		);
		const mcpExposed = expectedDrawnEdges(mcpDefinition.id).byKind[
			"mcp-exposes-tool"
		];
		assert.equal(
			mcpDefFocus.exposed,
			mcpExposed,
			"MCP definition focus: hop-2 MCP-exposed tools match the graph",
		);
		assert.equal(
			mcpDefFocus.exposedHop2,
			mcpExposed,
			"MCP definition focus: exposed-tool links are hop-2 (dashed)",
		);
		console.log("PASS MCP definition two-hop tools");
	} else {
		console.log("SKIP MCP two-hop: no definition declares an MCP server");
	}

	// Two-hop, backward: tool <- extension <- root agent.
	if (hop2Tool) {
		click(
			`document.querySelector('.inst-node[data-id="${hop2Tool.id}"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
		);
		const hop2Focus = evalJson(`JSON.stringify({
    hop2Loads: [...new Set((${edgePaths}).filter(p => p.getAttribute('data-kind') === 'loads-extension' && (p.getAttribute('class') || '').includes('hop2')).map(p => p.getAttribute('data-source')))].sort(),
  })`);
		assert.deepEqual(
			hop2Focus.hop2Loads,
			[
				...new Set(
					expectedDrawnEdges(hop2Tool.id)
						.hop2Edges.filter((e) => e.kind === "loads-extension")
						.map((e) => e.source),
				),
			].sort(),
			"hop-2 tool focus: dashed hop-2 loads-extension sources match the graph",
		);
		console.log("PASS hop-2 tool two-hop to root agent");
	} else {
		console.log("SKIP hop-2 tool: no extension-provided tool loaded by root");
	}

	// Parent (concept) focus draws no arrows, dims nothing, and has no
	// related-concept chips in the inspector.
	click(
		`document.querySelector('.concept-box[data-id="harness"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const harnessFocus = evalJson(`JSON.stringify({
    staticEdges: document.querySelectorAll('#edges-static .edge').length,
    dimmed: document.querySelectorAll('#concept-nodes .concept-box.dimmed').length,
    selected: document.querySelector('.concept-box[data-id="harness"]').classList.contains('selected'),
    chips: document.querySelectorAll('.rel-chip[data-concept]').length,
  })`);
	assert.equal(harnessFocus.staticEdges, 0, "harness focus: no concept arrows");
	assert.equal(harnessFocus.dimmed, 0, "harness focus: nothing dimmed");
	assert.equal(harnessFocus.selected, true, "harness focus: box selected");
	assert.equal(
		harnessFocus.chips,
		0,
		"harness focus: no related-concept chips",
	);
	console.log("PASS harness concept focus: no arrows, no dimming, no chips");
	shot("shot-focus-harness.png");

	click(
		`document.querySelector('.concept-box[data-id="agent-definition"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const defFocus = evalJson(`JSON.stringify({
    staticEdges: document.querySelectorAll('#edges-static .edge').length,
    dimmed: document.querySelectorAll('#concept-nodes .concept-box.dimmed').length,
    chips: document.querySelectorAll('.rel-chip[data-concept]').length,
  })`);
	assert.equal(
		defFocus.staticEdges,
		0,
		"agent-definition focus: no concept arrows",
	);
	assert.equal(defFocus.dimmed, 0, "agent-definition focus: nothing dimmed");
	assert.equal(
		defFocus.chips,
		0,
		"agent-definition focus: no related-concept chips",
	);
	console.log("PASS agent-definition concept focus: no arrows, no chips");

	const errors = run("errors").trim();
	assert.ok(
		!errors || /no errors/i.test(errors),
		"no browser errors, got: " + errors.slice(0, 400),
	);
	console.log("PASS no browser errors");
	console.log("VERIFY OK" + (SHOTS ? ` (screenshots: ${SHOTS})` : ""));
} finally {
	try {
		run("close");
	} catch {}
}
