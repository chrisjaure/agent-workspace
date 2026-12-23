// Receiver semantics against a fake Pi host: no model calls, real HTTP on
// loopback driven by the local-wire client.ts helpers (submitJob, getJob
// polling, cancelJob). The fake host owns the session branch and decides
// when replies, turn_end, and agent_settled fire, so job binding,
// serialization, budgets, cancellation, auth, and the permission
// authorizer link are exercised deterministically.
//
// Run: sh tests/extension-check.sh (needs root node_modules), or
//      node --test tests/agent-receiver.test.ts
//
// Each scenario group re-imports the extension with a query-busted
// specifier after setting env; Node caches modules per URL, so a
// distinct URL evaluates a fresh module instance.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { Server as HttpServer, ServerResponse } from "node:http";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, test } from "node:test";
import {
	cancelJob,
	getJob,
	submitJob,
} from "../pi/extensions/subagents/client.ts";
import {
	LOCAL_WIRE_PROTOCOL,
	fetchHealth,
	healthMatchesSnapshot,
	probeHealth,
	probeHealthMatches,
	toJsonObject,
} from "../pi/extensions/subagents/wire.ts";
import type { JobSnapshot } from "../pi/extensions/subagents/client.ts";
import {
	materializeAttachments,
	MAX_ATTACHMENT_BYTES,
} from "../pi/extensions/subagents/agent-receiver.ts";
import { JobService } from "../pi/extensions/subagents/job-service.ts";
import { HostSessionJobEngine } from "../pi/extensions/subagents/job-engine.ts";
import type { JobOutcome } from "../pi/extensions/subagents/job-engine.ts";

type Handler = (event: unknown, ctx: Ctx) => Promise<void> | void;

interface RegisteredTool {
	name: string;
	execute: (
		id: string,
		params: { question?: string },
	) => Promise<{ content: Array<{ type: string; text: string }> }>;
}

interface Entry {
	type: string;
	message?: { role: string; content: string };
}

interface Behavior {
	/** ms before the fake host produces its reply. */
	replyDelayMs: number;
	/** Never reply/settle (timeout scenarios). */
	silent?: boolean;
	/** Emit this many turn_end events before settling (budget scenarios). */
	turnEnds?: number;
	/** Append a human message + human answer between job dispatch and reply. */
	humanInterleave?: boolean;
	/** When abort() is called, wind down: cancel the pending reply and,
	 * after this many ms, emit turn_ends + a partial assistant reply +
	 * agent_settled (Pi's abort is fire-and-forget, settle is async). */
	abortSettleDelayMs?: number;
	turnEndsOnAbort?: number;
	abortReply?: string;
	/** When set, the fake model replies with this question text on its
	 * first turn (consumed once): question-as-message, job completes. */
	questionReply?: string;
}

class FakeHost {
	branch: Array<Entry> = [];
	sent: Array<string> = [];
	aborts = 0;
	notices: Array<string> = [];
	maxInFlight = 0;
	private inFlight = 0;
	private handlers = new Map<string, Array<Handler>>();
	private eventHandlers = new Map<string, Array<Handler>>();
	private replyTimer: ReturnType<typeof setTimeout> | null = null;
	private abortTimer: ReturnType<typeof setTimeout> | null = null;
	readonly behavior: Behavior = { replyDelayMs: 10 };

	registeredTools: Array<RegisteredTool> = [];

	readonly pi = {
		registerTool: (def: RegisteredTool) => {
			this.registeredTools.push(def);
		},
		on: (event: string, cb: Handler) => {
			this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb]);
		},
		events: {
			on: (event: string, cb: Handler) => {
				this.eventHandlers.set(event, [
					...(this.eventHandlers.get(event) ?? []),
					cb,
				]);
			},
		},
		sendUserMessage: (text: string) => this.dispatch(text),
	};

	private dispatch(text: string) {
		this.sent.push(text);
		this.branch.push({
			type: "message",
			message: { role: "user", content: text },
		});
		this.inFlight++;
		this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
		const b = this.behavior;
		if (b.silent) {
			return;
		}
		const runReply = async () => {
			this.replyTimer = null;
			this.inFlight--;
			let replyText = `reply:${text}`;
			if (b.questionReply) {
				replyText = b.questionReply;
				b.questionReply = undefined;
			}
			if (b.humanInterleave) {
				this.branch.push(
					{
						type: "message",
						message: { role: "assistant", content: replyText },
					},
					{
						type: "message",
						message: { role: "user", content: "human interjection" },
					},
					{
						type: "message",
						message: { role: "assistant", content: "human answer" },
					},
				);
			}
			for (let i = 0; i < (b.turnEnds ?? 1); i++) {
				this.emit("turn_end");
			}
			if (!b.humanInterleave) {
				this.branch.push({
					type: "message",
					message: { role: "assistant", content: replyText },
				});
			}
			this.emit("agent_settled");
		};
		this.replyTimer = setTimeout(() => {
			void runReply();
		}, b.replyDelayMs);
	}

	ctx(): Ctx {
		return {
			sessionManager: { getBranch: () => this.branch.slice() },
			ui: {
				notify: (msg: string) => {
					this.notices.push(msg);
				},
			},
			abort: () => {
				this.aborts++;
				const b = this.behavior;
				if (
					b.abortSettleDelayMs === null ||
					b.abortSettleDelayMs === undefined ||
					this.abortTimer
				) {
					return;
				}
				if (this.replyTimer) {
					clearTimeout(this.replyTimer);
				}
				this.replyTimer = null;
				this.abortTimer = setTimeout(() => {
					this.abortTimer = null;
					this.inFlight--;
					for (let i = 0; i < (b.turnEndsOnAbort ?? 1); i++) {
						this.emit("turn_end");
					}
					this.branch.push({
						type: "message",
						message: {
							role: "assistant",
							content: b.abortReply ?? "aborted partial",
						},
					});
					this.emit("agent_settled");
				}, b.abortSettleDelayMs);
			},
		};
	}

	emit(event: string) {
		for (const cb of this.handlers.get(event) ?? []) {
			cb({}, this.ctx());
		}
	}

	async emitAsync(event: string) {
		for (const cb of this.handlers.get(event) ?? []) {
			await cb({}, this.ctx());
		}
	}

	async emitEvent(event: string, data: unknown) {
		for (const cb of this.eventHandlers.get(event) ?? []) {
			await cb(data, this.ctx());
		}
	}
}

