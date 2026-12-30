// Concept-map pure modules and extractor contract against synthetic
// fixture workspaces: no live settings or skill names, so adding a
// workspace skill cannot break this suite. One deliberate exception: the
// count-free `real workspace smoke` block, which exists so fail-loud
// breaks surface in CI instead of at the next local map build.
//
// Run: node --test tests/concept-map.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { buildGraph } from "../surfaces/concept-map/extract.ts";
import type {
	ConceptGraph,
	GraphNode,
} from "../surfaces/concept-map/schema.ts";
import { parseConceptGraph } from "../surfaces/concept-map/schema.ts";
import { hop2Edges } from "../surfaces/concept-map/hop2.ts";
import type {
	Hop2Edge,
	Hop2FirstEdgePasses,
	Hop2Node,
} from "../surfaces/concept-map/hop2.ts";
import {
	changeModelPrompt,
	currentSkillsState,
	restrictMcpPrompt,
	scopeSkillsPrompt,
	thinkingNote,
} from "../surfaces/concept-map/prompts.ts";
import type { PromptNode } from "../surfaces/concept-map/prompts.ts";
import {
	effectiveSkillNames,
	resolveWsSkillName,
} from "../surfaces/concept-map/skills.ts";

const dirs: Array<string> = [];
after(() => {
	for (const dir of dirs) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function hopEdge(
	source: string,
	target: string,
	kind: string,
	explicit = true,
): Hop2Edge {
	return { source, target, kind, explicit };
}

const allowAll: Hop2FirstEdgePasses = () => true;
const rejectLoadsExtension: Hop2FirstEdgePasses = (e) =>
	e.kind !== "loads-extension";

describe("hop2Edges", () => {
	const nodes: Array<Hop2Node> = [
		{ id: "root:agent", type: "root" },
		{ id: "extension:ext-a", type: "extension" },
		{ id: "mcp:srv-one", type: "mcp" },
		{ id: "tool:ext-tool", type: "tool" },
		{ id: "tool:mcp-tool", type: "tool" },
		{ id: "tool:plain", type: "tool" },
		{ id: "command:cmd-one", type: "command" },
		{ id: "package:pkg-one", type: "package" },
		{ id: "definition:agent-a", type: "definition" },
	];
	const edge = hopEdge;

	test("extends forward through an extension to its tool", () => {
		const edges = [
			edge("root:agent", "extension:ext-a", "loads-extension"),
			edge("extension:ext-a", "tool:ext-tool", "provides-tool"),
		];
		const out = hop2Edges("root:agent", nodes, edges, allowAll);
		assert.equal(out.length, 1);
		assert.equal(out[0].via, "extension:ext-a");
		assert.equal(out[0].far, "tool:ext-tool");
		assert.equal(out[0].edge.kind, "provides-tool");
	});

	test("extends forward through an MCP server to its exposed tool", () => {
		const edges = [
			edge("definition:agent-a", "mcp:srv-one", "declares-mcp"),
			edge("mcp:srv-one", "tool:mcp-tool", "mcp-exposes-tool"),
		];
		const out = hop2Edges("definition:agent-a", nodes, edges, allowAll);
		assert.deepEqual(
			out.map((r) => [r.via, r.far]),
			[["mcp:srv-one", "tool:mcp-tool"]],
		);
	});

	test("extends in reverse from a tool through its extension to root", () => {
		const edges = [
			edge("root:agent", "extension:ext-a", "loads-extension"),
			edge("extension:ext-a", "tool:ext-tool", "provides-tool"),
		];
		const out = hop2Edges("tool:ext-tool", nodes, edges, allowAll);
		assert.deepEqual(
			out.map((r) => [r.via, r.far]),
			[["extension:ext-a", "root:agent"]],
		);
	});

	test("excludes a provides-command second hop", () => {
		const edges = [
			edge("root:agent", "extension:ext-a", "loads-extension"),
			edge("extension:ext-a", "command:cmd-one", "provides-command"),
		];
		assert.deepEqual(hop2Edges("root:agent", nodes, edges, allowAll), []);
	});

	test("terminates at a package node", () => {
		const edges = [
			edge("root:agent", "extension:ext-a", "loads-extension"),
			edge("extension:ext-a", "package:pkg-one", "uses-model"),
		];
		assert.deepEqual(hop2Edges("root:agent", nodes, edges, allowAll), []);
	});

	test("excludes a non-explicit second hop", () => {
		const edges = [
			edge("root:agent", "extension:ext-a", "loads-extension"),
			edge("extension:ext-a", "tool:ext-tool", "provides-tool", false),
		];
		assert.deepEqual(hop2Edges("root:agent", nodes, edges, allowAll), []);
	});

	test("respects the first-edge predicate", () => {
		const edges = [
			edge("root:agent", "extension:ext-a", "loads-extension"),
			edge("extension:ext-a", "tool:ext-tool", "provides-tool"),
		];
		assert.deepEqual(
			hop2Edges("root:agent", nodes, edges, rejectLoadsExtension),
			[],
		);
	});
});

function promptNode(detail: PromptNode["detail"]): PromptNode {
	return {
		name: "fixture-agent",
		detail: {
			absPath: "agents/fixture-agent/AGENT.md",
			model: "prov/fixture-model",
			thinking: "",
			skillsPresent: false,
			skills: [],
			privateSkills: [],
			privateTools: [],
			declaredTools: ["read"],
			mcp: [],
			mcpPresent: false,
			...detail,
		},
	};
}

describe("prompts.ts", () => {
	test("scopeSkillsPrompt writes skills: [] for empty targets", () => {
		const out = scopeSkillsPrompt(promptNode({}), [], ["alpha", "beta"]);
		assert.ok(out.includes("skills: []"));
		assert.ok(out.includes("no workspace skills at all"));
	});

	test("scopeSkillsPrompt writes a YAML list for non-empty targets", () => {
		const out = scopeSkillsPrompt(
			promptNode({}),
			["alpha", "beta"],
			["alpha", "beta"],
		);
		assert.ok(out.includes("skills:\n  - alpha\n  - beta"));
	});

	test("changeModelPrompt names old and new models", () => {
		const out = changeModelPrompt(promptNode({}), "prov/new-model");
		assert.ok(out.includes("`prov/fixture-model`"));
		assert.ok(out.includes("model: prov/new-model"));
	});

	test("restrictMcpPrompt writes the mcp list and wildcard pattern", () => {
		const out = restrictMcpPrompt(promptNode({}), ["srv-one"]);
		assert.ok(out.includes("subagent:\n  mcp:\n    - srv-one"));
		assert.ok(out.includes("mcp__srv_one__*"));
	});

	test("restrictMcpPrompt writes mcp: [] for empty targets", () => {
		const out = restrictMcpPrompt(promptNode({}), []);
		assert.ok(out.includes("subagent:\n  mcp: []"));
	});

	test("currentSkillsState covers omitted, explicit-empty, explicit", () => {
		const ws = ["alpha", "beta"];
		assert.ok(
			currentSkillsState({ skillsPresent: false }, ws).includes(
				"currently omitted",
			),
		);
		assert.ok(
			currentSkillsState({ skillsPresent: false }, ws).includes(
				"all 2 model-invocable workspace skills",
			),
		);
		assert.ok(
			currentSkillsState({ skillsPresent: false }, [
				{ name: "alpha" },
				{ name: "beta", disableModelInvocation: true },
			]).includes("all 1 model-invocable workspace skills"),
			"hidden skills do not count as inherited",
		);
		assert.equal(
			currentSkillsState({ skillsPresent: true, skills: [] }, ws),
			"skills is currently explicitly set to [] (no workspace skills; discovery is off)",
		);
		assert.equal(
			currentSkillsState({ skillsPresent: true, skills: ["alpha"] }, ws),
			"skills is currently explicitly set to: alpha",
		);
	});

	test("thinkingNote covers set and unset", () => {
		assert.equal(thinkingNote({ thinking: "high" }), "`high`");
		assert.equal(
			thinkingNote({ thinking: "" }),
			"unset (no thinking: line; do not add one)",
		);
		assert.equal(thinkingNote({}), "unset (no thinking: line; do not add one)");
	});
});

describe("skills.ts", () => {
	const ws = [
		{ name: "alpha" },
		{ name: "beta" },
		{ name: "gamma-hidden", disableModelInvocation: true },
	];

	test("omitted skills resolve to invocable workspace names only", () => {
		assert.deepEqual(effectiveSkillNames({ skillsPresent: false }, ws), [
			"alpha",
			"beta",
		]);
	});

	test("explicit skills still resolve hidden skills", () => {
		assert.deepEqual(
			effectiveSkillNames(
				{ skillsPresent: true, skills: ["gamma-hidden"] },
				ws,
			),
			["gamma-hidden"],
		);
	});

	test("explicit skills resolve bare names and path forms", () => {
		assert.deepEqual(
			effectiveSkillNames(
				{ skillsPresent: true, skills: ["alpha", "pi/skills/beta"] },
				ws,
			),
			["alpha", "beta"],
		);
	});

	test("unresolvable explicit skills are filtered out", () => {
		assert.deepEqual(
			effectiveSkillNames(
				{ skillsPresent: true, skills: ["nope", "alpha"] },
				ws,
			),
			["alpha"],
		);
		assert.deepEqual(
			effectiveSkillNames({ skillsPresent: true, skills: [] }, ws),
			[],
		);
	});

	test("resolveWsSkillName suffix-matches and returns null otherwise", () => {
		assert.equal(resolveWsSkillName("alpha", ws), "alpha");
		assert.equal(resolveWsSkillName("pi/skills/alpha", ws), "alpha");
		assert.equal(resolveWsSkillName("xalpha", ws), null);
		assert.equal(resolveWsSkillName("nope", ws), null);
	});
});

function makeFixtureWorkspace(): string {
	const root = mkdtempSync(path.join(tmpdir(), "ws-map-fixture-"));
	dirs.push(root);
	for (const s of ["alpha", "beta"]) {
		mkdirSync(path.join(root, `pi/skills/${s}`), { recursive: true });
		writeFileSync(
			path.join(root, `pi/skills/${s}/SKILL.md`),
			`---\nname: ${s}\ndescription: ${s} skill\n---\nBody\n`,
		);
	}
	mkdirSync(path.join(root, "pi/skills/gamma-hidden"), { recursive: true });
	writeFileSync(
		path.join(root, "pi/skills/gamma-hidden/SKILL.md"),
		"---\nname: gamma-hidden\ndescription: hidden skill\ndisable-model-invocation: true\n---\nBody\n",
	);
	writeFileSync(
		path.join(root, "pi/settings.json"),
		JSON.stringify({
			defaultModel: "prov/model-a",
			enabledModels: ["prov/model-a"],
			packages: [],
		}),
	);
	writeFileSync(
		path.join(root, "pi/mcp.json"),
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
	const agentDir = path.join(root, "agents/agent-explicit");
	mkdirSync(path.join(agentDir, "skills/priv-skill"), { recursive: true });
	mkdirSync(path.join(agentDir, "tools"), { recursive: true });
	writeFileSync(
		path.join(agentDir, "tools/my_tool.ts"),
		`export default (pi: any) => { pi.registerTool({ name: "my_tool", parameters: { type: "object", properties: {} }, execute: async () => {} }); };\n`,
	);
	writeFileSync(
		path.join(agentDir, "skills/priv-skill/SKILL.md"),
		"---\nname: priv-skill\ndescription: private\n---\n",
	);
	writeFileSync(
		path.join(agentDir, "AGENT.md"),
		[
			"---",
			"name: agent-explicit",
			"description: test agent-explicit",
			"model: prov/model-a",
			"skills:",
			"  - alpha",
			"  - gamma-hidden",
			"subagent:",
			"  tools: [read]",
			"  mcp: [srv-one, srv-stdio]",
			"  max_turns: 7",
			"---",
			"You are a test agent.",
			"",
		].join("\n"),
	);
	const inheritDir = path.join(root, "agents/agent-inherit");
	mkdirSync(inheritDir, { recursive: true });
	writeFileSync(
		path.join(inheritDir, "AGENT.md"),
		[
			"---",
			"name: agent-inherit",
			"description: test agent-inherit",
			"model: prov/model-a",
			"---",
			"You are a test agent.",
			"",
		].join("\n"),
	);
	return root;
}

function nodeById(graph: ConceptGraph, id: string): GraphNode {
	const node = graph.nodes.find((n) => n.id === id);
	assert.ok(node, `node exists: ${id}`);
	return node;
}

function mcpNodeById(graph: ConceptGraph, id: string) {
	const node = nodeById(graph, id);
	assert.equal(node.type, "mcp");
	if (node.type !== "mcp") {
		throw new Error("unreachable");
	}
	return node;
}

describe("extract buildGraph (fixture workspace)", () => {
	let graph: ConceptGraph;
	before(async () => {
		graph = await buildGraph(makeFixtureWorkspace());
	});

	test("creates an MCP node for every server, tools only from URL", () => {
		for (const server of ["srv-one", "srv-stdio", "srv-orphan"]) {
			assert.ok(nodeById(graph, `mcp:${server}`), `mcp node ${server}`);
		}
		assert.deepEqual(
			mcpNodeById(graph, "mcp:srv-one").detail.exposedToolNames,
			["alpha_tool", "beta_tool"],
			"duplicate tools= entries deduped",
		);
		assert.deepEqual(
			mcpNodeById(graph, "mcp:srv-stdio").detail.exposedToolNames,
			[],
			"stdio server exposes no derived tools",
		);
		assert.deepEqual(
			mcpNodeById(graph, "mcp:srv-orphan").detail.exposedToolNames,
			["orphan_tool"],
		);
		assert.equal(
			graph.nodes.filter(
				(n) =>
					n.type === "tool" &&
					"mcpServer" in n.detail &&
					n.detail.mcpServer === "srv-stdio",
			).length,
			0,
			"stdio server has zero tool nodes",
		);
		assert.equal(
			graph.edges.filter(
				(e) => e.source === "mcp:srv-one" && e.kind === "mcp-exposes-tool",
			).length,
			2,
			"deduped tools= yields two exposes edges",
		);
		assert.deepEqual(
			graph.edges
				.filter((e) => e.source === "root:agent" && e.kind === "loads-mcp")
				.map((e) => e.target)
				.sort(),
			["mcp:srv-one", "mcp:srv-orphan", "mcp:srv-stdio"],
			"root loads every enabled MCP server",
		);
	});

	test("counts include MCP tools and match present types only", () => {
		assert.equal(graph.counts.nodes, graph.nodes.length);
		assert.equal(graph.counts.edges, graph.edges.length);
		const mcpTools = graph.nodes.filter(
			(n) => n.type === "tool" && "mcpServer" in n.detail,
		);
		assert.equal(mcpTools.length, 3, "2 srv-one tools + 1 orphan tool");
		assert.equal(
			graph.counts.byType.tool,
			graph.nodes.filter((n) => n.type === "tool").length,
			"tool count includes MCP tools",
		);
		// Only present types are pinned: the extractor makes no
		// zero-count guarantee for absent types.
		for (const [type, count] of Object.entries(graph.counts.byType)) {
			assert.ok(count > 0, `byType.${type} is positive when present`);
			assert.equal(count, graph.nodes.filter((n) => n.type === type).length);
		}
	});

	test("graph has no types field", () => {
		assert.equal("types" in graph, false);
	});

	test("non-invocable skills get no discovery links but keep explicit/private ones", () => {
		const gamma = nodeById(graph, "skill:gamma-hidden");
		assert.equal(gamma.type, "skill");
		if (gamma.type !== "skill" || gamma.detail.origin !== "workspace") {
			throw new Error("unreachable");
		}
		assert.equal(gamma.detail.disableModelInvocation, true);
		assert.deepEqual(gamma.detail.inheritedByDefinitions, []);
		const inheritsTo = (target: string) =>
			graph.edges.filter(
				(e) => e.target === target && e.kind === "inherits-skill-discovery",
			);
		assert.equal(inheritsTo("skill:gamma-hidden").length, 0);
		assert.deepEqual(
			graph.edges
				.filter(
					(e) =>
						e.source === "definition:agent-inherit" &&
						e.kind === "inherits-skill-discovery",
				)
				.map((e) => e.target)
				.sort(),
			["skill:alpha", "skill:beta"],
		);
		assert.ok(
			graph.edges.some(
				(e) =>
					e.source === "definition:agent-explicit" &&
					e.target === "skill:gamma-hidden" &&
					e.kind === "loads-skill-explicit",
			),
			"explicit --skill link to hidden skill kept",
		);
		assert.ok(
			graph.edges.some(
				(e) =>
					e.source === "definition:agent-explicit" &&
					e.kind === "loads-skill-private",
			),
			"private --skill link kept",
		);
		const inheritDef = nodeById(graph, "definition:agent-inherit");
		assert.ok(
			inheritDef.badges.includes("inherits 2 skills"),
			"inherits count excludes hidden skills",
		);
		const skillIds = graph.nodes
			.filter((n) => n.type === "skill")
			.map((n) => n.id);
		assert.deepEqual(
			skillIds,
			[
				"skill:alpha",
				"skill:beta",
				"skill:private:agent-explicit/priv-skill",
				"skill:gamma-hidden",
			],
			"grouped: invocable workspace, private, non-invocable",
		);
	});

	test("bench map --json shim emits only the fixture graph JSON", async () => {
		const root = makeFixtureWorkspace();
		const shimPath = path.resolve(
			import.meta.dirname,
			"../bin/bench-commands/map",
		);
		const result = spawnSync(process.execPath, [shimPath, "--json"], {
			encoding: "utf8",
			env: { ...process.env, AGENT_WORKSPACE_DIR: root },
			timeout: 30_000,
		});
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stderr, "");
		const parsed: ConceptGraph = JSON.parse(result.stdout);
		assert.equal(parsed.workspaceRoot, root);
		assert.equal(parsed.counts.nodes, parsed.nodes.length);
		assert.equal(parsed.counts.byType.mcp, 3);
		assert.deepEqual(parsed.counts, (await buildGraph(root)).counts);
	});

	test("cross-server MCP tool collision throws a targeted error", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "ws-map-fixture-collide-"));
		dirs.push(root);
		mkdirSync(path.join(root, "pi/skills"), { recursive: true });
		mkdirSync(path.join(root, "agents"), { recursive: true });
		writeFileSync(
			path.join(root, "pi/settings.json"),
			JSON.stringify({
				defaultModel: "prov/model-a",
				enabledModels: ["prov/model-a"],
				packages: [],
			}),
		);
		writeFileSync(
			path.join(root, "pi/mcp.json"),
			JSON.stringify({
				mcpServers: {
					"foo-bar": {
						url: "https://a.example/mcp?tools=same_tool",
					},
					foo_bar: {
						url: "https://b.example/mcp?tools=same_tool",
					},
				},
			}),
		);
		await assert.rejects(
			buildGraph(root),
			/duplicate MCP tool mcp__foo_bar__same_tool.*foo-bar.*foo_bar/,
		);
	});
});

