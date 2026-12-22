// Agent tool for root (depth-0) agents: delegate_agent. It goes through
// the internal subagent launcher: ensure the target is running, deliver
// the task over A2A HTTP (async dispatch + getTask polling via
// @a2a-js/sdk), return the reply plus a context handle. Only caller abort
// (Ctrl+C in the root session) issues a best-effort cancelTask with a
// fresh signal, so the subagent turn actually stops instead of being
// orphaned; the per-call wait timeout never cancels (see the client
// section below). There is deliberately no
// mode parameter: every delegation is a context-addressed instance
// (fresh unless the caller threads a previous contextId). Spawning for
// human visibility/interjection is the launcher's stacked pane, not a model
// tool: an endpoint without the instance token is not callable, so a
// standalone ensure tool would be a dead end for models.
//
// Launched subagents never see these tools: the launcher passes an
// --exclude-tools list and sets AGENT_DEPTH=1, which also disables
// registration here as defense in depth.
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	createSubagentClient,
	inputRequest,
	isTaskWaitDone,
	replyText,
	taskFailure,
	toJsonObject,
	userTextMessage,
	TaskState,
} from "./client.ts";
import type { AttachmentRef, Client, Task } from "./client.ts";
import {
	combineSignals,
	deadlineSignal,
	pollUntil,
	signalOrDeadline,
	sleep,
} from "./async.ts";
import { parseDefinition } from "./definition.ts";
import {
	ensureSubagent,
	resolveWorkspaceRoot,
	LauncherError,
} from "./launcher.ts";
import { agentStateDir, readRegistry, REGISTRY_SUFFIX } from "./registry.ts";
import type { LaunchInfo } from "./launcher.ts";

type DelegateErrorKind =
	| "aborted"
	| "budget_exceeded"
	| "timeout"
	| "unauthorized"
	| "empty_reply"
	| "launcher_error"
	| "malformed_response"
	| "transport_error"
	| "agent_error";

class DelegateError extends Error {
	kind: DelegateErrorKind;
	retryableOverride?: boolean;
	constructor(
		kind: DelegateErrorKind,
		message: string,
		retryableOverride?: boolean,
	) {
		super(message);
		this.name = "DelegateError";
		this.kind = kind;
		this.retryableOverride = retryableOverride;
	}
}

// Launcher failures arrive typed (LauncherError from the launcher
// module): permanent validation failures are not retryable, transient
// launch failures (lock waits, readiness, spawn) stay retryable.

function retryableFor(kind: DelegateErrorKind): boolean {
	return (
		kind === "budget_exceeded" ||
		kind === "timeout" ||
		kind === "empty_reply" ||
		kind === "launcher_error" ||
		kind === "transport_error"
	);
}

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Result details for stop_agent: a confirmed cancel, a cancel whose
 * confirmation timed out, or a task that had already finished. */
interface StopDetails {
	status?: "cancelled" | "cancel_requested" | "already_finished";
	name: string;
	contextId: string;
	taskId: string;
	error?: { kind: DelegateErrorKind; message: string; retryable: boolean };
}

interface DelegateDetails {
	status?: "completed" | "input_required" | "timeout" | "working";
	reply?: string;
	question?: string;
	taskId?: string;
	error?: { kind: DelegateErrorKind; message: string; retryable: boolean };
	contextId: string;
	endpoint?: string;
}

function listAgents(): string {
	const roots = [
		resolveWorkspaceRoot(),
		process.cwd(),
		process.env.AGENT_WORKSPACE_DIR,
	].filter((root): root is string => Boolean(root));
	for (const root of roots) {
		const dir = path.join(root, "agents");
		if (!existsSync(dir)) {
			continue;
		}
		const lines = readdirSync(dir)
			.filter((f) => f.endsWith(".md"))
			.sort()
			.map((f) => {
				const name = f.replace(/\.md$/, "");
				try {
					const def = parseDefinition(readFileSync(path.join(dir, f), "utf8"));
					return `- ${name}: ${def.description.replaceAll(/\s+/g, " ").trim()}`;
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error);
					return `- ${name}: (definition failed to parse: ${msg})`;
				}
			});
		if (lines.length) {
			return lines.join("\n");
		}
	}
	return "(no agent definitions found)";
}

/** Make an id safe to use as a single path segment. */
function safePathSegment(value: string): string {
	return value.replaceAll(/[^A-Za-z0-9_-]/g, "_");
}

function abortError(): Error {
	const err = new Error("delegate_agent aborted (caller cancelled)");
	err.name = "AbortError";
	return err;
}

export interface DelegateDeps {
	ensureSubagent?: typeof ensureSubagent;
	/** Resolve a running instance for stop_agent without spawning one. */
	resolveInstance?: (name: string, contextId: string) => RegisteredInstance;
	/** Base dir for persisted watcher entries (tests; default: workspace state dir). */
	stateDir?: string;
}

/** A running instance's connection details, resolved from the registry. */
export interface RegisteredInstance {
	endpoint: string;
	token: string;
}

