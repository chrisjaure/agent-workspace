// Caller-side local-wire request policy for delegation: dispatch with a
// client-generated job id, snapshot polling, the per-call wait timeout
// (which never cancels), cancel-on-abort, and the strict stop transport
// behind stop_agent. Error taxonomy lives in delegate-errors.ts;
// watcher suppression in agent-tools.ts.
import { randomUUID } from "node:crypto";
import { cancelJob, getJob, submitJob } from "./client.ts";
import type { AttachmentRef, JobSnapshot } from "./client.ts";
import { deadlineSignal, pollUntil } from "./async.ts";
import type { LaunchInfo } from "./launcher.ts";
import type { RegisteredInstance } from "./delegate-instances.ts";
import {
	DelegateError,
	abortError,
	classifyDelegateError,
	terminalFailure,
} from "./delegate-errors.ts";

const POLL_INTERVAL_MS = 200;
const CANCEL_TIMEOUT_MS = 5000;
/** Grace window after abort for the dispatch ack so the job can be cancelled by id. */
const ACK_GRACE_MS = 2000;
/** Bounds a wedged submit fetch. Expiry never auto-cancels (only caller abort may cancel pre-ack); see the catch branch in delegateViaLocalWire. */
const DISPATCH_TIMEOUT_MS = 30_000;
const MS_PER_SECOND = 1000;
/** Max wait timeout in seconds: Pi's bash tool cap (int32 milliseconds). */
const MAX_TIMEOUT_SECONDS = 2_147_483.647;

/**
 * Validate the caller-facing `timeout` (seconds, Pi bash-tool shape) and
 * convert to milliseconds. Undefined means no wait budget: the call waits
 * for a terminal state or caller abort. Throws DelegateError (agent_error)
 * on non-finite, non-positive, or over-cap values, before any pane is ensured.
 */
export function resolveTimeoutMs(
	timeoutSeconds: number | undefined,
): number | undefined {
	if (timeoutSeconds === undefined) {
		return undefined;
	}
	if (
		typeof timeoutSeconds !== "number" ||
		!Number.isFinite(timeoutSeconds) ||
		timeoutSeconds <= 0
	) {
		throw new DelegateError(
			"agent_error",
			`timeout must be a positive number of seconds, got ${String(timeoutSeconds)}`,
			false,
		);
	}
	if (timeoutSeconds > MAX_TIMEOUT_SECONDS) {
		throw new DelegateError(
			"agent_error",
			`timeout exceeds the maximum of ${MAX_TIMEOUT_SECONDS} seconds`,
			false,
		);
	}
	return timeoutSeconds * MS_PER_SECOND;
}

async function bestEffortCancel(
	endpoint: string,
	token: string | undefined,
	jobId: string,
): Promise<void> {
	await cancelJob(
		endpoint,
		token,
		jobId,
		AbortSignal.timeout(CANCEL_TIMEOUT_MS),
	).catch(() => undefined);
}

function dispatchWithAbortGrace<T>(
	dispatch: Promise<T>,
	callerSignal: AbortSignal | undefined,
	taskIdOf: (ack: T) => string | undefined,
	onLateTask: (taskId: string) => void,
): Promise<T> {
	if (!callerSignal) {
		return dispatch;
	}
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		let gaveUp = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const cleanup = () => {
			callerSignal.removeEventListener("abort", onAbort);
			if (timer) {
				clearTimeout(timer);
			}
		};
		const onAbort = () => {
			if (settled) {
				return;
			}
			timer = setTimeout(() => {
				gaveUp = true;
				settled = true;
				callerSignal.removeEventListener("abort", onAbort);
				reject(abortError());
			}, ACK_GRACE_MS);
			timer.unref();
		};
		if (callerSignal.aborted) {
			onAbort();
		} else {
			callerSignal.addEventListener("abort", onAbort, { once: true });
		}
		dispatch.then(
			(ack) => {
				if (settled) {
					const id = taskIdOf(ack);
					if (gaveUp && id) {
						onLateTask(id);
					}
					return;
				}
				settled = true;
				cleanup();
				resolve(ack);
			},
			(error: unknown) => {
				if (settled) {
					return;
				}
				settled = true;
				cleanup();
				reject(error);
			},
		);
	});
}