interface Ctx {
	sessionManager: { getBranch: () => Array<Entry> };
	ui: { notify: (msg: string) => void };
	abort: () => void;
}

const ENV_KEYS = [
	"AGENT_LOCAL_PORT",
	"AGENT_NAME",
	"AGENT_DESCRIPTION",
	"AGENT_TOKEN",
	"AGENT_MAX_TURNS",
	"AGENT_TOOLS",
] as const;

let importCounter = 0;
async function loadReceiver(env: Record<string, string>) {
	for (const k of ENV_KEYS) {
		delete process.env[k];
	}
	Object.assign(process.env, env);
	if (process.env.AGENT_LOCAL_PORT && !process.env.AGENT_INSTANCE_ID) {
		process.env.AGENT_INSTANCE_ID = TEST_INSTANCE_ID;
	}
	const specifier: string = `../pi/extensions/subagents/agent-receiver.ts?v=${++importCounter}`;
	const mod: { default: (pi: unknown) => void } = await import(specifier);
	return mod.default;
}

async function freePort(): Promise<number> {
	const srv = createServer();
	await new Promise<void>((r) => {
		srv.listen(0, "127.0.0.1", r);
	});
	const address = srv.address();
	if (address === null || typeof address === "string") {
		throw new Error("test server has no port");
	}
	const port = address.port;
	await new Promise<void>((r) => {
		srv.close(() => r());
	});
	return port;
}

interface Harness {
	host: FakeHost;
	base: string;
	stop: () => Promise<void>;
}

async function startReceiver(
	env: Record<string, string>,
	behavior: Partial<Behavior> = {},
): Promise<Harness> {
	const factory = await loadReceiver(env);
	const host = new FakeHost();
	Object.assign(host.behavior, behavior);
	factory(host.pi);
	await host.emitAsync("session_start");
	return {
		host,
		base: `http://127.0.0.1:${env.AGENT_LOCAL_PORT}`,
		stop: async () => {
			await host.emitAsync("session_shutdown");
		},
	};
}

const TOKEN = "test-token-0123456789abcdef";
const TEST_INSTANCE_ID = "test-instance-1";

interface TestClient {
	base: string;
	token?: string;
}

async function makeClient(base: string, token?: string): Promise<TestClient> {
	return { base, token };
}

let jobCounter = 0;
function nextJobId(): string {
	return `test-job-${++jobCounter}`;
}

async function submitRaw(
	client: TestClient,
	text: string,
	contextId?: string,
): Promise<JobSnapshot> {
	return submitJob(client.base, client.token, {
		jobId: nextJobId(),
		contextId: contextId ?? `ctx-test-${jobCounter}`,
		text,
	});
}

async function sendBlocking(
	client: TestClient,
	text: string,
	contextId?: string,
): Promise<JobSnapshot> {
	const ack = await submitRaw(client, text, contextId);
	return pollTask(client, ack.jobId);
}

async function dispatchAsync(
	client: TestClient,
	text: string,
	contextId?: string,
): Promise<JobSnapshot> {
	return submitRaw(client, text, contextId);
}

async function pollTask(
	client: TestClient,
	jobId: string,
	timeoutMs = 8000,
): Promise<JobSnapshot> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const snapshot = await getJob(client.base, client.token, jobId);
		if (snapshot.state !== "working") {
			return snapshot;
		}
		if (Date.now() > deadline) {
			throw new Error(`pollTask timed out waiting for ${jobId}`);
		}
		await new Promise((r) => {
			setTimeout(r, 15);
		});
	}
}

async function cancelTask(
	client: TestClient,
	jobId: string,
): Promise<JobSnapshot> {
	return cancelJob(client.base, client.token, jobId);
}