const INSTANCE_NAME_RE = /^[a-z0-9_-]+$/;
const INSTANCE_CONTEXT_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Resolve a running instance's endpoint/token from the launcher
 * registry by name+context, without ensuring or spawning anything
 * (stop_agent must never resurrect a pane just to cancel into it).
 * Throws DelegateError when no usable instance is registered.
 */
export function resolveRegisteredInstance(
	name: string,
	contextId: string,
	opts?: { stateDir?: string; workspaceRoot?: string },
): RegisteredInstance {
	if (!INSTANCE_NAME_RE.test(name) || !INSTANCE_CONTEXT_RE.test(contextId)) {
		throw new DelegateError(
			"agent_error",
			`invalid instance handle '${name}' (${contextId})`,
			false,
		);
	}
	const root = opts?.workspaceRoot ?? resolveWorkspaceRoot();
	const stateDir = opts?.stateDir ?? (root ? agentStateDir(root) : undefined);
	if (!stateDir) {
		throw new DelegateError(
			"launcher_error",
			"cannot resolve the workspace state dir for instance lookup",
			false,
		);
	}
	const file = path.join(stateDir, `${name}--${contextId}${REGISTRY_SUFFIX}`);
	const reg = readRegistry(file);
	if (
		reg.port === undefined ||
		!reg.token ||
		reg.name !== name ||
		reg.context !== contextId
	) {
		throw new DelegateError(
			"launcher_error",
			`no running instance registered for '${name}' (${contextId})`,
			false,
		);
	}
	return { endpoint: `http://127.0.0.1:${reg.port}`, token: reg.token };
}

async function ensure(
	name: string,
	contextId: string | undefined,
	signal: AbortSignal | undefined,
	ensureFn: typeof ensureSubagent = ensureSubagent,
): Promise<LaunchInfo> {
	try {
		const info = await ensureFn(name, contextId ?? "", { signal });
		// Validate before trusting: a stale or foreign process must never
		// silently become this delegation's endpoint.
		if (
			!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.endpoint) ||
			info.name !== name
		) {
			throw new DelegateError(
				"launcher_error",
				`launcher returned invalid endpoint for agent '${name}': ${JSON.stringify(info)?.slice(0, ENDPOINT_PREVIEW_CHARS)}`,
				false,
			);
		}
		return info;
	} catch (error) {
		if (error instanceof DelegateError) {
			throw error;
		}
		if (
			signal?.aborted ||
			(error instanceof Error && error.name === "AbortError") ||
			(error instanceof LauncherError && error.kind === "aborted")
		) {
			throw new DelegateError(
				"aborted",
				"delegate_agent aborted (caller cancelled)",
			);
		}
		if (error instanceof LauncherError) {
			throw new DelegateError(
				"launcher_error",
				`launcher failed for agent '${name}': ${error.message}`,
				error.permanent ? false : undefined,
			);
		}
		throw new DelegateError(
			"launcher_error",
			`launcher failed for agent '${name}': ${errMessage(error)}`,
		);
	}
}

// --- A2A delegation client ---
//
// Async flow: sendMessage(returnImmediately) acknowledges with a working
// task; getTask polls until a terminal state. The per-call wait budget
// (`timeout`, seconds) starts at the dispatch ack: before it, a deadline
// expiry would strand an accepted task whose id nobody knows. Expiry stops
// polling and returns a timeout outcome carrying the task handles; it
// never cancels. That is A2A-native: the task lifecycle is server-side,
// so a client that stops polling has no effect on the task, whose reply
// stays retrievable from the task store. Only caller abort (Ctrl+C)
// issues a best-effort cancelTask, under a fresh short signal: the SDK
// handler blocks cancelTask until the task is terminal, so it is raced
// with a timeout and never allowed to hold the result hostage; the
// receiver stops the subagent turn server-side regardless.
const POLL_INTERVAL_MS = 200;
const CANCEL_TIMEOUT_MS = 5000;
// On caller abort, how long the dispatch ack is still awaited so the task id
// is known and the task can be canceled instead of orphaned.
const ACK_GRACE_MS = 2000;
/** Max wait timeout in seconds: Pi's bash tool cap (int32 milliseconds). */
const MAX_TIMEOUT_SECONDS = 2_147_483.647;
const MS_PER_SECOND = 1000;
const ENDPOINT_PREVIEW_CHARS = 200;
const JSON_RPC_UNAUTHORIZED_CODE = -32_004;
const HTTP_STATUS_UNAUTHORIZED = 401;
const CONTEXT_ID_RANDOM_RANGE = 1_000_000;

interface SdkErrorShape {
	reason?: unknown;
	envelopeCode?: unknown;
	status?: unknown;
	cause?: { code?: unknown; message?: unknown };
}

function parseSdkErrorShape(err: unknown): SdkErrorShape | null {
	if (typeof err !== "object" || err === null) {
		return null;
	}
	const shape: SdkErrorShape = {};
	if ("reason" in err) {
		shape.reason = err.reason;
	}
	if ("envelopeCode" in err) {
		shape.envelopeCode = err.envelopeCode;
	}
	if ("status" in err) {
		shape.status = err.status;
	}
	if ("cause" in err && typeof err.cause === "object" && err.cause !== null) {
		const cause: { code?: unknown; message?: unknown } = {};
		if ("code" in err.cause) {
			cause.code = err.cause.code;
		}
		if ("message" in err.cause) {
			cause.message = err.cause.message;
		}
		shape.cause = cause;
	}
	return shape;
}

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

