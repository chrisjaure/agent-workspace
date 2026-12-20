// Receiver semantics against a fake Pi host: no model calls, real HTTP on
// loopback. The fake host owns the session branch and decides when replies,
// turn_end, and agent_settled fire, so job binding, serialization, budgets,
// timeouts, disconnect cancellation, auth, and the permission authorizer
// link are exercised deterministically.
//
// Run: sh tests/extension-check.sh (needs pi/node_modules), or
//      node --test tests/agent-receiver.test.ts
//
// Timeout/budget are module-level env constants in the extension, so each
// scenario group re-imports it with a query-busted specifier after setting
// env; Node evaluates a fresh module instance per distinct URL.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, describe, test } from "node:test";

type Handler = (event: unknown, ctx: Ctx) => unknown;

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
}

class FakeHost {
	branch: Entry[] = [];
	sent: string[] = [];
	aborts = 0;
	notices: string[] = [];
	maxInFlight = 0;
	private inFlight = 0;
	private handlers = new Map<string, Handler[]>();
	private eventHandlers = new Map<string, Handler[]>();
	private replyTimer: ReturnType<typeof setTimeout> | null = null;
	private abortTimer: ReturnType<typeof setTimeout> | null = null;
	readonly behavior: Behavior = { replyDelayMs: 10 };

	readonly pi = {
		on: (event: string, cb: Handler) => {
			this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb]);
		},
		events: {
			on: (event: string, cb: Handler) => {
				this.eventHandlers.set(event, [...(this.eventHandlers.get(event) ?? []), cb]);
			},
		},
		sendUserMessage: (text: string) => this.dispatch(text),
	};

	private dispatch(text: string) {
		this.sent.push(text);
		this.branch.push({ type: "message", message: { role: "user", content: text } });
		this.inFlight++;
		this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
		const b = this.behavior;
		if (b.silent) return;
		this.replyTimer = setTimeout(() => {
			this.replyTimer = null;
			this.inFlight--;
			if (b.humanInterleave) {
				this.branch.push({ type: "message", message: { role: "user", content: "human interjection" } });
				this.branch.push({ type: "message", message: { role: "assistant", content: "human answer" } });
			}
			for (let i = 0; i < (b.turnEnds ?? 1); i++) this.emit("turn_end");
			this.branch.push({ type: "message", message: { role: "assistant", content: `reply:${text}` } });
			this.emit("agent_settled");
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
				if (b.abortSettleDelayMs == null || this.abortTimer) return;
				if (this.replyTimer) clearTimeout(this.replyTimer);
				this.replyTimer = null;
				this.abortTimer = setTimeout(() => {
					this.abortTimer = null;
					this.inFlight--;
					for (let i = 0; i < (b.turnEndsOnAbort ?? 1); i++) this.emit("turn_end");
					this.branch.push({
						type: "message",
						message: { role: "assistant", content: b.abortReply ?? "aborted partial" },
					});
					this.emit("agent_settled");
				}, b.abortSettleDelayMs);
			},
		} as unknown as Ctx;
	}

	emit(event: string) {
		for (const cb of this.handlers.get(event) ?? []) cb({}, this.ctx());
	}

	async emitAsync(event: string) {
		for (const cb of this.handlers.get(event) ?? []) await cb({}, this.ctx());
	}

	async emitEvent(event: string, data: unknown) {
		for (const cb of this.eventHandlers.get(event) ?? []) await cb(data, this.ctx());
	}

	/** A stray settle/reply from an earlier, already-timed-out job. */
	lateSettle() {
		this.branch.push({ type: "message", message: { role: "assistant", content: "late reply" } });
		this.emit("agent_settled");
	}
}

interface Ctx {
	sessionManager: { getBranch: () => Entry[] };
	ui: { notify: (msg: string) => void };
	abort: () => void;
}

