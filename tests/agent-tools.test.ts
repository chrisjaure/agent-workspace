// delegate_agent client against a stub launcher (fake `bin/bench` in a temp
// workspace) and a stub agent HTTP server: no real launcher, no model.
//
// The stub bench reads tmp/scenario.json on every invocation, so each test
// can reprogram launcher output (garbage, identity mismatch)
// without rewriting the script. Fail-closed by construction: the tool picks
// `<cwd>/bin/bench`, and the temp cwd contains only our stub.
//
// Run: sh tests/extension-check.sh, or node --test tests/agent-tools.test.ts
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

const TOKEN = "sekret-token-xyz";
const tmp = mkdtempSync(path.join(tmpdir(), "agent-tools-test-"));
mkdirSync(path.join(tmp, "bin"), { recursive: true });
mkdirSync(path.join(tmp, "agents"), { recursive: true });
writeFileSync(path.join(tmp, "agents", "tester.md"), "---\ndescription: stub target\n---\nbody\n");

writeFileSync(
	path.join(tmp, "bin", "bench"),
	`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = path.join(__dirname, "..");
fs.appendFileSync(path.join(dir, "bench.argv.log"), process.argv.slice(2).join(" ") + "\\n");
const scenario = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
if (scenario.garbage) { console.log("hello not json"); process.exit(0); }
if (scenario.execFail) { console.error("spawn boom"); process.exit(3); }
if (scenario.execFailText) { console.error(scenario.execFailText); process.exit(3); }
console.log(JSON.stringify({
	name: scenario.name,
	endpoint: scenario.endpoint,
	context: scenario.context,
	token: scenario.token,
}));
`,
);
chmodSync(path.join(tmp, "bin", "bench"), 0o755);

type StubMode = "ok" | "http401" | "idMismatch" | "ctxMismatch" | "badJsonrpc" | "emptyReply" | "hang" | "streamHang" | "budget" | "timeout" | "plain429" | "truncate" | "trickle";
let stubMode: StubMode = "ok";
let httpHits = 0;
let lastAuth = "";
let lastContextId = "";
let hangClosed = false;

const server: Server = createServer((req, res) => {
	let raw = "";
	req.on("data", (c: Buffer) => (raw += c.toString()));
	req.on("end", () => {
		httpHits++;
		lastAuth = String(req.headers.authorization ?? "");
		const body = JSON.parse(raw) as {
			id: string;
			params: { contextId?: string };
		};
		lastContextId = body.params?.contextId ?? "";
		const reply = (id: unknown, contextId: unknown, text = "stub reply", rpc = "2.0") => ({
			jsonrpc: rpc,
			id,
			result: {
				contextId,
				message: { role: "ROLE_AGENT", parts: [{ type: "text", text }] },
			},
		});
		const send = (status: number, obj: unknown) => {
			res.writeHead(status, { "Content-Type": "application/json" });
			res.end(JSON.stringify(obj));
		};
		if (stubMode === "plain429") {
			res.writeHead(429, { "Content-Type": "text/plain" });
			res.end("slow down"); // non-JSON error body
			return;
		}
		if (stubMode === "truncate") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.write('{"partial"');
			setTimeout(() => res.socket?.destroy(), 20); // peer aborts mid-body
			return;
		}
		if (stubMode === "trickle") {
			res.writeHead(200, { "Content-Type": "application/json" });
			const timer = setInterval(() => res.write("x"), 15); // bytes keep arriving
			res.on("close", () => {
				hangClosed = true;
				clearInterval(timer);
			});
			return;
		}
		if (stubMode === "streamHang") {
			res.on("close", () => {
				hangClosed = true;
			});
			res.writeHead(200, { "Content-Type": "application/json" });
			res.write('{"partial"'); // headers + partial body, then silence
			return;
		}
		if (stubMode === "hang") {
			res.on("close", () => {
				hangClosed = true;
			});
			return; // never respond: the job hangs until the client goes away
		}
		switch (stubMode) {
			case "http401":
				return send(401, { jsonrpc: "2.0", id: body.id, error: { code: -32004, message: "unauthorized" } });
			case "budget":
				return send(429, { jsonrpc: "2.0", id: body.id, error: { code: -32002, message: "turn budget exceeded (max_turns=40, aborted after 41 turns)" } });
			case "timeout":
				return send(504, { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "timeout waiting for agent to settle" } });
			case "idMismatch":
				return send(200, reply("someone-else", lastContextId));
			case "ctxMismatch":
				return send(200, reply(body.id, "ctx-other"));
			case "badJsonrpc":
				return send(200, reply(body.id, lastContextId, "stub reply", "1.0"));
			case "emptyReply":
				return send(200, reply(body.id, lastContextId, ""));
			default:
				return send(200, reply(body.id, lastContextId));
		}
	});
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

