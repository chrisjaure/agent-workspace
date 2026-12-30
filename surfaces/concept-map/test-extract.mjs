// Provisional POC loop tool: fast Node-only check of extract.ts against the
// real workspace plus a synthetic fixture covering the three skills branches
// (omitted / skills: [] / explicit) and root-vs-subagent scoping.
// Usage: node surfaces/concept-map/test-extract.mjs
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	writeFileSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildGraph, WORKSPACE_ROOT } from "./extract.ts";

const real = await buildGraph(WORKSPACE_ROOT);
assert.equal(real.schemaVersion, 1);
const nodeMap = new Map(real.nodes.map((n) => [n.id, n]));
for (const e of real.edges) {
	assert.ok(
		nodeMap.has(e.source) && nodeMap.has(e.target),
		`edge endpoint resolves: ${e.source} -> ${e.target}`,
	);
	assert.ok(
		e.explicit || e.kind === "inherits-skill-discovery",
		`non-explicit edge kind: ${e.kind}`,
	);
}
const bhEdges = real.edges.filter((e) => e.kind === "uses-model");
assert.ok(bhEdges.length >= 3, "pi-blackhole links to its worker models");
assert.ok(
	bhEdges.some((e) => e.target === "model:opencode-go/beam-contributor"),
	"beam-contributor (available, not scoped) is a model node",
);
assert.ok(
	nodeMap.get("model:opencode-go/beam-contributor").detail.blackholeRoles
		.length > 0,
	"beam-contributor carries blackhole roles",
);
// Root agent (real settings): "+codemode" modifies Pi's inherited defaults.
const realRoot = nodeMap.get("root:agent");
assert.ok(realRoot, "real graph: root agent node exists");
assert.equal(realRoot.label, "Root agent");
assert.deepEqual(realRoot.detail.defaultToolsResolved, [
	"read",
	"bash",
	"edit",
	"write",
	"codemode",
]);
assert.equal(
	real.edges.filter(
		(e) => e.source === "root:agent" && e.kind === "root-default-tool",
	).length,
	5,
);
assert.equal(
	real.edges.filter((e) => e.kind === "root-package").length,
	0,
	"no root-package links",
);
// Commands: peer-chat (4) + edit (1) register slash commands; activations
// (analyzer-derived): /invite + /peer-inbox + session_start + inbound
// delivery -> peer_send, session_start + talk_to_agent -> stop_agent.
assert.equal(
	real.nodes.filter((n) => n.type === "command").length,
	5,
	"5 command nodes",
);
assert.equal(real.edges.filter((e) => e.kind === "provides-command").length, 5);
assert.equal(real.edges.filter((e) => e.kind === "activates-tool").length, 6);
assert.ok(
	real.edges.some(
		(e) => e.source === "command:invite" && e.target === "tool:peer_send",
	),
);
assert.ok(
	real.edges.some(
		(e) => e.source === "tool:talk_to_agent" && e.target === "tool:stop_agent",
	),
);
const arch = nodeMap.get("definition:architect");
assert.equal(arch.detail.skillDiscovery, "inherited");
assert.equal(arch.detail.privateSkills.length, 1);
// Non-model-invocable workspace skills get no discovery/inheritance
// links from any definition or the root agent.
for (const n of real.nodes) {
	if (n.type !== "skill" || n.detail.origin !== "workspace") continue;
	if (!n.detail.disableModelInvocation) continue;
	assert.deepEqual(n.detail.inheritedByDefinitions, [], `${n.id} inheritedBy`);
	assert.equal(
		real.edges.filter(
			(e) => e.target === n.id && e.kind === "inherits-skill-discovery",
		).length,
		0,
		`${n.id} has no inherits edges`,
	);
}
assert.equal(
	real.edges.filter(
		(e) =>
			e.target === "skill:context-audit" || e.target === "skill:transfect",
	).length,
	0,
	"context-audit/transfect unlinked in real workspace",
);
// Skill nodes grouped: invocable workspace, private, non-invocable.
const skillRank = (n) =>
	n.detail.origin === "private"
		? 1
		: n.detail.disableModelInvocation
			? 2
			: 0;
const realSkillRanks = real.nodes
	.filter((n) => n.type === "skill")
	.map(skillRank);
assert.deepEqual(
	realSkillRanks,
	[...realSkillRanks].sort((a, b) => a - b),
	"real skill nodes grouped invocable/private/non-invocable",
);
console.log(
	`real graph ok: ${real.nodes.length} nodes, ${real.edges.length} edges`,
);

