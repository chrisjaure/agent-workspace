// Deadline/signal/poll primitives for async delegation flows; no wire, Pi,
// or launcher knowledge lives here. Callers pass an absolute monotonic
// deadline (from performance.now()) and an optional caller signal.
//
// Remaining time is ceiled to an integer millisecond count before
// AbortSignal.timeout: fractional values throw RangeError (Node 24).

/** Integer milliseconds left until an absolute monotonic deadline, >= 0. */
export function remainingMs(
	deadlineAt: number,
	now: number = performance.now(),
): number {
	return Math.max(0, Math.ceil(deadlineAt - now));
}

export function deadlineSignal(
	callerSignal: AbortSignal | undefined,
	deadlineAt: number,
): AbortSignal {
	const timeout = AbortSignal.timeout(remainingMs(deadlineAt));
	return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
}

/**
 * An infinite deadline yields no signal: AbortSignal.timeout(Infinity)
 * is invalid.
 */
export function signalOrDeadline(
	initSignal: AbortSignal | null | undefined,
	deadlineAt: number,
): AbortSignal | undefined {
	if (initSignal) {
		return initSignal;
	}
	return Number.isFinite(deadlineAt)
		? AbortSignal.timeout(remainingMs(deadlineAt))
		: undefined;
}

export function combineSignals(
	a: AbortSignal | undefined,
	b: AbortSignal | undefined,
): AbortSignal | undefined {
	if (!a) {
		return b;
	}
	if (!b) {
		return a;
	}
	return AbortSignal.any([a, b]);
}

/** Abortable sleep: resolves early (does not reject) when the signal fires. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) {
			resolve();
		} else {
			const onAbort = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(() => {
				signal?.removeEventListener("abort", onAbort);
				resolve();
			}, ms);
			signal?.addEventListener("abort", onAbort, { once: true });
		}
	});
}

export type PollOutcome<T> =
	| { kind: "done"; state: T }
	| { kind: "aborted"; state: T }
	| { kind: "deadline"; state: T };

export interface PollOptions<T> {
	initial: T;
	fetchState: () => Promise<T>;
	isDone: (state: T) => boolean;
	deadlineAt: number;
	signal?: AbortSignal;
	intervalMs: number;
	now?: () => number;
}

/**
 * Abort is checked before the deadline, so abort wins when both have
 * fired. Errors from fetchState propagate to the caller unchanged.
 */
export async function pollUntil<T>(
	options: PollOptions<T>,
): Promise<PollOutcome<T>> {
	const now = options.now ?? (() => performance.now());
	let state = options.initial;
	while (!options.isDone(state)) {
		if (options.signal?.aborted) {
			return { kind: "aborted", state };
		}
		if (now() >= options.deadlineAt) {
			return { kind: "deadline", state };
		}
		await sleep(options.intervalMs, options.signal);
		if (options.signal?.aborted || now() >= options.deadlineAt) {
			continue;
		}
		state = await options.fetchState();
	}
	return { kind: "done", state };
}