interface Scenario {
	name: string;
	endpoint: string;
	context?: string;
	token?: string;
	garbage?: boolean;
	execFail?: boolean;
	execFailText?: string;
}
function setScenario(over: Partial<Scenario> = {}) {
	const scenario: Scenario = {
		name: "tester",
		endpoint,
		context: "ctx-1",
		token: TOKEN,
		...over,
	};
	writeFileSync(path.join(tmp, "scenario.json"), JSON.stringify(scenario));
}
setScenario();

// Load the tool in the temp workspace so benchPath() finds the stub bench.
const originalCwd = process.cwd();
process.chdir(tmp);
delete process.env.AGENT_DEPTH;
const mod = await import("../pi/extensions/agent-tools.ts");
interface ToolDef {
	name: string;
	execute: (id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{
		content: Array<{ type: string; text: string }>;
		details: Record<string, unknown>;
	}>;
}
const tools: ToolDef[] = [];
mod.default({ registerTool: (t: ToolDef) => tools.push(t) } as never);
const tool = tools[0];

type ToolResult = Awaited<ReturnType<ToolDef["execute"]>>;
function expectErrorKind(res: ToolResult, kind: string, retryable: boolean) {
	const out = JSON.parse(res.content[0].text) as {
		error: { kind: string; message: string; retryable: boolean };
		contextId?: string;
	};
	assert.equal(out.error.kind, kind);
	assert.equal(out.error.retryable, retryable);
	assert.ok(out.error.message.length > 0);
	assert.equal(typeof out.contextId, "string");
	return out;
}

after(async () => {
	process.chdir(originalCwd);
	await new Promise<void>((r) => server.close(() => r()));
	rmSync(tmp, { recursive: true, force: true });
});

describe("delegate_agent (stub launcher + stub HTTP)", () => {
	test("registers exactly the delegate_agent tool", () => {
		assert.equal(tools.length, 1);
		assert.equal(tool.name, "delegate_agent");
	});

	test("round trip: reply and context; token sent on the wire but never returned", async () => {
		const before = httpHits;
		const res = await tool.execute("t1", { name: "tester", task: "ping" });
		const out = JSON.parse(res.content[0].text) as Record<string, unknown>;
		assert.equal(out.reply, "stub reply");
		assert.equal(out.endpoint, endpoint);
		assert.match(String(out.contextId), /^ctx-\d+-\d+$/);
		assert.equal(httpHits, before + 1);
		assert.equal(lastAuth, `Bearer ${TOKEN}`);
		assert.ok(!res.content[0].text.includes(TOKEN), "token absent from result text");
		assert.ok(!JSON.stringify(res.details).includes(TOKEN), "token absent from result details");
	});

	test("explicit contextId is passed to the launcher and echoed in the result", async () => {
		const res = await tool.execute("t2", { name: "tester", task: "again", contextId: "ctx-fixed-1" });
		const out = JSON.parse(res.content[0].text) as { contextId: string };
		assert.equal(out.contextId, "ctx-fixed-1");
		assert.equal(lastContextId, "ctx-fixed-1");
		const argvLog = readFileSync(path.join(tmp, "bench.argv.log"), "utf8");
		assert.ok(argvLog.includes("launch tester --context ctx-fixed-1"), argvLog);
	});

	test("unparseable launcher output returns launcher_error before any HTTP call", async () => {
		setScenario({ garbage: true });
		const before = httpHits;
		const res = await tool.execute("t3", { name: "tester", task: "x" });
		const out = expectErrorKind(res, "launcher_error", false);
		assert.match(out.error.message, /unparseable output/);
		assert.equal(httpHits, before);
		setScenario();
	});

	test("launcher identity mismatch returns launcher_error before any HTTP call", async () => {
		setScenario({ name: "other-agent" });
		const before = httpHits;
		const res = await tool.execute("t4", { name: "tester", task: "x" });
		const out = expectErrorKind(res, "launcher_error", false);
		assert.match(out.error.message, /identity mismatch/);
		assert.equal(httpHits, before);
		setScenario();
	});


	test("launcher exec failure returns launcher_error (retryable: transient spawn)", async () => {
		setScenario({ execFail: true });
		const before = httpHits;
		const out = expectErrorKind(await tool.execute("t4b", { name: "tester", task: "x" }), "launcher_error", true);
		assert.match(out.error.message, /spawn boom|launcher failed/);
		assert.equal(httpHits, before);
		setScenario();
	});

	test("permanent launcher validation failure returns launcher_error (not retryable)", async () => {
		setScenario({
			execFailText: "launch: invalid max_turns 0 in definition tester (positive integer, at most 999999)",
		});
		const before = httpHits;
		const out = expectErrorKind(await tool.execute("t4b2", { name: "tester", task: "x" }), "launcher_error", false);
		assert.match(out.error.message, /invalid max_turns 0/);
		assert.equal(httpHits, before);
		setScenario();
	});

	test("connection refused returns transport_error (retryable via re-ensure)", async () => {
		setScenario({ endpoint: "http://127.0.0.1:1" });
		const out = expectErrorKind(await tool.execute("t4c", { name: "tester", task: "x" }), "transport_error", true);
		assert.match(out.error.message, /connection refused/);
		setScenario();
	});

	test("HTTP 401 returns unauthorized (not retryable) with server message", async () => {
		stubMode = "http401";
		const out = expectErrorKind(await tool.execute("t6", { name: "tester", task: "x" }), "unauthorized", false);
		assert.match(out.error.message, /HTTP 401: unauthorized/);
		stubMode = "ok";
	});

	test("HTTP 429/-32002 returns budget_exceeded (retryable)", async () => {
		stubMode = "budget";
		const out = expectErrorKind(await tool.execute("t6b", { name: "tester", task: "x" }), "budget_exceeded", true);
		assert.match(out.error.message, /turn budget exceeded/);
		stubMode = "ok";
	});

	test("HTTP 504/-32000 returns timeout (retryable)", async () => {
		stubMode = "timeout";
		const out = expectErrorKind(await tool.execute("t6c", { name: "tester", task: "x" }), "timeout", true);
		assert.match(out.error.message, /timeout waiting/);
		stubMode = "ok";
	});

	test("non-JSON HTTP 429 still maps to budget_exceeded", async () => {
		stubMode = "plain429";
		const out = expectErrorKind(await tool.execute("t6d", { name: "tester", task: "x" }), "budget_exceeded", true);
		assert.match(out.error.message, /HTTP 429: slow down/);
		stubMode = "ok";
	});

	test("peer-truncated response is malformed_response, not aborted", async () => {
		stubMode = "truncate";
		const out = expectErrorKind(await tool.execute("t6e", { name: "tester", task: "x" }), "malformed_response", false);
		assert.match(out.error.message, /aborted by peer|closed before completion/);
		stubMode = "ok";
	});

	test("response id mismatch is detected (malformed_response)", async () => {
		stubMode = "idMismatch";
		const out = expectErrorKind(await tool.execute("t7", { name: "tester", task: "x" }), "malformed_response", false);
		assert.match(out.error.message, /response id mismatch/);
		stubMode = "ok";
	});

	test("contextId mismatch is detected (malformed_response)", async () => {
		stubMode = "ctxMismatch";
		const out = expectErrorKind(await tool.execute("t8", { name: "tester", task: "x" }), "malformed_response", false);
		assert.match(out.error.message, /contextId mismatch/);
		stubMode = "ok";
	});

	test("non-2.0 jsonrpc returns malformed_response", async () => {
		stubMode = "badJsonrpc";
		const out = expectErrorKind(await tool.execute("t9", { name: "tester", task: "x" }), "malformed_response", false);
		assert.match(out.error.message, /jsonrpc/);
		stubMode = "ok";
	});

	test("empty reply text returns empty_reply (retryable)", async () => {
		stubMode = "emptyReply";
		const out = expectErrorKind(await tool.execute("t10", { name: "tester", task: "x" }), "empty_reply", true);
		assert.match(out.error.message, /empty reply/);
		stubMode = "ok";
	});

	test("caller abort destroys the request and returns aborted", async () => {
		stubMode = "hang";
		hangClosed = false;
		const before = httpHits;
		const controller = new AbortController();
		const pending = tool.execute("t11", { name: "tester", task: "slow job" }, controller.signal);
		// Wait until the stub has the request, then abort the caller.
		for (let i = 0; i < 200 && httpHits === before; i++) await new Promise((r) => setTimeout(r, 10));
		assert.equal(httpHits, before + 1);
		controller.abort();
		const out = expectErrorKind(await pending, "aborted", false);
		assert.match(out.error.message, /aborted/);
		for (let i = 0; i < 200 && !hangClosed; i++) await new Promise((r) => setTimeout(r, 10));
		assert.ok(hangClosed, "server saw the client disconnect (receiver cancels on this)");
		stubMode = "ok";
	});

	test("caller abort during response streaming returns aborted (no hung promise)", async () => {
		stubMode = "streamHang";
		hangClosed = false;
		const before = httpHits;
		const controller = new AbortController();
		const pending = tool.execute("t13", { name: "tester", task: "slow stream" }, controller.signal);
		for (let i = 0; i < 200 && httpHits === before; i++) await new Promise((r) => setTimeout(r, 10));
		assert.equal(httpHits, before + 1);
		await new Promise((r) => setTimeout(r, 100)); // let headers reach the client
		controller.abort();
		expectErrorKind(await pending, "aborted", false);
		for (let i = 0; i < 200 && !hangClosed; i++) await new Promise((r) => setTimeout(r, 10));
		assert.ok(hangClosed, "server saw the client disconnect");
		stubMode = "ok";
	});

	test("overall deadline destroys a trickling response and returns timeout", async () => {
		stubMode = "trickle";
		hangClosed = false;
		process.env.AGENT_DELEGATE_DEADLINE_MS = "250";
		try {
			const startedAt = Date.now();
			const out = expectErrorKind(await tool.execute("t14", { name: "tester", task: "slow trickle" }), "timeout", true);
			assert.match(out.error.message, /overall deadline/);
			assert.ok(Date.now() - startedAt < 5000, "deadline fired promptly despite arriving bytes");
			for (let i = 0; i < 200 && !hangClosed; i++) await new Promise((r) => setTimeout(r, 10));
			assert.ok(hangClosed, "server saw the client destroy the trickling socket");
		} finally {
			delete process.env.AGENT_DELEGATE_DEADLINE_MS;
			stubMode = "ok";
		}
	});

	test("already-aborted signal returns aborted before any HTTP call", async () => {
		const before = httpHits;
		const controller = new AbortController();
		controller.abort();
		expectErrorKind(await tool.execute("t12", { name: "tester", task: "x" }, controller.signal), "aborted", false);
		assert.equal(httpHits, before);
	});

	test("depth cap: AGENT_DEPTH=1 registers no tools", async () => {
		process.env.AGENT_DEPTH = "1";
		const depthMod = await import("../pi/extensions/agent-tools.ts?v=depth");
		const depthTools: ToolDef[] = [];
		depthMod.default({ registerTool: (t: ToolDef) => depthTools.push(t) } as never);
		delete process.env.AGENT_DEPTH;
		assert.equal(depthTools.length, 0);
	});
});