const ENV_KEYS = [
	"AGENT_A2A_PORT",
	"AGENT_NAME",
	"AGENT_DESCRIPTION",
	"AGENT_TOKEN",
	"AGENT_JOB_TIMEOUT_MS",
	"AGENT_MAX_TURNS",
	"AGENT_TOOLS",
] as const;

let importCounter = 0;
async function loadReceiver(env: Record<string, string>) {
	for (const k of ENV_KEYS) delete process.env[k];
	Object.assign(process.env, env);
	const mod = await import(`../pi/extensions/agent-receiver.ts?v=${++importCounter}`);
	return mod.default as (pi: unknown) => void;
}

async function freePort(): Promise<number> {
	const srv = createServer();
	await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
	const port = (srv.address() as { port: number }).port;
	await new Promise<void>((r) => srv.close(() => r()));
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
		base: `http://127.0.0.1:${env.AGENT_A2A_PORT}`,
		stop: async () => {
			await host.emitAsync("session_shutdown");
		},
	};
}

const TOKEN = "test-token-0123456789abcdef";
let rpcId = 0;
function sendBody(text: string, extra: Record<string, unknown> = {}) {
	return JSON.stringify({
		jsonrpc: "2.0",
		id: `req-${++rpcId}`,
		method: "SendMessage",
		params: { message: { role: "ROLE_USER", parts: [{ kind: "text", text }] }, contextId: "ctx-1", ...extra },
	});
}

async function post(base: string, body: string, token?: string, init: RequestInit = {}) {
	return fetch(base, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...(token !== undefined ? { Authorization: `Bearer ${token}` } : {}),
		},
		body,
		...init,
	});
}

async function replyOf(res: Response): Promise<string> {
	const body = (await res.json()) as { result: { message: { parts: Array<{ text: string }> } } };
	return body.result.message.parts.map((p) => p.text).join("");
}