const waitFor = async (cond: () => boolean, ms = 3000) => {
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

describe("agent-receiver: SDK surface (fake host)", () => {
	let h: Harness;
	// Tests in a suite run sequentially; start the shared server lazily.
	let started: Promise<Harness> | null = null;
	const start = () =>
		(started ??= (async () => {
			const p = await freePort();
			h = await startReceiver(
				{
					AGENT_LOCAL_PORT: String(p),
					AGENT_NAME: "asker",
					AGENT_DESCRIPTION: "test agent",
					AGENT_TOKEN: TOKEN,
				},
				{ replyDelayMs: 10 },
			);
			return h;
		})());

	after(async () => {
		await h?.stop();
	});

	test("health is open without a token and carries identity", async () => {
		const { base } = await start();
		const res = await fetch(`${base}/health`);
		assert.equal(res.status, 200);
		const health = toJsonObject(await res.json());
		assert.ok(health, "health is a JSON object");
		assert.equal(health.name, "asker");
		assert.equal(health.protocol, "local-wire/1");
		assert.equal(health.instanceId, TEST_INSTANCE_ID);
	});

	test("no/wrong token is rejected; correct token round-trips with context continuity", async () => {
		const { base } = await start();
		for (const client of [
			await makeClient(base),
			await makeClient(base, "wrong"),
		]) {
			let err: unknown;
			try {
				await sendBlocking(client, "hello there");
			} catch (error) {
				err = error;
			}
			assert.ok(err, "send without a valid token must be rejected");
			assert.match(String(err), /unauthorized|401/i);
		}
		const client = await makeClient(base, TOKEN);
		const result = await sendBlocking(client, "hello there", "ctx-1");
		assert.equal(result.state, "completed");
		assert.equal(result.contextId, "ctx-1");
		assert.equal(result.reply, "reply:hello there");
		const followUp = await sendBlocking(client, "again please", "ctx-1");
		assert.equal(followUp.contextId, "ctx-1");
		assert.equal(followUp.reply, "reply:again please");
	});

	test("oversize body is 413, malformed JSON 400, empty message never dispatches", async () => {
		const { base, host } = await start();
		const big = JSON.stringify({
			jobId: "big-job",
			contextId: "ctx-big",
			text: "x".repeat(1_100_000),
		});
		const bigRes = await fetch(`${base}/jobs`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${TOKEN}`,
			},
			body: big,
		});
		assert.equal(bigRes.status, 413);
		const badRes = await fetch(`${base}/jobs`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${TOKEN}`,
			},
			body: "{not json",
		});
		assert.equal(badRes.status, 400);
		// Empty text is rejected before ack; nothing dispatches.
		const sentBefore = host.sent.length;
		let emptyErr: unknown;
		try {
			await submitJob(base, TOKEN, {
				jobId: "empty-job",
				contextId: "ctx-empty",
				text: "   ",
			});
		} catch (error) {
			emptyErr = error;
		}
		assert.match(String(emptyErr), /no text/);
		assert.equal(
			host.sent.length,
			sentBefore,
			"empty message must not dispatch",
		);
	});

	test("contextId is generated when the caller omits one", async () => {
		const { base } = await start();
		const client = await makeClient(base, TOKEN);
		const result = await sendBlocking(client, "gen ctx");
		assert.equal(typeof result.contextId, "string");
		assert.ok(result.contextId.length > 0);
	});

	test("queued jobs serialize and each reply binds to its own job", async () => {
		const { base, host } = await start();
		host.behavior.replyDelayMs = 150;
		const client = await makeClient(base, TOKEN);
		const [ackA, ackB] = await Promise.all([
			dispatchAsync(client, "first task"),
			dispatchAsync(client, "second task"),
		]);
		const [a, b] = await Promise.all([
			pollTask(client, ackA.jobId),
			pollTask(client, ackB.jobId),
		]);
		assert.equal(a.reply, "reply:first task");
		assert.equal(b.reply, "reply:second task");
		assert.equal(host.maxInFlight, 1, "host sees one dispatched job at a time");
		host.behavior.replyDelayMs = 10;
	});

	test("human interjection while queued does not steal the job reply", async () => {
		const { base, host } = await start();
		host.behavior.humanInterleave = true;
		const client = await makeClient(base, TOKEN);
		const result = await sendBlocking(client, "job under interjection");
		assert.equal(result.reply, "reply:job under interjection");
		host.behavior.humanInterleave = false;
	});

	test("cancelTask cancels a queued job before dispatch; repeated cancel is harmless", async () => {
		const { base, host } = await start();
		host.behavior.replyDelayMs = 500;
		const client = await makeClient(base, TOKEN);
		const first = await dispatchAsync(client, "slow first");
		await waitFor(() => host.sent.includes("slow first"));
		const second = await dispatchAsync(client, "queued victim");
		// The receiver submits to the engine on receipt; cancel after that.
		await waitFor(() => host.notices.some((n) => n.includes("task received")));
		await cancelTask(client, second.jobId);
		const cancelled = await pollTask(client, second.jobId);
		assert.equal(cancelled.state, "cancelled");
		const firstTask = await pollTask(client, first.jobId);
		assert.equal(firstTask.reply, "reply:slow first");
		assert.ok(
			!host.sent.includes("queued victim"),
			"victim never dispatched to the host",
		);
		// Cancelling an already-terminal task must not resurrect or break it.
		await cancelTask(client, second.jobId).catch(() => undefined);
		const again = await pollTask(client, second.jobId);
		assert.equal(again.state, "cancelled");
		host.behavior.replyDelayMs = 10;
	});
});

