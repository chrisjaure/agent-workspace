// talk_to_agent tool tests: the registered tool with an injected
// fake ensure (records name/context/signal, programmable failures),
// plus delegateViaLocalWire client tests against a real local-wire
// stub server (createLocalApp with a stub job service). No real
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
	readdirSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { toJsonObject } from "../pi/extensions/subagents/wire.ts";
import type { JsonValue, JsonObject } from "../pi/extensions/subagents/wire.ts";
import type {
	AttachmentRef,
	JobSnapshot,
} from "../pi/extensions/subagents/client.ts";
import { LauncherError } from "../pi/extensions/subagents/launcher.ts";
import type { LaunchInfo } from "../pi/extensions/subagents/launcher.ts";
import {
	createLocalApp,
	listenLocalServer,
} from "../pi/extensions/subagents/server.ts";
import type { JobGateway } from "../pi/extensions/subagents/job-service.ts";
import type { SubmitResult } from "../pi/extensions/subagents/job-service.ts";

const TOKEN = "sekret-token-xyz";

type StubMode =
	| "ok"
	| "hang"
	| "slow"
	| "budget"
	| "timeout"
	| "empty"
	| "cancelled"
	| "question";

interface StubJob {
	snapshot: JobSnapshot;
	mode: StubMode;
}

class StubJobs implements JobGateway {
	mode: StubMode = "ok";
	lastAttachments: Array<AttachmentRef> = [];
	started: Array<{ id: string; text: string; contextId: string }> = [];
	cancelSeen: Array<string> = [];
	terminalPublished: Array<string> = [];
	private readonly jobs = new Map<string, StubJob>();

	private finish(job: StubJob, patch: Partial<JobSnapshot>): JobSnapshot {
		if (job.snapshot.state !== "working") {
			return job.snapshot;
		}
		job.snapshot = { ...job.snapshot, ...patch };
		this.terminalPublished.push(job.snapshot.jobId);
		return job.snapshot;
	}

	/** Release a slow/hanging job: slow completes, hang resolves cancelled. */
	releaseSlow(jobId: string) {
		const job = this.jobs.get(jobId);
		if (!job || job.snapshot.state !== "working") {
			return;
		}
		if (job.mode === "slow") {
			this.finish(job, { state: "completed", reply: "stub reply" });
		} else {
			this.finish(job, {
				state: "cancelled",
				errorKind: "cancelled",
				detail: "cancelled",
			});
		}
	}

	async submit(value: JsonValue | undefined): Promise<SubmitResult> {
		const body = toJsonObject(value) ?? {};
		const jobId = typeof body.jobId === "string" ? body.jobId : "stub-job";
		const contextId =
			typeof body.contextId === "string" ? body.contextId : "ctx-1";
		const text = typeof body.text === "string" ? body.text : "";
		const attachments = Array.isArray(body.attachments)
			? body.attachments.flatMap((item) => {
					const rec = toJsonObject(item);
					return rec &&
						typeof rec.url === "string" &&
						typeof rec.filename === "string" &&
						typeof rec.mediaType === "string"
						? [
								{
									url: rec.url,
									filename: rec.filename,
									mediaType: rec.mediaType,
								},
							]
						: [];
				})
			: [];
		this.lastAttachments = attachments;
		const existing = this.jobs.get(jobId);
		if (existing) {
			return { snapshot: { ...existing.snapshot } };
		}
		this.started.push({ id: jobId, text, contextId });
		const job: StubJob = {
			snapshot: { jobId, contextId, state: "working" },
			mode: this.mode,
		};
		this.jobs.set(jobId, job);
		const finishSoon = (patch: Partial<JobSnapshot>) => {
			setTimeout(() => {
				this.finish(job, patch);
			}, 0);
		};
		switch (job.mode) {
			case "ok":
				finishSoon({ state: "completed", reply: "stub reply" });
				break;
			case "question":
				finishSoon({
					state: "completed",
					reply: "Which color should I use?",
				});
				break;
			case "budget":
				finishSoon({
					state: "failed",
					errorKind: "budget_exceeded",
					detail: "turn budget exceeded (aborted after 41 turns)",
					turns: 41,
				});
				break;
			case "timeout":
				finishSoon({
					state: "failed",
					errorKind: "timeout",
					detail: "timed out waiting for agent (stage: run)",
				});
				break;
			case "empty":
				finishSoon({
					state: "failed",
					errorKind: "empty_reply",
					detail: "agent produced no reply (aborted or errored)",
				});
				break;
			case "cancelled":
				finishSoon({
					state: "cancelled",
					errorKind: "cancelled",
					detail: "cancelled",
				});
				break;
			case "hang":
			case "slow":
				break;
		}
		return { snapshot: { ...job.snapshot } };
	}

	snapshot(jobId: string): JobSnapshot | undefined {
		const job = this.jobs.get(jobId);
		return job ? { ...job.snapshot } : undefined;
	}