const waitFor = async (cond: () => boolean, ms = 3000) => {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (cond()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error("waitFor timed out");
};

describe("agent-receiver: HTTP surface (fake host)", () => {
	let h: Harness;
	// Tests in a suite run sequentially; start the shared server lazily.
	let started: Promise<Harness> | null = null;
	const start = () =>
		(started ??= (async () => {
			const p = await freePort();
			h = await startReceiver(
				{
					AGENT_A2A_PORT: String(p),
					AGENT_NAME: "asker",
					AGENT_DESCRIPTION: "test agent",
					AGENT_TOKEN: TOKEN,
					AGENT_JOB_TIMEOUT_MS: "5000",
				},
				{ replyDelayMs: 10 },
			);
			return h;
		})());

	after(async () => {
		await h?.stop();
	});

	test("agent card is open without a token and names this agent", async () => {
		const { base } = await start();
		const res = await fetch(`${base}/.well-known/agent-card.json`);
		assert.equal(res.status, 200);
		const card = (await res.json()) as { name: string };
		assert.equal(card.name, "asker");
	});

	test("POST without/with wrong token is 401; correct token round-trips", async () => {
		const { base } = await start();
		const body = sendBody("hello there");
		assert.equal((await post(base, body)).status, 401);
		assert.equal((await post(base, body, "wrong")).status, 401);
		const res = await post(base, body, TOKEN);
		assert.equal(res.status, 200);
		const parsed = (await res.clone().json()) as {
			jsonrpc?: string;
			id?: string;
			result: { contextId: string; message: { role: string } };
		};
		assert.equal(parsed.jsonrpc, "2.0");
		assert.match(String(parsed.id), /^req-\d+$/);
		assert.equal(parsed.result.contextId, "ctx-1");
		assert.equal(parsed.result.message.role, "ROLE_AGENT");
		assert.equal(await replyOf(res), "reply:hello there");
	});

	test("oversize body is 413, malformed JSON 400 parse error, no text 400", async () => {
		const { base } = await start();
		const big = sendBody("x".repeat(1_100_000));
		assert.equal((await post(base, big, TOKEN)).status, 413);
		const bad = await post(base, "{not json", TOKEN);
		assert.equal(bad.status, 400);
		assert.equal(((await bad.json()) as { error: { code: number } }).error.code, -32700);
		const empty = await post(
			base,
			JSON.stringify({ jsonrpc: "2.0", id: "e1", params: { message: { parts: [] } } }),
			TOKEN,
		);
		assert.equal(empty.status, 400);
		assert.equal(((await empty.json()) as { error: { code: number } }).error.code, -32602);
	});

	test("unknown GET is 404, unsupported method is 405", async () => {
		const { base } = await start();
		assert.equal((await fetch(`${base}/nope`)).status, 404);
		assert.equal((await fetch(base, { method: "DELETE" })).status, 405);
	});

	test("contextId is generated when the caller omits one", async () => {
		const { base } = await start();
		const body = JSON.stringify({
			jsonrpc: "2.0",
			id: "g1",
			params: { message: { parts: [{ text: "gen ctx" }] } },
		});
		const res = await post(base, body, TOKEN);
		const parsed = (await res.json()) as { result: { contextId: string } };
		assert.match(parsed.result.contextId, /^ctx-\d+$/);
	});

	test("queued jobs serialize and each reply binds to its own job", async () => {
		const { base, host } = await start();
		host.behavior.replyDelayMs = 150;
		const [a, b] = await Promise.all([
			post(base, sendBody("first task"), TOKEN),
			post(base, sendBody("second task"), TOKEN),
		]);
		assert.equal(await replyOf(a), "reply:first task");
		assert.equal(await replyOf(b), "reply:second task");
		assert.equal(host.maxInFlight, 1, "host sees one dispatched job at a time");
		host.behavior.replyDelayMs = 10;
	});

	test("human interjection while queued does not steal the job reply", async () => {
		const { base, host } = await start();
		host.behavior.humanInterleave = true;
		const res = await post(base, sendBody("job under interjection"), TOKEN);
		assert.equal(await replyOf(res), "reply:job under interjection");
		host.behavior.humanInterleave = false;
	});

	test("client disconnect cancels a queued job before dispatch", async () => {
		const { base, host } = await start();
		host.behavior.replyDelayMs = 500;
		const first = post(base, sendBody("slow first"), TOKEN);
		await waitFor(() => host.sent.includes("slow first"));
		const ctl = new AbortController();
		const second = post(base, sendBody("queued victim"), TOKEN, { signal: ctl.signal }).catch(
			() => null,
		);
		// The receiver notifies on receipt, before queueing; abort after that.
		await waitFor(() => host.notices.some((n) => n.includes("task received")));
		ctl.abort();
		await second;
		const firstRes = await first;
		assert.equal(await replyOf(firstRes), "reply:slow first");
		await new Promise((r) => setTimeout(r, 150));
		assert.ok(!host.sent.includes("queued victim"), "victim never dispatched to the host");
		host.behavior.replyDelayMs = 10;
	});
});

describe("agent-receiver: turn budget", () => {
	test("max_turns aborts the job with 429", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_A2A_PORT: String(port),
				AGENT_NAME: "budgeted",
				AGENT_TOKEN: TOKEN,
				AGENT_JOB_TIMEOUT_MS: "5000",
				AGENT_MAX_TURNS: "1",
			},
			{ replyDelayMs: 20, turnEnds: 2 },
		);
		try {
			const res = await post(h.base, sendBody("needs two turns"), TOKEN);
			assert.equal(res.status, 429);
			const err = ((await res.json()) as { error: { message: string } }).error;
			assert.match(err.message, /turn budget exceeded \(max_turns=1, aborted after 2 turns\)/);
			assert.ok(h.host.aborts >= 1, "budget abort reached the host context");
		} finally {
			await h.stop();
		}
	});
});