describe("agent-receiver: question-as-message (subagent asks caller)", () => {
	let h: Harness;
	let started: Promise<Harness> | null = null;
	const start = () =>
		(started ??= (async () => {
			const p = await freePort();
			h = await startReceiver(
				{
					AGENT_LOCAL_PORT: String(p),
					AGENT_NAME: "asker",
					AGENT_DESCRIPTION: "test agent",
					AGENT_TOKEN: TOKEN,
				},
				{ replyDelayMs: 10, questionReply: "Which color should I use?" },
			);
			return h;
		})());

	after(async () => {
		await h?.stop();
	});

	test("a question rides the reply as a completed message; answering is a follow-up in the same context", async () => {
		const { base, host } = await start();
		const client = await makeClient(base, TOKEN);
		const ack = await dispatchAsync(client, "paint the bike", "ctx-ask-1");
		await waitFor(() => host.sent.includes("paint the bike"));
		const asked = await pollTask(client, ack.jobId);
		assert.equal(asked.state, "completed");
		assert.equal(asked.reply, "Which color should I use?");
		assert.equal(host.aborts, 0, "asking needs no host abort or pause state");
		const done = await sendBlocking(client, "blue", "ctx-ask-1");
		assert.equal(done.state, "completed");
		assert.equal(done.reply, "reply:blue");
		assert.notEqual(
			done.jobId,
			ack.jobId,
			"the answer is a new job in the same context",
		);
	});

	test("cancelling a finished question job returns its terminal snapshot", async () => {
		const { base } = await start();
		const client = await makeClient(base, TOKEN);
		const ack = await dispatchAsync(
			client,
			"paint the fence",
			"ctx-ask-cancel",
		);
		const done = await pollTask(client, ack.jobId);
		assert.equal(done.state, "completed");
		const snapshot = await cancelTask(client, ack.jobId);
		assert.equal(snapshot.state, "completed");
		const again = await pollTask(client, ack.jobId);
		assert.equal(again.state, "completed");
	});

	test("receiver registers no request_input tool (questions are reply text)", async () => {
		const { host } = await start();
		assert.equal(
			host.registeredTools.some((t) => t.name === "request_input"),
			false,
		);
	});

	test("engine: harvesting is bounded to the job window (a later human exchange does not become the reply)", async () => {
		const branch: Array<Entry> = [];
		const engine = new HostSessionJobEngine({
			host: {
				branch: () => branch.slice(),
				dispatch: (text: string) =>
					branch.push({
						type: "message",
						message: { role: "user", content: text },
					}),
				abort: () => {},
				touchActivity: () => {},
			},
			maxTurns: 0,
		});
		const job = engine.submit({ taskId: "t1", contextId: "c1", text: "do it" });
		await waitFor(() => branch.length === 1);
		branch.push(
			{ type: "message", message: { role: "assistant", content: "job reply" } },
			{
				type: "message",
				message: { role: "user", content: "human interjection" },
			},
			{
				type: "message",
				message: { role: "assistant", content: "human answer" },
			},
		);
		engine.handleTurnEnd();
		engine.handleAgentSettled();
		assert.deepEqual(await job.done, { kind: "completed", reply: "job reply" });
	});

	test("engine: budget trip finishes budget_exceeded", async () => {
		const branch: Array<Entry> = [];
		const engine = new HostSessionJobEngine({
			host: {
				branch: () => branch.slice(),
				dispatch: (text: string) =>
					branch.push({
						type: "message",
						message: { role: "user", content: text },
					}),
				abort: () => {},
				touchActivity: () => {},
			},
			maxTurns: 1,
		});
		const first = engine.submit({
			taskId: "t1",
			contextId: "c1",
			text: "do it",
		});
		await waitFor(() => branch.length === 1);
		engine.handleTurnEnd();
		engine.handleAgentSettled();
		assert.deepEqual(await first.done, { kind: "budget_exceeded", turns: 1 });
	});

	test("engine: a throwing dispatch settles cancelled and does not wedge the queue", async () => {
		const branch: Array<Entry> = [];
		let failFirstDispatch = true;
		const engine = new HostSessionJobEngine({
			host: {
				branch: () => branch.slice(),
				dispatch: (text: string) => {
					if (failFirstDispatch) {
						failFirstDispatch = false;
						throw new Error("host dispatch exploded");
					}
					branch.push({
						type: "message",
						message: { role: "user", content: text },
					});
				},
				abort: () => {},
				touchActivity: () => {},
			},
			maxTurns: 0,
		});
		const first = engine.submit({
			taskId: "t1",
			contextId: "c1",
			text: "boom",
		});
		assert.deepEqual(await first.done, { kind: "cancelled" });
		const second = engine.submit({
			taskId: "t2",
			contextId: "c1",
			text: "again",
		});
		await waitFor(() => branch.length === 1);
		branch.push({
			type: "message",
			message: { role: "assistant", content: "done" },
		});
		engine.handleTurnEnd();
		engine.handleAgentSettled();
		assert.deepEqual(await second.done, { kind: "completed", reply: "done" });
	});

	test("engine: cancel after a budget abort keeps the budget outcome (first abort wins)", async () => {
		const branch: Array<Entry> = [];
		let aborts = 0;
		const engine = new HostSessionJobEngine({
			host: {
				branch: () => branch.slice(),
				dispatch: (text: string) =>
					branch.push({
						type: "message",
						message: { role: "user", content: text },
					}),
				abort: () => {
					aborts++;
				},
				touchActivity: () => {},
			},
			maxTurns: 1,
		});
		const job = engine.submit({ taskId: "t1", contextId: "c1", text: "do it" });
		await waitFor(() => branch.length === 1);
		engine.handleTurnEnd(); // trips the budget: first abort reason is budget
		assert.equal(aborts, 1);
		assert.equal(engine.cancel("t1"), true);
		assert.equal(
			aborts,
			1,
			"late cancel does not re-abort or steal the outcome",
		);
		engine.handleAgentSettled();
		assert.deepEqual(await job.done, { kind: "budget_exceeded", turns: 1 });
	});

	test("engine: cancel finishes cancelled", async () => {
		const branch: Array<Entry> = [];
		const engine = new HostSessionJobEngine({
			host: {
				branch: () => branch.slice(),
				dispatch: (text: string) =>
					branch.push({
						type: "message",
						message: { role: "user", content: text },
					}),
				abort: () => {},
				touchActivity: () => {},
			},
			maxTurns: 0,
		});
		const job = engine.submit({ taskId: "t1", contextId: "c1", text: "do it" });
		await waitFor(() => branch.length === 1);
		assert.equal(engine.cancel("t1"), true);
		engine.handleAgentSettled();
		assert.deepEqual(await job.done, { kind: "cancelled" });
	});
});