function classifyDelegateError(
	err: unknown,
	endpoint: string,
	callerSignal: AbortSignal | undefined,
): DelegateError {
	const name = err instanceof Error ? err.name : "";
	if (callerSignal?.aborted) {
		return new DelegateError("aborted", abortError().message);
	}
	if (name === "TimeoutError") {
		// Reachable only for a fetch signal synthesized outside the poll
		// loop's deadline handling (which returns a timeout outcome and
		// never reaches here); keep it a timeout rather than agent_error.
		return new DelegateError("timeout", "delegate request timed out");
	}
	if (name === "AbortError") {
		return new DelegateError("aborted", abortError().message);
	}
	const msg = errMessage(err);
	const rec = parseSdkErrorShape(err);
	const causeText = `${msg} ${String(rec?.cause?.code ?? "")} ${String(rec?.cause?.message ?? "")}`;
	if (
		rec?.envelopeCode === JSON_RPC_UNAUTHORIZED_CODE ||
		rec?.status === HTTP_STATUS_UNAUTHORIZED ||
		/unauthorized/i.test(msg)
	) {
		return new DelegateError(
			"unauthorized",
			`agent '${endpoint}' returned unauthorized: ${msg}`,
		);
	}
	if (rec?.reason === "TASK_NOT_FOUND" || /task not found/i.test(msg)) {
		return new DelegateError(
			"agent_error",
			`subagent task not found (receiver may have restarted): ${msg}`,
		);
	}
	if (
		rec?.cause?.code === "ECONNREFUSED" ||
		/ECONNREFUSED|connection refused/i.test(causeText)
	) {
		return new DelegateError(
			"transport_error",
			`connection refused (endpoint unreachable; retry re-ensures the instance): ${msg}`,
		);
	}
	return new DelegateError("agent_error", msg);
}

async function bestEffortCancel(client: Client, taskId: string): Promise<void> {
	try {
		await client.cancelTask(
			{ id: taskId, tenant: "", metadata: {} },
			{ signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS) },
		);
	} catch {
		// Best effort only: the caller-abort result must not wait
		// on a wedged receiver. The receiver-side cancel (executor hook)
		// fires as soon as the request lands, before any handler wait.
	}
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

function terminalFailure(task: Task): DelegateError {
	const state = task.status?.state;
	const failure = taskFailure(task);
	const detail = failure.detail ?? "agent task failed";
	if (
		state === TaskState.TASK_STATE_CANCELED ||
		failure.errorKind === "cancelled"
	) {
		return new DelegateError("aborted", `subagent task cancelled: ${detail}`);
	}
	if (state === TaskState.TASK_STATE_FAILED) {
		switch (failure.errorKind) {
			case "timeout":
				return new DelegateError("timeout", detail);
			case "budget_exceeded":
				return new DelegateError("budget_exceeded", detail);
			case "empty_reply":
				return new DelegateError("empty_reply", detail);
			case "unauthorized":
				return new DelegateError("unauthorized", detail);
			default:
				return new DelegateError("agent_error", detail);
		}
	}
	return new DelegateError(
		"agent_error",
		`subagent task ended in state ${String(state)}: ${detail}`,
	);
}

const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
	".txt": "text/plain",
	".md": "text/plain",
	".patch": "text/plain",
	".diff": "text/plain",
	".log": "text/plain",
	".json": "application/json",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
};

export const MAX_ATTACHMENTS = 8;

/**
 * Resolve caller-specified attachment paths to `file://` refs. Content is
 * never read here: the receiver reads and policy-checks each path, so the
 * caller's LLM context never carries the bytes. Throws DelegateError
 * (agent_error) on missing/non-file paths before any pane is ensured.
 */