export type DelegateOutcome =
	| { status: "completed"; reply: string; contextId: string; taskId: string }
	// Wait budget expired: the job keeps running receiver-side and its
	// reply stays in the retained result store. Not an error and not
	// retryable (retrying would queue duplicate work).
	| { status: "timeout"; contextId: string; taskId: string }
	// The watcher delivers completion later; wait:false callers do not poll.
	| { status: "working"; contextId: string; taskId: string };

function completedOutcome(snapshot: JobSnapshot): DelegateOutcome {
	const reply = snapshot.reply ?? "";
	if (!reply) {
		throw new DelegateError("empty_reply", "agent returned an empty reply");
	}
	return {
		status: "completed",
		reply,
		contextId: snapshot.contextId,
		taskId: snapshot.jobId,
	};
}

function isTerminal(snapshot: JobSnapshot): boolean {
	return snapshot.state !== "working";
}

/**
 * Whether a pre-ack failure leaves it ambiguous whether the receiver
 * accepted the submit: the dispatch timeout fired, or the connection
 * was lost mid-flight. Connection refused is excluded: nothing was
 * sent, so the caller may safely retry as a transport error.
 */
function isPreAckAmbiguous(error: unknown): boolean {
	const name = error instanceof Error ? error.name : "";
	if (name === "TimeoutError") {
		return true;
	}
	if (error instanceof TypeError) {
		const cause = error.cause;
		const code =
			cause instanceof Error && "code" in cause
				? String(cause.code)
				: undefined;
		return code !== "ECONNREFUSED";
	}
	return false;
}

