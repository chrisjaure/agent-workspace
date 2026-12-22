// delegate_agent tool tests: the registered tool with an injected
// fake ensure (records name/context/signal, programmable failures),
// plus delegateViaA2a client tests against a real @a2a-js/sdk stub
// server (createSubagentApp with a stub AgentExecutor). No real
// launcher, no zellij, no model. Launcher lifecycle itself is covered
// by tests/agent-launcher.test.ts.
//
// Run: sh tests/extension-check.sh, or node --test tests/agent-tools.test.ts
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
	Role,
	TaskState,
	toJsonObject,
} from "../pi/extensions/subagents/client.ts";
import type {
	JsonObject,
	Message,
	Part,
} from "../pi/extensions/subagents/client.ts";
import { LauncherError } from "../pi/extensions/subagents/launcher.ts";
import type { LaunchInfo } from "../pi/extensions/subagents/launcher.ts";
import {
	AgentEvent,
	createSubagentApp,
	listenSubagentServer,
} from "../pi/extensions/subagents/server.ts";
import type {
	AgentExecutor,
	ExecutionEventBus,
	RequestContext,
} from "../pi/extensions/subagents/server.ts";

const TOKEN = "sekret-token-xyz";

type StubMode =
	| "ok"
	| "hang"
	| "budget"
	| "timeout"
	| "empty"
	| "cancelled"
	| "ask"
	| "askbare";

function textPart(value: string): Part {
	return {
		content: { $case: "text", value },
		metadata: {},
		filename: "",
		mediaType: "text/plain",
	};
}

function dataPart(value: JsonObject): Part {
	return {
		content: { $case: "data", value },
		metadata: {},
		filename: "",
		mediaType: "application/json",
	};
}