export function attachmentRefs(paths: Array<string>): Array<AttachmentRef> {
	if (paths.length > MAX_ATTACHMENTS) {
		throw new DelegateError(
			"agent_error",
			`too many attachments (${paths.length} > ${MAX_ATTACHMENTS})`,
		);
	}
	return paths.map((p) => {
		const abs = path.resolve(p);
		let st;
		try {
			st = statSync(abs);
		} catch {
			throw new DelegateError("agent_error", `attachment not found: ${abs}`);
		}
		if (!st.isFile()) {
			throw new DelegateError(
				"agent_error",
				`attachment is not a file: ${abs}`,
			);
		}
		return {
			url: pathToFileURL(abs).href,
			filename: path.basename(abs),
			mediaType:
				ATTACHMENT_MIME_BY_EXT[path.extname(abs).toLowerCase()] ??
				"application/octet-stream",
		};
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
	// Non-blocking dispatch: acked and running server-side; completion is
	// delivered to the caller session by the extension watcher.
	| { status: "working"; contextId: string; taskId: string };

/** Delegation client over an ensured endpoint. Exported for tests. */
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
		/** False returns right after the dispatch ack (status "working"). */
		wait?: boolean;
	},
): Promise<DelegateOutcome> {
	const { attachments, resumeTaskId, timeoutMs } = opts ?? {};
	const endpoint = info.endpoint;
	// The wait deadline is set from the ack below; until then it is
	// infinite, so card fetch/dispatch are bounded only by caller abort
	// (loopback refuse/reset surfaces promptly as a transport error).
	// The card fetch carries the caller signal via the client options;
	// dispatchController additionally bounds a dispatch fetch that
	// outlives the ack grace after a caller abort (see catch below).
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
			// The card fetch has no per-call signal from the SDK, so the
			// caller signal rides the client options (see client.ts).
			signal: callerSignal,
			// Synthesize a deadline signal when the SDK passes none. When a
			// per-call signal exists (poll: caller+deadline; cancel: fresh
			// timeout), pass it through untouched: composing caller/deadline
			// here would immediately abort the cancel-on-abort request when
			// the caller signal has already fired. dispatchController rides
			// only the no-per-call-signal branch (dispatch, card fetch), so
			// aborting it on the catch path cannot disturb cancel/poll.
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
				// No signal: the caller abort is handled by the grace below,
				// and the wait budget deliberately starts only after the ack.
				{},
			),
			callerSignal,
			(a) => ("id" in a ? a.id : undefined),
			(id) => void bestEffortCancel(client, id),
		);
		if (!("id" in ack)) {
			// A server that answers with a bare message instead of a task.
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
			// Wait budget expired: stop polling, leave the task running.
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
			// A poll fetch that fails at/past the wait deadline (e.g. its
			// deadline signal fired) is a wait expiry, not a transport
			// failure: return the timeout outcome, still without cancelling.
			return timeoutOutcome(taskId);
		}
		if (callerSignal?.aborted) {
			dispatchController.abort();
		}
		throw classifyDelegateError(error, endpoint, callerSignal);
	}
}