describe("agent-receiver: turn budget", () => {
	test("max_turns fails the task with budget_exceeded and aborts the host turn", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_LOCAL_PORT: String(port),
				AGENT_NAME: "budgeted",
				AGENT_TOKEN: TOKEN,
				AGENT_MAX_TURNS: "1",
			},
			{ replyDelayMs: 20, turnEnds: 2 },
		);
		try {
			const client = await makeClient(h.base, TOKEN);
			const result = await sendBlocking(client, "needs two turns");
			assert.equal(result.state, "failed");
			const failure = result;
			assert.equal(failure.errorKind, "budget_exceeded");
			assert.match(
				failure.detail ?? "",
				/turn budget exceeded \(aborted after 2 turns\)/,
			);
			assert.ok(h.host.aborts >= 1, "budget abort reached the host context");
		} finally {
			await h.stop();
		}
	});
});

describe("agent-receiver: no job deadline", () => {
	test("a slow job completes with its reply and is never aborted by a timer", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_LOCAL_PORT: String(port),
				AGENT_NAME: "slow",
				AGENT_TOKEN: TOKEN,
			},
			{ replyDelayMs: 400 },
		);
		try {
			const client = await makeClient(h.base, TOKEN);
			const task = await pollTask(
				client,
				(await dispatchAsync(client, "slow but finishes")).jobId,
			);
			assert.equal(task.state, "completed");
			assert.equal(task.reply, "reply:slow but finishes");
			assert.equal(h.host.aborts, 0, "no abort reached the host context");
		} finally {
			await h.stop();
		}
	});
});

describe("agent-receiver: settle-after-abort race", () => {
	test("cancel-aborted job holds the queue until its turn settles", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_LOCAL_PORT: String(port),
				AGENT_NAME: "racey",
				AGENT_TOKEN: TOKEN,
				AGENT_MAX_TURNS: "2",
			},
			{ silent: true },
		);
		try {
			const client = await makeClient(h.base, TOKEN);
			const first = await dispatchAsync(client, "first doomed task");
			await waitFor(() => h.host.sent.includes("first doomed task"));
			Object.assign(h.host.behavior, {
				abortSettleDelayMs: 300,
				turnEndsOnAbort: 2,
				abortReply: "aborted partial",
			});
			const second = await dispatchAsync(client, "second clean task");
			await waitFor(
				() =>
					h.host.notices.filter((n) => n.includes("task received")).length >= 2,
			);
			// The local cancel returns a working snapshot at once; the
			// terminal state arrives once the aborted turn settles (~300ms).
			const cancelPromise = cancelTask(client, first.jobId);
			await waitFor(() => h.host.aborts >= 1);
			assert.ok(
				h.host.aborts >= 1,
				"cancel reached the host context as an abort",
			);
			// 100ms after the cancel: the aborted turn has not settled yet
			// (settle at ~300ms), so the queued job must not be dispatched.
			await new Promise((r) => {
				setTimeout(r, 100);
			});
			assert.ok(
				!h.host.sent.includes("second clean task"),
				"queued job dispatched before the aborted turn settled",
			);
			Object.assign(h.host.behavior, {
				silent: false,
				replyDelayMs: 10,
				abortSettleDelayMs: undefined,
			});
			await cancelPromise;
			const firstTask = await pollTask(client, first.jobId);
			assert.equal(firstTask.state, "cancelled");
			assert.equal(firstTask.errorKind, "cancelled");
			const secondTask = await pollTask(client, second.jobId);
			// Own reply, not the aborted job's partial text; the 2 wind-down
			// turn_ends must not count against this job's max_turns=2 budget
			// (its own single turn_end would have tripped it).
			assert.equal(secondTask.reply, "reply:second clean task");
		} finally {
			await h.stop();
		}
	});

	test("budget-aborted job holds the queue until its turn settles", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_LOCAL_PORT: String(port),
				AGENT_NAME: "racey3",
				AGENT_TOKEN: TOKEN,
				AGENT_MAX_TURNS: "2",
			},
			{
				silent: true,
				abortSettleDelayMs: 250,
				turnEndsOnAbort: 0,
				abortReply: "budget partial",
			},
		);
		try {
			const client = await makeClient(h.base, TOKEN);
			const first = await dispatchAsync(client, "first budget task");
			await waitFor(() => h.host.sent.includes("first budget task"));
			const second = await dispatchAsync(client, "second clean task");
			await waitFor(
				() =>
					h.host.notices.filter((n) => n.includes("task received")).length >= 2,
			);
			// Trip the budget: the engine aborts, but the turn only
			// settles ~250ms later; the queued job must wait for that.
			h.host.emit("turn_end");
			h.host.emit("turn_end");
			await new Promise((r) => {
				setTimeout(r, 100);
			});
			assert.ok(
				!h.host.sent.includes("second clean task"),
				"queued job dispatched before the budget-aborted turn settled",
			);
			Object.assign(h.host.behavior, {
				silent: false,
				replyDelayMs: 10,
				abortSettleDelayMs: undefined,
			});
			const firstTask = await pollTask(client, first.jobId);
			assert.equal(firstTask.state, "failed");
			assert.equal(firstTask.errorKind, "budget_exceeded");
			const secondTask = await pollTask(client, second.jobId);
			assert.equal(secondTask.reply, "reply:second clean task");
		} finally {
			await h.stop();
		}
	});

	test("queued job waits for the slow running job, then gets its own reply", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_LOCAL_PORT: String(port),
				AGENT_NAME: "racey2",
				AGENT_TOKEN: TOKEN,
			},
			{ replyDelayMs: 400 },
		);
		try {
			const client = await makeClient(h.base, TOKEN);
			const first = await dispatchAsync(client, "slow first task");
			await waitFor(() => h.host.sent.includes("slow first task"));
			const second = await dispatchAsync(client, "late second task");
			await new Promise((r) => {
				setTimeout(r, 100);
			});
			assert.ok(
				!h.host.sent.includes("late second task"),
				"second job dispatched while the first job was still running",
			);
			const firstTask = await pollTask(client, first.jobId);
			assert.equal(firstTask.state, "completed");
			assert.equal(firstTask.reply, "reply:slow first task");
			const secondTask = await pollTask(client, second.jobId);
			assert.equal(secondTask.state, "completed");
			assert.equal(secondTask.reply, "reply:late second task");
			assert.equal(h.host.aborts, 0, "no abort reached the host context");
		} finally {
			await h.stop();
		}
	});
});