describe("real workspace smoke (count-free)", () => {
	test("buildGraph resolves on this workspace", async () => {
		const root = path.join(import.meta.dirname, "..");
		const graph = await buildGraph(root);
		assert.ok(graph.nodes.length > 0);
		assert.ok(graph.edges.length > 0);
	});
});

describe("parseConceptGraph boundary validation", () => {
	let graph: ConceptGraph;
	before(async () => {
		graph = await buildGraph(makeFixtureWorkspace());
	});

	function mangled(mutate: (g: ConceptGraph) => void): ConceptGraph {
		const clone = structuredClone(graph);
		mutate(clone);
		return clone;
	}

	test("accepts the extractor graph", () => {
		assert.equal(
			parseConceptGraph(graph, "test").counts.nodes,
			graph.nodes.length,
		);
	});

	test("rejects an unknown schemaVersion with the source named", () => {
		const bad = mangled((g) => {
			Object.assign(g, { schemaVersion: 2 });
		});
		assert.throws(
			() => parseConceptGraph(bad, "my-graph.json"),
			/my-graph\.json: invalid concept graph/,
		);
	});

	test("rejects a node missing a required detail field", () => {
		const bad = mangled((g) => {
			for (const n of g.nodes) {
				if (n.type === "mcp") {
					Reflect.deleteProperty(n.detail, "exposedToolNames");
				}
			}
		});
		assert.throws(
			() => parseConceptGraph(bad, "my-graph.json"),
			/my-graph\.json: invalid concept graph/,
		);
	});

	test("rejects counts that disagree with the nodes", () => {
		const bad = mangled((g) => {
			g.counts.nodes = 999;
		});
		assert.throws(
			() => parseConceptGraph(bad, "my-graph.json"),
			/counts\.nodes 999 != nodes\.length/,
		);
	});

	test("rejects byType counts missing a present node type", () => {
		const bad = mangled((g) => {
			delete g.counts.byType["mcp"];
		});
		assert.throws(
			() => parseConceptGraph(bad, "my-graph.json"),
			/counts\.byType\.mcp undefined != actual node count/,
		);
	});

	test("rejects a dangling edge", () => {
		const bad = mangled((g) => {
			g.edges.push({
				source: "mcp:srv-one",
				target: "tool:does-not-exist",
				kind: "mcp-exposes-tool",
				explicit: true,
				modes: ["subagent"],
				label: "exposes",
			});
			// Keep counts honest so the dangling check is what fires.
			g.counts.edges += 1;
			g.counts.explicitEdges += 1;
		});
		assert.throws(
			() => parseConceptGraph(bad, "my-graph.json"),
			/dangling edge mcp:srv-one -> tool:does-not-exist/,
		);
	});

	test("build --graph rejects a mangled graph file by name", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "ws-map-badgraph-"));
		dirs.push(dir);
		const badPath = path.join(dir, "bad-graph.json");
		writeFileSync(badPath, JSON.stringify({ schemaVersion: 1 }));
		const buildPath = path.resolve(
			import.meta.dirname,
			"../surfaces/concept-map/build.ts",
		);
		const result = spawnSync(
			process.execPath,
			["--disable-warning=ExperimentalWarning", buildPath, "--graph", badPath],
			{ encoding: "utf8", timeout: 30_000 },
		);
		assert.notEqual(result.status, 0, result.stdout);
		assert.match(result.stderr, /invalid concept graph/);
		assert.match(result.stderr, /bad-graph\.json/);
	});
});
