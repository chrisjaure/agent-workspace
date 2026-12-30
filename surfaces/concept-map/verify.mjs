// Provisional POC loop tool: rebuilds the map to a temp HTML and smoke-checks
// rendering in one headless browser session. Not a CI gate (yet).
// Usage: node surfaces/concept-map/verify.mjs [--shots]
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
	assert.equal(rest.concepts, 6, "rest: 6 concept boxes");
	assert.equal(
		rest.visibleCards,
		7,
		"rest: 7 cards visible (root agent + 6 definitions)",
	);
	assert.equal(rest.instEdges, 0, "rest: no arrows at rest");
	assert.equal(rest.childChips, 0, "rest: no child chips");
	assert.equal(
		rest.visibleConcepts,
		6,
		"rest: all 6 concepts visible (Harness always on, Surface removed)",
	);
	assert.equal(
		evalJson(`!!document.getElementById('context-toggle')`),
		false,
		"rest: no Harness + Surface toggle",
	);
	assert.equal(rest.modeSelect, false, "rest: no mode dropdown");
	console.log("PASS rest");
	shot("shot-rest.png");

	click(
		`document.querySelector('.inst-node[data-id="definition:architect"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const focus = evalJson(`JSON.stringify({
    edges: ${edgePaths}.length,
    badTargets: ${edgePaths}.filter(p => { const el = document.querySelector('.inst-node[data-id="' + p.getAttribute('data-target') + '"]'); return !el || el.style.display === 'none'; }).length,
    relatedCount: document.querySelectorAll('.inst-node.related').length,
    relatedDimmedOverlap: document.querySelectorAll('.inst-node.related.dimmed-inst').length,
  })`);
	assert.equal(
		focus.edges,
		13,
		"focus architect: 13 links (1 model, 6 invocable skills, 1 private skill, 5 tools)",
	);
	assert.equal(
		focus.relatedCount,
		13,
		"focus architect: exactly the 13 linked cards are related",
	);
	assert.equal(
		focus.relatedDimmedOverlap,
		0,
		"focus architect: no card is both related and dimmed",
	);
	assert.equal(
		focus.badTargets,
		0,
		"focus architect: every link lands on a visible card",
	);
	console.log("PASS focus architect");
	shot("shot-focus-architect.png");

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
		[
			"skill:decompose-problem",
			"skill:documentation",
			"skill:mode-challenge",
			"skill:mode-clarify",
			"skill:mode-trace",
			"skill:skill-writing",
			"skill:private:architect/refactoring",
			"skill:context-audit",
			"skill:transfect",
		],
		"skill stack grouped: invocable, private, non-invocable",
	);
	console.log("PASS skill grouping");

	// Skills picker drives the simulation: uncheck all but mode-clarify + skill-writing.
	// Re-query per click: each change re-renders the inspector (detaches prior nodes).
	click(`(() => {
    const keep = ['mode-clarify', 'skill-writing'];
    let guard = 0;
    while (guard++ < 20) {
      const cb = [...document.querySelectorAll('.prompt-skill')].find(c => c.checked && !keep.includes(c.value));
      if (!cb) break;
      cb.checked = false;
      cb.dispatchEvent(new Event('change', {bubbles:true}));
    }
  })()`);
	const sim = evalJson(`JSON.stringify({
    simPaths: ${edgePaths}.filter(p => p.getAttribute('data-sim') === 'true').length,
    inheritsPaths: ${edgePaths}.filter(p => (p.getAttribute('data-kind') || '').includes('inherits-skill-discovery')).length,
    banner: !!document.getElementById('sim-banner'),
    prompt: document.getElementById('prompt-preview').value,
  })`);
	assert.equal(sim.simPaths, 2, "simulate: 2 simulated-skill links");
	assert.equal(
		sim.inheritsPaths,
		0,
		"simulate: inherited-skill links suppressed",
	);
	assert.ok(sim.banner, "simulate: banner shown");
	assert.ok(
		sim.prompt.includes("- mode-clarify"),
		"simulate prompt lists mode-clarify",
	);
	assert.ok(
		sim.prompt.includes("- skill-writing"),
		"simulate prompt lists skill-writing",
	);
	assert.ok(
		!sim.prompt.includes("- documentation"),
		"simulate prompt omits unchecked skills",
	);
	console.log("PASS simulate");
	shot("shot-simulate.png");

	click(
		`document.getElementById('reset-sim').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const afterReset = evalJson(
		`(${edgePaths}).filter(p => p.getAttribute('data-sim') === 'true').length`,
	);
	assert.equal(afterReset, 0, "simulate reset: no simulated links");

	// Prompt builders: Change model and Restrict MCP generate from the picker, in-browser.
	click(
		`(() => { const a = document.getElementById('prompt-action'); a.value = 'model'; a.dispatchEvent(new Event('change', {bubbles:true})); })()`,
	);
	click(
		`(() => { const s = document.getElementById('prompt-model'); s.value = 'opencode-go/muse-ember-1.1'; s.dispatchEvent(new Event('change', {bubbles:true})); })()`,
	);
	const modelPrompt = evalJson(
		`document.getElementById('prompt-preview').value`,
	);
	assert.ok(
		modelPrompt.includes("switch architect to a different model"),
		"model prompt names the definition",
	);
	assert.ok(
		modelPrompt.includes("model: opencode-go/muse-ember-1.1"),
		"model prompt writes the picked model",
	);
	assert.ok(
		modelPrompt.includes("/agents/architect/AGENT.md"),
		"model prompt targets the definition file",
	);
	click(
		`(() => { const a = document.getElementById('prompt-action'); a.value = 'mcp'; a.dispatchEvent(new Event('change', {bubbles:true})); })()`,
	);
	click(`document.querySelector('.prompt-mcp').click()`);
	const mcpOn = evalJson(`document.getElementById('prompt-preview').value`);
	assert.ok(
		mcpOn.includes("- parallel-mcp-custom"),
		"mcp prompt lists the checked server",
	);
	assert.ok(
		mcpOn.includes("mcp__parallel_mcp_custom__*"),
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

	// Regression: a pan drag ends with a click on the capture target (the SVG),
	// which the background branch would treat as "clear selection".
	click(
		`document.querySelector('.inst-node[data-id="definition:architect"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const afterDrag = evalJson(`(() => {
    const svg = document.getElementById('concept-svg');
    const el = document.querySelector('.inst-node[data-id="definition:architect"]');
    el.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true }));
    svg.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: 120, bubbles: true }));
    svg.dispatchEvent(new PointerEvent('pointerup', { clientX: 300, clientY: 120, bubbles: true }));
    svg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return JSON.stringify({ selected: Array.from(document.querySelectorAll('.inst-node.selected')).map(g => g.getAttribute('data-id')) });
  })()`);
	assert.deepEqual(
		afterDrag.selected,
		["definition:architect"],
		"drag pan keeps the active node selected",
	);
	console.log("PASS drag keeps selection");

	// Scroll must scroll the page, not zoom the canvas: a wheel event over the
	// SVG leaves the viewport transform untouched and is not default-prevented.
	const wheel = evalJson(`(() => {
    const svg = document.getElementById('concept-svg');
    const before = document.getElementById('viewport').getAttribute('transform');
    const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -240, clientX: 400, clientY: 300 });
    svg.dispatchEvent(ev);
    return JSON.stringify({ before, after: document.getElementById('viewport').getAttribute('transform'), prevented: ev.defaultPrevented });
  })()`);
	assert.equal(wheel.after, wheel.before, "wheel over canvas does not zoom");
	assert.equal(
		wheel.prevented,
		false,
		"wheel over canvas is not default-prevented (page scrolls)",
	);
	console.log("PASS wheel scrolls page, no zoom");

	click(
		`document.querySelector('.inst-node[data-id="root:agent"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const rootFocus = evalJson(`JSON.stringify({
    byKind: ${edgePaths}.reduce((a,p) => { const k = p.getAttribute('data-kind'); a[k] = (a[k]||0)+1; return a; }, {}),
    badTargets: ${edgePaths}.filter(p => { const el = document.querySelector('.inst-node[data-id="' + p.getAttribute('data-target') + '"]'); return !el || el.style.display === 'none'; }).length,
    harnessVisible: document.querySelector('#concept-nodes .concept-box[data-id="harness"]').style.display !== 'none',
    hop2: ${edgePaths}.filter(p => (p.getAttribute('class') || '').includes('hop2')).length,
  })`);
	assert.equal(
		rootFocus.byKind["loads-extension"],
		4,
		"root focus: 4 extension links",
	);
	assert.equal(
		rootFocus.byKind["root-package"] || 0,
		0,
		"root focus: no harness package links",
	);
	assert.equal(
		rootFocus.byKind["root-default-tool"],
		5,
		"root focus: 5 default tools (read, bash, edit, write + codemode)",
	);
	assert.equal(
		rootFocus.byKind["root-default-model"],
		1,
		"root focus: 1 default-model link",
	);
	assert.equal(
		rootFocus.badTargets,
		0,
		"root focus: every link lands on a visible card",
	);
	assert.ok(rootFocus.harnessVisible, "root focus: Harness auto-revealed");
	assert.equal(
		rootFocus.byKind["provides-tool"],
		4,
		"root focus: 4 hop-2 extension tools (session_search, peer_send, 2 subagents tools)",
	);
	assert.equal(
		rootFocus.byKind["provides-command"] || 0,
		0,
		"root focus: no hop-2 commands (tools first)",
	);
	// Client draw() dedupes by source|target|kind: 4 provides-tool +
	// 2 peer_send activation edges + 1 stop_agent activation edge +
	// 3 MCP-exposed tools via the root loads-mcp hop-1 edge.
	assert.equal(rootFocus.hop2, 10, "root focus: exactly 10 dashed hop-2 edges");
	console.log("PASS root focus reveals harness");
	shot("shot-focus-root.png");

	// Commands: peer-chat registers 4 slash commands; /invite activates peer_send;
	// a background talk_to_agent call activates stop_agent.
	click(
		`document.querySelector('.inst-node[data-id="extension:peer-chat"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const cmdCount = evalJson(
		`(${edgePaths}).filter(p => p.getAttribute('data-kind') === 'provides-command').length`,
	);
	assert.equal(cmdCount, 4, "peer-chat focus: 4 provides-command links");
	console.log("PASS peer-chat commands");

	click(
		`document.querySelector('.inst-node[data-id="command:invite"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const inviteFocus = evalJson(`JSON.stringify({
    activates: ${edgePaths}.filter(p => p.getAttribute('data-kind') === 'activates-tool').length,
    target: (${edgePaths}).find(p => p.getAttribute('data-kind') === 'activates-tool')?.getAttribute('data-target'),
  })`);
	assert.equal(
		inviteFocus.activates,
		1,
		"/invite focus: 1 activates-tool link",
	);
	assert.equal(
		inviteFocus.target,
		"tool:peer_send",
		"/invite activates peer_send",
	);
	console.log("PASS /invite activates peer_send");
	shot("shot-focus-invite.png");

	click(
		`document.querySelector('.inst-node[data-id="tool:talk_to_agent"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const talkFocus = evalJson(`JSON.stringify({
    target: (${edgePaths}).find(p => p.getAttribute('data-kind') === 'activates-tool')?.getAttribute('data-target'),
  })`);
	assert.equal(
		talkFocus.target,
		"tool:stop_agent",
		"talk_to_agent activates stop_agent",
	);
	console.log("PASS talk_to_agent activates stop_agent");

	// Two-hop (tools only), forward: researcher -> MCP server -> exposed tools.
	click(
		`document.querySelector('.inst-node[data-id="definition:researcher"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const researcherFocus = evalJson(`JSON.stringify({
    exposed: ${edgePaths}.filter(p => p.getAttribute('data-kind') === 'mcp-exposes-tool').length,
    exposedHop2: ${edgePaths}.filter(p => p.getAttribute('data-kind') === 'mcp-exposes-tool' && (p.getAttribute('class') || '').includes('hop2')).length,
    declaresMcp: ${edgePaths}.filter(p => p.getAttribute('data-kind') === 'declares-mcp').length,
  })`);
	assert.equal(
		researcherFocus.declaresMcp,
		1,
		"researcher focus: 1 hop-1 declares-mcp link",
	);
	assert.equal(
		researcherFocus.exposed,
		3,
		"researcher focus: 3 hop-2 MCP-exposed tools",
	);
	assert.equal(
		researcherFocus.exposedHop2,
		3,
		"researcher focus: exposed-tool links are hop-2 (dashed)",
	);
	console.log("PASS researcher two-hop MCP tools");

	// Two-hop, backward: session_search <- session-search extension <- root agent.
	click(
		`document.querySelector('.inst-node[data-id="tool:session_search"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const sessionFocus = evalJson(`JSON.stringify({
    hop2Loads: ${edgePaths}.filter(p => p.getAttribute('data-kind') === 'loads-extension' && (p.getAttribute('class') || '').includes('hop2')).map(p => p.getAttribute('data-source')),
  })`);
	assert.deepEqual(
		sessionFocus.hop2Loads,
		["root:agent"],
		"session_search focus: dashed hop-2 loads-extension from root agent",
	);
	console.log("PASS session_search two-hop to root agent");

	// Regression: concept dimming must follow the drawn arrows (STATIC_SPECS),
	// not the old prototype LINKS. Focusing Harness draws arrows to every other
	// visible concept, so none of them may be dimmed.
	click(
		`document.querySelector('.concept-box[data-id="harness"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const harnessFocus = evalJson(`(() => {
    const boxes = Array.from(document.querySelectorAll('#concept-nodes .concept-box'));
    const undimmed = boxes.filter(g => g.style.display !== 'none' && !g.classList.contains('dimmed')).map(g => g.getAttribute('data-id')).sort();
    const arrows = Array.from(document.querySelectorAll('#edges-static .edge')).flatMap(p => [p.getAttribute('data-from'), p.getAttribute('data-to')]);
    const arrowOthers = [...new Set(arrows.filter(id => id !== 'harness'))].sort();
    return JSON.stringify({ undimmed, arrowOthers, edges: arrows.length / 2, chips: document.querySelectorAll('.rel-chip[data-concept]').length });
  })()`);
	assert.deepEqual(
		harnessFocus.undimmed.filter((id) => id !== "harness"),
		harnessFocus.arrowOthers,
		"harness focus: undimmed concepts match arrow endpoints",
	);
	assert.ok(
		harnessFocus.arrowOthers.length >= 4,
		"harness focus: arrows to agent-definition, model, skill, tool",
	);
	assert.equal(
		harnessFocus.chips,
		harnessFocus.edges,
		"harness focus: inspector Related chips match drawn arrows",
	);
	console.log("PASS harness concept dimming matches arrows");
	shot("shot-focus-harness.png");

	// Agent definition declares tools (subagent.tools), so its concept box must
	// arrow to Tool alongside Skill and Model, and leave Tool undimmed.
	click(
		`document.querySelector('.concept-box[data-id="agent-definition"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
	);
	const defFocus = evalJson(`JSON.stringify({
    targets: [...new Set(Array.from(document.querySelectorAll('#edges-static .edge')).filter(p => p.getAttribute('data-from') === 'agent-definition').map(p => p.getAttribute('data-to')))].sort(),
    toolDimmed: document.querySelector('.concept-box[data-id="tool"]').classList.contains('dimmed'),
  })`);
	assert.deepEqual(
		defFocus.targets,
		["model", "skill", "tool"],
		"agent-definition focus: arrows to model, skill, tool",
	);
	assert.equal(
		defFocus.toolDimmed,
		false,
		"agent-definition focus: Tool undimmed",
	);
	console.log("PASS agent-definition arrows to Tool");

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