const WAIT_TIMEOUT_MS = 2000;
const WAIT_POLL_MS = 5;
const delay = (ms: number) =>
	new Promise<void>((resolve) => {
		setTimeout(resolve, ms);
	});
// The real Pi event bus cannot await handlers (emit returns void), so
// wait for the registration effect instead of awaiting the handler.
async function waitUntil(pred: () => boolean): Promise<void> {
	const deadline = Date.now() + WAIT_TIMEOUT_MS;
	while (!pred()) {
		if (Date.now() > deadline) {
			throw new Error("waitUntil timed out");
		}
		await delay(WAIT_POLL_MS);
	}
}

interface FakeGeneration {
	registered: Array<string>;
	disposed: number;
}

type AuthorizerFn = (d: unknown) => Promise<{ kind: string; reason?: string }>;

function serviceFor(
	gen: FakeGeneration,
	setAuthorize: (fn: AuthorizerFn) => void,
) {
	return {
		registerAuthorizer: (name: string, fn: AuthorizerFn) => {
			gen.registered.push(name);
			setAuthorize(fn);
			return () => {
				gen.disposed++;
			};
		},
	};
}

describe("agent-receiver: agent-definition authorizer link", () => {
	type Decision = { kind: string; reason?: string };
	let authorize: (d: unknown) => Promise<Decision>;
	let registeredName = "";

	const REPEAT_EMIT_SETTLE_MS = 50;
	test("link registers through the permissions:ready session registry", async () => {
		const authorizeFn = await (async () => {
			const factory = await loadReceiver({ AGENT_LOCAL_PORT: "19999" });
			const host = new FakeHost();
			const service = {
				registerAuthorizer: (
					name: string,
					fn: (d: unknown) => Promise<Decision>,
				) => {
					registeredName = name;
					authorize = fn;
				},
			};
			const key = Symbol.for("@gotgenes/pi-permission-system:session-services");
			Object.defineProperty(globalThis, key, {
				value: new Map([["sess-1", service]]),
				configurable: true,
			});
			factory(host.pi);
			await host.emitEvent("permissions:ready", { sessionId: "sess-1" });
			await waitUntil(() => registeredName === "agent-definition");
			return authorize;
		})();
		assert.equal(registeredName, "agent-definition");
		assert.equal(typeof authorizeFn, "function");
	});

	test("link re-registers per session generation within one module instance", async () => {
		const factory = await loadReceiver({});
		const key = Symbol.for("@gotgenes/pi-permission-system:session-services");
		const generations: Array<FakeGeneration> = [];
		const gen1 = { registered: [] as Array<string>, disposed: 0 };
		const gen2 = { registered: [] as Array<string>, disposed: 0 };
		const gen3 = { registered: [] as Array<string>, disposed: 0 };
		generations.push(gen1, gen2, gen3);

		const host1 = new FakeHost();
		Object.defineProperty(globalThis, key, {
			value: new Map([
				[
					"sess-gen-1",
					serviceFor(gen1, (fn) => {
						authorize = fn;
					}),
				],
			]),
			configurable: true,
		});
		factory(host1.pi);
		await host1.emitEvent("permissions:ready", { sessionId: "sess-gen-1" });
		await waitUntil(() => gen1.registered.length === 1);
		// Repeat emission within a generation stays idempotent.
		await host1.emitEvent("permissions:ready", { sessionId: "sess-gen-1" });
		await delay(REPEAT_EMIT_SETTLE_MS);
		assert.deepEqual(gen1.registered, ["agent-definition"]);

		// Generation switch: shutdown disposes, next ready re-registers
		// into the new generation's registry using the same module/former
		// factory binding from the same process.
		host1.emit("session_shutdown");
		assert.equal(gen1.disposed, 1);
		const host2 = new FakeHost();
		Object.defineProperty(globalThis, key, {
			value: new Map([
				[
					"sess-gen-2",
					serviceFor(gen2, (fn) => {
						authorize = fn;
					}),
				],
			]),
			configurable: true,
		});
		factory(host2.pi);
		await host2.emitEvent("permissions:ready", { sessionId: "sess-gen-2" });
		await waitUntil(() => gen2.registered.length === 1);
		assert.deepEqual(gen2.registered, ["agent-definition"]);

		// A ready for a newer generation without an intervening shutdown
		// disposes the stale registration instead of skipping.
		const host3 = new FakeHost();
		Object.defineProperty(globalThis, key, {
			value: new Map([
				[
					"sess-gen-3",
					serviceFor(gen3, (fn) => {
						authorize = fn;
					}),
				],
			]),
			configurable: true,
		});
		factory(host3.pi);
		await host3.emitEvent("permissions:ready", { sessionId: "sess-gen-3" });
		await waitUntil(() => gen3.registered.length === 1);
		assert.equal(gen2.disposed, 1);
		assert.deepEqual(gen3.registered, ["agent-definition"]);
		assert.equal(generations.length, 3);
	});

	const decide = (details: unknown) => authorize(details);

	test("root sessions (no launcher env) defer", async () => {
		delete process.env.AGENT_LOCAL_PORT;
		assert.deepEqual(await decide({ toolName: "read" }), { kind: "defer" });
	});

	test("launched: declared allows, undeclared and path surfaces deny fast", async () => {
		process.env.AGENT_LOCAL_PORT = "19999";
		process.env.AGENT_TOOLS = "read,grep*";
		assert.deepEqual(
			await decide({ toolName: "read", accessIntent: { surface: "tool" } }),
			{
				kind: "allow",
			},
		);
		assert.deepEqual(
			await decide({
				toolName: "grep_files",
				accessIntent: { surface: "tool" },
			}),
			{
				kind: "allow",
			},
		);
		const undeclared = await decide({
			toolName: "bash",
			accessIntent: { surface: "tool" },
		});
		assert.equal(undeclared.kind, "deny");
		assert.match(
			undeclared.reason ?? "",
			/not in this agent definition's tools/,
		);
		const pathAsk = await decide({
			toolName: "read",
			accessIntent: { surface: "external_directory_read" },
		});
		assert.equal(pathAsk.kind, "deny");
		assert.match(pathAsk.reason ?? "", /fail fast/);
	});

	test("launched with no allowlist (empty AGENT_TOOLS): undeclared tools deny fast", async () => {
		process.env.AGENT_LOCAL_PORT = "19999";
		process.env.AGENT_TOOLS = "";
		for (const toolName of ["request_input", "read"]) {
			const decision = await decide({
				toolName,
				accessIntent: { surface: "tool" },
			});
			assert.equal(decision.kind, "deny", toolName);
		}
	});
});

