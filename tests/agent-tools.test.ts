// delegate_agent client against a stub launcher (fake `bin/bench` in a temp
// workspace) and a real @a2a-js/sdk stub server (createSubagentApp with a
// stub AgentExecutor): no real launcher, no model.
//
// The stub bench reads tmp/scenario.json on every invocation, so each test
// can reprogram launcher output (garbage, identity mismatch, wrong token)
// without rewriting the script. Fail-closed by construction: the tool picks
// `<cwd>/bin/bench`, and the temp cwd contains only our stub.
//
// Run: sh tests/extension-check.sh, or node --test tests/agent-tools.test.ts
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { Role, TaskState, type Message, type Part } from "../pi/extensions/lib/subagent/client.ts";
import {
	AgentEvent,
	createSubagentApp,
	listenSubagentServer,
	type AgentExecutor,
	type ExecutionEventBus,
	type RequestContext,
} from "../pi/extensions/lib/subagent/server.ts";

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

type StubMode = "ok" | "hang" | "budget" | "timeout" | "empty" | "cancelled";

function textPart(value: string): Part {
	return {
		content: { $case: "text", value },
		metadata: {},
		filename: "",
		mediaType: "text/plain",
	};
}

function dataPart(value: Record<string, unknown>): Part {
	return {
		content: { $case: "data", value },
		metadata: {},
		filename: "",
		mediaType: "application/json",
	};
}

function agentMessage(taskId: string, contextId: string, parts: Part[]): Message {
	return {
		messageId: crypto.randomUUID(),
		contextId,
		taskId,
		role: Role.ROLE_AGENT,
		parts,
		metadata: {},
		extensions: [],
		referenceTaskIds: [],
	};
}

class StubExecutor implements AgentExecutor {
	mode: StubMode = "ok";
	started: Array<{ id: string; text: string; contextId: string }> = [];
	cancelSeen: string[] = [];
	terminalPublished: string[] = [];
	private hangResolvers = new Map<string, () => void>();

	private publishFailure(
		bus: ExecutionEventBus,
		taskId: string,
		contextId: string,
		state: TaskState,
		detail: string,
		data: Record<string, unknown>,
	) {
		this.terminalPublished.push(taskId);
		bus.publish(
			AgentEvent.statusUpdate({
				taskId,
				contextId,
				status: {
					state,
					message: agentMessage(taskId, contextId, [textPart(detail), dataPart(data)]),
					timestamp: new Date().toISOString(),
				},
				metadata: {},
			}),
		);
	}

	async execute(requestContext: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
		const { taskId, contextId } = requestContext;
		const text = requestContext.userMessage.parts
			.filter((p) => p.content?.$case === "text")
			.map((p) => (p.content?.$case === "text" ? p.content.value : ""))
			.join("\n");
		this.started.push({ id: taskId, text, contextId });
		eventBus.publish(
			AgentEvent.task({
				id: taskId,
				contextId,
				status: {
					state: TaskState.TASK_STATE_WORKING,
					message: undefined,
					timestamp: new Date().toISOString(),
				},
				artifacts: [],
				history: [],
				metadata: {},
			}),
		);
		switch (this.mode) {
			case "hang":
				await new Promise<void>((r) => this.hangResolvers.set(taskId, r));
				this.publishFailure(eventBus, taskId, contextId, TaskState.TASK_STATE_CANCELED, "cancelled", {
					errorKind: "cancelled",
				});
				return;
			case "budget":
				this.publishFailure(
					eventBus,
					taskId,
					contextId,
					TaskState.TASK_STATE_FAILED,
					"turn budget exceeded (aborted after 41 turns)",
					{ errorKind: "budget_exceeded", turns: 41 },
				);
				return;
			case "timeout":
				this.publishFailure(
					eventBus,
					taskId,
					contextId,
					TaskState.TASK_STATE_FAILED,
					"timed out waiting for agent (stage: run)",
					{ errorKind: "timeout", stage: "run" },
				);
				return;
			case "empty":
				this.publishFailure(
					eventBus,
					taskId,
					contextId,
					TaskState.TASK_STATE_FAILED,
					"agent produced no reply (aborted or errored)",
					{ errorKind: "empty_reply" },
				);
				return;
			case "cancelled":
				this.publishFailure(eventBus, taskId, contextId, TaskState.TASK_STATE_CANCELED, "cancelled", {
					errorKind: "cancelled",
				});
				return;
			default:
				this.terminalPublished.push(taskId);
				eventBus.publish(
					AgentEvent.artifactUpdate({
						taskId,
						contextId,
						artifact: {
							artifactId: "reply",
							name: "reply",
							description: "",
							parts: [textPart("stub reply")],
							metadata: {},
							extensions: [],
						},
						append: false,
						lastChunk: true,
						metadata: {},
					}),
				);
				eventBus.publish(
					AgentEvent.statusUpdate({
						taskId,
						contextId,
						status: {
							state: TaskState.TASK_STATE_COMPLETED,
							message: undefined,
							timestamp: new Date().toISOString(),
						},
						metadata: {},
					}),
				);
		}
	}