export default function (pi: ExtensionAPI, deps: DelegateDeps = {}): void {
	const ensureWithDeps = deps.ensureSubagent ?? ensureSubagent;
	const resolveWithDeps = deps.resolveInstance ?? resolveRegisteredInstance;
	if (process.env.AGENT_DEPTH === "1") {
		return;
	}
	const catalog = listAgents();

	// --- completion watcher for delegated tasks that outlive their call ---
	// A task dispatched with wait:false, or left running by an expired wait
	// timeout, finishes after delegate_agent has returned. The watcher
	// consumes the A2A task stream (resubscribeTask) as a notification
	// only and reconciles every hint against getTask, so completion
	// before subscribing, stream drops, and stream replays can neither
	// lose nor duplicate the result: terminal delivery injects exactly
	// one message into this session. Pending watchers persist (handles
	// only, no endpoint/token) under the state dir keyed by root session
	// id, so a /reload or same-session restart rehydrates them on
	// session_start; session_shutdown only aborts the in-memory watcher.
	// A different session never inherits another session's entries.
	type WatcherEntry = {
		name: string;
		contextId: string;
		taskId: string;
		endpoint: string;
		token: string;
		/** Root session that owns delivery; undefined disables persistence. */
		sessionId: string | undefined;
		controller: AbortController;
		delivered: boolean;
	};
	const WATCHER_MAX_ATTEMPTS = 8;
	const WATCHER_RETRY_BASE_MS = 250;
	const WATCHER_RETRY_MAX_MS = 4000;
	const WATCHER_BACKOFF_FACTOR = 2;
	const WATCHER_PERSIST_DIR = "watchers";
	// Rehydration retries across this many session starts when the
	// instance cannot be resolved (transient registry unavailability
	// must not permanently lose a pending result), then drops the entry.
	const WATCHER_MAX_REHYDRATE_ATTEMPTS = 5;
	const MS_PER_SECOND = 1000;
	const SECONDS_PER_MINUTE = 60;
	const MINUTES_PER_HOUR = 60;
	const HOURS_PER_DAY = 24;
	const WATCHER_STALE_DAYS = 7;
	const WATCHER_STALE_SESSION_MS =
		WATCHER_STALE_DAYS *
		HOURS_PER_DAY *
		MINUTES_PER_HOUR *
		SECONDS_PER_MINUTE *
		MS_PER_SECOND;
	const watchers = new Map<string, WatcherEntry>();

	function watcherStateDir(): string | undefined {
		if (deps.stateDir) {
			return deps.stateDir;
		}
		const root = resolveWorkspaceRoot();
		return root ? agentStateDir(root) : undefined;
	}

	function persistedWatcherFile(entry: {
		sessionId: string | undefined;
		taskId: string;
	}): string | undefined {
		const base = watcherStateDir();
		if (!base || !entry.sessionId) {
			return undefined;
		}
		return path.join(
			base,
			WATCHER_PERSIST_DIR,
			safePathSegment(entry.sessionId),
			`${safePathSegment(entry.taskId)}.json`,
		);
	}

	/** Best-effort: persistence must never break delegation itself. */
	function persistWatcher(entry: WatcherEntry): void {
		const file = persistedWatcherFile(entry);
		if (!file) {
			return;
		}
		try {
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(
				file,
				JSON.stringify({
					name: entry.name,
					contextId: entry.contextId,
					taskId: entry.taskId,
					sessionId: entry.sessionId,
				}),
			);
		} catch {
			// Persistence is best-effort; an in-memory watcher still runs.
		}
	}

	function removePersistedWatcher(entry: WatcherEntry): void {
		const file = persistedWatcherFile(entry);
		if (!file) {
			return;
		}
		try {
			rmSync(file, { force: true });
		} catch {
			// Best-effort cleanup; stale-file pruning covers leftovers.
		}
	}

	function injectWatcherResult(
		entry: WatcherEntry,
		content: string,
		status: string,
	): void {
		try {
			pi.sendMessage?.(
				{
					customType: "subagent-result",
					content,
					display: true,
					details: {
						subagent: entry.name,
						taskId: entry.taskId,
						contextId: entry.contextId,
						status,
					},
				},
				{ deliverAs: "steer", triggerTurn: true },
			);
		} catch {
			// Session already gone: exactly-once delivery means no retry.
		}
	}

	/** Deliver a reconciled terminal task exactly once, then deregister. */
	function deliverWatcherTask(entry: WatcherEntry, task: Task): void {
		if (entry.delivered) {
			return;
		}
		entry.delivered = true;
		if (watchers.get(entry.taskId) === entry) {
			watchers.delete(entry.taskId);
		}
		removePersistedWatcher(entry);
		const state = task.status?.state;
		let headline: string;
		let body: string;
		if (state === TaskState.TASK_STATE_COMPLETED) {
			const reply = replyText(task);
			headline = reply
				? `Subagent ${entry.name} finished`
				: `Subagent ${entry.name} finished with an empty reply`;
			body = reply;
		} else if (state === TaskState.TASK_STATE_INPUT_REQUIRED) {
			const question = inputRequest(task);
			headline = question
				? `Subagent ${entry.name} needs your input`
				: `Subagent ${entry.name} paused without a readable question`;
			body = question ?? "";
		} else {
			const detail =
				taskFailure(task).detail ?? `task ended in state ${String(state)}`;
			headline = `Subagent ${entry.name} ended without completing`;
			body = detail;
		}
		let content = `${headline} (task ${entry.taskId}, context ${entry.contextId}):\n\n${body}`;
		if (state === TaskState.TASK_STATE_INPUT_REQUIRED) {
			content +=
				"\n\nAnswer by calling delegate_agent again with that contextId AND taskId, putting your answer in the task text.";
		}
		injectWatcherResult(entry, content, String(state));
	}

	/** Surface a watcher that could never reconcile, with the handles. */
	function failWatcher(entry: WatcherEntry, error: unknown): void {
		if (entry.delivered) {
			return;
		}
		entry.delivered = true;
		if (watchers.get(entry.taskId) === entry) {
			watchers.delete(entry.taskId);
		}
		removePersistedWatcher(entry);
		injectWatcherResult(
			entry,
			`Lost track of subagent ${entry.name} (task ${entry.taskId}, context ${entry.contextId}): ${errMessage(error)}. The subagent may still be running in its pane; check the pane transcript for its reply.`,
			"watcher_failed",
		);
	}

	async function runWatcher(entry: WatcherEntry): Promise<void> {
		let failures = 0;
		try {
			while (!entry.controller.signal.aborted && !entry.delivered) {
				try {
					const client = await createSubagentClient({
						baseUrl: entry.endpoint,
						token: entry.token,
						// Abort/shutdown must also bound the card fetch.
						signal: entry.controller.signal,
					});
					if (entry.controller.signal.aborted) {
						return;
					}
					const task = await client.getTask(
						{ id: entry.taskId, tenant: "" },
						{ signal: entry.controller.signal },
					);
					const state = task.status?.state;
					if (state !== undefined && isTaskWaitDone(state)) {
						deliverWatcherTask(entry, task);
						return;
					}
					// NOTE: failures is NOT reset on a successful getTask: a
					// stream that always fails while getTask keeps answering
					// "working" would otherwise loop forever without ever
					// reaching failWatcher. Reset only after a stream that
					// actually produced events (below).
					let sawEvent = false;
					for await (const event of client.resubscribeTask(
						{ id: entry.taskId, tenant: "" },
						{ signal: entry.controller.signal },
					)) {
						if (entry.controller.signal.aborted || entry.delivered) {
							break;
						}
						sawEvent = true;
						const payload = event.payload;
						if (!payload) {
							continue;
						}
						if (payload.$case === "statusUpdate" || payload.$case === "task") {
							const s = payload.value.status?.state;
							if (s !== undefined && isTaskWaitDone(s)) {
								break;
							}
						} else if (
							payload.$case === "artifactUpdate" &&
							payload.value.lastChunk
						) {
							break;
						}
					}
					if (entry.controller.signal.aborted || entry.delivered) {
						return;
					}
					if (!sawEvent) {
						// A stream ending without a single event (or a
						// resubscribe that resolves empty) made no progress:
						// count it like a failure via the catch below.
						throw new Error("task stream ended without events");
					}
					failures = 0;
					// Stream ended or hinted terminal: loop to reconcile via
					// getTask. The pause also prevents a tight loop when the
					// server closes streams immediately.
					await sleep(WATCHER_RETRY_BASE_MS, entry.controller.signal);
				} catch (error) {
					if (entry.controller.signal.aborted || entry.delivered) {
						return;
					}
					failures++;
					if (failures >= WATCHER_MAX_ATTEMPTS) {
						failWatcher(entry, error);
						return;
					}
					await sleep(
						Math.min(
							WATCHER_RETRY_BASE_MS * WATCHER_BACKOFF_FACTOR ** (failures - 1),
							WATCHER_RETRY_MAX_MS,
						),
						entry.controller.signal,
					);
				}
			}
		} finally {
			if (watchers.get(entry.taskId) === entry) {
				watchers.delete(entry.taskId);
			}
		}
	}

	function watchTask(args: {
		name: string;
		contextId: string;
		taskId: string;
		endpoint: string;
		token: string;
		sessionId?: string;
	}): void {
		if (watchers.has(args.taskId)) {
			return;
		}
		const entry: WatcherEntry = {
			name: args.name,
			contextId: args.contextId,
			taskId: args.taskId,
			endpoint: args.endpoint,
			token: args.token,
			sessionId: args.sessionId,
			controller: new AbortController(),
			delivered: false,
		};
		watchers.set(args.taskId, entry);
		persistWatcher(entry);
		void runWatcher(entry);
	}

	/**
	 * Suppress a task's pending watcher delivery and abort its stream.
	 * Called before awaiting cancellation so a completion racing the
	 * cancel cannot inject a result for a task the caller just stopped.
	 * Returns the suppressed entry so a failed stop can restore it via
	 * resumeWatching instead of silently losing a still-running task.
	 */
	function stopWatching(taskId: string): WatcherEntry | undefined {
		const entry = watchers.get(taskId);
		if (!entry) {
			return undefined;
		}
		entry.delivered = true;
		entry.controller.abort();
		watchers.delete(taskId);
		removePersistedWatcher(entry);
		return entry;
	}

	/** Re-register a suppressed watcher (fresh entry) after a failed stop. */
	function resumeWatching(entry: WatcherEntry | undefined): void {
		if (!entry) {
			return;
		}
		watchTask({
			name: entry.name,
			contextId: entry.contextId,
			taskId: entry.taskId,
			endpoint: entry.endpoint,
			token: entry.token,
			sessionId: entry.sessionId,
		});
	}

	/** Drop other sessions' persisted entries once they are clearly stale. */
	function pruneStaleWatcherSessions(currentSessionId: string): void {
		const base = watcherStateDir();
		if (!base) {
			return;
		}
		const root = path.join(base, WATCHER_PERSIST_DIR);
		let names: Array<string>;
		try {
			names = readdirSync(root);
		} catch {
			return;
		}
		const cutoff = Date.now() - WATCHER_STALE_SESSION_MS;
		for (const name of names) {
			if (name === safePathSegment(currentSessionId)) {
				continue;
			}
			const dir = path.join(root, name);
			try {
				if (statSync(dir).mtimeMs < cutoff) {
					rmSync(dir, { recursive: true, force: true });
				}
			} catch {
				// Best-effort pruning; a racing session may hold the dir.
			}
		}
	}

	/**
	 * Re-register watchers persisted by this session before a reload (or
	 * a previous process run of the same session). Endpoint/token are
	 * re-resolved from the registry so a respawned pane's current port
	 * wins and no secret is stored in the watcher file. Malformed or
	 * foreign entries are dropped immediately; entries whose instance
	 * cannot be resolved yet are kept and retried on later session
	 * starts (a transient registry failure must not lose the result),
	 * dropping only after WATCHER_MAX_REHYDRATE_ATTEMPTS failures.
	 */
	function rehydrateWatchers(sessionId: string): void {
		const base = watcherStateDir();
		if (!base) {
			return;
		}
		pruneStaleWatcherSessions(sessionId);
		const dir = path.join(
			base,
			WATCHER_PERSIST_DIR,
			safePathSegment(sessionId),
		);
		let files: Array<string>;
		try {
			files = readdirSync(dir);
		} catch {
			return;
		}
		for (const file of files) {
			if (!file.endsWith(".json")) {
				continue;
			}
			const full = path.join(dir, file);
			let parsed: ReturnType<typeof toJsonObject>;
			try {
				parsed = toJsonObject(JSON.parse(readFileSync(full, "utf8")));
			} catch {
				parsed = undefined;
			}
			const name = parsed?.name;
			const contextId = parsed?.contextId;
			const taskId = parsed?.taskId;
			if (
				typeof name !== "string" ||
				typeof contextId !== "string" ||
				typeof taskId !== "string" ||
				parsed?.sessionId !== sessionId
			) {
				try {
					rmSync(full, { force: true });
				} catch {
					// Best-effort cleanup of a corrupt/foreign entry.
				}
				continue;
			}
			try {
				const instance = resolveWithDeps(name, contextId);
				watchTask({
					name,
					contextId,
					taskId,
					endpoint: instance.endpoint,
					token: instance.token,
					sessionId,
				});
			} catch {
				const attempts =
					typeof parsed?.attempts === "number" ? parsed.attempts : 0;
				try {
					if (attempts + 1 >= WATCHER_MAX_REHYDRATE_ATTEMPTS) {
						rmSync(full, { force: true });
					} else {
						writeFileSync(
							full,
							JSON.stringify({
								name,
								contextId,
								taskId,
								sessionId,
								attempts: attempts + 1,
							}),
						);
					}
				} catch {
					// Best-effort bookkeeping; pruning covers leftovers.
				}
			}
		}
	}

	pi.on?.("session_start", (_event, ctx) => {
		rehydrateWatchers(ctx.sessionManager.getSessionId());
	});

	// Shutdown aborts only the in-memory watchers: persisted entries stay
	// so a reload (or same-session restart) rehydrates them above.
	pi.on?.("session_shutdown", () => {
		for (const entry of watchers.values()) {
			entry.controller.abort();
		}
		watchers.clear();
	});

	pi.registerTool({
		name: "delegate_agent",
		label: "Delegate Agent",
		description: `Delegate a task to a named subagent: ensures it is running, sends the task, and returns the reply plus a contextId for follow-ups. Preferred one-step API for root agents. Each new contextId is an isolated subagent instance (parallel-safe); pass a previous contextId to continue that conversation. A subagent that needs caller input pauses and returns {"status":"input_required","question":...,"contextId":...,"taskId":...} instead of a reply: answer it by calling delegate_agent again with that contextId AND taskId, which resumes the same task. With wait:false the reply is delivered later as a message in this session instead of the tool result; likewise a task left running by an expired wait timeout delivers its reply that way.\nAvailable subagents:\n${catalog}`,
		parameters: Type.Object({
			name: Type.String({
				description: "Subagent name (agent definition name)",
			}),
			task: Type.String({ description: "Task text for the subagent" }),
			contextId: Type.Optional(
				Type.String({
					description:
						"Optional contextId from a previous delegate_agent reply to continue that conversation",
				}),
			),
			attachments: Type.Optional(
				Type.Array(Type.String(), {
					description:
						"Optional local file paths to attach to the task (resolved from the working directory). The subagent receives the file contents in its prompt; the receiver permission-checks each path. Use for command output (e.g. a git diff redirected to a scratch file) instead of pasting output into the task.",
				}),
			),
			taskId: Type.Optional(
				Type.String({
					description:
						"Optional taskId from a previous input_required reply: resumes that exact paused task (answer its question in the task text). With only a contextId, a new task starts in the same conversation instead.",
				}),
			),
			timeout: Type.Optional(
				Type.Number({
					description:
						'Timeout in seconds (optional, no default timeout): the wait budget for the reply, starting once the dispatch is acknowledged (pane launch and dispatch are not counted). When it expires the subagent keeps running (nothing is cancelled) and the result is {status:"timeout",taskId,contextId} instead of a reply; its reply is then delivered later as a message in this session. Leave unset to wait until the subagent finishes or pauses for input.',
				}),
			),
			wait: Type.Optional(
				Type.Boolean({
					description:
						'Wait for the reply instead of returning immediately (default true). With false the call returns {status:"working",taskId,contextId} right after dispatch (timeout is ignored) and the result is delivered later as a message in this session.',
				}),
			),
		}),
		async execute(
			_id,
			params,
			signal,
			_onUpdate,
			ctx,
		): Promise<{
			content: Array<{ type: "text"; text: string }>;
			details: DelegateDetails;
		}> {
			// Session id scopes persisted watcher entries (reload survival).
			const sessionId =
				typeof ctx?.sessionManager?.getSessionId === "function"
					? ctx.sessionManager.getSessionId()
					: undefined;
			const contextId =
				params.contextId ??
				`ctx-${Date.now()}-${Math.floor(Math.random() * CONTEXT_ID_RANDOM_RANGE)}`;
			let endpoint: string | undefined;
			try {
				// wait:false ignores timeout entirely (documented): do not
				// validate a value that cannot affect the call.
				const timeoutMs =
					params.wait === false ? undefined : resolveTimeoutMs(params.timeout);
				const refs = attachmentRefs(params.attachments ?? []);
				const info = await ensure(
					params.name,
					contextId,
					signal,
					ensureWithDeps,
				);
				endpoint = info.endpoint;
				const outcome = await delegateViaA2a(
					info,
					params.task,
					contextId,
					signal,
					{
						attachments: refs.length > 0 ? refs : undefined,
						resumeTaskId: params.taskId,
						timeoutMs,
						wait: params.wait,
					},
				);
				// Exhaustive over DelegateOutcome: a new status must fail
				// compilation here until it is deliberately mapped, rather
				// than silently falling into the input_required shape.
				let out: DelegateDetails & { endpoint: string };
				switch (outcome.status) {
					case "completed":
						out = {
							status: "completed",
							reply: outcome.reply,
							contextId: outcome.contextId,
							taskId: outcome.taskId,
							endpoint: info.endpoint,
						};
						break;
					case "input_required":
						out = {
							status: "input_required",
							question: outcome.question,
							contextId: outcome.contextId,
							taskId: outcome.taskId,
							endpoint: info.endpoint,
						};
						break;
					case "timeout":
						out = {
							status: "timeout",
							contextId: outcome.contextId,
							taskId: outcome.taskId,
							endpoint: info.endpoint,
						};
						break;
					case "working":
						out = {
							status: "working",
							contextId: outcome.contextId,
							taskId: outcome.taskId,
							endpoint: info.endpoint,
						};
						break;
					default: {
						const unreachable: never = outcome;
						throw new Error(
							`unhandled delegate outcome: ${JSON.stringify(unreachable)}`,
						);
					}
				}
				// Tasks that outlive this call (non-blocking dispatch or an
				// expired wait) get a watcher so their result is injected
				// into this session when they finish. Registered before
				// returning: the watcher's first getTask reconcile covers a
				// task that completes before the stream subscribes.
				if (outcome.status === "working" || outcome.status === "timeout") {
					watchTask({
						name: params.name,
						contextId: outcome.contextId,
						taskId: outcome.taskId,
						endpoint: info.endpoint,
						token: info.token,
						sessionId,
					});
				}
				return {
					content: [{ type: "text", text: JSON.stringify(out) }],
					details: out,
				};
			} catch (error) {
				const delegateErr =
					error instanceof DelegateError
						? error
						: signal?.aborted ||
							  (error instanceof Error && error.name === "AbortError")
							? new DelegateError("aborted", abortError().message)
							: new DelegateError("agent_error", errMessage(error));
				const out = {
					error: {
						kind: delegateErr.kind,
						message: delegateErr.message,
						retryable:
							delegateErr.retryableOverride ?? retryableFor(delegateErr.kind),
					},
					contextId,
					...(params.taskId ? { taskId: params.taskId } : null),
					endpoint,
				};
				return {
					content: [{ type: "text", text: JSON.stringify(out) }],
					details: out,
				};
			}
		},
	});

	pi.registerTool({
		name: "stop_agent",
		label: "Stop Agent",
		description:
			'Stop a running subagent task by the handles from its delegate_agent result (name, contextId, taskId): issues an A2A cancelTask to the running instance and suppresses its pending completion delivery. Returns {status:"cancelled"|"cancel_requested"|"already_finished",name,contextId,taskId}. Resolves the instance from the launcher registry only; it never spawns a pane.',
		parameters: Type.Object({
			name: Type.String({
				description: "Subagent name from the delegate_agent result",
			}),
			contextId: Type.String({
				description: "contextId from the delegate_agent result",
			}),
			taskId: Type.String({
				description: "taskId from the delegate_agent result",
			}),
		}),
		async execute(
			_id,
			params,
		): Promise<{
			content: Array<{ type: "text"; text: string }>;
			details: StopDetails;
		}> {
			const base = {
				name: params.name,
				contextId: params.contextId,
				taskId: params.taskId,
			};
			try {
				const instance = resolveWithDeps(params.name, params.contextId);
				// Suppress delivery before awaiting cancellation to narrow
				// the completion-versus-stop race (advisor checkpoint 3).
				const suppressed = stopWatching(params.taskId);
				// One deadline bounds the whole stop end to end (card fetch,
				// cancel RPC, confirmation): a wedged receiver cannot hold
				// this tool open past the bound. If stopping fails, the
				// suppressed watcher is restored so a still-running task's
				// result is not silently lost.
				const stopSignal = AbortSignal.timeout(CANCEL_TIMEOUT_MS);
				let client: Client;
				try {
					client = await createSubagentClient({
						baseUrl: instance.endpoint,
						token: instance.token,
						signal: stopSignal,
					});
				} catch (error) {
					resumeWatching(suppressed);
					throw classifyDelegateError(error, instance.endpoint, undefined);
				}
				try {
					// Strict, unlike the abort paths' bestEffortCancel: an
					// explicit stop must report failure honestly (unknown
					// task, unauthorized, wedged receiver) instead of a
					// hollow cancel_requested.
					await client.cancelTask(
						{ id: params.taskId, tenant: "", metadata: {} },
						{ signal: stopSignal },
					);
				} catch (error) {
					resumeWatching(suppressed);
					throw classifyDelegateError(error, instance.endpoint, undefined);
				}
				let status: StopDetails["status"] = "cancel_requested";
				try {
					const task = await client.getTask(
						{ id: params.taskId, tenant: "" },
						{ signal: stopSignal },
					);
					const state = task.status?.state;
					if (state === TaskState.TASK_STATE_CANCELED) {
						status = "cancelled";
					} else if (
						state === TaskState.TASK_STATE_COMPLETED ||
						state === TaskState.TASK_STATE_FAILED
					) {
						status = "already_finished";
					}
				} catch {
					// Confirmation is best-effort; cancel_requested stands.
				}
				const out: StopDetails = { ...base, status };
				return {
					content: [{ type: "text", text: JSON.stringify(out) }],
					details: out,
				};
			} catch (error) {
				const delegateErr =
					error instanceof DelegateError
						? error
						: new DelegateError("agent_error", errMessage(error));
				const out: StopDetails = {
					...base,
					error: {
						kind: delegateErr.kind,
						message: delegateErr.message,
						retryable:
							delegateErr.retryableOverride ?? retryableFor(delegateErr.kind),
					},
				};
				return {
					content: [{ type: "text", text: JSON.stringify(out) }],
					details: out,
				};
			}
		},
	});
}