describe("agent-receiver: timeout", () => {
	test("silent host times out 504, aborts, and a late settle cannot steal the next job", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_A2A_PORT: String(port),
				AGENT_NAME: "slow",
				AGENT_TOKEN: TOKEN,
				AGENT_JOB_TIMEOUT_MS: "300",
			},
			// Silent until aborted; the abort wind-down settles the turn
			// (the receiver now waits for that real settle after aborting).
			{ silent: true, abortSettleDelayMs: 50, abortReply: "never answers" },
		);
		try {
			const res = await post(h.base, sendBody("never answers"), TOKEN);
			assert.equal(res.status, 504);
			assert.ok(h.host.aborts >= 1, "timeout abort reached the host context");
			// A stray late settle arriving while the next job is in flight
			// must not steal it: the next job still gets its own reply.
			Object.assign(h.host.behavior, {
				silent: false,
				replyDelayMs: 200,
				abortSettleDelayMs: undefined,
			});
			const next = post(h.base, sendBody("answers now"), TOKEN);
			await waitFor(() => h.host.sent.includes("answers now"));
			h.host.lateSettle();
			assert.equal(await replyOf(await next), "reply:answers now");
		} finally {
			await h.stop();
		}
	});
});

describe("agent-receiver: settle-after-abort race", () => {
	test("disconnect-aborted job holds the queue until its turn settles", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_A2A_PORT: String(port),
				AGENT_NAME: "racey",
				AGENT_TOKEN: TOKEN,
				AGENT_JOB_TIMEOUT_MS: "5000",
				AGENT_MAX_TURNS: "2",
			},
			{ silent: true },
		);
		try {
			const ctl = new AbortController();
			const first = post(h.base, sendBody("first doomed task"), TOKEN, {
				signal: ctl.signal,
			}).catch(() => null);
			await waitFor(() => h.host.sent.includes("first doomed task"));
			Object.assign(h.host.behavior, {
				abortSettleDelayMs: 300,
				turnEndsOnAbort: 2,
				abortReply: "aborted partial",
			});
			const second = post(h.base, sendBody("second clean task"), TOKEN);
			await waitFor(() => h.host.notices.filter((n) => n.includes("task received")).length >= 2);
			ctl.abort();
			await first;
			// 100ms after the abort: the aborted turn has not settled yet
			// (settle at ~300ms), so the queued job must not be dispatched.
			await new Promise((r) => setTimeout(r, 100));
			assert.ok(
				!h.host.sent.includes("second clean task"),
				"queued job dispatched before the aborted turn settled",
			);
			Object.assign(h.host.behavior, {
				silent: false,
				replyDelayMs: 10,
				abortSettleDelayMs: undefined,
			});
			const secondRes = await second;
			assert.equal(secondRes.status, 200);
			// Own reply, not the aborted job's partial text; the 2 wind-down
			// turn_ends must not count against this job's max_turns=2 budget
			// (its own single turn_end would have tripped it).
			assert.equal(await replyOf(secondRes), "reply:second clean task");
		} finally {
			await h.stop();
		}
	});

	test("budget-aborted job holds the queue until its turn settles", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_A2A_PORT: String(port),
				AGENT_NAME: "racey3",
				AGENT_TOKEN: TOKEN,
				AGENT_JOB_TIMEOUT_MS: "5000",
				AGENT_MAX_TURNS: "2",
			},
			{ silent: true, abortSettleDelayMs: 250, turnEndsOnAbort: 0, abortReply: "budget partial" },
		);
		try {
			const first = post(h.base, sendBody("first budget task"), TOKEN);
			await waitFor(() => h.host.sent.includes("first budget task"));
			const second = post(h.base, sendBody("second clean task"), TOKEN);
			await waitFor(() => h.host.notices.filter((n) => n.includes("task received")).length >= 2);
			// Trip the budget: the receiver aborts, but the turn only
			// settles ~250ms later; the queued job must wait for that.
			h.host.emit("turn_end");
			h.host.emit("turn_end");
			await new Promise((r) => setTimeout(r, 100));
			assert.ok(
				!h.host.sent.includes("second clean task"),
				"queued job dispatched before the budget-aborted turn settled",
			);
			Object.assign(h.host.behavior, {
				silent: false,
				replyDelayMs: 10,
				abortSettleDelayMs: undefined,
			});
			const firstRes = await first;
			assert.equal(firstRes.status, 429);
			const secondRes = await second;
			assert.equal(secondRes.status, 200);
			assert.equal(await replyOf(secondRes), "reply:second clean task");
		} finally {
			await h.stop();
		}
	});

	test("timeout-aborted job settles before a later job dispatches", async () => {
		const port = await freePort();
		const h = await startReceiver(
			{
				AGENT_A2A_PORT: String(port),
				AGENT_NAME: "racey2",
				AGENT_TOKEN: TOKEN,
				AGENT_JOB_TIMEOUT_MS: "300",
			},
			{
				silent: true,
				abortSettleDelayMs: 400,
				turnEndsOnAbort: 1,
				abortReply: "aborted partial",
			},
		);
		try {
			const first = post(h.base, sendBody("timed out task"), TOKEN);
			await waitFor(() => h.host.aborts >= 1);
			const second = post(h.base, sendBody("late second task"), TOKEN).catch(() => null);
			await new Promise((r) => setTimeout(r, 100));
			assert.ok(
				!h.host.sent.includes("late second task"),
				"second job dispatched while the timed-out turn was still winding down",
			);
			const firstRes = await first;
			assert.equal(firstRes.status, 504);
			// The second job's own 300ms deadline (queue time counts) passes
			// while it waits for the settle, so it times out undispatched.
			const secondRes = await second;
			assert.equal(secondRes?.status, 504);
			await new Promise((r) => setTimeout(r, 150));
			assert.ok(!h.host.sent.includes("late second task"), "second job never dispatched");
		} finally {
			await h.stop();
		}
	});

});