// Stub policy mirroring the measured production matrix: in-cwd path_read
// allows except *.env denies; external_directory_read allows /tmp/* only.
function stubCheck(surface: string, value?: string) {
	const v = value ?? "";
	if (surface === "path_read") {
		return {
			state:
				/(^|\/)\.env($|\.)/.test(v) && !v.endsWith(".env.example")
					? "deny"
					: "allow",
		};
	}
	if (surface === "external_directory_read") {
		return { state: v.startsWith("/tmp/") ? "allow" : "ask" };
	}
	return { state: "ask" };
}

function stubRef(p: string, mediaType = "text/plain") {
	return { url: pathToFileURL(p).href, filename: path.basename(p), mediaType };
}

describe("agent-receiver: attachment materialization", () => {
	test("in-cwd allow becomes <file>-wrapped text; /tmp allow attaches", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "attach-recv-"));
		try {
			writeFileSync(path.join(dir, "a.txt"), "hello");
			writeFileSync("/tmp/attach-recv-scratch.patch", "diff body");
			const parts = materializeAttachments(
				[
					stubRef(path.join(dir, "a.txt")),
					stubRef("/tmp/attach-recv-scratch.patch"),
				],
				{ cwd: dir, checkPermission: stubCheck },
			);
			assert.equal(parts.length, 2);
			assert.match(
				parts[0].type === "text" ? parts[0].text : "",
				/<file name=/,
			);
			assert.match(parts[0].type === "text" ? parts[0].text : "", /hello/);
			assert.match(parts[1].type === "text" ? parts[1].text : "", /diff body/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
			rmSync("/tmp/attach-recv-scratch.patch", { force: true });
		}
	});

	test("deny, non-allow external, symlink escape, missing service all reject fail-closed", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "attach-recv-"));
		try {
			writeFileSync(path.join(dir, ".env"), "SECRET=1");
			assert.throws(
				() =>
					materializeAttachments([stubRef(path.join(dir, ".env"))], {
						cwd: dir,
						checkPermission: stubCheck,
					}),
				/denied by permission policy \(path_read=deny\)/,
			);
			const outside = path.join(
				homedir(),
				`.attach-recv-out-${process.pid}.txt`,
			);
			writeFileSync(outside, "outside");
			const link = "/tmp/attach-recv-escape.txt";
			rmSync(link, { force: true });
			symlinkSync(outside, link);
			// Lexical /tmp path would allow by stub, but realpath canonicalizes to
			// $HOME -> external_directory_read ask -> reject fail-closed.
			assert.throws(
				() =>
					materializeAttachments([stubRef(link)], {
						cwd: dir,
						checkPermission: stubCheck,
					}),
				/denied by permission policy/,
			);
			rmSync(link, { force: true });
			rmSync(outside, { force: true });
			assert.throws(
				() =>
					materializeAttachments([stubRef(path.join(dir, ".env"))], {
						cwd: dir,
					}),
				/path_read=unavailable/,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("oversize and binary reject; image mime becomes image part", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "attach-recv-"));
		try {
			writeFileSync(
				path.join(dir, "big.txt"),
				Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 65),
			);
			assert.throws(
				() =>
					materializeAttachments([stubRef(path.join(dir, "big.txt"))], {
						cwd: dir,
						checkPermission: stubCheck,
					}),
				/too large/,
			);
			writeFileSync(path.join(dir, "bin.dat"), Buffer.from([0, 1, 2, 3]));
			assert.throws(
				() =>
					materializeAttachments([stubRef(path.join(dir, "bin.dat"))], {
						cwd: dir,
						checkPermission: stubCheck,
					}),
				/binary/,
			);
			writeFileSync(path.join(dir, "img.png"), Buffer.from([137, 80, 78, 71]));
			const parts = materializeAttachments(
				[stubRef(path.join(dir, "img.png"), "image/png")],
				{ cwd: dir, checkPermission: stubCheck },
			);
			assert.equal(parts[0].type, "image");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("job service rejects malformed attachments and materializer failures before ack", async () => {
		let submits = 0;
		const fakeEngine = {
			submit: () => {
				submits++;
				return {
					done: Promise.resolve({ kind: "completed", reply: "ok" }),
					settled: true,
					cancel: () => false,
				};
			},
			cancel: () => false,
		};
		const malformed = new JobService(
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fake engine implements only submit/cancel used here
			fakeEngine as never,
		);
		const badShape = await malformed.submit({
			jobId: "j-bad",
			contextId: "c1",
			text: "hi",
			attachments: "nope",
		});
		assert.ok("rejection" in badShape);
		assert.equal(badShape.rejection.errorKind, "agent_error");
		assert.equal(submits, 0, "malformed submit never reaches the engine");
		const denied = new JobService(
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fake engine implements only submit/cancel used here
			fakeEngine as never,
			{
				materializeAttachments: async () => {
					throw new Error(
						"attachment denied by permission policy (path_read=deny): /x/.env",
					);
				},
			},
		);
		const deniedResult = await denied.submit({
			jobId: "j-denied",
			contextId: "c1",
			text: "hi",
			attachments: [
				{ url: "file:///x/.env", filename: ".env", mediaType: "text/plain" },
			],
		});
		assert.ok("rejection" in deniedResult);
		assert.match(deniedResult.rejection.detail, /denied by permission policy/);
		assert.equal(submits, 0, "rejected attachment never reaches the engine");
	});
});