function agentMessage(
	taskId: string,
	contextId: string,
	parts: Array<Part>,
): Message {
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
	lastParts: Array<Part> = [];
	started: Array<{ id: string; text: string; contextId: string }> = [];
	cancelSeen: Array<string> = [];
	terminalPublished: Array<string> = [];
	asked: Set<string> = new Set();
	private hangResolvers = new Map<string, () => void>();

	private publishFailure(
		bus: ExecutionEventBus,
		taskId: string,
		contextId: string,
		state: TaskState,
		detail: string,
		data: JsonObject,
	) {
		this.terminalPublished.push(taskId);
		bus.publish(
			AgentEvent.statusUpdate({
				taskId,
				contextId,
				status: {
					state,
					message: agentMessage(taskId, contextId, [
						textPart(detail),
						dataPart(data),
					]),
					timestamp: new Date().toISOString(),
				},
				metadata: {},
			}),
		);
	}

	async execute(
		requestContext: RequestContext,
		eventBus: ExecutionEventBus,
	): Promise<void> {
		const { taskId, contextId } = requestContext;
		const text = requestContext.userMessage.parts
			.filter((p) => p.content?.$case === "text")
			.map((p) => (p.content?.$case === "text" ? p.content.value : ""))
			.join("\n");
		this.started.push({ id: taskId, text, contextId });
		this.lastParts = requestContext.userMessage.parts;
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
				await new Promise<void>((r) => {
					this.hangResolvers.set(taskId, r);
				});
				this.publishFailure(
					eventBus,
					taskId,
					contextId,
					TaskState.TASK_STATE_CANCELED,
					"cancelled",
					{
						errorKind: "cancelled",
					},
				);
				return;
			case "budget":
				this.publishFailure(
					eventBus,
					taskId,
					contextId,
					TaskState.TASK_STATE_FAILED,
					"turn budget exceeded (aborted after 41 turns)",
					{
						errorKind: "budget_exceeded",
						turns: 41,
					},
				);
				return;
			case "timeout":
				this.publishFailure(
					eventBus,
					taskId,
					contextId,
					TaskState.TASK_STATE_FAILED,
					"timed out waiting for agent (stage: run)",
					{
						errorKind: "timeout",
						stage: "run",
					},
				);
				return;
			case "empty":
				this.publishFailure(
					eventBus,
					taskId,
					contextId,
					TaskState.TASK_STATE_FAILED,
					"agent produced no reply (aborted or errored)",
					{
						errorKind: "empty_reply",
					},
				);
				return;
			case "cancelled":
				this.publishFailure(
					eventBus,
					taskId,
					contextId,
					TaskState.TASK_STATE_CANCELED,
					"cancelled",
					{
						errorKind: "cancelled",
					},
				);
				return;
			case "askbare":
				eventBus.publish(
					AgentEvent.statusUpdate({
						taskId,
						contextId,
						status: {
							state: TaskState.TASK_STATE_INPUT_REQUIRED,
							message: agentMessage(taskId, contextId, [
								dataPart({ other: 1 }),
							]),
							timestamp: new Date().toISOString(),
						},
						metadata: {},
					}),
				);
				return;
			case "ask":
				if (!this.asked.has(taskId)) {
					this.asked.add(taskId);
					eventBus.publish(
						AgentEvent.statusUpdate({
							taskId,
							contextId,
							status: {
								state: TaskState.TASK_STATE_INPUT_REQUIRED,
								message: agentMessage(taskId, contextId, [
									textPart("Which color should I use?"),
									dataPart({ kind: "input_required" }),
								]),
								timestamp: new Date().toISOString(),
							},
							metadata: {},
						}),
					);
					return;
				}
			// Resumed task: fall through to the completed default.
			// fallthrough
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

	async cancelTask(
		taskId: string,
		_eventBus: ExecutionEventBus,
	): Promise<void> {
		this.cancelSeen.push(taskId);
		this.hangResolvers.get(taskId)?.();
	}
}

async function freePort(): Promise<number> {
	const srv = createServer();
	await new Promise<void>((r) => {
		srv.listen(0, "127.0.0.1", r);
	});
	const address = srv.address();
	if (address === null || typeof address === "string") {
		throw new Error("stub server has no port");
	}
	const port = address.port;
	await new Promise<void>((r) => {
		srv.close(() => r());
	});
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

function infoFor(overrides: Partial<LaunchInfo> = {}): LaunchInfo {
	return {
		name: "tester",
		endpoint,
		context: "ctx-1",
		pane: "terminal_1",
		reused: false,
		token: TOKEN,
		...overrides,
	};
}

// Injected fake ensure for the public-tool tests.
interface EnsureCall {
	name: string;
	contextId: string;
	signal?: AbortSignal;
}
const ensureCalls: Array<EnsureCall> = [];
let ensureBehavior: (call: EnsureCall) => Promise<LaunchInfo> = async (call) =>
	infoFor({ name: call.name, context: call.contextId });
const fakeEnsure = async (
	name: string,
	contextId: string,
	opts?: { signal?: AbortSignal },
) => {
	const call: EnsureCall = { name, contextId, signal: opts?.signal };
	ensureCalls.push(call);
	return ensureBehavior(call);
};
function resetEnsure() {
	ensureCalls.length = 0;
	ensureBehavior = async (call) =>
		infoFor({ name: call.name, context: call.contextId });
}

delete process.env.AGENT_DEPTH;
const mod = await import("../pi/extensions/subagents/agent-tools.ts");
const { delegateViaA2a, attachmentRefs } = mod;
interface ToolDetails {
	status?: string;
	reply?: string;
	question?: string;
	taskId?: string;
	error?: { kind: string; message: string; retryable: boolean };
	contextId?: string;
	endpoint?: string;
}

interface ToolDef {
	name: string;
	description: string;
	execute: (
		id: string,
		params: {
			name?: string;
			task?: string;
			contextId?: string;
			taskId?: string;
			attachments?: Array<string>;
		},
		signal?: AbortSignal,
	) => Promise<{
		content: Array<{ type: string; text: string }>;
		details: ToolDetails;
	}>;
}

function parseResultObject(text: string): JsonObject {
	const parsed = toJsonObject(JSON.parse(text));
	assert.ok(parsed, "expected a JSON object result");
	return parsed;
}
const tools: Array<ToolDef> = [];
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test registers through a fake pi
(mod.default as (pi: unknown, deps: unknown) => void)(
	{ registerTool: (t: ToolDef) => tools.push(t) },
	{ ensureSubagent: fakeEnsure },
);
const tool = tools[0];

type ToolResult = Awaited<ReturnType<ToolDef["execute"]>>;
function expectErrorKind(res: ToolResult, kind: string, retryable: boolean) {
	const out = parseResultObject(res.content[0].text);
	const errorObj = toJsonObject(out.error);
	assert.ok(errorObj, "error result carries an error object");
	assert.equal(errorObj.kind, kind);
	assert.equal(errorObj.retryable, retryable);
	assert.ok(String(errorObj.message ?? "").length > 0);
	assert.equal(typeof out.contextId, "string");
	return {
		error: {
			kind: String(errorObj.kind ?? ""),
			message: String(errorObj.message ?? ""),
			retryable: errorObj.retryable === true,
		},
		contextId: String(out.contextId ?? ""),
	};
}

async function errorKindOf(
	promise: Promise<unknown>,
): Promise<{ kind: string; message: string }> {
	try {
		await promise;
	} catch (error) {
		if (
			typeof error === "object" &&
			error !== null &&
			"kind" in error &&
			"message" in error &&
			typeof error.kind === "string" &&
			typeof error.message === "string"
		) {
			return { kind: error.kind, message: error.message };
		}
		throw error;
	}
	assert.fail("expected rejection");
}

// Generous budget: extension-check runs suites in parallel processes.
const waitFor = async (cond: () => boolean, ms = 8000) => {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (cond()) {
			return;
		}
		await new Promise((r) => {
			setTimeout(r, 10);
		});
	}
	throw new Error("waitFor timed out");
};

after(async () => {
	await new Promise<void>((r) => {
		server.close(() => r());
	});
});

describe("delegate_agent tool (injected ensure + SDK stub server)", () => {
	test("registers exactly the delegate_agent tool", () => {
		assert.equal(tools.length, 1);
		assert.equal(tool.name, "delegate_agent");
	});

	test("round trip: ensure receives generated context; token sent on wire but never returned", async () => {
		stubExecutor.mode = "ok";
		resetEnsure();
		const startedBefore = stubExecutor.started.length;
		const res = await tool.execute("t1", { name: "tester", task: "ping" });
		const out = parseResultObject(res.content[0].text);
		assert.equal(out.reply, "stub reply");
		assert.equal(out.endpoint, endpoint);
		assert.match(String(out.contextId), /^ctx-\d+-\d+$/);
		assert.equal(ensureCalls.length, 1);
		assert.equal(ensureCalls[0].name, "tester");
		assert.equal(ensureCalls[0].contextId, out.contextId);
		assert.equal(stubExecutor.started.length, startedBefore + 1);
		assert.equal(stubExecutor.started.at(-1)?.text, "ping");
		assert.equal(stubExecutor.started.at(-1)?.contextId, out.contextId);
		assert.ok(
			!res.content[0].text.includes(TOKEN),
			"token absent from result text",
		);
		assert.ok(
			!JSON.stringify(res.details).includes(TOKEN),
			"token absent from result details",
		);
	});

	test("explicit contextId is passed to ensure and on to the server", async () => {
		stubExecutor.mode = "ok";
		resetEnsure();
		const res = await tool.execute("t2", {
			name: "tester",
			task: "again",
			contextId: "ctx-fixed-1",
		});
		const out = parseResultObject(res.content[0].text);
		assert.equal(out.contextId, "ctx-fixed-1");
		assert.equal(ensureCalls[0].contextId, "ctx-fixed-1");
		assert.equal(stubExecutor.started.at(-1)?.contextId, "ctx-fixed-1");
	});

	test("input_required reply carries question/contextId/taskId; answering resumes the same task", async () => {
		stubExecutor.mode = "ask";
		resetEnsure();
		const res = await tool.execute("t-ask", {
			name: "tester",
			task: "paint it",
			contextId: "ctx-tool-ask",
		});
		const out = parseResultObject(res.content[0].text);
		assert.equal(out.status, "input_required");
		assert.equal(out.question, "Which color should I use?");
		assert.equal(out.contextId, "ctx-tool-ask");
		assert.equal(typeof out.taskId, "string");
		assert.ok(!("error" in out), "input_required is a result, not an error");
		assert.ok(!JSON.stringify(res.details).includes(TOKEN));
		const answered = await tool.execute("t-ans", {
			name: "tester",
			task: "blue",
			contextId: String(out.contextId),
			taskId: String(out.taskId),
		});
		const done = parseResultObject(answered.content[0].text);
		assert.equal(done.status, "completed");
		assert.equal(done.reply, "stub reply");
		assert.equal(done.taskId, out.taskId);
	});

	test("permanent launcher failure returns launcher_error (not retryable) before any task starts", async () => {
		stubExecutor.mode = "ok";
		resetEnsure();
		ensureBehavior = async () => {
			throw new LauncherError(
				"launcher_error",
				"launch: invalid max_turns 0 in definition tester (positive integer, at most 999999)",
				true,
			);
		};
		const startedBefore = stubExecutor.started.length;
		const out = expectErrorKind(
			await tool.execute("t3", { name: "tester", task: "x" }),
			"launcher_error",
			false,
		);
		assert.match(out.error.message, /invalid max_turns 0/);
		assert.equal(stubExecutor.started.length, startedBefore);
	});

	test("transient launcher failure returns launcher_error (retryable)", async () => {
		resetEnsure();
		ensureBehavior = async () => {
			throw new LauncherError(
				"launcher_error",
				"launch: timed out waiting for the tester launch lock",
			);
		};
		const out = expectErrorKind(
			await tool.execute("t3b", { name: "tester", task: "x" }),
			"launcher_error",
			true,
		);
		assert.match(out.error.message, /timed out waiting/);
	});

	test("generic ensure throw returns launcher_error (retryable)", async () => {
		resetEnsure();
		ensureBehavior = async () => {
			throw new Error("spawn boom");
		};
		const out = expectErrorKind(
			await tool.execute("t3c", { name: "tester", task: "x" }),
			"launcher_error",
			true,
		);
		assert.match(out.error.message, /spawn boom/);
	});

	test("launcher identity/endpoint mismatch returns launcher_error (not retryable) before any task starts", async () => {
		stubExecutor.mode = "ok";
		resetEnsure();
		ensureBehavior = async () => infoFor({ name: "other-agent" });
		const startedBefore = stubExecutor.started.length;
		const out = expectErrorKind(
			await tool.execute("t4", { name: "tester", task: "x" }),
			"launcher_error",
			false,
		);
		assert.match(out.error.message, /invalid endpoint/);
		assert.equal(stubExecutor.started.length, startedBefore);
	});

	test("abort during ensure returns aborted before any task starts", async () => {
		stubExecutor.mode = "ok";
		resetEnsure();
		ensureBehavior = (call) =>
			new Promise<LaunchInfo>((_resolve, reject) => {
				call.signal?.addEventListener(
					"abort",
					() =>
						reject(
							new LauncherError(
								"aborted",
								"delegate_agent aborted (caller cancelled)",
							),
						),
					{ once: true },
				);
			});
		const startedBefore = stubExecutor.started.length;
		const controller = new AbortController();
		const pending = tool.execute(
			"t5",
			{ name: "tester", task: "x" },
			controller.signal,
		);
		await waitFor(() => ensureCalls.length === 1);
		controller.abort();
		expectErrorKind(await pending, "aborted", false);
		assert.equal(stubExecutor.started.length, startedBefore);
	});

	test("already-aborted signal returns aborted before any task starts", async () => {
		stubExecutor.mode = "ok";
		resetEnsure();
		const startedBefore = stubExecutor.started.length;
		const controller = new AbortController();
		controller.abort();
		expectErrorKind(
			await tool.execute(
				"t12",
				{ name: "tester", task: "x" },
				controller.signal,
			),
			"aborted",
			false,
		);
		assert.equal(stubExecutor.started.length, startedBefore);
	});

	test("depth cap: AGENT_DEPTH=1 registers no tools", async () => {
		process.env.AGENT_DEPTH = "1";
		// Query suffix busts the module cache at runtime; a variable specifier
		// keeps tsrs from trying (and failing) to resolve it statically.
		const depthSpecifier: string =
			"../pi/extensions/subagents/agent-tools.ts?v=depth";
		const depthMod: { default: (pi: unknown) => void } = await import(
			depthSpecifier
		);
		const depthTools: Array<ToolDef> = [];
		depthMod.default({ registerTool: (t: ToolDef) => depthTools.push(t) });
		delete process.env.AGENT_DEPTH;
		assert.equal(depthTools.length, 0);
	});

	test("catalog descriptions come from the YAML parser (quoted/folded), parse failures isolated", () => {
		const root = mkdtempSync(path.join(tmpdir(), "catalog-test-"));
		const agentsDir = path.join(root, "agents");
		mkdirSync(agentsDir, { recursive: true });
		writeFileSync(
			path.join(agentsDir, "quoted.md"),
			'---\ndescription: "Quoted desc"\nmodel: test/model\n---\nBody\n',
		);
		writeFileSync(
			path.join(agentsDir, "folded.md"),
			"---\ndescription: >\n  folded one\n  two lines\nmodel: test/model\n---\nBody\n",
		);
		writeFileSync(path.join(agentsDir, "broken.md"), "no frontmatter here\n");
		const prev = process.env.AGENT_WORKSPACE_DIR;
		process.env.AGENT_WORKSPACE_DIR = root;
		try {
			const captured: Array<ToolDef> = [];
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test registers through a fake pi
			(mod.default as (pi: unknown, deps: unknown) => void)(
				{ registerTool: (t: ToolDef) => captured.push(t) },
				{ ensureSubagent: fakeEnsure },
			);
			assert.equal(captured.length, 1);
			const desc = captured[0].description;
			assert.ok(desc.includes("- quoted: Quoted desc"), desc);
			assert.ok(desc.includes("- folded: folded one two lines"), desc);
			assert.ok(desc.includes("- broken: (definition failed to parse:"), desc);
		} finally {
			if (prev === undefined) {
				delete process.env.AGENT_WORKSPACE_DIR;
			} else {
				process.env.AGENT_WORKSPACE_DIR = prev;
			}
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("delegateViaA2a client (SDK stub server)", () => {
	test("attachments travel as file:// url parts, never bytes", async () => {
		stubExecutor.mode = "ok";
		const dir = mkdtempSync(path.join(tmpdir(), "attach-client-"));
		try {
			const file = path.join(dir, "ctx.patch");
			writeFileSync(file, "secret diff body");
			const refs = attachmentRefs([file]);
			const out = await delegateViaA2a(
				infoFor(),
				"review",
				"ctx-1",
				undefined,
				{ attachments: refs },
			);
			assert.ok(out.status === "completed");
			assert.equal(out.reply, "stub reply");
			const urlPart = stubExecutor.lastParts.find(
				(p) => p.content?.$case === "url",
			);
			assert.ok(urlPart, "a url part reached the executor");
			assert.equal(
				urlPart.content?.$case === "url" ? urlPart.content.value : "",
				refs[0].url,
			);
			assert.equal(urlPart.filename, "ctx.patch");
			assert.ok(
				!JSON.stringify(stubExecutor.lastParts).includes("secret diff body"),
				"file bytes never cross the wire",
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("attachmentRefs rejects missing paths and over-count before any task", async () => {
		assert.throws(
			() => attachmentRefs(["/no/such/file.patch"]),
			/attachment not found/,
		);
		const many = Array.from({ length: 9 }, (_, i) => `/no/such/${i}.patch`);
		assert.throws(() => attachmentRefs(many), /too many attachments/);
	});

	test("round trip returns reply and server contextId", async () => {
		stubExecutor.mode = "ok";
		const out = await delegateViaA2a(infoFor(), "ping", "ctx-1");
		assert.equal(out.status, "completed");
		if (out.status === "completed") {
			assert.equal(out.reply, "stub reply");
		}
		assert.equal(out.contextId, "ctx-1");
		assert.ok(out.taskId.length > 0);
		assert.equal(stubExecutor.started.at(-1)?.text, "ping");
	});

	test("input-required returns the question (not an error); answering by taskId resumes the same task", async () => {
		stubExecutor.mode = "ask";
		const first = await delegateViaA2a(infoFor(), "paint it", "ctx-ask");
		assert.equal(first.status, "input_required");
		if (first.status !== "input_required") {
			return;
		}
		assert.equal(first.question, "Which color should I use?");
		assert.equal(first.contextId, "ctx-ask");
		const resumed = await delegateViaA2a(
			infoFor(),
			"blue",
			"ctx-ask",
			undefined,
			{ resumeTaskId: first.taskId },
		);
		assert.equal(resumed.status, "completed");
		assert.equal(resumed.taskId, first.taskId, "same A2A task resumed");
		assert.equal(stubExecutor.started.at(-1)?.id, first.taskId);
		assert.equal(stubExecutor.started.at(-1)?.text, "blue");
	});

	test("input-required without a question is malformed_response", async () => {
		stubExecutor.mode = "askbare";
		const err = await errorKindOf(delegateViaA2a(infoFor(), "x", "ctx-bare"));
		assert.equal(err.kind, "malformed_response");
	});

	test("wrong token returns unauthorized and no task starts", async () => {
		stubExecutor.mode = "ok";
		const startedBefore = stubExecutor.started.length;
		const err = await errorKindOf(
			delegateViaA2a(infoFor({ token: "wrong-token" }), "x", "ctx-1"),
		);
		assert.equal(err.kind, "unauthorized");
		assert.match(err.message, /unauthorized/);
		assert.equal(stubExecutor.started.length, startedBefore);
	});

	test("connection refused returns transport_error", async () => {
		const closedPort = await freePort();
		const err = await errorKindOf(
			delegateViaA2a(
				infoFor({ endpoint: `http://127.0.0.1:${closedPort}` }),
				"x",
				"ctx-1",
			),
		);
		assert.equal(err.kind, "transport_error");
		assert.match(err.message, /connection refused/);
	});

	test("server budget_exceeded failure maps to budget_exceeded", async () => {
		stubExecutor.mode = "budget";
		const err = await errorKindOf(delegateViaA2a(infoFor(), "x", "ctx-1"));
		assert.equal(err.kind, "budget_exceeded");
		assert.match(err.message, /turn budget exceeded/);
		stubExecutor.mode = "ok";
	});

	test("server timeout failure maps to timeout", async () => {
		stubExecutor.mode = "timeout";
		const err = await errorKindOf(delegateViaA2a(infoFor(), "x", "ctx-1"));
		assert.equal(err.kind, "timeout");
		assert.match(err.message, /timed out waiting/);
		stubExecutor.mode = "ok";
	});

	test("server-cancelled task maps to aborted", async () => {
		stubExecutor.mode = "cancelled";
		const err = await errorKindOf(delegateViaA2a(infoFor(), "x", "ctx-1"));
		assert.equal(err.kind, "aborted");
		assert.match(err.message, /cancelled/);
		stubExecutor.mode = "ok";
	});

	test("server empty_reply failure maps to empty_reply", async () => {
		stubExecutor.mode = "empty";
		const err = await errorKindOf(delegateViaA2a(infoFor(), "x", "ctx-1"));
		assert.equal(err.kind, "empty_reply");
		assert.match(err.message, /no reply/);
		stubExecutor.mode = "ok";
	});

	test("caller abort cancels the subagent task and returns aborted", async () => {
		stubExecutor.mode = "hang";
		const controller = new AbortController();
		// Unique task text per test: `started` is shared and never reset, so a
		// generic text would match a stale entry from an earlier test and make
		// the cancel assertions vacuous (or cascade a failure).
		const pending = delegateViaA2a(
			infoFor(),
			"slow job abort",
			"ctx-1",
			controller.signal,
		);
		pending.catch(() => {});
		await waitFor(() =>
			stubExecutor.started.some((s) => s.text === "slow job abort"),
		);
		const taskId = stubExecutor.started.find(
			(s) => s.text === "slow job abort",
		)!.id;
		controller.abort();
		const err = await errorKindOf(pending);
		assert.equal(err.kind, "aborted");
		assert.match(err.message, /aborted/);
		await waitFor(() => stubExecutor.cancelSeen.includes(taskId));
		await waitFor(() => stubExecutor.terminalPublished.includes(taskId));
		stubExecutor.mode = "ok";
	});

	test("overall deadline cancels the subagent task and returns timeout promptly", async () => {
		stubExecutor.mode = "hang";
		process.env.AGENT_DELEGATE_DEADLINE_MS = "250";
		try {
			const startedAt = Date.now();
			const err = await errorKindOf(
				delegateViaA2a(infoFor(), "slow job deadline", "ctx-1"),
			);
			assert.equal(err.kind, "timeout");
			assert.match(err.message, /overall deadline/);
			assert.ok(Date.now() - startedAt < 10_000, "deadline fired promptly");
			await waitFor(() =>
				stubExecutor.started.some((s) => s.text === "slow job deadline"),
			);
			const task = stubExecutor.started.find(
				(s) => s.text === "slow job deadline",
			);
			assert.ok(task, "task reached the stub executor");
			await waitFor(() => stubExecutor.cancelSeen.includes(task.id));
		} finally {
			delete process.env.AGENT_DELEGATE_DEADLINE_MS;
			stubExecutor.mode = "ok";
		}
	});
});