describe("agent-receiver: agent-definition authorizer link", () => {
	type Decision = { kind: string; reason?: string };
	let authorize: (d: unknown) => Promise<Decision>;
	let registeredName = "";

	test("link registers through the permissions:ready session registry", async () => {
		const authorizeFn = await (async () => {
			const factory = await loadReceiver({ AGENT_A2A_PORT: "19999" });
			const host = new FakeHost();
			const service = {
				registerAuthorizer: (name: string, fn: (d: unknown) => Promise<Decision>) => {
					registeredName = name;
					authorize = fn;
				},
			};
			const key = Symbol.for("@gotgenes/pi-permission-system:session-services");
			(globalThis as Record<symbol, unknown>)[key] = new Map([["sess-1", service]]);
			factory(host.pi);
			await host.emitEvent("permissions:ready", { sessionId: "sess-1" });
			return authorize;
		})();
		assert.equal(registeredName, "agent-definition");
		assert.equal(typeof authorizeFn, "function");
	});

	const decide = (details: unknown) => authorize(details);

	test("root sessions (no launcher env) defer", async () => {
		delete process.env.AGENT_A2A_PORT;
		assert.deepEqual(await decide({ toolName: "read" }), { kind: "defer" });
	});

	test("launched: declared allows, undeclared and path surfaces deny fast", async () => {
		process.env.AGENT_A2A_PORT = "19999";
		process.env.AGENT_TOOLS = "read,grep*";
		assert.deepEqual(await decide({ toolName: "read", accessIntent: { surface: "tool" } }), {
			kind: "allow",
		});
		assert.deepEqual(await decide({ toolName: "grep_files", accessIntent: { surface: "tool" } }), {
			kind: "allow",
		});
		const undeclared = await decide({ toolName: "bash", accessIntent: { surface: "tool" } });
		assert.equal(undeclared.kind, "deny");
		assert.match(undeclared.reason ?? "", /not in this agent definition's tools/);
		const pathAsk = await decide({ toolName: "read", accessIntent: { surface: "external_directory_read" } });
		assert.equal(pathAsk.kind, "deny");
		assert.match(pathAsk.reason ?? "", /fail fast/);
	});

});