// Synthetic fixture workspace: all three skills branches + root mode flags.
const fx = mkdtempSync(path.join(tmpdir(), "ws-map-fixture-"));
try {
	mkdirSync(path.join(fx, "pi/skills/alpha"), { recursive: true });
	mkdirSync(path.join(fx, "pi/skills/beta"), { recursive: true });
	mkdirSync(path.join(fx, "pi/skills/gamma-hidden"), { recursive: true });
	for (const s of ["alpha", "beta"]) {
		writeFileSync(
			path.join(fx, `pi/skills/${s}/SKILL.md`),
			`---\nname: ${s}\ndescription: ${s} skill\n---\nBody\n`,
		);
	}
	writeFileSync(
		path.join(fx, "pi/skills/gamma-hidden/SKILL.md"),
		"---\nname: gamma-hidden\ndescription: hidden skill\ndisable-model-invocation: true\n---\nBody\n",
	);
	symlinkSync(
		path.join(WORKSPACE_ROOT, "pi/skills/mode-trace"),
		path.join(fx, "pi/skills/mode-trace"),
	);
	writeFileSync(
		path.join(fx, "pi/settings.json"),
		JSON.stringify({
			defaultModel: "prov/model-a",
			enabledModels: ["prov/model-a"],
			packages: [],
		}),
	);
	writeFileSync(
		path.join(fx, "pi/mcp.json"),
		JSON.stringify({
			mcpServers: {
				"srv-one": {
					url: "https://example.com/mcp?tools=alpha_tool,alpha_tool,beta_tool",
				},
				"srv-stdio": { command: "node", args: ["server.js"] },
				"srv-orphan": {
					url: "https://example.com/orphan?tools=orphan_tool",
				},
			},
		}),
	);

	function makeAgent(name, extraFm) {
		const dir = path.join(fx, "agents", name);
		mkdirSync(path.join(dir, "skills/priv-skill"), { recursive: true });
		mkdirSync(path.join(dir, "tools"), { recursive: true });
		writeFileSync(
			path.join(dir, "tools/my_tool.ts"),
			`export default (pi: any) => { pi.registerTool({ name: "my_tool", parameters: { type: "object", properties: {} }, execute: async () => {} }); };\n`,
		);
		writeFileSync(
			path.join(dir, "skills/priv-skill/SKILL.md"),
			"---\nname: priv-skill\ndescription: private\n---\n",
		);
		const fm = [
			"---",
			`name: ${name}`,
			`description: test ${name}`,
			"model: prov/model-a",
			...extraFm,
			"---",
			"You are a test agent.",
		].join("\n");
		writeFileSync(path.join(dir, "AGENT.md"), fm + "\n");
	}
	makeAgent("agent-inherit", []);
	makeAgent("agent-empty", ["skills: []"]);
	makeAgent("agent-explicit", [
		"skills:",
		"  - alpha",
		"  - mode-trace",
		"  - gamma-hidden",
		"subagent:",
		"  tools: [read]",
		"  mcp: [srv-one, srv-stdio]",
		"  max_turns: 7",
	]);

	const fxGraph = await buildGraph(fx);
	const fxMap = new Map(fxGraph.nodes.map((n) => [n.id, n]));
	const fxEdges = (src, kind) =>
		fxGraph.edges.filter((e) => e.source === src && e.kind === kind);

	assert.equal(
		fxMap.get("definition:agent-inherit").detail.noSkillsFlag,
		false,
	);
	assert.equal(
		fxEdges("definition:agent-inherit", "inherits-skill-discovery").length,
		3,
		"inherits alpha+beta+mode-trace, not gamma-hidden",
	);
	assert.equal(
		fxEdges("definition:agent-inherit", "loads-skill-explicit").length,
		0,
	);
	const gamma = fxMap.get("skill:gamma-hidden");
	assert.equal(gamma.detail.disableModelInvocation, true);
	assert.deepEqual(gamma.detail.inheritedByDefinitions, []);
	assert.deepEqual(gamma.badges, ["not model-invocable"]);
	assert.equal(
		fxEdges("root:agent", "inherits-skill-discovery").filter(
			(e) => e.target === "skill:gamma-hidden",
		).length,
		0,
		"root has no discovery edge to gamma-hidden",
	);
	const fxSkillIds = fxGraph.nodes
		.filter((n) => n.type === "skill")
		.map((n) => n.id);
	assert.deepEqual(fxSkillIds.slice(0, 3), [
		"skill:alpha",
		"skill:beta",
		"skill:mode-trace",
	]);
	assert.ok(
		fxSkillIds.slice(3, -1).every((id) => id.startsWith("skill:private:")),
		"private skills grouped after invocable workspace skills",
	);
	assert.equal(fxSkillIds.at(-1), "skill:gamma-hidden", "hidden skill last");

	const empty = fxMap.get("definition:agent-empty");
	assert.equal(empty.detail.noSkillsFlag, true);
	assert.equal(empty.detail.skillDiscovery, "none");
	assert.equal(
		fxEdges("definition:agent-empty", "inherits-skill-discovery").length,
		0,
	);
	assert.equal(
		fxEdges("definition:agent-empty", "loads-skill-explicit").length,
		0,
	);
	assert.equal(
		fxEdges("definition:agent-empty", "loads-skill-private").length,
		1,
	);

	const expl = fxMap.get("definition:agent-explicit");
	assert.equal(expl.detail.noSkillsFlag, true);
	assert.equal(
		fxEdges("definition:agent-explicit", "loads-skill-explicit").length,
		3,
		"explicit alpha+mode-trace+gamma-hidden (explicit links kept)",
	);
	assert.ok(
		fxEdges("definition:agent-explicit", "loads-skill-explicit").some(
			(e) => e.target === "skill:gamma-hidden",
		),
	);
	assert.equal(
		fxEdges("definition:agent-explicit", "inherits-skill-discovery").length,
		0,
	);
	assert.equal(
		fxEdges("definition:agent-explicit", "loads-skill-private").length,
		1,
	);
	assert.ok(
		fxEdges("definition:agent-explicit", "loads-skill-explicit").every((e) =>
			e.modes.includes("root"),
		),
	);
	assert.ok(
		fxEdges("definition:agent-explicit", "declares-tool").every(
			(e) => e.modes.join() === "subagent",
		),
	);
	assert.equal(expl.detail.privateTools.join(), "my_tool");
	assert.equal(
		fxEdges("definition:agent-explicit", "private-tool-file").every(
			(e) => e.modes.length === 2,
		),
		true,
	);
	assert.ok(
		expl.detail.skillPaths.length === 4,
		"alpha + mode-trace + gamma-hidden + private skill",
	);

	// Root agent (fixture settings have no defaultTools): Pi's inherited
	// defaults; only fixture-declared tool nodes (read) get edges.
	const rootNode = fxMap.get("root:agent");
	assert.ok(rootNode, "root agent node exists");
	assert.equal(rootNode.label, "Root agent");
	assert.deepEqual(rootNode.detail.defaultToolsResolved, [
		"read",
		"bash",
		"edit",
		"write",
	]);
	assert.equal(fxEdges("root:agent", "root-default-tool").length, 4);
	assert.equal(fxEdges("root:agent", "root-package").length, 0);
	assert.equal(fxEdges("root:agent", "root-default-model").length, 1);

	// MCP fixture: second URL server, stdio server, 0-declarer server.
	const srvOne = fxMap.get("mcp:srv-one");
	assert.deepEqual(
		srvOne.detail.exposedToolNames,
		["alpha_tool", "beta_tool"],
		"tools= deduped per server",
	);
	assert.deepEqual(srvOne.detail.declaredByDefinitions, ["agent-explicit"]);
	assert.ok(fxMap.get("tool:mcp__srv_one__alpha_tool"), "alpha MCP tool node");
	assert.ok(fxMap.get("tool:mcp__srv_one__beta_tool"), "beta MCP tool node");
	assert.deepEqual(
		fxMap.get("tool:mcp__srv_one__alpha_tool").detail.declaredByDefinitions,
		[],
		"MCP tool has no subagent.tools declarers",
	);
	assert.equal(
		fxEdges("mcp:srv-one", "mcp-exposes-tool").length,
		2,
		"mcp-exposes-tool edges",
	);
	assert.equal(
		fxEdges("definition:agent-explicit", "declares-mcp").length,
		2,
		"declares-mcp edges to srv-one + srv-stdio",
	);
	assert.equal(
		fxEdges("root:agent", "loads-mcp").length,
		3,
		"root loads-mcp edges to all three servers",
	);
	const stdio = fxMap.get("mcp:srv-stdio");
	assert.deepEqual(stdio.detail.exposedToolNames, [], "stdio exposes none");
	assert.deepEqual(stdio.detail.declaredByDefinitions, ["agent-explicit"]);
	assert.equal(
		fxGraph.nodes.filter(
			(n) => n.type === "tool" && n.detail.mcpServer === "srv-stdio",
		).length,
		0,
	);
	const orphan = fxMap.get("mcp:srv-orphan");
	assert.deepEqual(orphan.detail.declaredByDefinitions, [], "0 declarers");
	assert.deepEqual(orphan.detail.exposedToolNames, ["orphan_tool"]);
	assert.ok(fxMap.get("tool:mcp__srv_orphan__orphan_tool"));
	assert.deepEqual(
		fxMap.get("tool:mcp__srv_orphan__orphan_tool").detail.declaredByDefinitions,
		[],
	);
} finally {
	rmSync(fx, { recursive: true, force: true });
}
// Cross-server MCP tool collision (foo-bar / foo_bar normalize alike).
const fx2 = mkdtempSync(path.join(tmpdir(), "ws-map-fixture-collide-"));
try {
	mkdirSync(path.join(fx2, "pi/skills"), { recursive: true });
	mkdirSync(path.join(fx2, "agents"), { recursive: true });
	writeFileSync(
		path.join(fx2, "pi/settings.json"),
		JSON.stringify({
			defaultModel: "prov/model-a",
			enabledModels: ["prov/model-a"],
			packages: [],
		}),
	);
	writeFileSync(
		path.join(fx2, "pi/mcp.json"),
		JSON.stringify({
			mcpServers: {
				"foo-bar": { url: "https://a.example/mcp?tools=same_tool" },
				foo_bar: { url: "https://b.example/mcp?tools=same_tool" },
			},
		}),
	);
	await assert.rejects(
		buildGraph(fx2),
		/duplicate MCP tool mcp__foo_bar__same_tool.*foo-bar.*foo_bar/,
		"cross-server collision names servers/tool",
	);
} finally {
	rmSync(fx2, { recursive: true, force: true });
}
console.log("test-extract: all assertions passed");
