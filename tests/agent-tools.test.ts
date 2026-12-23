// delegate_agent tool tests: the registered tool with an injected
// fake ensure (records name/context/signal, programmable failures),
// plus delegateViaA2a client tests against a real @a2a-js/sdk stub
// server (createSubagentApp with a stub AgentExecutor). No real
// launcher, no zellij, no model. Launcher lifecycle itself is covered
// by tests/agent-launcher.test.ts.
//
// Run: sh tests/extension-check.sh, or node --test tests/agent-tools.test.ts
import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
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
	| "slow"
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

	private publishCompleted(
		bus: ExecutionEventBus,
		taskId: string,
		contextId: string,
	) {
		this.terminalPublished.push(taskId);
		bus.publish(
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
		bus.publish(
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

	/** Release a "slow" task so it completes normally (no cancel involved). */
	releaseSlow(taskId: string) {
		this.hangResolvers.get(taskId)?.();
	}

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
			case "slow":
				await new Promise<void>((r) => {
					this.hangResolvers.set(taskId, r);
				});
				this.publishCompleted(eventBus, taskId, contextId);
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
const { delegateViaA2a, attachmentRefs, resolveRegisteredInstance } = mod;
interface ToolDetails {
	status?: string;
	reply?: string;
	question?: string;
	taskId?: string;
	error?: { kind: string; message: string; retryable: boolean };
	contextId?: string;
	endpoint?: string;
}

interface FakeTheme {
	fg: (color: string, text: string) => string;
	bold: (text: string) => string;
	bg?: (color: string, text: string) => string;
}
interface WatcherRenderer {
	(
		message: { content: string; details?: unknown },
		options: {
			expanded: boolean;
			outputPad: number;
			keyHint: (action: string, fallback: string) => string;
		},
		theme: FakeTheme & { bg: (color: string, text: string) => string },
	): RenderedComponent | undefined;
}
interface RenderContext {
	args: {
		name?: string;
		task?: string;
		contextId?: string;
		taskId?: string;
	};
	keyHint: (action: string, fallback: string) => string;
}
interface RenderedComponent {
	render: (width: number) => ReadonlyArray<string>;
}

interface ToolDef {
	name: string;
	description: string;
	renderCall?: (
		args: {
			name?: string;
			task?: string;
			contextId?: string;
			taskId?: string;
		},
		theme: FakeTheme,
		context: RenderContext,
	) => RenderedComponent;
	renderResult?: (
		result: {
			content: Array<{ type: string; text: string }>;
			details: ToolDetails;
		},
		options: { expanded: boolean; isPartial: boolean },
		theme: FakeTheme,
		context: RenderContext,
	) => RenderedComponent;
	execute: (
		id: string,
		params: {
			name?: string;
			task?: string;
			contextId?: string;
			taskId?: string;
			timeout?: number;
			wait?: boolean;
			attachments?: Array<string>;
		},
		signal?: AbortSignal,
		_onUpdate?: unknown,
		ctx?: { sessionManager?: { getSessionId: () => string } },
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
// Injected stop_agent instance resolution (checkpoint 3): defaults to
// the stub server; tests override for missing/unreachable instances.
let stopResolveBehavior: (
	name: string,
	contextId: string,
) => { endpoint: string; token: string } = () => ({ endpoint, token: TOKEN });

// Recorded pi.sendMessage injections (checkpoint 2 watcher delivery).
interface SentMessage {
	message: {
		customType?: string;
		content?: string;
		details?: { taskId?: string; status?: string };
	};
	options?: { deliverAs?: string; triggerTurn?: boolean };
}
const sentMessages: Array<SentMessage> = [];
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test registers through a fake pi
(mod.default as (pi: unknown, deps: unknown) => void)(
	{
		registerTool: (t: ToolDef) => tools.push(t),
		sendMessage: (
			message: SentMessage["message"],
			options?: SentMessage["options"],
		) => {
			sentMessages.push({ message, options });
		},
		on: () => () => {},
	},
	{
		ensureSubagent: fakeEnsure,
		resolveInstance: (name: string, contextId: string) =>
			stopResolveBehavior(name, contextId),
	},
);
const tool = tools[0];
const stopTool = tools[1];

function fakeSessionCtx(sessionId: string): {
	sessionManager: { getSessionId: () => string };
} {
	return { sessionManager: { getSessionId: () => sessionId } };
}

/**
 * Register a fresh extension instance (fresh watcher map) against a
 * fake pi recording event handlers, simulating a /reload cycle.
 */
function registerFakeSession(opts: {
	stateDir: string;
	endpoint: string;
	token: string;
	resolveInstance?: (
		name: string,
		contextId: string,
	) => { endpoint: string; token: string };
	watcherRetry?: {
		maxAttempts?: number;
		retryBaseMs?: number;
		retryMaxMs?: number;
		backoffFactor?: number;
	};
	stopTimeoutMs?: number;
}) {
	const handlers = new Map<
		string,
		Array<(event: unknown, ctx: unknown) => void>
	>();
	const sessionTools: Array<ToolDef> = [];
	const sent: Array<SentMessage> = [];
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test registers through a fake pi
	(mod.default as (pi: unknown, deps: unknown) => void)(
		{
			registerTool: (t: ToolDef) => sessionTools.push(t),
			sendMessage: (
				message: SentMessage["message"],
				options?: SentMessage["options"],
			) => {
				sent.push({ message, options });
			},
			on: (event: string, handler: (ev: unknown, ctx: unknown) => void) => {
				const list = handlers.get(event) ?? [];
				list.push(handler);
				handlers.set(event, list);
				return () => {};
			},
		},
		{
			ensureSubagent: fakeEnsure,
			resolveInstance:
				opts.resolveInstance ??
				(() => ({ endpoint: opts.endpoint, token: opts.token })),
			stateDir: opts.stateDir,
			watcherRetry: opts.watcherRetry,
			stopTimeoutMs: opts.stopTimeoutMs,
		},
	);
	return {
		tools: sessionTools,
		sent,
		fire: (event: string, payload: unknown, ctx: unknown) => {
			for (const handler of handlers.get(event) ?? []) {
				handler(payload, ctx);
			}
		},
	};
}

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

/**
 * Minimal raw JSON-RPC fake A2A server: the SDK stub executor cannot
 * express per-method failures (cancel errors, stream errors, a hanging
 * card fetch), which the reviewer-finding regression tests need. Wire
 * shapes mirror the v1.0 JSONRPC transport (result oneof wrappers,
 * TASK_STATE_* enum names, {text} parts).
 */
interface FakeA2aState {
	taskState: string;
	cancelMode: "ok" | "error";
	streamMode: "error" | "end" | "hang";
	hangCard: boolean;
	reply: string;
	subscribeAttempts: number;
}

async function startFakeA2aServer(): Promise<{
	endpoint: string;
	state: FakeA2aState;
	close: () => Promise<void>;
}> {
	const state: FakeA2aState = {
		taskState: "TASK_STATE_WORKING",
		cancelMode: "ok",
		streamMode: "error",
		hangCard: false,
		reply: "fake reply",
		subscribeAttempts: 0,
	};
	let port = 0;
	const taskObj = (id: string, contextId: string) => ({
		id,
		contextId,
		status: { state: state.taskState, timestamp: new Date().toISOString() },
		artifacts:
			state.taskState === "TASK_STATE_COMPLETED"
				? [
						{
							artifactId: "reply",
							name: "reply",
							parts: [{ text: state.reply }],
						},
					]
				: [],
		history: [],
		metadata: {},
	});
	const server = createHttpServer((req, res) => {
		const url = req.url ?? "";
		if (req.method === "GET" && url.includes("/.well-known/")) {
			if (state.hangCard) {
				return; // never respond: a wedged card fetch
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					name: "fake",
					description: "fake subagent",
					supportedInterfaces: [
						{
							url: `http://127.0.0.1:${port}/`,
							protocolBinding: "JSONRPC",
							protocolVersion: "1.0",
							tenant: "",
						},
					],
					version: "1.0.0",
					capabilities: {
						streaming: true,
						pushNotifications: false,
						extensions: [],
					},
					securitySchemes: {},
					securityRequirements: [],
					defaultInputModes: ["text/plain"],
					defaultOutputModes: ["text/plain"],
					skills: [],
					signatures: [],
				}),
			);
			return;
		}
		if (req.method !== "POST") {
			res.writeHead(404);
			res.end();
			return;
		}
		const chunks: Array<Buffer> = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const rpc = toJsonObject(
				JSON.parse(Buffer.concat(chunks).toString("utf8")),
			);
			const method = typeof rpc?.method === "string" ? rpc.method : "";
			const params = toJsonObject(rpc?.params) ?? {};
			const id = rpc?.id ?? null;
			const reply = (result: unknown) => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
			};
			const replyError = (message: string) => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						jsonrpc: "2.0",
						id,
						error: { code: -32_000, message },
					}),
				);
			};
			const paramId =
				typeof params.id === "string"
					? params.id
					: typeof params.name === "string"
						? params.name.replace("tasks/", "")
						: "fake-task-1";
			const message = toJsonObject(params.message);
			const contextId =
				typeof message?.contextId === "string" && message.contextId
					? message.contextId
					: "ctx-fake";
			// v1.0 wire names are PascalCase; accept legacy slash names too.
			switch (method) {
				case "SendMessage":
				case "message/send":
					reply({ task: taskObj("fake-task-1", contextId) });
					break;
				case "GetTask":
				case "tasks/get":
					// GetTask/CancelTask results are the bare Task, unlike
					// SendMessage's {task} oneof wrapper (probed).
					reply(taskObj(paramId, "ctx-fake"));
					break;
				case "CancelTask":
				case "tasks/cancel":
					if (state.cancelMode === "error") {
						replyError("cancel unavailable");
					} else {
						state.taskState = "TASK_STATE_CANCELED";
						reply(taskObj(paramId, "ctx-fake"));
					}
					break;
				case "ResubscribeTask":
				case "SubscribeToTask":
				case "tasks/resubscribe":
					state.subscribeAttempts++;
					if (state.streamMode === "error") {
						replyError("stream unavailable");
					} else if (state.streamMode === "end") {
						res.writeHead(200, { "content-type": "text/event-stream" });
						res.end();
					}
					// "hang": stream opens and never emits or ends.
					break;
				default:
					replyError(`unknown method ${method}`);
			}
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("fake A2A server has no port");
	}
	port = address.port;
	return {
		endpoint: `http://127.0.0.1:${port}`,
		state,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

describe("delegate_agent tool (injected ensure + SDK stub server)", () => {
	test("registers delegate_agent and stop_agent", () => {
		assert.deepEqual(
			tools.map((t) => t.name),
			["delegate_agent", "stop_agent"],
		);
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
			assert.equal(captured.length, 2); // delegate_agent + stop_agent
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

	test("caller abort during dispatch still cancels the acked task (dispatch carries no caller signal)", async () => {
		stubExecutor.mode = "hang";
		const controller = new AbortController();
		const pending = delegateViaA2a(
			infoFor(),
			"abort during dispatch job",
			"ctx-1",
			controller.signal,
		);
		pending.catch(() => {});
		await waitFor(() =>
			stubExecutor.started.some((s) => s.text === "abort during dispatch job"),
		);
		const taskId = stubExecutor.started.find(
			(s) => s.text === "abort during dispatch job",
		)!.id;
		controller.abort();
		const err = await errorKindOf(pending);
		assert.equal(err.kind, "aborted");
		await waitFor(() => stubExecutor.cancelSeen.includes(taskId));
		stubExecutor.mode = "ok";
	});

	test("wait timeout returns a timeout outcome without cancelling; the task still completes", async () => {
		stubExecutor.mode = "slow";
		try {
			const startedAt = Date.now();
			const outcome = await delegateViaA2a(
				infoFor(),
				"slow job wait timeout",
				"ctx-1",
				undefined,
				{ timeoutMs: 250 },
			);
			assert.equal(outcome.status, "timeout");
			assert.ok(Date.now() - startedAt < 10_000, "wait timeout fired promptly");
			const task = stubExecutor.started.find(
				(s) => s.text === "slow job wait timeout",
			);
			assert.ok(task, "task reached the stub executor");
			assert.equal(outcome.taskId, task.id);
			assert.ok(
				!stubExecutor.cancelSeen.includes(task.id),
				"wait expiry must not cancel the task",
			);
			// The task is still running server-side and completes normally.
			assert.ok(
				!stubExecutor.terminalPublished.includes(task.id),
				"task still running after wait expiry",
			);
			stubExecutor.releaseSlow(task.id);
			await waitFor(() => stubExecutor.terminalPublished.includes(task.id));
			assert.ok(
				!stubExecutor.cancelSeen.includes(task.id),
				"task completed without ever being cancelled",
			);
		} finally {
			stubExecutor.mode = "ok";
		}
	});

	test("tool timeout param: expiry maps to a timeout result; invalid values fail before ensure", async () => {
		resetEnsure();
		sentMessages.length = 0;
		stubExecutor.mode = "slow";
		try {
			const res = await tool.execute("t-timeout", {
				name: "tester",
				task: "tool level slow job",
				timeout: 0.25,
			});
			assert.equal(res.details.status, "timeout");
			assert.equal(res.details.error, undefined);
			const task = stubExecutor.started.find(
				(s) => s.text === "tool level slow job",
			);
			assert.ok(task, "task reached the stub executor");
			assert.equal(res.details.taskId, task.id);
			assert.ok(!stubExecutor.cancelSeen.includes(task.id));
			stubExecutor.releaseSlow(task.id);
			await waitFor(() => stubExecutor.terminalPublished.includes(task.id));
			// The expired-wait watcher delivers the late reply by injection;
			// drain it here so it cannot land in a later test.
			await waitFor(() => sentMessages.length >= 1);
		} finally {
			stubExecutor.mode = "ok";
		}
		for (const bad of [0, -5, Number.NaN, 3_000_000]) {
			resetEnsure();
			const res = await tool.execute("t-timeout-bad", {
				name: "tester",
				task: "never dispatched",
				timeout: bad,
			});
			const err = expectErrorKind(res, "agent_error", false);
			assert.match(err.error.message, /timeout/);
			assert.equal(
				ensureCalls.length,
				0,
				"validation fails before ensuring a pane",
			);
		}
	});

	test("wait:false returns working immediately and completion is injected exactly once", async () => {
		resetEnsure();
		sentMessages.length = 0;
		stubExecutor.mode = "slow";
		try {
			const startedAt = Date.now();
			const res = await tool.execute("t-waitfalse", {
				name: "tester",
				task: "background slow job",
				wait: false,
			});
			assert.ok(
				Date.now() - startedAt < 10_000,
				"returned without waiting for the reply",
			);
			assert.equal(res.details.status, "working");
			assert.equal(res.details.error, undefined);
			const task = stubExecutor.started.find(
				(s) => s.text === "background slow job",
			);
			assert.ok(task, "task reached the stub executor");
			assert.equal(res.details.taskId, task.id);
			assert.ok(!stubExecutor.cancelSeen.includes(task.id));
			assert.equal(
				sentMessages.length,
				0,
				"nothing injected before completion",
			);
			stubExecutor.releaseSlow(task.id);
			await waitFor(() => sentMessages.length >= 1);
			const injected = sentMessages[0].message;
			assert.equal(injected.customType, "subagent-result");
			assert.match(injected.content ?? "", /stub reply/);
			assert.equal(injected.details?.taskId, task.id);
			assert.deepEqual(sentMessages[0].options, {
				deliverAs: "steer",
				triggerTurn: true,
			});
			// Exactly once: give any replayed stream event a chance to
			// double-deliver, then re-check.
			await new Promise((r) => {
				setTimeout(r, 300);
			});
			assert.equal(sentMessages.length, 1, "completion injected exactly once");
		} finally {
			const t = stubExecutor.started.find(
				(s) => s.text === "background slow job",
			);
			if (t) {
				stubExecutor.releaseSlow(t.id);
			}
			stubExecutor.mode = "ok";
		}
	});

	test("a blocking call that times out still delivers its late reply by injection", async () => {
		resetEnsure();
		sentMessages.length = 0;
		stubExecutor.mode = "slow";
		try {
			const res = await tool.execute("t-timeout-inject", {
				name: "tester",
				task: "timeout then deliver job",
				timeout: 0.25,
			});
			assert.equal(res.details.status, "timeout");
			const task = stubExecutor.started.find(
				(s) => s.text === "timeout then deliver job",
			);
			assert.ok(task, "task reached the stub executor");
			assert.equal(res.details.taskId, task.id);
			assert.ok(!stubExecutor.cancelSeen.includes(task.id));
			stubExecutor.releaseSlow(task.id);
			await waitFor(() => sentMessages.length >= 1);
			const injected = sentMessages[0].message;
			assert.match(injected.content ?? "", /stub reply/);
		} finally {
			const t = stubExecutor.started.find(
				(s) => s.text === "timeout then deliver job",
			);
			if (t) {
				stubExecutor.releaseSlow(t.id);
			}
			stubExecutor.mode = "ok";
		}
	});

	test("stop_agent cancels a watched task, confirms cancelled, and suppresses its injection", async () => {
		resetEnsure();
		sentMessages.length = 0;
		stopResolveBehavior = () => ({ endpoint, token: TOKEN });
		// "hang" (not "slow"): resolving it via cancelTask publishes a
		// canceled terminal state, matching the real receiver's abort path.
		stubExecutor.mode = "hang";
		try {
			const res = await tool.execute("t-stop-dispatch", {
				name: "tester",
				task: "stoppable job",
				contextId: "ctx-stop",
				wait: false,
			});
			assert.equal(res.details.status, "working");
			const taskId = res.details.taskId;
			assert.ok(taskId, "working result carries taskId");
			const stopped = await stopTool.execute("t-stop", {
				name: "tester",
				contextId: "ctx-stop",
				taskId,
			});
			assert.equal(stopped.details.status, "cancelled");
			assert.equal(stopped.details.error, undefined);
			assert.ok(
				stubExecutor.cancelSeen.includes(taskId),
				"cancelTask reached the stub executor",
			);
			// Suppress-then-cancel: the terminal canceled state must not
			// be injected as a watcher result.
			await new Promise((r) => {
				setTimeout(r, 400);
			});
			assert.equal(sentMessages.length, 0, "no injection for a stopped task");
		} finally {
			const t = stubExecutor.started.find((s) => s.text === "stoppable job");
			if (t) {
				stubExecutor.releaseSlow(t.id);
			}
			stubExecutor.mode = "ok";
		}
	});

	test("stop_agent errors without ensuring anything when the instance is missing or unreachable", async () => {
		resetEnsure();
		stopResolveBehavior = () => {
			throw new Error("no running instance registered");
		};
		try {
			const missing = await stopTool.execute("t-stop-missing", {
				name: "tester",
				contextId: "ctx-absent",
				taskId: "task-absent",
			});
			expectErrorKind(missing, "agent_error", false);
			assert.equal(ensureCalls.length, 0, "stop never ensures/spawns a pane");
			const closedPort = await freePort();
			stopResolveBehavior = () => ({
				endpoint: `http://127.0.0.1:${closedPort}`,
				token: "x",
			});
			const unreachable = await stopTool.execute("t-stop-unreachable", {
				name: "tester",
				contextId: "ctx-absent",
				taskId: "task-absent",
			});
			expectErrorKind(unreachable, "transport_error", true);
		} finally {
			stopResolveBehavior = () => ({ endpoint, token: TOKEN });
		}
	});

	test("wait:false ignores timeout validation (timeout: 0 still dispatches)", async () => {
		resetEnsure();
		sentMessages.length = 0;
		try {
			const res = await tool.execute("t-waitfalse-timeout0", {
				name: "tester",
				task: "background ignores timeout",
				wait: false,
				timeout: 0,
			});
			assert.equal(res.details.status, "working");
			assert.equal(res.details.error, undefined);
			// Drain the injected completion so later tests start clean.
			await waitFor(() => sentMessages.length >= 1);
		} finally {
			stubExecutor.mode = "ok";
		}
	});

	test("stop_agent errors honestly for an unknown task instead of cancel_requested", async () => {
		resetEnsure();
		stopResolveBehavior = () => ({ endpoint, token: TOKEN });
		try {
			const res = await stopTool.execute("t-stop-unknown-task", {
				name: "tester",
				contextId: "ctx-1",
				taskId: "task-definitely-unknown",
			});
			expectErrorKind(res, "agent_error", false);
			assert.equal(
				res.details.status,
				undefined,
				"no hollow cancel_requested on a rejected cancel",
			);
		} finally {
			stopResolveBehavior = () => ({ endpoint, token: TOKEN });
		}
	});

	test("stop_agent restores watcher delivery when cancellation fails", async () => {
		const fake = await startFakeA2aServer();
		fake.state.streamMode = "end";
		fake.state.cancelMode = "error";
		resetEnsure();
		sentMessages.length = 0;
		ensureBehavior = async (call) =>
			infoFor({
				name: call.name,
				context: call.contextId,
				endpoint: fake.endpoint,
				token: "fake-token",
			});
		stopResolveBehavior = () => ({
			endpoint: fake.endpoint,
			token: "fake-token",
		});
		try {
			const res = await tool.execute("t-stop-rollback-dispatch", {
				name: "tester",
				task: "fake job",
				contextId: "ctx-fake-rollback",
				wait: false,
			});
			assert.equal(res.details.status, "working");
			assert.equal(res.details.taskId, "fake-task-1");
			const stopped = await stopTool.execute("t-stop-rollback", {
				name: "tester",
				contextId: "ctx-fake-rollback",
				taskId: "fake-task-1",
			});
			assert.ok(stopped.details.error, "failed cancel surfaces as an error");
			assert.equal(stopped.details.status, undefined);
			fake.state.taskState = "TASK_STATE_COMPLETED";
			await waitFor(
				() =>
					sentMessages.some((m) => /fake reply/.test(m.message.content ?? "")),
				10_000,
			);
		} finally {
			resetEnsure();
			stopResolveBehavior = () => ({ endpoint, token: TOKEN });
			await fake.close();
		}
	});

	test("watcher gives up with watcher_failed when getTask works but resubscribe always fails", async () => {
		const fake = await startFakeA2aServer();
		fake.state.streamMode = "error";
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-watchers-"));
		try {
			resetEnsure();
			ensureBehavior = async (call) =>
				infoFor({
					name: call.name,
					context: call.contextId,
					endpoint: fake.endpoint,
					token: "fake-token",
				});
			// Backoff delays shrink to 1ms so the give-up path runs fast;
			// maxAttempts stays at the production default (8).
			const session = registerFakeSession({
				stateDir,
				endpoint: fake.endpoint,
				token: "fake-token",
				watcherRetry: { retryBaseMs: 1, retryMaxMs: 1 },
			});
			const res = await session.tools[0].execute("t-watcher-streamfail", {
				name: "tester",
				task: "fake streamfail job",
				contextId: "ctx-fake-streamfail",
				wait: false,
			});
			assert.equal(res.details.status, "working");
			await waitFor(
				() =>
					session.sent.some(
						(m) => m.message.details?.status === "watcher_failed",
					),
				10_000,
			);
			const failed = session.sent.filter(
				(m) => m.message.details?.status === "watcher_failed",
			);
			assert.equal(failed.length, 1, "watcher_failed delivered exactly once");
			assert.match(failed[0].message.content ?? "", /Lost track of subagent/);
			assert.equal(
				fake.state.subscribeAttempts,
				8,
				"default maxAttempts resubscribes before giving up",
			);
		} finally {
			resetEnsure();
			rmSync(stateDir, { recursive: true, force: true });
			await fake.close();
		}
	});

	test("pending watcher survives a simulated reload, scoped to its session", async () => {
		const fake = await startFakeA2aServer();
		fake.state.streamMode = "end";
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-watchers-"));
		const persistedFile = path.join(
			stateDir,
			"watchers",
			"session-reload-1",
			"fake-task-1.json",
		);
		try {
			resetEnsure();
			ensureBehavior = async (call) =>
				infoFor({
					name: call.name,
					context: call.contextId,
					endpoint: fake.endpoint,
					token: "fake-token",
				});
			const first = registerFakeSession({
				stateDir,
				endpoint: fake.endpoint,
				token: "fake-token",
			});
			const res = await first.tools[0].execute(
				"t-reload-dispatch",
				{
					name: "tester",
					task: "reload job",
					contextId: "ctx-reload-1",
					wait: false,
				},
				undefined,
				undefined,
				fakeSessionCtx("session-reload-1"),
			);
			assert.equal(res.details.status, "working");
			assert.equal(res.details.taskId, "fake-task-1");
			assert.ok(
				existsSync(persistedFile),
				"watcher entry persisted under the owning session",
			);
			// Reload: the old instance shuts down, a fresh one starts.
			first.fire(
				"session_shutdown",
				{ type: "session_shutdown", reason: "reload" },
				fakeSessionCtx("session-reload-1"),
			);
			const second = registerFakeSession({
				stateDir,
				endpoint: fake.endpoint,
				token: "fake-token",
			});
			// A different session must not inherit the entry.
			second.fire(
				"session_start",
				{ type: "session_start", reason: "new" },
				fakeSessionCtx("session-other"),
			);
			fake.state.taskState = "TASK_STATE_COMPLETED";
			await new Promise((r) => {
				setTimeout(r, 800);
			});
			assert.equal(second.sent.length, 0, "foreign session receives nothing");
			assert.ok(
				existsSync(persistedFile),
				"foreign session leaves the entry untouched",
			);
			// The owning session rehydrates and delivers.
			second.fire(
				"session_start",
				{ type: "session_start", reason: "reload" },
				fakeSessionCtx("session-reload-1"),
			);
			await waitFor(
				() =>
					second.sent.some((m) => /fake reply/.test(m.message.content ?? "")),
				10_000,
			);
			assert.equal(
				first.sent.length,
				0,
				"pre-reload instance delivers nothing",
			);
			assert.ok(!existsSync(persistedFile), "entry cleaned up after delivery");
		} finally {
			resetEnsure();
			rmSync(stateDir, { recursive: true, force: true });
			await fake.close();
		}
	});

	test("rehydration prunes stale watcher entries from dead sessions", () => {
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-watchers-"));
		try {
			const staleDir = path.join(stateDir, "watchers", "session-dead");
			mkdirSync(staleDir, { recursive: true });
			writeFileSync(path.join(staleDir, "fake-task-9.json"), "{}");
			const old = new Date(Date.now() - 8 * 86_400_000);
			utimesSync(staleDir, old, old);
			const session = registerFakeSession({
				stateDir,
				endpoint: "http://127.0.0.1:1",
				token: "x",
			});
			session.fire(
				"session_start",
				{ type: "session_start", reason: "startup" },
				fakeSessionCtx("session-live"),
			);
			assert.ok(!existsSync(staleDir), "stale session dir pruned on start");
		} finally {
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("transient rehydration resolution failure keeps the entry and later delivers", async () => {
		const fake = await startFakeA2aServer();
		fake.state.streamMode = "end";
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-watchers-"));
		const persistedFile = path.join(
			stateDir,
			"watchers",
			"session-reload-1",
			"fake-task-1.json",
		);
		try {
			resetEnsure();
			ensureBehavior = async (call) =>
				infoFor({
					name: call.name,
					context: call.contextId,
					endpoint: fake.endpoint,
					token: "fake-token",
				});
			const first = registerFakeSession({
				stateDir,
				endpoint: fake.endpoint,
				token: "fake-token",
			});
			const res = await first.tools[0].execute(
				"t-rehydrate-retry-dispatch",
				{
					name: "tester",
					task: "retry job",
					contextId: "ctx-retry-1",
					wait: false,
				},
				undefined,
				undefined,
				fakeSessionCtx("session-reload-1"),
			);
			assert.equal(res.details.status, "working");
			first.fire(
				"session_shutdown",
				{ type: "session_shutdown", reason: "reload" },
				fakeSessionCtx("session-reload-1"),
			);
			let failResolve = true;
			const second = registerFakeSession({
				stateDir,
				endpoint: fake.endpoint,
				token: "fake-token",
				resolveInstance: () => {
					if (failResolve) {
						throw new Error("registry temporarily unavailable");
					}
					return { endpoint: fake.endpoint, token: "fake-token" };
				},
			});
			second.fire(
				"session_start",
				{ type: "session_start", reason: "reload" },
				fakeSessionCtx("session-reload-1"),
			);
			assert.ok(
				existsSync(persistedFile),
				"transient resolution failure must not discard the entry",
			);
			const kept = toJsonObject(
				JSON.parse(readFileSync(persistedFile, "utf8")),
			);
			assert.equal(
				kept?.attempts,
				1,
				"failed attempt recorded for the retry bound",
			);
			failResolve = false;
			fake.state.taskState = "TASK_STATE_COMPLETED";
			second.fire(
				"session_start",
				{ type: "session_start", reason: "reload" },
				fakeSessionCtx("session-reload-1"),
			);
			await waitFor(
				() =>
					second.sent.some((m) => /fake reply/.test(m.message.content ?? "")),
				10_000,
			);
			assert.ok(!existsSync(persistedFile), "entry cleaned up after delivery");
		} finally {
			resetEnsure();
			rmSync(stateDir, { recursive: true, force: true });
			await fake.close();
		}
	});

	test("rehydration drops an entry after repeated resolution failures", () => {
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-watchers-"));
		try {
			const dir = path.join(stateDir, "watchers", "session-dead-resolve");
			mkdirSync(dir, { recursive: true });
			const file = path.join(dir, "fake-task-9.json");
			writeFileSync(
				file,
				JSON.stringify({
					name: "tester",
					contextId: "ctx-9",
					taskId: "fake-task-9",
					sessionId: "session-dead-resolve",
				}),
			);
			const session = registerFakeSession({
				stateDir,
				endpoint: "http://127.0.0.1:1",
				token: "x",
				resolveInstance: () => {
					throw new Error("no such instance");
				},
			});
			const start = () =>
				session.fire(
					"session_start",
					{ type: "session_start", reason: "reload" },
					fakeSessionCtx("session-dead-resolve"),
				);
			for (let i = 0; i < 4; i++) {
				start();
			}
			assert.ok(existsSync(file), "entry survives the first failed attempts");
			start();
			assert.ok(!existsSync(file), "entry dropped at the retry bound");
		} finally {
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("delegateViaA2a aborts promptly on a hanging card fetch", async () => {
		const fake = await startFakeA2aServer();
		fake.state.hangCard = true;
		const controller = new AbortController();
		try {
			const pending = delegateViaA2a(
				infoFor({ endpoint: fake.endpoint, token: "fake-token" }),
				"hang card job",
				"ctx-hang",
				controller.signal,
			);
			pending.catch(() => {});
			await new Promise((r) => {
				setTimeout(r, 250);
			});
			controller.abort();
			const err = await errorKindOf(
				Promise.race([
					pending,
					new Promise((_, reject) => {
						setTimeout(
							() => reject(new Error("card fetch did not abort promptly")),
							4000,
						);
					}),
				]),
			);
			assert.equal(err.kind, "aborted");
		} finally {
			await fake.close();
		}
	});

	test("stop_agent bounds a hanging card fetch end to end", async () => {
		const fake = await startFakeA2aServer();
		fake.state.hangCard = true;
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-stop-"));
		try {
			// Stop bound shrinks from the production 5s to 50ms; the
			// assertion window below fails if the override is ignored.
			const session = registerFakeSession({
				stateDir,
				endpoint: fake.endpoint,
				token: "fake-token",
				stopTimeoutMs: 50,
			});
			const startedAt = Date.now();
			const res = await session.tools[1].execute("t-stop-hangcard", {
				name: "tester",
				contextId: "ctx-hang",
				taskId: "fake-task-1",
			});
			assert.ok(
				Date.now() - startedAt < 2000,
				"stop returned near its injected bound despite the wedged card fetch",
			);
			assert.ok(res.details.error, "wedged card fetch surfaces as an error");
			assert.equal(res.details.status, undefined);
		} finally {
			rmSync(stateDir, { recursive: true, force: true });
			await fake.close();
		}
	});

	test("resolveRegisteredInstance reads the launcher registry and rejects bad handles", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "stop-agent-registry-"));
		try {
			writeFileSync(
				path.join(dir, "tester--ctx-9.json"),
				JSON.stringify({
					port: 19_876,
					paneId: "terminal_1",
					name: "tester",
					context: "ctx-9",
					label: "tester:ctx-9",
					token: "tok-9",
					defHash: "abc",
				}),
			);
			assert.deepEqual(
				resolveRegisteredInstance("tester", "ctx-9", { stateDir: dir }),
				{ endpoint: "http://127.0.0.1:19876", token: "tok-9" },
			);
			assert.throws(
				() =>
					resolveRegisteredInstance("tester", "ctx-absent", { stateDir: dir }),
				/launcher_error|no running instance/,
			);
			assert.throws(
				() => resolveRegisteredInstance("../evil", "ctx-9", { stateDir: dir }),
				/invalid instance handle/,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

function renderCtx(args: RenderContext["args"]): RenderContext {
	return { args, keyHint: (_action, fallback) => fallback };
}
function renderedText(component: RenderedComponent): string {
	return component.render(200).join("\n");
}
function resultFor(details: ToolDetails) {
	return {
		content: [{ type: "text", text: JSON.stringify(details) }],
		details,
	};
}

describe("delegate_agent/stop_agent TUI rendering", () => {
	const theme: FakeTheme = {
		fg: (_color, text) => text,
		bold: (text) => text,
	};
	const ctx = renderCtx;
	const rendered = renderedText;

	test("collapsed completed hides the reply; expanded shows it", () => {
		const reply = "short reply\nSECRET-REPLY-BODY";
		const result = resultFor({
			status: "completed",
			reply,
			contextId: "ctx-1",
			taskId: "t1",
		});
		const collapsed = rendered(
			tool.renderResult!(
				result,
				{ expanded: false, isPartial: false },
				theme,
				ctx({ name: "advisor" }),
			),
		);
		assert.ok(!collapsed.includes("SECRET-REPLY-BODY"));
		assert.match(collapsed, /completed/);
		assert.match(collapsed, /advisor/);
		assert.match(collapsed, /ctx-1/);
		assert.match(collapsed, /to expand/);
		const expanded = rendered(
			tool.renderResult!(
				result,
				{ expanded: true, isPartial: false },
				theme,
				ctx({ name: "advisor" }),
			),
		);
		assert.ok(expanded.includes("SECRET-REPLY-BODY"));
	});

	test("renderCall shows name and a one-line task preview", () => {
		const longTask = `${"word ".repeat(40)}TAIL-MARKER`;
		const text = rendered(
			tool.renderCall!(
				{ name: "reviewer", task: longTask, contextId: "ctx-9" },
				theme,
				ctx({ name: "reviewer" }),
			),
		);
		assert.match(text, /delegate_agent/);
		assert.match(text, /reviewer/);
		assert.match(text, /ctx-9/);
		assert.ok(!text.includes("TAIL-MARKER"));
	});

	test("errors stay visible collapsed; input_required previews then expands", () => {
		const errorText = rendered(
			tool.renderResult!(
				resultFor({
					contextId: "ctx-e",
					error: {
						kind: "aborted",
						message: "caller cancelled",
						retryable: true,
					},
				}),
				{ expanded: false, isPartial: false },
				theme,
				ctx({ name: "advisor" }),
			),
		);
		assert.match(errorText, /Error \(aborted\): caller cancelled/);
		const longQuestion = `${"why ".repeat(60)}QUESTION-TAIL`;
		const asked = resultFor({
			status: "input_required",
			question: longQuestion,
			contextId: "ctx-q",
			taskId: "t-q",
		});
		const collapsedAsked = rendered(
			tool.renderResult!(
				asked,
				{ expanded: false, isPartial: false },
				theme,
				ctx({ name: "asker" }),
			),
		);
		assert.match(collapsedAsked, /input required/);
		assert.ok(!collapsedAsked.includes("QUESTION-TAIL"));
		const expandedAsked = rendered(
			tool.renderResult!(
				asked,
				{ expanded: true, isPartial: false },
				theme,
				ctx({ name: "asker" }),
			),
		);
		assert.ok(expandedAsked.includes("QUESTION-TAIL"));
	});

	test("timeout/working render one line; stop_agent renders status", () => {
		const timeoutText = rendered(
			tool.renderResult!(
				resultFor({ status: "timeout", contextId: "ctx-t", taskId: "task-77" }),
				{ expanded: false, isPartial: false },
				theme,
				ctx({ name: "architect" }),
			),
		);
		assert.match(timeoutText, /timeout/);
		assert.match(timeoutText, /task-77/);
		const stopText = rendered(
			stopTool.renderResult!(
				resultFor({
					status: "cancelled",
					contextId: "ctx-t",
					taskId: "task-77",
				}),
				{ expanded: false, isPartial: false },
				theme,
				ctx({ name: "architect", taskId: "task-77" }),
			),
		);
		assert.match(stopText, /cancelled/);
		assert.match(stopText, /architect/);
	});

	test("watcher subagent-result messages render collapsed, expanded shows body", () => {
		let renderer: WatcherRenderer | undefined;
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test registers through a fake pi
		(mod.default as (pi: unknown, deps: unknown) => void)(
			{
				registerTool: () => {},
				on: () => () => {},
				sendMessage: () => {},
				registerMessageRenderer: (customType: string, r: WatcherRenderer) => {
					if (customType === "subagent-result") {
						renderer = r;
					}
				},
			},
			{ ensureSubagent: fakeEnsure },
		);
		assert.ok(renderer, "subagent-result renderer registered");
		const watchRenderer = renderer;
		const recordingTheme = {
			fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
			bold: (text: string) => text,
			bg: (_color: string, text: string) => text,
		};
		const renderMessage = (
			content: string,
			status: string,
			expanded: boolean,
		): string => {
			const component = watchRenderer(
				{
					content,
					details: {
						subagent: "advisor",
						taskId: "t1",
						contextId: "ctx-1",
						status,
					},
				},
				{
					expanded,
					outputPad: 0,
					keyHint: (_action, fallback) => fallback,
				},
				recordingTheme,
			);
			assert.ok(component, "watcher renderer returned a component");
			return renderedText(component);
		};
		const completed =
			"Subagent advisor finished (task t1, context ctx-1):\n\nSECRET-BODY";
		const collapsed = renderMessage(completed, "TASK_STATE_COMPLETED", false);
		assert.ok(!collapsed.includes("SECRET-BODY"));
		assert.match(collapsed, /<success>Subagent advisor finished/);
		assert.match(collapsed, /11 chars/);
		assert.match(collapsed, /to expand/);
		assert.ok(
			renderMessage(completed, "TASK_STATE_COMPLETED", true).includes(
				"SECRET-BODY",
			),
		);
		const asked =
			"Subagent asker needs your input (task t1, context ctx-1):\n\nSECRET-QUESTION";
		const collapsedAsked = renderMessage(
			asked,
			"TASK_STATE_INPUT_REQUIRED",
			false,
		);
		assert.match(collapsedAsked, /<warning>Subagent asker needs your input/);
		assert.ok(!collapsedAsked.includes("SECRET-QUESTION"));
		const failed =
			"Subagent reviewer ended without completing (task t1, context ctx-1):\n\nSECRET-ERROR";
		const collapsedFailed = renderMessage(failed, "TASK_STATE_FAILED", false);
		assert.match(collapsedFailed, /<error>Subagent reviewer ended/);
		assert.ok(!collapsedFailed.includes("SECRET-ERROR"));
		const longLine = `${"word ".repeat(60)}TAIL-MARKER`;
		assert.ok(
			!renderMessage(longLine, "watcher_failed", false).includes("TAIL-MARKER"),
		);
		assert.ok(
			renderMessage(longLine, "watcher_failed", true).includes("TAIL-MARKER"),
		);
	});
});
