// Caller-side A2A request policy for delegation: dispatch, getTask
// polling, the per-call wait timeout (which never cancels), cancel-on-abort,
// and the strict stop transport behind stop_agent. The per-call wait budget
// (`timeout`, seconds) starts at the dispatch ack: before it, a deadline
// expiry would strand an accepted task whose id nobody knows. Expiry stops
// polling and returns a timeout outcome carrying the task handles; it
// never cancels. That is A2A-native: the task lifecycle is server-side,
// so a client that stops polling has no effect on the task, whose reply
// stays retrievable from the task store. Only caller abort (Ctrl+C)
// issues a best-effort cancelTask, under a fresh short signal: the SDK
// handler blocks cancelTask until the task is terminal, so it is raced
// with a timeout and never allowed to hold the result hostage; the
// receiver stops the subagent turn server-side regardless. Error taxonomy
// lives in delegate-errors.ts; watcher suppression stays in agent-tools.ts.
import {
	createSubagentClient,
	inputRequest,
	isTaskWaitDone,
	replyText,
	userTextMessage,
	TaskState,
} from "./client.ts";
import type { AttachmentRef, Client, Task } from "./client.ts";
import {
	combineSignals,
	deadlineSignal,
	pollUntil,
	signalOrDeadline,
} from "./async.ts";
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
const ACK_GRACE_MS = 2000;
/** Max wait timeout in seconds: Pi's bash tool cap (int32 milliseconds). */
const MAX_TIMEOUT_SECONDS = 2_147_483.647;
const MS_PER_SECOND = 1000;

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

async function bestEffortCancel(client: Client, taskId: string): Promise<void> {
	await client
		.cancelTask(
			{ id: taskId, tenant: "", metadata: {} },
			{ signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS) },
		)
		.catch(() => undefined);
}

/**
 * Dispatch bounded by a short grace on caller abort only (the wait
 * timeout starts at the ack, deliberately). Aborting the dispatch fetch used to lose the ack, and with
 * it the task id, leaving a task running with no way to cancel it. Now an
 * abort waits ACK_GRACE_MS for the ack; if it arrives later, its task id is
 * handed to onLateTask so the orphan is still canceled.
 */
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
	| {
			status: "input_required";
			question: string;
			contextId: string;
			taskId: string;
	  }
	// Wait budget expired: the task keeps running server-side and its reply
	// stays in the receiver's task store. Not an error and not retryable
	// (retrying would queue duplicate work behind the still-running task).
	| { status: "timeout"; contextId: string; taskId: string }
	| { status: "working"; contextId: string; taskId: string };

