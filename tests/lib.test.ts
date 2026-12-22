// Unit tests for the generic async primitives in
// pi/extensions/subagents/async.ts (deadline arithmetic, signal
// composition, abortable sleep, pollUntil outcomes). Deterministic
// small-interval tests; the delegate_agent integration behaviour built on
// these primitives is covered by tests/agent-tools.test.ts.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	deadlineSignal,
	pollUntil,
	remainingMs,
	signalOrDeadline,
	sleep,
} from "../pi/extensions/subagents/async.ts";

const tick = (ms: number) =>
	new Promise((resolve) => {
		setTimeout(resolve, ms);
	});

describe("remainingMs", () => {
	test("ceils fractional remainders to integer milliseconds", () => {
		assert.equal(remainingMs(1000, 999.2), 1);
		assert.equal(remainingMs(1000, 0.5), 1000);
		assert.ok(Number.isInteger(remainingMs(1000, 333.33)));
	});

	test("clamps past deadlines to zero", () => {
		assert.equal(remainingMs(100, 200), 0);
		assert.equal(remainingMs(100, 100), 0);
	});

	test("exact differences pass through", () => {
		assert.equal(remainingMs(1000, 250), 750);
	});
});

describe("deadlineSignal", () => {
	test("zero remaining fires (after a tick)", async () => {
		const signal = deadlineSignal(undefined, performance.now() - 1);
		await tick(10);
		assert.equal(signal.aborted, true);
	});

	test("already-aborted caller aborts the composed signal", () => {
		const caller = new AbortController();
		caller.abort();
		const signal = deadlineSignal(caller.signal, performance.now() + 60_000);
		assert.equal(signal.aborted, true);
	});

	test("future deadline with no caller stays pending", async () => {
		const signal = deadlineSignal(undefined, performance.now() + 60_000);
		await tick(5);
		assert.equal(signal.aborted, false);
	});
});

describe("signalOrDeadline", () => {
	test("passes a supplied signal through untouched, even past the deadline", () => {
		const own = AbortSignal.timeout(60_000);
		assert.equal(signalOrDeadline(own, performance.now() - 1000), own);
	});

	test("synthesizes a deadline signal when none was supplied", async () => {
		const signal = signalOrDeadline(undefined, performance.now() - 1);
		await tick(10);
		assert.equal(signal?.aborted, true);
	});
});

describe("sleep", () => {
	test("resolves after the delay", async () => {
		const started = performance.now();
		await sleep(15);
		assert.ok(performance.now() - started >= 10);
	});

	test("resolves early when the signal fires", async () => {
		const caller = new AbortController();
		setTimeout(() => caller.abort(), 10);
		const started = performance.now();
		await sleep(5000, caller.signal);
		assert.ok(
			performance.now() - started < 1000,
			"sleep should wake on abort, not after 5s",
		);
	});
});

describe("pollUntil", () => {
	test("returns done immediately when the initial state is terminal, without fetching", async () => {
		let fetches = 0;
		const outcome = await pollUntil({
			initial: "done",
			fetchState: async () => {
				fetches++;
				return "done";
			},
			isDone: (s) => s === "done",
			deadlineAt: performance.now() + 60_000,
			intervalMs: 1,
		});
		assert.deepEqual(outcome, { kind: "done", state: "done" });
		assert.equal(fetches, 0);
	});

	test("polls (sleep, then fetch) until done", async () => {
		const states = ["work", "work", "done"];
		let fetches = 0;
		const outcome = await pollUntil({
			initial: "work",
			fetchState: async () => states[++fetches],
			isDone: (s) => s === "done",
			deadlineAt: performance.now() + 60_000,
			intervalMs: 1,
		});
		assert.deepEqual(outcome, { kind: "done", state: "done" });
		assert.equal(fetches, 2);
	});

	test("abort during sleep returns aborted and performs no further fetch", async () => {
		const caller = new AbortController();
		setTimeout(() => caller.abort(), 10);
		let fetches = 0;
		const outcome = await pollUntil({
			initial: "work",
			fetchState: async () => {
				fetches++;
				return "done";
			},
			isDone: (s) => s === "done",
			deadlineAt: performance.now() + 60_000,
			signal: caller.signal,
			intervalMs: 5000,
		});
		assert.deepEqual(outcome, { kind: "aborted", state: "work" });
		assert.equal(fetches, 0);
	});

	test("deadline during poll returns deadline", async () => {
		let fetches = 0;
		let clock = 0;
		const outcome = await pollUntil({
			initial: "work",
			fetchState: async () => {
				fetches++;
				clock += 10;
				return "work";
			},
			isDone: (s) => s === "done",
			deadlineAt: 15,
			now: () => clock,
			intervalMs: 1,
		});
		assert.equal(outcome.kind, "deadline");
		// Two fetches fit before the fake clock passes the deadline, then none.
		assert.equal(fetches, 2);
	});

	test("abort wins over deadline when both have fired", async () => {
		const caller = new AbortController();
		caller.abort();
		let fetches = 0;
		const outcome = await pollUntil({
			initial: "work",
			fetchState: async () => {
				fetches++;
				return "done";
			},
			isDone: (s) => s === "done",
			deadlineAt: performance.now() - 1,
			signal: caller.signal,
			intervalMs: 1,
		});
		assert.deepEqual(outcome, { kind: "aborted", state: "work" });
		assert.equal(fetches, 0);
	});

	test("fetch errors propagate unchanged", async () => {
		const boom = new Error("transport boom");
		await assert.rejects(
			pollUntil({
				initial: "work",
				fetchState: async () => {
					throw boom;
				},
				isDone: (s) => s === "done",
				deadlineAt: performance.now() + 60_000,
				intervalMs: 1,
			}),
			(err) => err === boom,
		);
	});
});