describe("job service: settled retention", () => {
	test("settled jobs answer cancel and retries from the retained outcome", async () => {
		let resolveDone: ((outcome: JobOutcome) => void) | undefined;
		let submits = 0;
		let engineCancels = 0;
		const fakeEngine = {
			submit: () => {
				submits++;
				return {
					taskId: "j1",
					contextId: "c1",
					done: new Promise<JobOutcome>((resolve) => {
						resolveDone = resolve;
					}),
					settled: false,
					cancel: () => false,
				};
			},
			cancel: () => {
				engineCancels++;
				return false;
			},
		};
		const service = new JobService(
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fake engine implements only submit/cancel used here
			fakeEngine as never,
		);
		const first = await service.submit({
			jobId: "j1",
			contextId: "c1",
			text: "hi",
		});
		assert.ok("snapshot" in first && first.snapshot.state === "working");
		assert.ok(resolveDone, "fake engine captured the done resolver");
		resolveDone({ kind: "completed", reply: "ok" });
		await new Promise<void>((resolve) => {
			setImmediate(resolve);
		});
		assert.equal(service.snapshot("j1")?.state, "completed");
		const afterSettle = await service.cancel("j1");
		assert.equal(afterSettle?.state, "completed");
		assert.equal(engineCancels, 0, "settled cancel never reaches the engine");
		const duplicate = await service.submit({
			jobId: "j1",
			contextId: "c1",
			text: "hi",
		});
		assert.ok(
			"snapshot" in duplicate && duplicate.snapshot.state === "completed",
		);
		assert.equal(submits, 1, "identical retry is idempotent, not resubmitted");
		const divergent = await service.submit({
			jobId: "j1",
			contextId: "c1",
			text: "different",
		});
		assert.ok("rejection" in divergent && divergent.rejection.status === 409);
		const crossContext = await service.submit({
			jobId: "j1",
			contextId: "c2",
			text: "hi",
		});
		assert.ok(
			"rejection" in crossContext && crossContext.rejection.status === 409,
		);
	});
});

async function startHealthServer(
	handler: (res: ServerResponse) => void,
): Promise<{ base: string; close: () => Promise<void> }> {
	const server: HttpServer = createHttpServer((_req, res) => handler(res));
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	assert.ok(address && typeof address === "object");
	return {
		base: `http://127.0.0.1:${address.port}`,
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	};
}

describe("local-wire health probe (shared wire.ts)", () => {
	const goodHealth = {
		name: "asker",
		protocol: LOCAL_WIRE_PROTOCOL,
		instanceId: "inst-1",
	};

	test("matched, responded-but-unmatched, and unreachable stay distinct", async () => {
		const server = await startHealthServer((res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify(goodHealth));
		});
		try {
			assert.deepEqual(await probeHealth(server.base), {
				kind: "responded",
				health: goodHealth,
			});
			assert.deepEqual(await fetchHealth(server.base), goodHealth);
			assert.equal(
				await probeHealthMatches(server.base, {
					name: "asker",
					instanceId: "inst-1",
				}),
				true,
			);
			assert.equal(
				await probeHealthMatches(server.base, { name: "asker" }),
				true,
				"no expected instance accepts any instance",
			);
			assert.equal(
				await probeHealthMatches(server.base, {
					name: "asker",
					instanceId: "other",
				}),
				false,
			);
			assert.equal(
				healthMatchesSnapshot(
					{ ...goodHealth, protocol: "local-wire/999" },
					{ name: "asker", instanceId: "inst-1" },
				),
				false,
				"a future protocol bump must not match the old constant",
			);
			assert.equal(healthMatchesSnapshot(undefined, { name: "asker" }), false);
		} finally {
			await server.close();
		}

		for (const respond of [
			(res: ServerResponse) => {
				res.writeHead(500);
				res.end("boom");
			},
			(res: ServerResponse) => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end("not json");
			},
			(res: ServerResponse) => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ name: "asker" }));
			},
		]) {
			const bad = await startHealthServer(respond);
			try {
				assert.deepEqual(await probeHealth(bad.base), {
					kind: "responded",
					health: undefined,
				});
				assert.equal(await fetchHealth(bad.base), undefined);
				assert.equal(
					await probeHealthMatches(bad.base, { name: "asker" }),
					false,
				);
			} finally {
				await bad.close();
			}
		}

		const gone = await startHealthServer((res) => res.end());
		const goneBase = gone.base;
		await gone.close();
		assert.deepEqual(await probeHealth(goneBase), { kind: "unreachable" });
		assert.equal(await fetchHealth(goneBase), undefined);
		assert.equal(await probeHealthMatches(goneBase, { name: "asker" }), false);
	});
});