	async cancel(jobId: string): Promise<JobSnapshot | undefined> {
		this.cancelSeen.push(jobId);
		const job = this.jobs.get(jobId);
		if (!job) {
			return undefined;
		}
		if (job.snapshot.state === "working") {
			this.finish(job, {
				state: "cancelled",
				errorKind: "cancelled",
				detail: "cancelled",
			});
		}
		return { ...job.snapshot };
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
const stubJobs = new StubJobs();
const stubApp = createLocalApp({
	name: "tester",
	instanceId: "stub-instance",
	authToken: TOKEN,
	jobs: stubJobs,
});
const server = await listenLocalServer(stubApp, stubPort);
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
	worktree?: string;
}
const ensureCalls: Array<EnsureCall> = [];
let ensureBehavior: (call: EnsureCall) => Promise<LaunchInfo> = async (call) =>
	infoFor({ name: call.name, context: call.contextId });
const fakeEnsure = async (
	name: string,
	contextId: string,
	opts?: { signal?: AbortSignal; worktree?: string },
) => {
	const call: EnsureCall = {
		name,
		contextId,
		signal: opts?.signal,
		worktree: opts?.worktree,
	};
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
const { delegateViaLocalWire, attachmentRefs, resolveRegisteredInstance } = mod;
interface ToolDetails {
	status?: string;
	reply?: string;
	error?: { kind: string; message: string; retryable: boolean };
	agentId?: string;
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
		agentId?: string;
	};
	keyHint: (action: string, fallback: string) => string;
}
interface RenderedComponent {
	render: (width: number) => ReadonlyArray<string>;
}

interface ToolDef {
	name: string;
	description: string;
	defaultActive?: boolean;
	parameters?: {
		properties?: {
			name?: { type?: string };
			task?: { type?: string };
			agentId?: { type?: string };
			worktree?: { type?: string };
			attachments?: { type?: string };
			wait?: { type?: string };
		};
	};
	renderCall?: (
		args: {
			name?: string;
			task?: string;
			agentId?: string;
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
			agentId?: string;
			worktree?: string;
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
let stopResolveBehavior: (
	name: string,
	contextId: string,
) => { endpoint: string; token: string } = () => ({ endpoint, token: TOKEN });

interface SentMessage {
	message: {
		customType?: string;
		content?: string;
		details?: { jobId?: string; status?: string };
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
	let activeTools = ["talk_to_agent"];
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test registers through a fake pi
	(mod.default as (pi: unknown, deps: unknown) => void)(
		{
			registerTool: (t: ToolDef) => sessionTools.push(t),
			getActiveTools: () => [...activeTools],
			setActiveTools: (names: Array<string>) => {
				activeTools = [...names];
			},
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
		getActiveTools: () => [...activeTools],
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
	assert.equal(
		out.contextId,
		undefined,
		"no canonical contextId leaks to callers",
	);
	assert.equal(out.jobId, undefined, "no jobId leaks to callers");
	return {
		error: {
			kind: String(errorObj.kind ?? ""),
			message: String(errorObj.message ?? ""),
			retryable: errorObj.retryable === true,
		},
		agentId: String(out.agentId ?? ""),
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
 * Minimal raw local-wire fake server: the stub job service cannot
 * express per-route failures (cancel errors, snapshot poll errors, a
 * hanging submit), which the watcher/stop regression tests need.
 */
interface FakeLocalState {
	taskState: string;
	cancelMode: "ok" | "error";
	getMode: "ok" | "error";
	hangSubmit: boolean;
	destroySubmit: boolean;
	hangCancel: boolean;
	reply: string;
	getAttempts: number;
}

async function startFakeLocalServer(): Promise<{
	endpoint: string;
	state: FakeLocalState;
	close: () => Promise<void>;
}> {
	const state: FakeLocalState = {
		taskState: "working",
		cancelMode: "ok",
		getMode: "ok",
		hangSubmit: false,
		destroySubmit: false,
		hangCancel: false,
		reply: "fake reply",
		getAttempts: 0,
	};
	const contextsByJob = new Map<string, string>();
	const snapshotFor = (jobId: string, contextId: string) => ({
		jobId,
		contextId,
		state: state.taskState,
		...(state.taskState === "completed" ? { reply: state.reply } : null),
		...(state.taskState === "cancelled"
			? { errorKind: "cancelled", detail: "cancelled" }
			: null),
	});
	const server = createHttpServer((req, res) => {
		const url = req.url ?? "";
		const json = (status: number, body: unknown) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(body));
		};
		if (req.method === "GET" && url === "/health") {
			if (state.hangSubmit) {
				return;
			}
			json(200, {
				name: "tester",
				protocol: "local-wire/1",
				instanceId: "fake-instance",
			});
			return;
		}
		const chunks: Array<Buffer> = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			let body: JsonObject = {};
			try {
				body =
					toJsonObject(JSON.parse(Buffer.concat(chunks).toString("utf8"))) ??
					{};
			} catch {
				// keep the empty body
			}
			const jobId = typeof body.jobId === "string" ? body.jobId : "fake-task-1";
			const pathJobId = url.match(/^\/jobs\/([^/]+)/)?.[1] ?? jobId;
			const contextId =
				typeof body.contextId === "string" ? body.contextId : "ctx-fake";
			if (req.method === "POST" && url === "/jobs") {
				if (state.destroySubmit) {
					req.socket.destroy();
					return;
				}
				if (state.hangSubmit) {
					return;
				}
				contextsByJob.set(jobId, contextId);
				json(202, snapshotFor(jobId, contextId));
				return;
			}
			if (req.method === "GET" && url.startsWith("/jobs/")) {
				state.getAttempts++;
				if (state.getMode === "error") {
					json(500, {
						errorKind: "agent_error",
						detail: "get unavailable",
					});
					return;
				}
				json(
					200,
					snapshotFor(pathJobId, contextsByJob.get(pathJobId) ?? "ctx-fake"),
				);
				return;
			}
			if (
				req.method === "POST" &&
				url.startsWith("/jobs/") &&
				url.endsWith("/cancel")
			) {
				if (state.hangCancel) {
					return;
				}
				if (state.cancelMode === "error") {
					json(500, {
						errorKind: "agent_error",
						detail: "cancel unavailable",
					});
					return;
				}
				state.taskState = "cancelled";
				json(
					200,
					snapshotFor(pathJobId, contextsByJob.get(pathJobId) ?? "ctx-fake"),
				);
				return;
			}
			json(404, { errorKind: "agent_error", detail: "not found" });
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("fake local server has no port");
	}
	const port = address.port;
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

describe("talk_to_agent tool (injected ensure + SDK stub server)", () => {
	test("registers talk_to_agent and stop_agent", () => {
		assert.deepEqual(
			tools.map((t) => t.name),
			["talk_to_agent", "stop_agent"],
		);
		const talk = tools.find((t) => t.name === "talk_to_agent");
		assert.ok(talk, "talk_to_agent registered");
		assert.equal(
			"timeout" in (talk.parameters?.properties ?? {}),
			false,
			"no per-call wait timeout parameter",
		);
		assert.equal(
			tools.find((t) => t.name === "stop_agent")?.defaultActive,
			false,
			"stop_agent starts inactive until a task is stoppable",
		);
	});

	test("round trip: ensure receives generated context; token sent on wire but never returned", async () => {
		stubJobs.mode = "ok";
		resetEnsure();
		const startedBefore = stubJobs.started.length;
		const res = await tool.execute("t1", { name: "tester", task: "ping" });
		const out = parseResultObject(res.content[0].text);
		assert.equal(out.reply, "stub reply");
		assert.equal(out.endpoint, undefined);
		assert.equal(out.contextId, undefined);
		assert.equal(out.jobId, undefined);
		assert.equal(out.agentId, undefined, "sessionless calls get no agentId");
		assert.equal(ensureCalls.length, 1);
		assert.equal(ensureCalls[0].name, "tester");
		assert.match(String(ensureCalls[0].contextId), /^ctx-\d+-\d+$/);
		assert.equal(stubJobs.started.length, startedBefore + 1);
		assert.equal(stubJobs.started.at(-1)?.text, "ping");
		assert.equal(stubJobs.started.at(-1)?.contextId, ensureCalls[0].contextId);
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
		stubJobs.mode = "ok";
		resetEnsure();
		const res = await tool.execute("t2", {
			name: "tester",
			task: "again",
			agentId: "ctx-fixed-1",
		});
		const out = parseResultObject(res.content[0].text);
		assert.equal(out.contextId, undefined);
		assert.equal(ensureCalls[0].contextId, "ctx-fixed-1");
		assert.equal(stubJobs.started.at(-1)?.contextId, "ctx-fixed-1");
	});

	test("worktree selector is forwarded to ensure; omitted stays omitted", async () => {
		stubJobs.mode = "ok";
		resetEnsure();
		const res = await tool.execute("t-wt", {
			name: "tester",
			task: "work in the other checkout",
			agentId: "ctx-wt-1",
			worktree: "agent-workspace-review-triage",
		});
		const out = parseResultObject(res.content[0].text);
		assert.equal(out.contextId, undefined);
		assert.equal(ensureCalls[0].worktree, "agent-workspace-review-triage");

		resetEnsure();
		await tool.execute("t-wt2", { name: "tester", task: "plain" });
		assert.equal(ensureCalls[0].worktree, undefined);
	});

	test("a question rides the reply as completed text; answering is a follow-up in the same context", async () => {
		stubJobs.mode = "question";
		resetEnsure();
		const res = await tool.execute("t-ask", {
			name: "tester",
			task: "paint it",
			agentId: "ctx-tool-ask",
		});
		const out = parseResultObject(res.content[0].text);
		assert.equal(out.status, "completed");
		assert.equal(out.reply, "Which color should I use?");
		assert.equal(out.contextId, undefined);
		assert.ok(!("error" in out), "a question reply is a result, not an error");
		assert.ok(!JSON.stringify(res.details).includes(TOKEN));
		stubJobs.mode = "ok";
		const answered = await tool.execute("t-ans", {
			name: "tester",
			task: "blue",
			agentId: "ctx-tool-ask",
		});
		const done = parseResultObject(answered.content[0].text);
		assert.equal(done.status, "completed");
		assert.equal(done.reply, "stub reply");
		const asked = stubJobs.started.find((s) => s.text === "paint it");
		const answerJob = stubJobs.started.find((s) => s.text === "blue");
		assert.ok(asked && answerJob, "both jobs reached the stub executor");
		assert.equal(answerJob.contextId, asked.contextId);
		assert.notEqual(
			answerJob.id,
			asked.id,
			"the answer is a new job, not a resumed task",
		);
	});

	test("permanent launcher failure returns launcher_error (not retryable) before any task starts", async () => {
		stubJobs.mode = "ok";
		resetEnsure();
		ensureBehavior = async () => {
			throw new LauncherError(
				"launcher_error",
				"launch: invalid max_turns 0 in definition tester (positive integer, at most 999999)",
				true,
			);
		};
		const startedBefore = stubJobs.started.length;
		const out = expectErrorKind(
			await tool.execute("t3", { name: "tester", task: "x" }),
			"launcher_error",
			false,
		);
		assert.match(out.error.message, /invalid max_turns 0/);
		assert.equal(stubJobs.started.length, startedBefore);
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
		stubJobs.mode = "ok";
		resetEnsure();
		ensureBehavior = async () => infoFor({ name: "other-agent" });
		const startedBefore = stubJobs.started.length;
		const out = expectErrorKind(
			await tool.execute("t4", { name: "tester", task: "x" }),
			"launcher_error",
			false,
		);
		assert.match(out.error.message, /invalid endpoint/);
		assert.equal(stubJobs.started.length, startedBefore);
	});

	test("abort during ensure returns aborted before any task starts", async () => {
		stubJobs.mode = "ok";
		resetEnsure();
		ensureBehavior = (call) =>
			new Promise<LaunchInfo>((_resolve, reject) => {
				call.signal?.addEventListener(
					"abort",
					() =>
						reject(
							new LauncherError(
								"aborted",
								"talk_to_agent aborted (caller cancelled)",
							),
						),
					{ once: true },
				);
			});
		const startedBefore = stubJobs.started.length;
		const controller = new AbortController();
		const pending = tool.execute(
			"t5",
			{ name: "tester", task: "x" },
			controller.signal,
		);
		await waitFor(() => ensureCalls.length === 1);
		controller.abort();
		expectErrorKind(await pending, "aborted", false);
		assert.equal(stubJobs.started.length, startedBefore);
	});

	test("already-aborted signal returns aborted before any task starts", async () => {
		stubJobs.mode = "ok";
		resetEnsure();
		const startedBefore = stubJobs.started.length;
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
		assert.equal(stubJobs.started.length, startedBefore);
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
		const writeAgent = (name: string, text: string) => {
			const folder = path.join(agentsDir, name);
			mkdirSync(folder, { recursive: true });
			writeFileSync(path.join(folder, "AGENT.md"), text);
		};
		writeAgent(
			"quoted",
			'---\ndescription: "Quoted desc"\nmodel: test/model\n---\nBody\n',
		);
		writeAgent(
			"folded",
			"---\ndescription: >\n  folded one\n  two lines\nmodel: test/model\n---\nBody\n",
		);
		writeAgent("broken", "no frontmatter here\n");
		mkdirSync(path.join(agentsDir, "empty"), { recursive: true });
		const prev = process.env.AGENT_WORKSPACE_DIR;
		process.env.AGENT_WORKSPACE_DIR = root;
		try {
			const captured: Array<ToolDef> = [];
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test registers through a fake pi
			(mod.default as (pi: unknown, deps: unknown) => void)(
				{ registerTool: (t: ToolDef) => captured.push(t) },
				{ ensureSubagent: fakeEnsure },
			);
			assert.equal(captured.length, 2); // talk_to_agent + stop_agent
			const desc = captured[0].description;
			assert.ok(desc.includes("- quoted: Quoted desc"), desc);
			assert.ok(desc.includes("- folded: folded one two lines"), desc);
			assert.ok(desc.includes("- broken: (definition failed to parse:"), desc);
			assert.ok(desc.includes("- empty: (missing AGENT.md)"), desc);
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

describe("delegateViaLocalWire client (SDK stub server)", () => {
	test("attachments travel as file:// url parts, never bytes", async () => {
		stubJobs.mode = "ok";
		const dir = mkdtempSync(path.join(tmpdir(), "attach-client-"));
		try {
			const file = path.join(dir, "ctx.patch");
			writeFileSync(file, "secret diff body");
			const refs = attachmentRefs([file]);
			const out = await delegateViaLocalWire(
				infoFor(),
				"review",
				"ctx-1",
				undefined,
				{ attachments: refs },
			);
			assert.ok(out.status === "completed");
			assert.equal(out.reply, "stub reply");
			const urlPart = stubJobs.lastAttachments.find((a) =>
				a.url.startsWith("file://"),
			);
			assert.ok(urlPart, "a file:// attachment ref reached the receiver");
			assert.equal(urlPart.url, refs[0].url);
			assert.equal(urlPart.filename, "ctx.patch");
			assert.ok(
				!JSON.stringify(stubJobs.lastAttachments).includes("secret diff body"),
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
		stubJobs.mode = "ok";
		const out = await delegateViaLocalWire(infoFor(), "ping", "ctx-1");
		assert.equal(out.status, "completed");
		if (out.status === "completed") {
			assert.equal(out.reply, "stub reply");
		}
		assert.equal(out.contextId, "ctx-1");
		assert.ok(out.jobId.length > 0);
		assert.equal(stubJobs.started.at(-1)?.text, "ping");
	});

	test("a question reply completes; answering is a follow-up job in the same context", async () => {
		stubJobs.mode = "question";
		const first = await delegateViaLocalWire(infoFor(), "paint it", "ctx-ask");
		assert.equal(first.status, "completed");
		if (first.status !== "completed") {
			return;
		}
		assert.equal(first.reply, "Which color should I use?");
		assert.equal(first.contextId, "ctx-ask");
		stubJobs.mode = "ok";
		const answered = await delegateViaLocalWire(infoFor(), "blue", "ctx-ask");
		assert.equal(answered.status, "completed");
		assert.notEqual(
			answered.jobId,
			first.jobId,
			"follow-up is a new job, not a resumed task",
		);
		assert.equal(stubJobs.started.at(-1)?.contextId, "ctx-ask");
		assert.equal(stubJobs.started.at(-1)?.text, "blue");
	});

	test("wrong token returns unauthorized and no task starts", async () => {
		stubJobs.mode = "ok";
		const startedBefore = stubJobs.started.length;
		const err = await errorKindOf(
			delegateViaLocalWire(infoFor({ token: "wrong-token" }), "x", "ctx-1"),
		);
		assert.equal(err.kind, "unauthorized");
		assert.match(err.message, /unauthorized/);
		assert.equal(stubJobs.started.length, startedBefore);
	});

	test("connection refused returns transport_error", async () => {
		const closedPort = await freePort();
		const err = await errorKindOf(
			delegateViaLocalWire(
				infoFor({ endpoint: `http://127.0.0.1:${closedPort}` }),
				"x",
				"ctx-1",
			),
		);
		assert.equal(err.kind, "transport_error");
		assert.match(err.message, /connection refused/);
	});

	test("submit lost mid-flight returns timeout with jobId and never auto-cancels", async () => {
		const fake = await startFakeLocalServer();
		fake.state.destroySubmit = true;
		try {
			const out = await delegateViaLocalWire(
				infoFor({ endpoint: fake.endpoint, token: "fake-token" }),
				"lost ack job",
				"ctx-lost-ack",
			);
			assert.equal(out.status, "timeout");
			assert.ok(out.jobId.length > 0);
			assert.equal(fake.state.taskState, "working");
		} finally {
			fake.state.destroySubmit = false;
			await fake.close();
		}
	});

	test("server budget_exceeded failure maps to budget_exceeded", async () => {
		stubJobs.mode = "budget";
		const err = await errorKindOf(
			delegateViaLocalWire(infoFor(), "x", "ctx-1"),
		);
		assert.equal(err.kind, "budget_exceeded");
		assert.match(err.message, /turn budget exceeded/);
		stubJobs.mode = "ok";
	});

	test("server timeout failure maps to timeout", async () => {
		stubJobs.mode = "timeout";
		const err = await errorKindOf(
			delegateViaLocalWire(infoFor(), "x", "ctx-1"),
		);
		assert.equal(err.kind, "timeout");
		assert.match(err.message, /timed out waiting/);
		stubJobs.mode = "ok";
	});

	test("server-cancelled task maps to aborted", async () => {
		stubJobs.mode = "cancelled";
		const err = await errorKindOf(
			delegateViaLocalWire(infoFor(), "x", "ctx-1"),
		);
		assert.equal(err.kind, "aborted");
		assert.match(err.message, /cancelled/);
		stubJobs.mode = "ok";
	});

	test("server empty_reply failure maps to empty_reply", async () => {
		stubJobs.mode = "empty";
		const err = await errorKindOf(
			delegateViaLocalWire(infoFor(), "x", "ctx-1"),
		);
		assert.equal(err.kind, "empty_reply");
		assert.match(err.message, /no reply/);
		stubJobs.mode = "ok";
	});

	test("caller abort cancels the subagent task and returns aborted", async () => {
		stubJobs.mode = "hang";
		const controller = new AbortController();
		// Unique task text per test: `started` is shared and never reset, so a
		// generic text would match a stale entry from an earlier test and make
		// the cancel assertions vacuous (or cascade a failure).
		const pending = delegateViaLocalWire(
			infoFor(),
			"slow job abort",
			"ctx-1",
			controller.signal,
		);
		pending.catch(() => {});
		await waitFor(() =>
			stubJobs.started.some((s) => s.text === "slow job abort"),
		);
		const jobId = stubJobs.started.find((s) => s.text === "slow job abort")!.id;
		controller.abort();
		const err = await errorKindOf(pending);
		assert.equal(err.kind, "aborted");
		assert.match(err.message, /aborted/);
		await waitFor(() => stubJobs.cancelSeen.includes(jobId));
		await waitFor(() => stubJobs.terminalPublished.includes(jobId));
		stubJobs.mode = "ok";
	});

	test("caller abort during dispatch still cancels the acked task (dispatch carries no caller signal)", async () => {
		stubJobs.mode = "hang";
		const controller = new AbortController();
		const pending = delegateViaLocalWire(
			infoFor(),
			"abort during dispatch job",
			"ctx-1",
			controller.signal,
		);
		pending.catch(() => {});
		await waitFor(() =>
			stubJobs.started.some((s) => s.text === "abort during dispatch job"),
		);
		const jobId = stubJobs.started.find(
			(s) => s.text === "abort during dispatch job",
		)!.id;
		controller.abort();
		const err = await errorKindOf(pending);
		assert.equal(err.kind, "aborted");
		await waitFor(() => stubJobs.cancelSeen.includes(jobId));
		stubJobs.mode = "ok";
	});

	test("wait:false returns working immediately and completion is injected exactly once", async () => {
		resetEnsure();
		sentMessages.length = 0;
		stubJobs.mode = "slow";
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
			const task = stubJobs.started.find(
				(s) => s.text === "background slow job",
			);
			assert.ok(task, "task reached the stub executor");
			assert.equal(res.details.agentId, undefined);
			assert.ok(!stubJobs.cancelSeen.includes(task.id));
			assert.equal(
				sentMessages.length,
				0,
				"nothing injected before completion",
			);
			stubJobs.releaseSlow(task.id);
			await waitFor(() => sentMessages.length >= 1);
			const injected = sentMessages[0].message;
			assert.equal(injected.customType, "subagent-result");
			assert.match(injected.content ?? "", /stub reply/);
			assert.equal(injected.details?.jobId, undefined);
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
			const t = stubJobs.started.find((s) => s.text === "background slow job");
			if (t) {
				stubJobs.releaseSlow(t.id);
			}
			stubJobs.mode = "ok";
		}
	});

	test("stop_agent activates when a background task is dispatched", async () => {
		resetEnsure();
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-stop-active-"));
		const session = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		stubJobs.mode = "slow";
		try {
			assert.ok(
				!session.getActiveTools().includes("stop_agent"),
				"inactive before any background dispatch",
			);
			const res = await session.tools[0].execute("t-stop-active", {
				name: "tester",
				task: "activation slow job",
				wait: false,
			});
			assert.equal(res.details.status, "working");
			assert.ok(
				session.getActiveTools().includes("stop_agent"),
				"background dispatch activates stop_agent",
			);
			const task = stubJobs.started.find(
				(s) => s.text === "activation slow job",
			);
			assert.ok(task, "task reached the stub executor");
			stubJobs.releaseSlow(task.id);
			await waitFor(() => session.sent.length >= 1);
		} finally {
			const t = stubJobs.started.find((s) => s.text === "activation slow job");
			if (t) {
				stubJobs.releaseSlow(t.id);
			}
			stubJobs.mode = "ok";
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("a completed blocking call does not activate stop_agent", async () => {
		resetEnsure();
		stubJobs.mode = "ok";
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-stop-inactive-"));
		const session = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		try {
			const res = await session.tools[0].execute("t-no-stop-active", {
				name: "tester",
				task: "ping",
			});
			assert.equal(res.details.status, "completed");
			assert.ok(
				!session.getActiveTools().includes("stop_agent"),
				"nothing stoppable, stop_agent stays inactive",
			);
		} finally {
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("rehydrated background tasks activate stop_agent at session_start", async () => {
		resetEnsure();
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-stop-reload-"));
		const sessionId = "session-stop-active-1";
		const first = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		stubJobs.mode = "slow";
		try {
			const dispatched = await first.tools[0].execute(
				"t-rehydrate-stop",
				{ name: "tester", task: "rehydrated slow job", wait: false },
				undefined,
				undefined,
				fakeSessionCtx(sessionId),
			);
			assert.equal(dispatched.details.status, "working");
			first.fire(
				"session_shutdown",
				{ type: "session_shutdown", reason: "reload" },
				fakeSessionCtx(sessionId),
			);
			const second = registerFakeSession({
				stateDir,
				endpoint,
				token: TOKEN,
			});
			assert.ok(!second.getActiveTools().includes("stop_agent"));
			second.fire(
				"session_start",
				{ type: "session_start", reason: "reload" },
				fakeSessionCtx(sessionId),
			);
			assert.ok(
				second.getActiveTools().includes("stop_agent"),
				"rehydration activates stop_agent",
			);
			const task = stubJobs.started.find(
				(s) => s.text === "rehydrated slow job",
			);
			assert.ok(task, "task reached the stub executor");
			stubJobs.releaseSlow(task.id);
			await waitFor(() => second.sent.length >= 1);
		} finally {
			const t = stubJobs.started.find((s) => s.text === "rehydrated slow job");
			if (t) {
				stubJobs.releaseSlow(t.id);
			}
			stubJobs.mode = "ok";
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("agentIds are returned on first call only and resolve for continuation", async () => {
		resetEnsure();
		stubJobs.mode = "ok";
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-alias-"));
		const sessionId = "session-alias-1";
		const ctx = fakeSessionCtx(sessionId);
		const session = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		try {
			const first = await session.tools[0].execute(
				"t-alias-1",
				{ name: "tester", task: "alias first ping" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(first.details.status, "completed");
			assert.equal(first.details.agentId, "tester-1");
			const raw = stubJobs.started.find(
				(s) => s.text === "alias first ping",
			)?.contextId;
			assert.ok(raw, "canonical context reached the stub executor");
			const second = await session.tools[0].execute(
				"t-alias-2",
				{
					task: "alias followup ping",
					agentId: "tester-1",
				},
				undefined,
				undefined,
				ctx,
			);
			assert.equal(second.details.status, "completed");
			assert.equal(
				second.details.agentId,
				undefined,
				"agentId is returned on first call only",
			);
			assert.equal(
				stubJobs.started.find((s) => s.text === "alias followup ping")
					?.contextId,
				raw,
				"agentId resolves to the same canonical context",
			);
			const third = await session.tools[0].execute(
				"t-alias-3",
				{ name: "tester", task: "alias fresh ping" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(third.details.agentId, "tester-2");
			assert.notEqual(
				stubJobs.started.find((s) => s.text === "alias fresh ping")?.contextId,
				raw,
			);
			const mismatched = await session.tools[0].execute(
				"t-alias-mismatch",
				{ name: "other", task: "alias mismatch ping", agentId: "tester-1" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(
				mismatched.details.error?.kind,
				"agent_error",
				"name disagreeing with agentId is rejected",
			);
			const nameless = await session.tools[0].execute(
				"t-alias-nameless",
				{ task: "alias nameless ping" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(
				nameless.details.error?.kind,
				"agent_error",
				"a fresh instance without name is rejected",
			);
			const unknown = await session.tools[0].execute(
				"t-alias-unknown",
				{ name: "tester", task: "alias unknown ping", agentId: "tester-99" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(
				unknown.details.error?.kind,
				"agent_error",
				"an unknown agentId is rejected, not passed through as a context",
			);
			assert.match(unknown.details.error?.message ?? "", /unknown agentId/);
		} finally {
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("agentIds survive a reload via the persisted registry", async () => {
		resetEnsure();
		stubJobs.mode = "ok";
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-alias-reload-"));
		const sessionId = "session-alias-reload";
		const ctx = fakeSessionCtx(sessionId);
		const first = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		try {
			const dispatched = await first.tools[0].execute(
				"t-alias-reload-1",
				{ name: "tester", task: "alias reload ping" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(dispatched.details.agentId, "tester-1");
			const raw = stubJobs.started.find(
				(s) => s.text === "alias reload ping",
			)?.contextId;
			const second = registerFakeSession({
				stateDir,
				endpoint,
				token: TOKEN,
			});
			const continued = await second.tools[0].execute(
				"t-alias-reload-2",
				{
					name: "tester",
					task: "alias reload followup",
					agentId: "tester-1",
				},
				undefined,
				undefined,
				ctx,
			);
			assert.equal(continued.details.status, "completed");
			assert.equal(
				stubJobs.started.find((s) => s.text === "alias reload followup")
					?.contextId,
				raw,
			);
			const fresh = await second.tools[0].execute(
				"t-alias-reload-3",
				{ name: "tester", task: "alias reload fresh" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(
				fresh.details.agentId,
				"tester-2",
				"counter continues across the reload",
			);
		} finally {
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("stop_agent accepts an agentId and watcher delivery carries it", async () => {
		resetEnsure();
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-alias-stop-"));
		const sessionId = "session-alias-stop";
		const ctx = fakeSessionCtx(sessionId);
		const session = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		stubJobs.mode = "slow";
		try {
			const dispatched = await session.tools[0].execute(
				"t-alias-stop-1",
				{
					name: "tester",
					task: "alias stop slow job",
					wait: false,
				},
				undefined,
				undefined,
				ctx,
			);
			assert.equal(dispatched.details.status, "working");
			assert.equal(dispatched.details.agentId, "tester-1");
			const task = stubJobs.started.find(
				(s) => s.text === "alias stop slow job",
			);
			assert.ok(task, "task reached the stub executor");
			const stopped = await session.tools[1].execute(
				"t-alias-stop-2",
				{ agentId: "tester-1" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(stopped.details.status, "cancelled");
			assert.equal(stopped.details.agentId, "tester-1");
			assert.ok(
				stubJobs.cancelSeen.includes(task.id),
				"cancelTask reached the stub executor",
			);
			const second = await session.tools[0].execute(
				"t-alias-stop-3",
				{
					name: "tester",
					task: "alias delivery slow job",
					wait: false,
				},
				undefined,
				undefined,
				ctx,
			);
			assert.equal(second.details.agentId, "tester-2");
			const deliveryTask = stubJobs.started.find(
				(s) => s.text === "alias delivery slow job",
			);
			assert.ok(deliveryTask, "task reached the stub executor");
			stubJobs.releaseSlow(deliveryTask.id);
			await waitFor(() =>
				session.sent.some((m) =>
					(m.message.content ?? "").includes("agent tester-2"),
				),
			);
		} finally {
			for (const text of ["alias stop slow job", "alias delivery slow job"]) {
				const t = stubJobs.started.find((s) => s.text === text);
				if (t) {
					stubJobs.releaseSlow(t.id);
				}
			}
			stubJobs.mode = "ok";
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("stop_agent cancels a watched task, confirms cancelled, and suppresses its injection", async () => {
		resetEnsure();
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-stop-cancel-"));
		const ctx = fakeSessionCtx("session-stop-cancel");
		const session = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		// "hang" (not "slow"): local-wire cancel publishes a "cancelled"
		// terminal snapshot, matching the real receiver's abort path.
		stubJobs.mode = "hang";
		try {
			const res = await session.tools[0].execute(
				"t-stop-dispatch",
				{ name: "tester", task: "stoppable job", wait: false },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(res.details.status, "working");
			assert.equal(res.details.agentId, "tester-1");
			const task = stubJobs.started.find((s) => s.text === "stoppable job");
			assert.ok(task, "task reached the stub executor");
			const stopped = await session.tools[1].execute(
				"t-stop",
				{ agentId: "tester-1" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(stopped.details.status, "cancelled");
			assert.equal(stopped.details.error, undefined);
			assert.ok(
				stubJobs.cancelSeen.includes(task.id),
				"cancelTask reached the stub executor",
			);
			// Suppress-then-cancel: the terminal canceled state must not
			// be injected as a watcher result.
			await new Promise((r) => {
				setTimeout(r, 400);
			});
			assert.equal(session.sent.length, 0, "no injection for a stopped task");
		} finally {
			const t = stubJobs.started.find((s) => s.text === "stoppable job");
			if (t) {
				stubJobs.releaseSlow(t.id);
			}
			stubJobs.mode = "ok";
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("stop_agent cancels every active job on the conversation, not only the latest", async () => {
		resetEnsure();
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-stop-all-"));
		const ctx = fakeSessionCtx("session-stop-all");
		const session = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		stubJobs.mode = "hang";
		try {
			const first = await session.tools[0].execute(
				"t-stop-all-first",
				{ name: "tester", task: "stop all first", wait: false },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(first.details.status, "working");
			assert.equal(first.details.agentId, "tester-1");
			const second = await session.tools[0].execute(
				"t-stop-all-second",
				{ agentId: "tester-1", task: "stop all second", wait: false },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(second.details.status, "working");
			const firstTask = stubJobs.started.find(
				(s) => s.text === "stop all first",
			);
			const secondTask = stubJobs.started.find(
				(s) => s.text === "stop all second",
			);
			assert.ok(
				firstTask && secondTask,
				"both tasks reached the stub executor",
			);
			assert.equal(
				secondTask.contextId,
				firstTask.contextId,
				"both jobs are on the same conversation",
			);
			const stopped = await session.tools[1].execute(
				"t-stop-all",
				{ agentId: "tester-1" },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(stopped.details.status, "cancelled");
			assert.ok(
				stubJobs.cancelSeen.includes(firstTask.id),
				"earlier active job was cancelled, not only the latest",
			);
			assert.ok(
				stubJobs.cancelSeen.includes(secondTask.id),
				"latest job was cancelled",
			);
			await new Promise((r) => {
				setTimeout(r, 400);
			});
			assert.equal(session.sent.length, 0, "no injection for stopped tasks");
		} finally {
			for (const text of ["stop all first", "stop all second"]) {
				const t = stubJobs.started.find((s) => s.text === text);
				if (t) {
					stubJobs.releaseSlow(t.id);
				}
			}
			stubJobs.mode = "ok";
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("stop_agent errors without ensuring anything when the instance is missing or unreachable", async () => {
		resetEnsure();
		stubJobs.mode = "ok";
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-stop-errors-"));
		const ctx = fakeSessionCtx("session-stop-errors");
		const first = registerFakeSession({
			stateDir,
			endpoint,
			token: TOKEN,
		});
		try {
			const missing = await first.tools[1].execute(
				"t-stop-missing",
				{ agentId: "tester-99" },
				undefined,
				undefined,
				ctx,
			);
			expectErrorKind(missing, "agent_error", false);
			assert.equal(ensureCalls.length, 0, "stop never ensures/spawns a pane");
			// Dispatch registers a jobId so stop reaches the second instance's closed-port endpoint and fails with transport_error.
			const dispatched = await first.tools[0].execute(
				"t-stop-errors-dispatch",
				{ name: "tester", task: "stop errors ping", wait: false },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(dispatched.details.status, "working");
			const ensuredAfterDispatch = ensureCalls.length;
			const closedPort = await freePort();
			const second = registerFakeSession({
				stateDir,
				endpoint,
				token: TOKEN,
				resolveInstance: () => ({
					endpoint: `http://127.0.0.1:${closedPort}`,
					token: "x",
				}),
			});
			const unreachable = await second.tools[1].execute(
				"t-stop-unreachable",
				{ agentId: "tester-1" },
				undefined,
				undefined,
				ctx,
			);
			expectErrorKind(unreachable, "transport_error", true);
			assert.equal(
				ensureCalls.length,
				ensuredAfterDispatch,
				"stop never ensures/spawns a pane",
			);
			const task = stubJobs.started.find((s) => s.text === "stop errors ping");
			if (task) {
				stubJobs.releaseSlow(task.id);
			}
		} finally {
			stubJobs.mode = "ok";
			rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test("stop_agent errors honestly for an unknown agent instead of cancel_requested", async () => {
		resetEnsure();
		try {
			const res = await stopTool.execute("t-stop-unknown-agent", {
				name: "tester",
				agentId: "tester-99",
			});
			const out = expectErrorKind(res, "agent_error", false);
			assert.match(out.error.message, /no known task/);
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
		const fake = await startFakeLocalServer();

		fake.state.cancelMode = "error";
		resetEnsure();
		ensureBehavior = async (call) =>
			infoFor({
				name: call.name,
				context: call.contextId,
				endpoint: fake.endpoint,
				token: "fake-token",
			});
		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-stop-restore-"));
		const ctx = fakeSessionCtx("session-stop-restore");
		const session = registerFakeSession({
			stateDir,
			endpoint: fake.endpoint,
			token: "fake-token",
			resolveInstance: () => ({
				endpoint: fake.endpoint,
				token: "fake-token",
			}),
		});
		try {
			const res = await session.tools[0].execute(
				"t-stop-rollback-dispatch",
				{ name: "tester", task: "fake job", wait: false },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(res.details.status, "working");
			assert.equal(res.details.agentId, "tester-1");
			const stopped = await session.tools[1].execute(
				"t-stop-rollback",
				{ agentId: "tester-1" },
				undefined,
				undefined,
				ctx,
			);
			assert.ok(stopped.details.error, "failed cancel surfaces as an error");
			assert.equal(stopped.details.status, undefined);
			fake.state.taskState = "completed";
			await waitFor(
				() =>
					session.sent.some((m) => /fake reply/.test(m.message.content ?? "")),
				10_000,
			);
			assert.ok(
				session.sent.some((m) =>
					(m.message.content ?? "").includes("(agent tester-1)"),
				),
				"restored watcher delivery still carries agentId",
			);
		} finally {
			resetEnsure();
			rmSync(stateDir, { recursive: true, force: true });
			await fake.close();
		}
	});

	test("watcher gives up with watcher_failed when snapshot polls always fail", async () => {
		const fake = await startFakeLocalServer();
		fake.state.getMode = "error";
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
				fake.state.getAttempts,
				8,
				"default maxAttempts polls before giving up",
			);
		} finally {
			resetEnsure();
			rmSync(stateDir, { recursive: true, force: true });
			await fake.close();
		}
	});

	test("pending watcher survives a simulated reload, scoped to its session", async () => {
		const fake = await startFakeLocalServer();

		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-watchers-"));
		let persistedFile: string;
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
					wait: false,
				},
				undefined,
				undefined,
				fakeSessionCtx("session-reload-1"),
			);
			assert.equal(res.details.status, "working");
			const watcherDir = path.join(stateDir, "watchers", "session-reload-1");
			const persistedName = readdirSync(watcherDir).find((f) =>
				f.endsWith(".json"),
			);
			assert.ok(
				persistedName,
				"watcher entry persisted under the owning session",
			);
			persistedFile = path.join(watcherDir, persistedName);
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
			fake.state.taskState = "completed";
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
		const fake = await startFakeLocalServer();

		const stateDir = mkdtempSync(path.join(tmpdir(), "agent-watchers-"));
		let persistedFile: string;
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
					wait: false,
				},
				undefined,
				undefined,
				fakeSessionCtx("session-reload-1"),
			);
			assert.equal(res.details.status, "working");
			const watcherDir = path.join(stateDir, "watchers", "session-reload-1");
			const persistedName = readdirSync(watcherDir).find((f) =>
				f.endsWith(".json"),
			);
			assert.ok(
				persistedName,
				"watcher entry persisted under the owning session",
			);
			persistedFile = path.join(watcherDir, persistedName);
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
			fake.state.taskState = "completed";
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
					jobId: "fake-task-9",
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

	test("delegateViaLocalWire aborts promptly on a hanging dispatch fetch", async () => {
		const fake = await startFakeLocalServer();
		fake.state.hangSubmit = true;
		const controller = new AbortController();
		try {
			const pending = delegateViaLocalWire(
				infoFor({ endpoint: fake.endpoint, token: "fake-token" }),
				"hang dispatch job",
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
							() => reject(new Error("dispatch fetch did not abort promptly")),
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

	test("stop_agent bounds a hanging cancel end to end", async () => {
		const fake = await startFakeLocalServer();
		fake.state.hangCancel = true;
		resetEnsure();
		ensureBehavior = async (call) =>
			infoFor({
				name: call.name,
				context: call.contextId,
				endpoint: fake.endpoint,
				token: "fake-token",
			});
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
			const ctx = fakeSessionCtx("session-stop-hang");
			const dispatched = await session.tools[0].execute(
				"t-stop-hang-dispatch",
				{ name: "tester", task: "hang job", wait: false },
				undefined,
				undefined,
				ctx,
			);
			assert.equal(dispatched.details.status, "working");
			assert.equal(dispatched.details.agentId, "tester-1");
			const startedAt = Date.now();
			const res = await session.tools[1].execute(
				"t-stop-hangcard",
				{ agentId: "tester-1" },
				undefined,
				undefined,
				ctx,
			);
			assert.ok(
				Date.now() - startedAt < 2000,
				"stop returned near its injected bound despite the wedged cancel fetch",
			);
			assert.ok(res.details.error, "wedged cancel fetch surfaces as an error");
			assert.equal(res.details.status, undefined);
		} finally {
			resetEnsure();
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

describe("talk_to_agent/stop_agent TUI rendering", () => {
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
			agentId: "advisor-1",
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
		assert.match(collapsed, /advisor-1/);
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
				{ name: "reviewer", task: longTask, agentId: "reviewer-1" },
				theme,
				ctx({ name: "reviewer" }),
			),
		);
		assert.match(text, /talk_to_agent/);
		assert.match(text, /reviewer/);
		assert.match(text, /reviewer-1/);
		assert.ok(!text.includes("TAIL-MARKER"));
	});

	test("errors stay visible collapsed", () => {
		const errorText = rendered(
			tool.renderResult!(
				resultFor({
					agentId: "advisor-1",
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
	});

	test("working renders one line; stop_agent renders status", () => {
		const timeoutText = rendered(
			tool.renderResult!(
				resultFor({ status: "working", agentId: "architect-1" }),
				{ expanded: false, isPartial: false },
				theme,
				ctx({ name: "architect" }),
			),
		);
		assert.match(timeoutText, /working/);
		assert.match(timeoutText, /architect-1/);
		const stopText = rendered(
			stopTool.renderResult!(
				resultFor({
					status: "cancelled",
					agentId: "architect-1",
				}),
				{ expanded: false, isPartial: false },
				theme,
				ctx({ agentId: "architect-1" }),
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
						jobId: "t1",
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
		const collapsed = renderMessage(completed, "completed", false);
		assert.ok(!collapsed.includes("SECRET-BODY"));
		assert.match(collapsed, /<success>Subagent advisor finished/);
		assert.match(collapsed, /11 chars/);
		assert.match(collapsed, /to expand/);
		assert.ok(
			renderMessage(completed, "completed", true).includes("SECRET-BODY"),
		);
		const failed =
			"Subagent reviewer ended without completing (task t1, context ctx-1):\n\nSECRET-ERROR";
		const collapsedFailed = renderMessage(failed, "failed", false);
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
