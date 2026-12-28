// Provisional POC loop tool: fast Node-only check of extract.mjs against the
// real workspace plus a synthetic fixture covering the three skills branches
// (omitted / skills: [] / explicit) and root-vs-subagent scoping.
// Usage: node docs/research/concept-map/test-extract.mjs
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
import { buildGraph, WORKSPACE_ROOT } from "./extract.mjs";

const real = buildGraph(WORKSPACE_ROOT);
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
// /invite + /peer-inbox -> peer_send, talk_to_agent -> stop_agent.
assert.equal(
	real.nodes.filter((n) => n.type === "command").length,
	5,
	"5 command nodes",
);
assert.equal(real.edges.filter((e) => e.kind === "provides-command").length, 5);
assert.equal(real.edges.filter((e) => e.kind === "activates-tool").length, 3);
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
console.log(
	`real graph ok: ${real.nodes.length} nodes, ${real.edges.length} edges`,
);

// Synthetic fixture workspace: all three skills branches + root mode flags.
const fx = mkdtempSync(path.join(tmpdir(), "ws-map-fixture-"));
try {
	mkdirSync(path.join(fx, "pi/skills/alpha"), { recursive: true });
	mkdirSync(path.join(fx, "pi/skills/beta"), { recursive: true });
	for (const s of ["alpha", "beta"]) {
		writeFileSync(
			path.join(fx, `pi/skills/${s}/SKILL.md`),
			`---\nname: ${s}\ndescription: ${s} skill\n---\nBody\n`,
		);
	}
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
		JSON.stringify({ mcpServers: { "srv-one": {} } }),
	);

	function makeAgent(name, extraFm) {
		const dir = path.join(fx, "agents", name);
		mkdirSync(path.join(dir, "skills/priv-skill"), { recursive: true });
		mkdirSync(path.join(dir, "tools"), { recursive: true });
		writeFileSync(path.join(dir, "tools/my_tool.ts"), "export default {};\n");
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
		"subagent:",
		"  tools: [read]",
		"  mcp: [srv-one]",
		"  max_turns: 7",
	]);

	const fxGraph = buildGraph(fx);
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
	);
	assert.equal(
		fxEdges("definition:agent-inherit", "loads-skill-explicit").length,
		0,
	);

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
		2,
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
		expl.detail.skillPaths.length === 3,
		"alpha + mode-trace + private skill",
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
} finally {
	rmSync(fx, { recursive: true, force: true });
}
console.log("test-extract: all assertions passed");