	async cancelTask(taskId: string, _eventBus: ExecutionEventBus): Promise<void> {
		this.cancelSeen.push(taskId);
		this.hangResolvers.get(taskId)?.();
	}
}

async function freePort(): Promise<number> {
	const srv = createServer();
	await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
	const port = (srv.address() as { port: number }).port;
	await new Promise<void>((r) => srv.close(() => r()));
	return port;
}

const stubPort = await freePort();
const stubExecutor = new StubExecutor();
const stubApp = createSubagentApp({
	name: "tester",
	description: "stub subagent",
	port: stubPort,
	authToken: TOKEN,
	executor: stubExecutor,
});
const server = await listenSubagentServer(stubApp, stubPort);
const endpoint = `http://127.0.0.1:${stubPort}`;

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

// Generous budget: extension-check runs suites in parallel processes.
const waitFor = async (cond: () => boolean, ms = 8000) => {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (cond()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error("waitFor timed out");
};

after(async () => {
	process.chdir(originalCwd);
	await new Promise<void>((r) => server.close(() => r()));
	rmSync(tmp, { recursive: true, force: true });
});

describe("delegate_agent (stub launcher + SDK stub server)", () => {
	test("registers exactly the delegate_agent tool", () => {
		assert.equal(tools.length, 1);
		assert.equal(tool.name, "delegate_agent");
	});

	test("round trip: reply and context; token sent on the wire but never returned", async () => {
		stubExecutor.mode = "ok";
		const startedBefore = stubExecutor.started.length;
		const res = await tool.execute("t1", { name: "tester", task: "ping" });
		const out = JSON.parse(res.content[0].text) as Record<string, unknown>;
		assert.equal(out.reply, "stub reply");
		assert.equal(out.endpoint, endpoint);
		assert.match(String(out.contextId), /^ctx-\d+-\d+$/);
		assert.equal(stubExecutor.started.length, startedBefore + 1);
		assert.equal(stubExecutor.started.at(-1)?.text, "ping");
		assert.equal(stubExecutor.started.at(-1)?.contextId, out.contextId);
		assert.ok(!res.content[0].text.includes(TOKEN), "token absent from result text");
		assert.ok(!JSON.stringify(res.details).includes(TOKEN), "token absent from result details");
	});

	test("explicit contextId is passed to the launcher and on to the server", async () => {
		stubExecutor.mode = "ok";
		const res = await tool.execute("t2", { name: "tester", task: "again", contextId: "ctx-fixed-1" });
		const out = JSON.parse(res.content[0].text) as { contextId: string };
		assert.equal(out.contextId, "ctx-fixed-1");
		assert.equal(stubExecutor.started.at(-1)?.contextId, "ctx-fixed-1");
		const argvLog = readFileSync(path.join(tmp, "bench.argv.log"), "utf8");
		assert.ok(argvLog.includes("launch tester --context ctx-fixed-1"), argvLog);
	});

	test("unparseable launcher output returns launcher_error before any task starts", async () => {
		setScenario({ garbage: true });
		const startedBefore = stubExecutor.started.length;
		const res = await tool.execute("t3", { name: "tester", task: "x" });
		const out = expectErrorKind(res, "launcher_error", false);
		assert.match(out.error.message, /unparseable output/);
		assert.equal(stubExecutor.started.length, startedBefore);
		setScenario();
	});

	test("launcher identity mismatch returns launcher_error before any task starts", async () => {
		setScenario({ name: "other-agent" });
		const startedBefore = stubExecutor.started.length;
		const res = await tool.execute("t4", { name: "tester", task: "x" });
		const out = expectErrorKind(res, "launcher_error", false);
		assert.match(out.error.message, /identity mismatch/);
		assert.equal(stubExecutor.started.length, startedBefore);
		setScenario();
	});

	test("launcher exec failure returns launcher_error (retryable: transient spawn)", async () => {
		setScenario({ execFail: true });
		const out = expectErrorKind(await tool.execute("t4b", { name: "tester", task: "x" }), "launcher_error", true);
		assert.match(out.error.message, /spawn boom|launcher failed/);
		setScenario();
	});

	test("permanent launcher validation failure returns launcher_error (not retryable)", async () => {
		setScenario({
			execFailText: "launch: invalid max_turns 0 in definition tester (positive integer, at most 999999)",
		});
		const out = expectErrorKind(await tool.execute("t4b2", { name: "tester", task: "x" }), "launcher_error", false);
		assert.match(out.error.message, /invalid max_turns 0/);
		setScenario();
	});

	test("connection refused returns transport_error (retryable via re-ensure)", async () => {
		// Port 1 is fetch-forbidden; use a just-closed ephemeral port instead.
		const closedPort = await freePort();
		setScenario({ endpoint: `http://127.0.0.1:${closedPort}` });
		const out = expectErrorKind(await tool.execute("t4c", { name: "tester", task: "x" }), "transport_error", true);
		assert.match(out.error.message, /connection refused/);
		setScenario();
	});

	test("wrong token returns unauthorized (not retryable) and no task starts", async () => {
		stubExecutor.mode = "ok";
		setScenario({ token: "wrong-token" });
		const startedBefore = stubExecutor.started.length;
		const out = expectErrorKind(await tool.execute("t6", { name: "tester", task: "x" }), "unauthorized", false);
		assert.match(out.error.message, /unauthorized/);
		assert.equal(stubExecutor.started.length, startedBefore);
		setScenario();
	});

	test("server budget_exceeded failure maps to budget_exceeded (retryable)", async () => {
		stubExecutor.mode = "budget";
		const out = expectErrorKind(await tool.execute("t6b", { name: "tester", task: "x" }), "budget_exceeded", true);
		assert.match(out.error.message, /turn budget exceeded/);
		stubExecutor.mode = "ok";
	});

	test("server timeout failure maps to timeout (retryable)", async () => {
		stubExecutor.mode = "timeout";
		const out = expectErrorKind(await tool.execute("t6c", { name: "tester", task: "x" }), "timeout", true);
		assert.match(out.error.message, /timed out waiting/);
		stubExecutor.mode = "ok";
	});

	test("server-cancelled task maps to aborted (not retryable)", async () => {
		stubExecutor.mode = "cancelled";
		const out = expectErrorKind(await tool.execute("t6d", { name: "tester", task: "x" }), "aborted", false);
		assert.match(out.error.message, /cancelled/);
		stubExecutor.mode = "ok";
	});

	test("server empty_reply failure maps to empty_reply (retryable)", async () => {
		stubExecutor.mode = "empty";
		const out = expectErrorKind(await tool.execute("t10", { name: "tester", task: "x" }), "empty_reply", true);
		assert.match(out.error.message, /no reply/);
		stubExecutor.mode = "ok";
	});

	test("caller abort cancels the subagent task and returns aborted", async () => {
		stubExecutor.mode = "hang";
		const controller = new AbortController();
		const pending = tool.execute("t11", { name: "tester", task: "slow job" }, controller.signal);
		await waitFor(() => stubExecutor.started.some((s) => s.text === "slow job"));
		const taskId = stubExecutor.started.find((s) => s.text === "slow job")!.id;
		controller.abort();
		const out = expectErrorKind(await pending, "aborted", false);
		assert.match(out.error.message, /aborted/);
		await waitFor(() => stubExecutor.cancelSeen.includes(taskId));
		await waitFor(() => stubExecutor.terminalPublished.includes(taskId));
		stubExecutor.mode = "ok";
	});

	test("overall deadline cancels the subagent task and returns timeout promptly", async () => {
		stubExecutor.mode = "hang";
		process.env.AGENT_DELEGATE_DEADLINE_MS = "250";
		try {
			const startedAt = Date.now();
			const out = expectErrorKind(await tool.execute("t14", { name: "tester", task: "slow job" }), "timeout", true);
			assert.match(out.error.message, /overall deadline/);
			assert.ok(Date.now() - startedAt < 10000, "deadline fired promptly");
			const task = stubExecutor.started.find((s) => s.text === "slow job");
			assert.ok(task, "task reached the stub executor");
			await waitFor(() => stubExecutor.cancelSeen.includes(task.id));
		} finally {
			delete process.env.AGENT_DELEGATE_DEADLINE_MS;
			stubExecutor.mode = "ok";
		}
	});

	test("already-aborted signal returns aborted before any task starts", async () => {
		stubExecutor.mode = "ok";
		const startedBefore = stubExecutor.started.length;
		const controller = new AbortController();
		controller.abort();
		expectErrorKind(await tool.execute("t12", { name: "tester", task: "x" }, controller.signal), "aborted", false);
		assert.equal(stubExecutor.started.length, startedBefore);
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