export async function delegateViaA2a(
	info: LaunchInfo,
	text: string,
	contextId: string,
	callerSignal?: AbortSignal,
	opts?: {
		attachments?: Array<AttachmentRef>;
		resumeTaskId?: string;
		/** Wait budget in ms, starting at the dispatch ack; undefined = unbounded. */
		timeoutMs?: number;
		wait?: boolean;
	},
): Promise<DelegateOutcome> {
	const { attachments, resumeTaskId, timeoutMs } = opts ?? {};
	const endpoint = info.endpoint;
	let waitDeadlineAt = Infinity;
	const dispatchController = new AbortController();
	const timeoutOutcome = (id: string): DelegateOutcome => ({
		status: "timeout",
		contextId,
		taskId: id,
	});
	if (callerSignal?.aborted) {
		throw new DelegateError("aborted", abortError().message);
	}

	let client: Client;
	try {
		client = await createSubagentClient({
			baseUrl: endpoint,
			token: info.token,
			signal: callerSignal,
			// Signal policy: see makeFactory in client.ts.
			fetchImpl: (input, init) =>
				fetch(input, {
					...init,
					signal:
						init?.signal ??
						combineSignals(
							signalOrDeadline(undefined, waitDeadlineAt),
							dispatchController.signal,
						),
				}),
		});
	} catch (error) {
		throw classifyDelegateError(error, endpoint, callerSignal);
	}

	let taskId: string | undefined;
	let cancelAttempted = false;
	const cancelOnce = async () => {
		if (!taskId || cancelAttempted) {
			return;
		}
		cancelAttempted = true;
		await bestEffortCancel(client, taskId);
	};
	try {
		const ack = await dispatchWithAbortGrace(
			client.sendMessage(
				{
					tenant: "",
					metadata: {},
					message: userTextMessage(text, {
						contextId,
						taskId: resumeTaskId ?? "",
						attachments,
					}),
					configuration: {
						returnImmediately: true,
						acceptedOutputModes: ["text/plain"],
						taskPushNotificationConfig: undefined,
					},
				},
				{},
			),
			callerSignal,
			(a) => ("id" in a ? a.id : undefined),
			(id) => void bestEffortCancel(client, id),
		);
		if (!("id" in ack)) {
			const reply = replyText(ack);
			if (!reply) {
				throw new DelegateError("empty_reply", "agent returned an empty reply");
			}
			return {
				status: "completed",
				reply,
				contextId: ack.contextId || contextId,
				taskId: ack.taskId || resumeTaskId || "",
			};
		}
		const id = ack.id;
		taskId = id;
		if (timeoutMs !== undefined) {
			waitDeadlineAt = performance.now() + timeoutMs;
		}
		if (resumeTaskId && id !== resumeTaskId) {
			await cancelOnce();
			throw new DelegateError(
				"malformed_response",
				`taskId mismatch: sent '${resumeTaskId}', got '${id}'`,
			);
		}
		if (ack.contextId && ack.contextId !== contextId) {
			await cancelOnce();
			throw new DelegateError(
				"malformed_response",
				`contextId mismatch: sent '${contextId}', got '${ack.contextId}'`,
			);
		}
		if (opts?.wait === false) {
			return {
				status: "working",
				contextId: ack.contextId || contextId,
				taskId: id,
			};
		}
		const outcome = await pollUntil({
			initial: ack,
			fetchState: () =>
				client.getTask(
					{ id, tenant: "" },
					{
						signal: Number.isFinite(waitDeadlineAt)
							? deadlineSignal(callerSignal, waitDeadlineAt)
							: callerSignal,
					},
				),
			isDone: (t) => {
				const s = t.status?.state;
				return s !== undefined && isTaskWaitDone(s);
			},
			deadlineAt: waitDeadlineAt,
			signal: callerSignal,
			intervalMs: POLL_INTERVAL_MS,
		});
		if (outcome.kind === "aborted") {
			await cancelOnce();
			throw new DelegateError("aborted", abortError().message);
		}
		if (outcome.kind === "deadline") {
			return timeoutOutcome(id);
		}
		const task: Task = outcome.state;
		const state = task.status?.state;
		if (task.contextId && task.contextId !== contextId) {
			throw new DelegateError(
				"malformed_response",
				`contextId mismatch: sent '${contextId}', got '${task.contextId}'`,
			);
		}
		if (state === TaskState.TASK_STATE_COMPLETED) {
			const reply = replyText(task);
			if (!reply) {
				throw new DelegateError("empty_reply", "agent returned an empty reply");
			}
			return {
				status: "completed",
				reply,
				contextId: task.contextId,
				taskId: task.id,
			};
		}
		if (state === TaskState.TASK_STATE_INPUT_REQUIRED) {
			const question = inputRequest(task);
			if (!question) {
				throw new DelegateError(
					"malformed_response",
					"subagent task is input-required but carries no question",
				);
			}
			return {
				status: "input_required",
				question,
				contextId: task.contextId,
				taskId: task.id,
			};
		}
		throw terminalFailure(task);
	} catch (error) {
		// dispatchController is aborted only after any cancel-on-abort
		// below has run: the SDK transport does not propagate the cancel
		// call's signal into its fetch, so the cancel fetch rides the
		// no-per-call-signal branch above and must not see an aborted
		// controller. A grace-expired dispatch (no taskId yet) still gets
		// aborted here, forfeiting its late-ack cancel: bounded
		// resources win over a wedged receiver leaking the request.
		if (error instanceof DelegateError) {
			if (callerSignal?.aborted) {
				dispatchController.abort();
			}
			throw error;
		}
		if (taskId && callerSignal?.aborted) {
			await cancelOnce();
		} else if (
			taskId &&
			Number.isFinite(waitDeadlineAt) &&
			performance.now() >= waitDeadlineAt
		) {
			return timeoutOutcome(taskId);
		}
		if (callerSignal?.aborted) {
			dispatchController.abort();
		}
		throw classifyDelegateError(error, endpoint, callerSignal);
	}
}

export type StopStatus = "cancelled" | "cancel_requested" | "already_finished";

/**
 * Strictly cancel a task on a resolved instance and confirm best-effort.
 * One deadline bounds the whole stop end to end (card fetch, cancel RPC,
 * confirmation): a wedged receiver cannot hold this open past the bound.
 * Throws a classified DelegateError when client creation or the cancel RPC
 * fails; callers restore any suppressed watcher on throw.
 */
export async function stopViaA2a(
	instance: RegisteredInstance,
	taskId: string,
): Promise<StopStatus> {
	const stopSignal = AbortSignal.timeout(CANCEL_TIMEOUT_MS);
	let client: Client;
	try {
		client = await createSubagentClient({
			baseUrl: instance.endpoint,
			token: instance.token,
			signal: stopSignal,
		});
	} catch (error) {
		throw classifyDelegateError(error, instance.endpoint, undefined);
	}
	try {
		await client.cancelTask(
			{ id: taskId, tenant: "", metadata: {} },
			{ signal: stopSignal },
		);
	} catch (error) {
		throw classifyDelegateError(error, instance.endpoint, undefined);
	}
	let status: StopStatus = "cancel_requested";
	const task = await client
		.getTask({ id: taskId, tenant: "" }, { signal: stopSignal })
		.catch(() => undefined);
	const state = task?.status?.state;
	if (state === TaskState.TASK_STATE_CANCELED) {
		status = "cancelled";
	} else if (
		state === TaskState.TASK_STATE_COMPLETED ||
		state === TaskState.TASK_STATE_FAILED
	) {
		status = "already_finished";
	}
	return status;
}
