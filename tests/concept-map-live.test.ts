// Live MCP overlay against a hand-rolled minimal stdio MCP server:
// connected servers report their real tools, dead servers time out as
// unconnected, and the declared baseline stays unchanged when live is off.
//
// Run: node --test tests/concept-map-live.test.ts
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { buildGraph } from "../surfaces/concept-map/extract.ts";
import { loadLiveMcpTools } from "../surfaces/concept-map/live.ts";

const dirs: Array<string> = [];
after(() => {
	for (const dir of dirs) {
		rmSync(dir, { recursive: true, force: true });
	}
});

// Minimal newline-delimited JSON-RPC MCP server exposing alpha/beta tools.
const SERVER_SRC = `
import readline from "node:readline";
const TOOLS = [
	{ name: "alpha_tool", description: "Alpha", inputSchema: { type: "object", properties: { x: { type: "string" } } } },
	{ name: "beta_tool", description: "Beta", inputSchema: { type: "object", properties: {} } },
];
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
	if (!line.trim()) return;
	let msg;
	try { msg = JSON.parse(line); } catch { return; }
	const { id, method, params } = msg;
	if (method === "initialize") {
		send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fixture-srv", version: "0.0.1" } } });
	} else if (method === "ping") {
		send({ jsonrpc: "2.0", id, result: {} });
	} else if (method === "tools/list") {
		send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
	} else if (id !== undefined) {
		send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
	}
});
`;

type ServersFn = (
	root: string,
) => Record<string, { command: string; args: Array<string> }>;

function fixture(servers: ServersFn): string {
	const root = mkdtempSync(path.join(tmpdir(), "live-mcp-"));
	dirs.push(root);
	const w = (rel: string, c: string) => {
		const p = path.join(root, rel);
		mkdirSync(path.dirname(p), { recursive: true });
		writeFileSync(p, c);
	};
	w("mcp-server.mjs", SERVER_SRC);
	w(
		"pi/settings.json",
		JSON.stringify({
			defaultModel: "prov/model-a",
			enabledModels: ["prov/model-a"],
		}),
	);
	w("pi/mcp.json", JSON.stringify({ mcpServers: servers(root) }));
	w(
		"pi/skills/alpha/SKILL.md",
		"---\nname: alpha\ndescription: alpha skill\n---\nBody\n",
	);
	w(
		"agents/a/AGENT.md",
		"---\nname: a\ndescription: t\nmodel: prov/model-a\n---\nBody\n",
	);
	return root;
}

const stdioServer = (root: string) => ({
	command: "node",
	args: [path.join(root, "mcp-server.mjs")],
});

function fixtureWith(make: ServersFn): string {
	return fixture(make);
}

describe("live MCP overlay", () => {
	test("connected stdio server reports its real tools", async () => {
		const root = fixtureWith((r) => ({ "srv-one": stdioServer(r) }));
		const report = await loadLiveMcpTools(root, { timeoutMs: 10_000 });
		assert.equal(report.error, undefined);
		assert.deepEqual(report.connectedServers, ["srv-one"]);
		assert.deepEqual(report.unconnectedServers, []);
		assert.deepEqual(
			report.tools.map((t) => t.piName),
			["mcp__srv_one__alpha_tool", "mcp__srv_one__beta_tool"],
		);
		assert.equal(report.tools[0].tool, "alpha_tool");
		assert.equal(typeof report.tools[0].exposure, "string");
	});

	test("dead server times out as unconnected without hanging", async () => {
		const root = fixtureWith(() => ({
			"srv-dead": { command: "node", args: ["/nonexistent/server.mjs"] },
		}));
		const start = Date.now();
		const report = await loadLiveMcpTools(root, { timeoutMs: 1200 });
		assert.ok(Date.now() - start < 10_000, "bounded by timeout");
		assert.deepEqual(report.tools, []);
		assert.deepEqual(report.unconnectedServers, ["srv-dead"]);
	});

	test("unresponsive server: whole call stays wall-clock bounded and reaps cleanly", async () => {
		const root = fixtureWith((r) => ({ "srv-one": stdioServer(r) }));
		// Overwrite the fixture server with one that never answers initialize.
		writeFileSync(
			path.join(root, "mcp-server.mjs"),
			'import readline from "node:readline";\nconst rl = readline.createInterface({ input: process.stdin });\nrl.on("line", () => {});\n',
		);
		const start = Date.now();
		const report = await loadLiveMcpTools(root, { timeoutMs: 1500 });
		const elapsed = Date.now() - start;
		assert.ok(elapsed < 15_000, `bounded: ${elapsed}ms`);
		assert.deepEqual(report.tools, []);
		assert.deepEqual(report.unconnectedServers, ["srv-one"]);
	});

	test("buildGraph live overlay adds verified tools; default stays declared-only", async () => {
		const root = fixtureWith((r) => ({ "srv-one": stdioServer(r) }));
		const declared = await buildGraph(root);
		assert.equal(
			declared.nodes.some((n) => n.id === "tool:mcp__srv_one__alpha_tool"),
			false,
			"stdio tools are not declared-derived",
		);
		const live = await buildGraph(root, {
			live: true,
			liveTimeoutMs: 10_000,
		});
		const toolNode = live.nodes.find(
			(n) => n.id === "tool:mcp__srv_one__alpha_tool",
		);
		assert.ok(toolNode && toolNode.type === "tool");
		assert.ok("liveVerified" in toolNode.detail);
		if (toolNode.type === "tool" && "liveVerified" in toolNode.detail) {
			assert.equal(toolNode.detail.liveVerified, true);
		}
		const mcpNode = live.nodes.find((n) => n.id === "mcp:srv-one");
		assert.ok(mcpNode && mcpNode.type === "mcp");
		if (mcpNode?.type === "mcp") {
			assert.equal(mcpNode.detail.liveStatus, "connected");
			assert.deepEqual(mcpNode.detail.liveToolNames, [
				"alpha_tool",
				"beta_tool",
			]);
		}
		assert.ok(live.sourceNote.includes("Live MCP overlay"));
	});
});
