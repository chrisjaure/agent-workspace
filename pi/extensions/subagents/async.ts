// Generic deadline/signal/poll primitives for async delegation flows. No A2A,
// Pi, or launcher knowledge lives here: callers pass an absolute monotonic
// deadline (from performance.now()) and an optional caller signal, and
// these helpers derive the per-call signals the SDK fetch layer needs.
//
// Invariants encoded here (each was a production bug class once):
// - Remaining time is ceiled to an integer millisecond count before
//   AbortSignal.timeout: fractional values throw RangeError (Node 24).
// - A per-call signal supplied by the SDK is passed through untouched;
//   synthesizing a competing signal for the card fetch only happens when
//   the SDK supplied none. Composing caller+deadline over a caller's own
//   fresh timeout signal (e.g. best-effort cancel) would abort it
//   immediately when the caller signal has already fired.

/** Integer milliseconds left until an absolute monotonic deadline, >= 0. */
export function remainingMs(
	deadlineAt: number,
	now: number = performance.now(),
): number {
	return Math.max(0, Math.ceil(deadlineAt - now));
}

/** Signal that fires on caller abort or at the deadline, whichever first. */
export function deadlineSignal(
	callerSignal: AbortSignal | undefined,
	deadlineAt: number,
): AbortSignal {
	const timeout = AbortSignal.timeout(remainingMs(deadlineAt));
	return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
}

/**
 * Per-call fetch signal: the caller's own signal untouched when one
 * exists, otherwise a fresh timeout signal bounded by the deadline.
 * An infinite deadline (no wait budget) yields no signal when the
 * caller supplied none: AbortSignal.timeout(Infinity) is invalid.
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

/**
 * Combine two optional signals into one that fires when either does.
 * Returns whichever is present when only one is, undefined when neither.
 */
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
	/** State already in hand (e.g. a dispatch acknowledgement); may already be done. */
	initial: T;
	fetchState: () => Promise<T>;
	isDone: (state: T) => boolean;
	/** Absolute monotonic deadline (performance.now() clock). */
	deadlineAt: number;
	signal?: AbortSignal;
	intervalMs: number;
	/** Clock for deadline checks; defaults to performance.now (monotonic). */
	now?: () => number;
}

/**
 * Sleep-then-fetch polling until isDone, caller abort, or the absolute
 * deadline. Abort is checked before the deadline, so abort wins when
 * both have fired. No fetch happens after abort or deadline; errors from
 * fetchState propagate to the caller unchanged.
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