export async function delegateViaLocalWire(
	info: LaunchInfo,
	text: string,
	contextId: string,
	callerSignal?: AbortSignal,
	opts?: {
		attachments?: Array<AttachmentRef>;
		/** Wait budget in ms, starting at the dispatch ack; undefined = unbounded. */
		timeoutMs?: number;
		wait?: boolean;
	},
): Promise<DelegateOutcome> {
	const { attachments, timeoutMs } = opts ?? {};
	const endpoint = info.endpoint;
	const token = info.token || undefined;
	let waitDeadlineAt = Infinity;
	// The caller generates the job id, so it is known before the ack and
	// an abort-before-ack can cancel by id instead of orphaning the job.
	const jobId = randomUUID();
	const timeoutOutcome = (): DelegateOutcome => ({
		status: "timeout",
		contextId,
		taskId: jobId,
	});
	if (callerSignal?.aborted) {
		throw new DelegateError("aborted", abortError().message);
	}

	let cancelAttempted = false;
	// True once the dispatch ack lands. Poll-phase failures never
	// cancel here (an expired wait returns `timeout` with the job left
	// running); pre-ack ambiguous failures also never cancel (below).
	let dispatched = false;
	const cancelOnce = async () => {
		if (cancelAttempted) {
			return;
		}
		cancelAttempted = true;
		await bestEffortCancel(endpoint, token, jobId);
	};
	try {
		const ack = await dispatchWithAbortGrace(
			submitJob(
				endpoint,
				token,
				{ jobId, contextId, text, attachments },
				AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
			),
			callerSignal,
			(a) => a.jobId,
			(id) => void bestEffortCancel(endpoint, token, id),
		);
		dispatched = true;
		if (timeoutMs !== undefined) {
			waitDeadlineAt = performance.now() + timeoutMs;
		}
		if (ack.jobId !== jobId) {
			await cancelOnce();
			throw new DelegateError(
				"malformed_response",
				`jobId mismatch: sent '${jobId}', got '${ack.jobId}'`,
			);
		}
		if (ack.contextId !== contextId) {
			await cancelOnce();
			throw new DelegateError(
				"malformed_response",
				`contextId mismatch: sent '${contextId}', got '${ack.contextId}'`,
			);
		}
		if (ack.state === "completed") {
			return completedOutcome(ack);
		}
		if (ack.state === "failed" || ack.state === "cancelled") {
			throw terminalFailure(ack);
		}
		if (opts?.wait === false) {
			return { status: "working", contextId, taskId: jobId };
		}
		const outcome = await pollUntil({
			initial: ack,
			fetchState: () =>
				getJob(
					endpoint,
					token,
					jobId,
					Number.isFinite(waitDeadlineAt)
						? deadlineSignal(callerSignal, waitDeadlineAt)
						: callerSignal,
				),
			isDone: isTerminal,
			deadlineAt: waitDeadlineAt,
			signal: callerSignal,
			intervalMs: POLL_INTERVAL_MS,
		});
		if (outcome.kind === "aborted") {
			await cancelOnce();
			throw new DelegateError("aborted", abortError().message);
		}
		if (outcome.kind === "deadline") {
			return timeoutOutcome();
		}
		const snapshot = outcome.state;
		if (snapshot.jobId !== jobId) {
			throw new DelegateError(
				"malformed_response",
				`jobId mismatch: sent '${jobId}', got '${snapshot.jobId}'`,
			);
		}
		if (snapshot.contextId !== contextId) {
			throw new DelegateError(
				"malformed_response",
				`contextId mismatch: sent '${contextId}', got '${snapshot.contextId}'`,
			);
		}
		if (snapshot.state === "completed") {
			return completedOutcome(snapshot);
		}
		throw terminalFailure(snapshot);
	} catch (error) {
		if (error instanceof DelegateError) {
			if (callerSignal?.aborted && error.kind !== "aborted") {
				await cancelOnce();
			}
			throw error;
		}
		if (callerSignal?.aborted) {
			await cancelOnce();
			throw new DelegateError("aborted", abortError().message);
		}
		if (
			Number.isFinite(waitDeadlineAt) &&
			performance.now() >= waitDeadlineAt
		) {
			// The poll fetch throws at the deadline instead of returning a
			// deadline outcome; that expiry never cancels the job.
			return timeoutOutcome();
		}
		if (!dispatched && isPreAckAmbiguous(error)) {
			// The ack never landed, but the receiver may still create
			// the job. Only caller abort cancels pre-ack, so never
			// auto-cancel here: return a timeout outcome carrying the
			// client-known jobId, which arms the completion watcher and
			// gives stop_agent a handle, instead of a retryable error
			// that would queue duplicate work.
			return timeoutOutcome();
		}
		throw classifyDelegateError(error, endpoint, callerSignal);
	}
}

export type StopStatus = "cancelled" | "cancel_requested" | "already_finished";

/**
 * Strictly cancel a job on a resolved instance and confirm from the
 * cancel snapshot. One deadline bounds the whole stop end to end.
 * Throws a classified DelegateError when the cancel call fails; callers
 * restore any suppressed watcher on throw. timeoutMs overrides the
 * bound (tests shrink it; default is the production bound).
 */
export async function stopViaLocalWire(
	instance: RegisteredInstance,
	jobId: string,
	timeoutMs: number = CANCEL_TIMEOUT_MS,
): Promise<StopStatus> {
	const stopSignal = AbortSignal.timeout(timeoutMs);
	let snapshot: JobSnapshot;
	try {
		snapshot = await cancelJob(
			instance.endpoint,
			instance.token || undefined,
			jobId,
			stopSignal,
		);
	} catch (error) {
		throw classifyDelegateError(error, instance.endpoint, undefined);
	}
	if (snapshot.jobId !== jobId) {
		throw new DelegateError(
			"malformed_response",
			`jobId mismatch: sent '${jobId}', got '${snapshot.jobId}'`,
		);
	}
	switch (snapshot.state) {
		case "cancelled":
			return "cancelled";
		case "working":
			return "cancel_requested";
		default:
			return "already_finished";
	}
}
